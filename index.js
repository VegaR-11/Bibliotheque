// Bibliothèque · SillyTavern UI extension. No server plug-in or bundled themes.
const w = window,
  d = w.document,
  root = d.documentElement,
  key = '__bindingShelf01';
const ctx = () => w.SillyTavern.getContext();
const helper = () => w.TavernHelper;
function globalScripts() {
  const tree = helper()?.getScriptTrees?.({ type: 'global' }) || [];
  if (ctx().extensionSettings?.tavern_helper?.script?.enabled?.global === false) {
    return tree.flatMap((x) =>
      x.type === 'folder'
        ? x.scripts.map((s) => ({ ...s, folder: x.name, running: false }))
        : [{ ...x, running: false }],
    );
  }
  return tree.flatMap((x) =>
    x.type === 'folder'
      ? x.scripts.map((s) => ({ ...s, folder: x.name, running: x.enabled && s.enabled }))
      : [{ ...x, running: x.enabled }],
  );
}
function legacy(s) {
  return s.content?.includes('__bindingShelf01') && s.content.includes('binding-shelf-entry');
}
function start() {
  let started = false;
  const boot = async () => {
    if (started) return;
    started = true;
    try {
      if (w[key] || globalScripts().some((s) => s.running && legacy(s))) {
        const b = d.createElement('button');
        b.id = 'bibliotheque-migrate';
        b.className = 'menu_button';
        b.textContent = '装帧架 1.0 · 迁移说明';
        b.onclick = () =>
          w.alert(
            '旧版脚本正在运行。请在旧版「管理美化」导出全部内容，再停用旧版脚本并刷新酒馆。在新版「设置」里迁移旧版数据，或从首页导入备份。',
          );
        d.querySelector('#extensions_settings')?.prepend(b);
        return;
      }
      const r = await fetch(new URL('./shelf.css', import.meta.url), { cache: 'no-cache' });
      if (!r.ok) throw Error('装帧架样式加载失败，请检查扩展目录。');
      await mount(await r.text());
    } catch (e) {
      console.error('[Bibliothèque]', e);
      w.toastr?.error(e.message, '装帧架');
    }
  };
  const c = ctx();
  c.eventSource.once(c.eventTypes.APP_READY, () => {
    void boot();
  });
  if (!d.querySelector('#loader') && d.querySelector('#themes option')) void boot();
}
async function mount(styles) {
  let chisuGroups = new Map();
  const el = (tag, cls = '', txt = '') => {
    const e = d.createElement(tag);
    e.className = cls;
    e.textContent = txt;
    return e;
  };
  const err = (m) => {
      throw Error(m);
    },
    report = (e) => w.toastr?.error(String(e.message || e), '装帧架');
  if (w[key]) return report(Error('装帧架已在运行，请只保留一份开启。'));
  let db,
    state,
    active = null,
    disposed = false,
    busy = false,
    observer,
    notice,
    menu,
    entry,
    box;
  const ctrl = new w.AbortController(),
    on = (t, k, f) => t.addEventListener(k, f, { signal: ctrl.signal });
  function finishFields() {
    const e = d.activeElement;
    if (e?.matches('#af-room input,#pp-dialog input')) e.blur();
  }
  function stop() {
    stopNativeScript();
    if (active) finishFields();
    const a = active;
    active = null;
    if (a)
      for (const f of a.undo.reverse())
        try {
          f();
        } catch (e) {
          console.warn('装帧架', e);
        }
  }
  function cleanup() {
    disposed = true;
    clearPainting();
    endPreviewUI();
    restorePicker();
    cancelPosition();
    ctrl.abort();
    observer?.disconnect();
    selectWatch?.disconnect();
    bridge?.remove();
    stop();
    box?.remove();
    fontStyle?.remove();
    entry?.remove();
    menu?.remove();
    db?.close();
    if (w[key] === cleanup) delete w[key];
  }
  w[key] = cleanup;
  on(window, 'pagehide', (e) => {
    if (!e.persisted) cleanup();
  });
  const uid = () => Array.from(w.crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join('-');
  const single = (x) => ({
    id: x.id,
    name: x.name,
    version: x.version,
    theme: x.theme,
    script: x.script,
    ...(x.series ? { series: x.series } : {}),
  });
  const archive = (items) => ({
    format: items.some((x) => x.series) ? 'binding-shelf/2' : 'binding-shelf/1',
    items: items.map(single),
  });
  const known = (x) =>
    /--af-theme\s*:\s*ndf(?:10|20)/.test(x.theme.custom_css)
      ? 'af'
      : /--pp-edition\s*:\s*p02/.test(x.theme.custom_css)
        ? 'pp'
        : '';
  const title = (x) => x.name + (x.version ? ' ' + x.version : '');
  const get = (id, s = state) => s.items.find((x) => x.id === id);
  // A series has one script. theme is the current volume; others preserves the remaining order.
  function volumes(x) {
    const list = x.series.others.slice();
    list.splice(x.series.index, 0, x.theme);
    return list;
  }
  function bindVolumes(x, list, index = 0, author = '') {
    const others = list.slice(),
      theme = others.splice(index, 1)[0];
    return { ...x, theme, series: { author, index, others } };
  }
  function validateSeries(x) {
    const g = x.series;
    if (
      !g ||
      typeof g.author !== 'string' ||
      !Array.isArray(g.others) ||
      !Number.isInteger(g.index) ||
      g.index < 0 ||
      g.index > g.others.length
    )
      err('系列数据不完整。');
    const seen = new Set();
    for (const t of volumes(x)) {
      if (
        typeof t?.name !== 'string' ||
        !t.name.trim() ||
        typeof t.custom_css !== 'string' ||
        !t.custom_css.trim()
      )
        err('每款美化都需要名称和样式。');
      if (seen.has(t.name.trim())) err('美化名称重复：' + t.name);
      seen.add(t.name.trim());
      if (isProof(x) && !isChisu(t.custom_css)) err('「' + t.name + '」缺少尺素主题标记，无法配合校样。');
    }
  }
  const isChisu = (s) =>
    s.includes('--qt-ui-font:') &&
    s.includes('--qt-sans:') &&
    (s.slice(0, 1400).includes('尺素') ||
      ['--qt-think-label:', '--qt-fin-text:', '--qt-quote-font:'].every((k) => s.includes(k)));
  const isProof = (x) =>
    !!x?.script?.content.includes('__csProofV1') &&
    x.script.content.includes("const target=query('#custom-style');");
  const displayName = (x) => (x.series ? x.theme.name : x.name);
  function newer(x, y) {
    const a = x.split('.').map(Number),
      b = y.split('.').map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    }
    return false;
  }
  function tint(t) {
    const s = t.name;
    for (const [n, col] of [
      ['海绿', '#377467'],
      ['午夜蓝', '#283960'],
      ['深青', '#144343'],
      ['浅青', '#548781'],
      ['墨绿', '#324f44'],
      ['星轨', '#866444'],
      ['青灰', '#4d676a'],
    ])
      if (s.includes(n)) return col;
    if (
      chisuGroups.has(s) &&
      t.quote_text_color &&
      /^rgba?\([\d.,\s]+\)$/.test(t.quote_text_color) &&
      /^rgba?\([\d.,\s]+\)$/.test(t.blur_tint_color)
    )
      return 'color-mix(in srgb,' + t.blur_tint_color + ' 67%,' + t.quote_text_color + ')';
    const c = t.blur_tint_color || t.main_text_color;
    if (c && w.CSS.supports('color', c) && /^(rgba?\(|#)/.test(c))
      return 'color-mix(in srgb,' + c + ',#131519 42%)';
    return ['#4d3c52', '#744237', '#655232', '#344b5e', '#555f42'][
      Array.from(s).reduce((n, v) => n + v.codePointAt(0), 0) % 5
    ];
  }
  function slipcase(parent, x, current) {
    const book = add(parent, 'span', 'volume case');
    book.setAttribute('aria-hidden', 'true');
    const vs = volumes(x),
      stack = add(book, 'span', 'stack');
    const display =
      x.id === 'chisu' && vs.length >= 20
        ? ['海绿磨砂渐变', '午夜蓝', '酒红', '米色星轨', '橄榄深绿']
            .map((n) => vs.find((t) => t.name === '尺素·' + n))
            .filter(Boolean)
        : [];
    for (const [i, t] of (display.length >= 3 ? display : vs.slice(0, 6)).entries()) {
      const spine = add(stack, 'span', 'spine');
      spine.style.setProperty('--spine', tint(t));
      add(spine, 'i', '', roman(i + 1));
      add(spine, 'i', '', '❧');
    }
    const band = add(book, 'span', 'band');
    add(band, 'span', 'seal', '藏');
    add(band, 'b', '', x.name);
    add(band, 'small', '', x.series.author || '系列');
    if (current) add(book, 'span', 'mark');
  }
  async function turn(x, index) {
    if (active?.id === x.id && index === x.series.index) {
      dialog.close();
      return;
    }
    const copy = bindVolumes(x, volumes(x), index, x.series.author);
    await select(copy);
  }
  async function flip(delta) {
    const x = get(active?.id);
    if (!x?.series) return;
    const n = x.series.others.length + 1;
    if (n > 1) await turn(x, (x.series.index + n + delta) % n);
  }
  function openSeries(x, resume = null) {
    view(x.name);
    dialog.classList.add('catalog');
    const vs = volumes(x),
      current = x.id === active?.id,
      idx = x.series.index;
    const top = add(main, 'div', 'row tools');
    const fromList = resume?.fromList || false;
    btn(top, fromList ? '‹ 全部美化' : '‹ 首页', fromList ? () => catalogue() : quick);
    add(top, 'span', 'folioCount', (x.series.author ? x.series.author + '　·　' : '') + vs.length + ' 款');
    const options = add(main, 'div', 'seriesActions');
    btn(options, '管理系列', () => editSeries(x));
    const seriesPinned = desk().pins.includes(bookKey(x));
    btn(options, seriesPinned ? '从首页移除' : '固定到首页', async () => {
      await pin([bookKey(x)], !seriesPinned);
      openSeries(x, { fromList, group, q: find?.value, top: list.scrollTop, page: dialog.scrollTop });
    });
    btn(options, '共用背景', () =>
      editBackground({ key: bookKey(x), name: x.name, x }, () =>
        openSeries(x, { fromList, group, q: find?.value, top: list.scrollTop, page: dialog.scrollTop }),
      ),
    );
    const line = add(main, 'div', 'continue');
    btn(line, '‹', () => turn(x, (idx + vs.length - 1) % vs.length)).setAttribute('aria-label', '上一款');
    btn(line, (current ? '在用　' : '上次　') + x.theme.name, () => inspectVolume(x.theme), 'resume');
    btn(line, '›', () => turn(x, (idx + 1) % vs.length)).setAttribute('aria-label', '下一款');
    let group = resume?.group || '',
      filters;
    const category = (t) => chisuGroups.get(t.name) || '其他';
    const kinds = [...new Set(vs.map(category))];
    if (vs.some((t) => chisuGroups.has(t.name)) && kinds.length > 1) {
      dialog.classList.add('fullSet');
      filters = add(main, 'div', 'setFilters');
      for (const key of ['', ...kinds]) {
        const b = btn(filters, key || '全部', () => {
          group = key;
          render();
        });
        b.dataset.group = key;
        b.title =
          (key || '全部') + ' · ' + (key ? vs.filter((t) => category(t) === key).length : vs.length) + ' 款';
      }
    }
    let find;
    if (vs.length > 6) {
      find = add(main, 'input');
      find.type = 'search';
      find.placeholder = '按美化名称查找';
      find.value = resume?.q || '';
      find.oninput = render;
    }
    const list = add(main, 'div', 'catalogList');
    function inspectVolume(t) {
      const saved = { group, fromList, q: find?.value, top: list.scrollTop, page: dialog.scrollTop };
      leaf('v:' + x.id + ':' + t.name, () => openSeries(get(x.id), saved));
    }
    function render() {
      list.replaceChildren();
      list.scrollTop = 0;
      if (filters)
        for (const b of filters.children) b.setAttribute('aria-pressed', String(b.dataset.group === group));
      vs.forEach((t, i) => {
        if (group && category(t) !== group) return;
        const alias = cardOf('v:' + x.id + ':' + t.name).alias;
        if (find && ![t.name, alias].some((v) => v?.toLowerCase().includes(find.value.trim().toLowerCase())))
          return;
        const holder = add(list, 'div', 'themeRow');
        const b = btn(holder, '', () => inspectVolume(t), 'chapter');
        b.ariaLabel = (alias || t.name) + ' · 查看详情';
        const sw = add(b, 'span', 'sample');
        sw.style.setProperty('--spine', tint(t));
        const label = add(sw, 'i', '', roman(i + 1));
        if (label.textContent.length >= 4) label.style.fontSize = '9px';
        if (
          chisuGroups.has(t.name) &&
          t.main_text_color &&
          /^rgba?\([\d.,\s]+\)$/.test(t.main_text_color) &&
          !/(毛玻璃|海绿|星轨|青灰)/.test(t.name)
        )
          sw.style.color = t.main_text_color;
        add(
          b,
          'span',
          'chapterTitle',
          alias || (t.name.startsWith(x.name + '·') ? t.name.slice(x.name.length + 1) : t.name),
        );
        if (i === idx && !current) add(b, 'span', 'chapterState', '上次');
        useButton(holder, alias || t.name, current && i === idx, () => turn(x, i));
      });
      if (!list.childElementCount) para('没有匹配的美化名称。', list);
    }
    render();
    const f = add(main, 'footer');
    add(f, 'span', 'grow', x.script?.name || '不启用脚本');
    if (x.script)
      btn(
        f,
        state.muted?.includes(x.id) ? '启用共用脚本' : '暂停共用脚本',
        async () => {
          if (current) return select(x, !active.onlyCSS);
          const muted = (state.muted || []).filter((i) => i !== x.id);
          if (!state.muted?.includes(x.id)) muted.push(x.id);
          await commit({ ...state, muted });
          openSeries(x, { fromList, group, q: find?.value, top: list.scrollTop, page: dialog.scrollTop });
        },
        'primary',
      );
    if (resume) {
      list.scrollTop = resume.top || 0;
      dialog.scrollTop = resume.page || 0;
    }
  }
  function editSeries(old, initial = old, changed = false) {
    const draft = initial ? { ...single(initial) } : { id: uid(), name: '', version: '', script: null };
    let author = initial?.series.author || '',
      list = initial ? volumes(initial) : [],
      idx = initial?.series.index || 0;
    const touch = () => {
      dirty = true;
    };
    function render(msg = '') {
      view(old ? '管理系列' : '新建系列');
      dirty = changed;
      const bar = add(main, 'div', 'row tools');
      btn(bar, '‹ 已导入的美化', () => {
        if (!dirty || w.confirm('放弃本次未保存的修改？')) home();
      });
      btn(bar, '批量导入', () => pick(accept, true), 'primary').setAttribute('aria-label', '批量导入');
      const names = add(main, 'div', 'metadata');
      function field(p, label, value, set) {
        const l = add(p, 'label', '', label),
          input = add(l, 'input');
        input.value = value;
        input.oninput = () => {
          set(input.value);
          touch();
        };
        return input;
      }
      field(names, '系列名称', draft.name, (v) => (draft.name = v));
      field(names, '作者', author, (v) => (author = v));
      field(names, '版本', draft.version, (v) => (draft.version = v));
      para('可以多选主题 JSON 或 CSS，另加一份共用脚本。也支持 ZIP。');
      const tools = row();
      btn(tools, '粘贴主题', () => textEditor(-1));
      btn(tools, draft.script ? '替换共用脚本' : '添加共用脚本', () => pick(accept, true));
      helperButton(tools, (s) => {
        draft.script = s;
        redraw();
      });
      btn(tools, '编辑脚本', () => textEditor(null));
      if (draft.script)
        btn(
          tools,
          '移除脚本',
          () => {
            draft.script = null;
            redraw();
          },
          'danger',
        );
      para('共用脚本　' + (draft.script?.name || '未添加'));
      const container = add(main, 'div', 'editList');
      list.forEach((t, i) => {
        const l = add(container, 'div', 'row');
        const name = btn(l, t.name, () => textEditor(i), 'grow');
        name.title = '编辑主题';
        name.style.textAlign = 'left';
        btn(l, '替换', () =>
          pick((data) => {
            if (!data.theme || data.script || data.items) err('请只选一份主题。');
            list[i] = { ...data.theme, name: data.theme.name || t.name };
            redraw();
          }),
        );
        btn(
          l,
          '移除',
          () => {
            list.splice(i, 1);
            idx = Math.max(0, Math.min(idx - (i < idx ? 1 : 0), list.length - 1));
            redraw();
          },
          'danger',
        );
      });
      if (!list.length) para('还没有添加美化。点「批量导入」或「粘贴主题」添加。', container);
      const bottom = add(main, 'footer');
      btn(
        bottom,
        old?.id === state.selected ? '保存并应用' : '保存系列',
        async () => {
          if (!list.length) err('请至少添加一款美化。');
          draft.name = draft.name.trim();
          draft.version = draft.version.trim();
          if (state.items.some((y) => y.name === draft.name && y.id !== draft.id))
            err('已有同名美化，请更换系列名称。');
          await merge([validate(bindVolumes(draft, list, idx, author.trim()))]);
        },
        'primary',
      );
      if (old?.prev) btn(bottom, '换回 ' + (old.prev.version || '上一版'), () => merge([old.prev], true));
      if (old)
        btn(
          bottom,
          '删除系列',
          async () => {
            if (!w.confirm('删除「' + old.name + '」内全部美化、共用脚本和上一版？')) return;
            const off = state.selected === old.id;
            await commit(
              {
                ...state,
                desk: removeCards(old),
                items: state.items.filter((y) => y.id !== old.id),
                selected: off ? null : state.selected,
                trusted: state.trusted.filter((i) => i !== old.id),
              },
              off,
            );
            if (off) {
              switched(nativeKey());
              await restoreNativeScript();
            }
            home('已删除 ' + old.name);
          },
          'danger',
        );
      if (msg) message(msg);
    }
    function redraw(msg) {
      changed = true;
      render(msg);
    }
    function accept(data) {
      if (data.items) {
        if (old) err('请回首页点「导入美化」选择系列文件。');
        return packPreview(data);
      }
      const incoming = data.themes || [],
        dupes = incoming.filter((t) => list.some((s) => s.name === t.name));
      if (dupes.length && !w.confirm('替换同名美化？\n' + dupes.map((t) => t.name).join('、'))) return;
      const next = list.slice();
      for (const t of incoming) {
        const i = next.findIndex((s) => s.name === t.name);
        if (i === -1) next.push(t);
        else next[i] = t;
      }
      list = next;
      if (data.script) {
        draft.script = data.script;
        const v = data.script.name?.match(/\d+(?:\.\d+)+/);
        if (v) draft.version = v[0];
      }
      if (!draft.name && list.length && list.every((t) => isChisu(t.custom_css))) draft.name = '尺素';
      redraw('已读入 ' + incoming.length + ' 款' + (data.script ? '和一份共用脚本' : '') + '，核对后保存。');
    }
    function textEditor(i) {
      const script = i === null,
        t = script ? draft.script : list[i],
        key = script ? 'content' : 'custom_css';
      const backDirty = dirty;
      view(script ? '共用脚本' : '编辑美化');
      dirty = true;
      const input = add(main, 'input');
      input.placeholder = script ? '脚本名' : '美化名称';
      input.value = t?.name || '';
      const ta = add(main, 'textarea');
      ta.spellcheck = false;
      ta.value = t?.[key] || '';
      ta.placeholder = script ? '粘贴 JS 或助手脚本 JSON' : '粘贴 CSS 或主题 JSON';
      const bar = row();
      btn(
        bar,
        '放入系列',
        () => {
          const raw = ta.value,
            parsed = raw.trim().startsWith('{') ? parse(raw) : null;
          const value = parsed || { ...t, [key]: raw };
          value.name = (input.value.trim() || value.name || '').trim();
          if (!value.name || typeof value[key] !== 'string' || !value[key].trim())
            err('请填写名称及有效内容。');
          if (script) draft.script = value;
          else if (i < 0) list.push(value);
          else list[i] = value;
          redraw('已放入草稿，记得保存系列。');
        },
        'primary',
      );
      if (t) btn(bar, '导出原文件', () => download(t, t.name));
      btn(bar, '取消', () => {
        changed = backDirty;
        render();
      });
    }
    render();
  }
  // Adapt the original 校样 1.1 only at runtime; export the author's complete original file.
  function proofSource(x, child, source) {
    child.shelfTurn = (delta) =>
      guard(async () => {
        if (trial || !active || active.child !== child || dialog.open) return;
        if (delta) await flip(delta);
        else {
          const s = get(active?.id);
          s?.series ? openSeries(s) : quick();
          dialog.showModal();
        }
      });
    if (x.series && chisuGroups.size && source.includes('const s=classify(')) {
      child.classifyFullSet = (skin) => {
        if (!skin) return skin;
        const section = chisuGroups.get(skin.name);
        if (skin.mode === 'other' && section === '纯色') skin.mode = 'solid';
        if (skin.mode === 'other' && section === '毛玻璃' && skin.name.includes('轻量')) {
          skin.mode = 'light';
          skin.glass = true;
          skin.deep = skin.name.includes('深青');
        }
        if (section && section !== '毛玻璃' && !/午夜蓝|墨绿|海绿|青灰/.test(skin.name)) {
          const t = volumes(x).find((t) => t.name === skin.name);
          if (t) {
            const hex = (v) =>
              '#' +
              v
                .match(/\d+/g)
                .slice(0, 3)
                .map((c) => Number(c).toString(16).padStart(2, '0'))
                .join('');
            skin.palette = [
              t.blur_tint_color,
              t.main_text_color,
              t.quote_text_color,
              t.italics_text_color,
            ].map(hex);
          }
        }
        return skin;
      };
      source = source
        .replace(
          "const s=classify(target?.textContent||'');",
          "const s=window.classifyFullSet(classify(target?.textContent||''));",
        )
        .replace('dark=skin.svg;', 'dark=skin.svg||skin.deep;')
        .replace('skin.svg?12:14', '(skin.svg||skin.deep)?12:14')
        .replace('skin.svg?66:72', '(skin.svg||skin.deep)?66:72');
    }
    child.chisuAccount = libraryId;
    try {
      if (
        libraryId === defaultLibrary &&
        !w.localStorage.getItem('chisu.proof.1:' + libraryId) &&
        w.localStorage.getItem('chisu.proof.1:local')
      )
        child.chisuAccount = 'local';
    } catch {}
    const ad = (a, b) => {
      if (!source.includes(a)) err('校样的接口已变化，请更新装帧架或关闭脚本。');
      source = source.replace(a, () => b);
    };
    if (!x.native) ad("const target=query('#custom-style');", "const target=query('#binding-shelf-style');");
    if (!x.native) ad("query('#themes')?.value", "query('#binding-shelf-style')?.dataset.volume");
    ad(
      "try{account=(await import(new W.URL('/scripts/user.js',W.location.href).href)).getCurrentUserHandle()}catch{}",
      'account=window.chisuAccount;',
    );
    ad('dead=true;W.clearTimeout(saveId);', 'if(active)persist();dead=true;W.clearTimeout(saveId);');
    ad(
      'position();page();',
      `position();page();
 const choose=document.createElement('button');choose.textContent='切换';choose.id='cs-shelf';choose.style.cssText='color:var(--p2);padding:0 4px;white-space:nowrap';choose.onclick=e=>{e.stopPropagation();show(false);window.shelfTurn(0)};q('footer').insertBefore(choose,q('#done'));
 for(const b of q('footer').querySelectorAll('button'))b.style.paddingInline='3px';`,
    );
    ad(
      "on(W,'pagehide',()=>{if(active)persist()});",
      "on(W,'pagehide',()=>{if(active)persist()});window.refreshVolume=()=>{if(active)persist();const visible=open;detect();if(visible&&active&&!open)show(true)};",
    );
    return source;
  }
  function setLayer(x, a) {
    overlay(x.theme, a.undo);
    node('binding-shelf-style').dataset.volume = x.theme.name || x.name;
    a.values = [];
    a.undo.push(() => {
      for (const f of a.values.reverse()) f();
    });
    paintTheme(x.theme, a.values);
    themeControls(x, a);
  }
  function reuseProof(x, onlyCSS) {
    const a = active;
    if (
      !x?.series ||
      !isProof(x) ||
      a?.id !== x.id ||
      onlyCSS ||
      a.onlyCSS ||
      a.source !== x.script.content ||
      !a.child?.refreshVolume
    )
      return false;
    finishFields();
    const keep = a.undo.splice(a.cut);
    for (const restore of a.undo.reverse()) restore();
    a.undo = [];
    a.changed = null;
    a.incomplete = false;
    try {
      setLayer(x, a);
    } finally {
      a.cut = a.undo.length;
      a.undo.push(...keep);
    }
    a.child.refreshVolume();
    if (!node('cs-proof')) err('校样未能识别这款美化。');
    return true;
  }
  // Keep the existing storage suffixes so upgrades and rollbacks use the same files.
  const defaultLibrary = 'default-user',
    choiceKey = 'bindingShelf.selectedLibrary',
    libraryPrefix = 'bindingShelf.library1.',
    backupPrefix = 'bindingShelf.backup.library1.',
    legacyPrefix = 'bindingShelf.v1.';
  let libraryId,
    older = [],
    listed = false;
  const libraries = new Set(),
    legacyLibraries = new Set();
  const hostUrl = (p) => new URL(p, w.location.href).href;
  function database(name) {
    return new Promise((ok, no) => {
      const req = w.indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('books');
      req.onsuccess = () => ok(req.result);
      req.onerror = () => no(req.error);
    });
  }
  async function localLibrary() {
    let saved;
    // Listing is optional. Never read another library's contents to build this list.
    try {
      saved = w.localStorage.getItem(choiceKey);
      for (let i = 0; i < w.localStorage.length; i++) {
        const k = w.localStorage.key(i);
        if (k?.startsWith(backupPrefix)) libraries.add(k.slice(backupPrefix.length));
      }
    } catch {}
    try {
      const names = await timed(w.indexedDB.databases(), 1200);
      for (const { name } of names) {
        if (name?.startsWith(libraryPrefix)) libraries.add(name.slice(libraryPrefix.length));
        if (name?.startsWith(legacyPrefix)) legacyLibraries.add(name.slice(legacyPrefix.length));
      }
      listed = true;
    } catch {}
    libraries.delete('');
    legacyLibraries.delete('');
    if (saved && (!listed || libraries.has(saved) || legacyLibraries.has(saved))) return saved;
    // Obsolete helper script IDs must not interrupt an existing extension install.
    const available = libraries.size ? libraries : legacyLibraries;
    if (!available.size || (available.size === 1 && available.has(defaultLibrary))) return defaultLibrary;
    // A named library may contain trusted scripts. Wait for an explicit choice.
    return null;
  }
  function chooseLibrary() {
    view('选择本机数据');
    dialog.classList.add('leaf', 'preferences');
    if (state) btn(main, '‹ 设置', settings, 'backLeaf');
    para('只选自己的数据。选中后会沿用原来的美化、分组和脚本，其他数据会保留。');
    async function select(id) {
      if (state && !w.confirm('下次刷新酒馆时改用这份数据？当前数据会保留。')) return;
      try {
        w.localStorage.setItem(choiceKey, id);
      } catch {
        if (state) err('浏览器无法记住选择，请允许本站保存数据。');
        w.toastr?.warning('浏览器无法记住选择，下次打开时请重新选择。', '装帧架');
      }
      if (state) {
        message('已记录选择，刷新酒馆后切换。');
        return;
      }
      await startLibrary(id);
      if (!disposed) quick();
    }
    const ids = new Set([...libraries, ...legacyLibraries]);
    if (libraryId) ids.add(libraryId);
    for (const id of ids) {
      const label = id === defaultLibrary ? '默认数据' : id;
      const action = legacyLibraries.has(id) && !libraries.has(id) ? '打开后迁移' : '使用';
      leafRow(main, label, id === libraryId ? '在用' : action, id === libraryId ? null : () => select(id));
    }
    if (!ids.has(defaultLibrary)) leafRow(main, '使用默认数据', '', () => select(defaultLibrary));
    if (!listed) {
      para('浏览器无法列出全部旧数据。可以输入旧版使用的酒馆用户名，在本机查找。');
      const input = add(main, 'input');
      input.placeholder = '旧版用户名';
      input.autocomplete = 'off';
      btn(main, '查找旧数据', async () => {
        const id = input.value.trim();
        if (!id || ids.has(id)) err('请填写尚未列出的用户名。');
        for (const prefix of [libraryPrefix, legacyPrefix]) {
          // readEarlier aborts creation if this name does not exist.
          if (await readEarlier(prefix + id, false).catch(() => null)) {
            (prefix === legacyPrefix ? legacyLibraries : libraries).add(id);
            chooseLibrary();
            return;
          }
        }
        err('没有读到这份旧数据，请核对名称、浏览器和酒馆地址。');
      });
    }
  }
  function readEarlier(name, detail) {
    return timed(
      new Promise((ok, no) => {
        const req = w.indexedDB.open(name);
        req.onupgradeneeded = () => req.transaction.abort();
        req.onerror = () => no(req.error);
        req.onsuccess = () => {
          const previous = req.result;
          try {
            const tx = previous.transaction('books', 'readonly'),
              store = tx.objectStore('books');
            const nav = store.get('nav'),
              library = detail && store.get('library'),
              prefs = detail && store.get('preferences');
            tx.oncomplete = () => {
              previous.close();
              ok(nav.result && { ...nav.result, items: library?.result, oldPrefs: prefs?.result });
            };
            tx.onabort = () => {
              previous.close();
              no(tx.error || Error('无法读取旧版数据'));
            };
          } catch (e) {
            previous.close();
            no(e);
          }
        };
      }),
      3000,
    );
  }
  async function findEarlier() {
    if (state.migrated || (listed && !legacyLibraries.has(libraryId))) return;
    const prior = legacyPrefix + libraryId;
    if (await readEarlier(prior, false).catch(() => null)) older = [{ name: prior }];
  }
  function showEarlier() {
    if (!older.length) return;
    const actions = row();
    btn(actions, '查看或导出旧版数据', () => {
      view('旧版数据');
      btn(main, '‹ 设置', settings, 'link');
      para('这是旧版脚本保存在本机的数据。可以先导出，再核对要合并的美化。');
      for (const [i, entry] of older.entries()) {
        const s = row();
        add(s, 'span', 'grow', '旧版数据 ' + (i + 1) + ' · ' + entry.name.slice(-6));
        const read = async () => inspect(await readEarlier(entry.name, true));
        btn(s, '导出', async () => download(archive((await read()).items), '旧版数据-' + (i + 1)));
        btn(s, '核对美化', async () => preview(archive((await read()).items).items));
      }
    });
  }
  // A failed database read must never be interpreted as an empty, writable library.
  let mode = 'main',
    backupKey,
    backupRev,
    recovered,
    phase = '准备加载数据',
    fault = '';
  const modeName = () => (mode === 'main' ? '装帧架' : mode === 'backup' ? '装帧架 · 备用' : '装帧架 · 临时');
  function describe(where, e) {
    const code = e?.name && e.name !== 'Error' ? ' (' + e.name + ')' : '';
    console.warn('[装帧架 1.0]', where, e);
    return where + code + '：' + String(e?.message || e).slice(0, 170);
  }
  const fresh = () => ({ items: [], selected: null, onlyCSS: false, trusted: [] });
  function inspect(s) {
    if (
      !s ||
      !Array.isArray(s.items) ||
      !Array.isArray(s.trusted) ||
      s.items.some((x) => !x?.id || typeof x.theme?.custom_css !== 'string' || typeof x.name !== 'string')
    )
      err('插件数据不完整，已保留原数据。');
    return s;
  }
  const packItem = (x) => x,
    unpackItem = (x) => x;
  function readBackup() {
    const text = w.localStorage.getItem(backupKey);
    if (text === null) return null;
    const s = JSON.parse(text);
    s.items = s.items.map(unpackItem);
    return inspect(s);
  }
  function persistBackup(next) {
    if (mode === 'temporary') {
      next.rev = uid();
      return next;
    }
    let before;
    try {
      before = readBackup();
    } catch {
      err('未能读取备用数据，原记录已保留。请先备份插件数据。');
    }
    if (before?.rev !== backupRev) err('其他标签页已保存，请刷新酒馆再试。');
    next.rev = uid();
    try {
      w.localStorage.setItem(backupKey, JSON.stringify({ ...next, items: next.items.map(packItem) }));
      backupRev = next.rev;
      return next;
    } catch (e) {
      if (!before) {
        mode = 'temporary';
        signalSave(modeName(), true);
        w.toastr?.warning('当前改动只能临时保存。刷新前请到「设置」备份插件数据。', '装帧架 · 临时');
        return next;
      }
      err('备用空间不足，原记录已保留。请到「设置」备份插件数据。');
    }
  }
  async function transact(next) {
    return mode === 'main' ? primary(next) : persistBackup(next);
  }
  function timed(promise, ms, onLate) {
    return new Promise((ok, no) => {
      let late = false;
      const id = w.setTimeout(() => {
        late = true;
        no(Error('等待本机存储超时'));
      }, ms);
      promise.then(
        (value) => {
          w.clearTimeout(id);
          if (late) onLate?.(value);
          else ok(value);
        },
        (e) => {
          w.clearTimeout(id);
          no(e);
        },
      );
    });
  }
  async function loadLibrary() {
    const name = libraryPrefix + libraryId;
    backupKey = backupPrefix + libraryId;
    for (let i = 0; i < 2; i++) {
      try {
        phase = '打开本机数据';
        db = await timed(database(name), 3500, (x) => x.close());
        if (disposed) {
          db.close();
          return;
        }
        phase = '读取美化';
        const saved = await timed(primary(), 4500);
        if (disposed) {
          db.close();
          return;
        }
        state = saved ? inspect(saved) : fresh();
        break;
      } catch (e) {
        fault = describe(phase, e);
        db?.close();
        db = null;
        state = null;
        if (disposed) return;
        if (!i) await new Promise((ok) => w.setTimeout(ok, 160));
      }
    }
    if (disposed) return;
    let spare,
      unavailable = false;
    try {
      spare = readBackup();
    } catch {
      unavailable = true;
    }
    if (!db) {
      mode = unavailable ? 'temporary' : 'backup';
      state = spare || fresh();
      backupRev = spare?.legacy04 ? undefined : spare?.rev;
      if (state.legacy04) delete state.legacy04;
      return;
    }
    recovered = spare?.rev === state.fromBackup ? null : spare;
    try {
      await findEarlier();
    } catch (e) {
      fault = describe('读取旧版数据', e);
    }
    if (disposed) return;
    if (!state.rev && spare) {
      const copy = { ...spare, fromBackup: spare.rev };
      delete copy.rev;
      try {
        await primary(copy);
        state = copy;
        recovered = null;
      } catch (e) {
        fault = describe('恢复备用数据', e);
        mode = 'backup';
        backupRev = spare.rev;
        state = spare;
        db.close();
        db = null;
        return;
      }
    }
    if (disposed) return;
    phase = '读取美化设置';
    try {
      await timed(readRescue(), 2200);
    } catch (e) {
      fault = describe(phase, e);
      w.toastr?.warning('备用偏好暂时读不到，仍可使用原美化设置。', '装帧架');
    }
  }
  function statusNote() {
    showEarlier();
    if (mode !== 'main') {
      para(
        mode === 'backup'
          ? '暂时无法读取原数据，现用本机备用数据。原数据已保留，刷新后会重试。'
          : '当前改动只能临时保存。请在刷新前备份插件数据。',
      );
      if (fault) para(fault);
    } else if (recovered) {
      const options = row();
      btn(options, '导出备用美化', () => download(archive(recovered.items), '装帧架-备用美化'));
      btn(options, '核对备用美化', () => preview(recovered.items));
      para('已恢复原数据。备用美化仍单独保存，确认合并后才会替换同名版本。');
    } else if (fault) para(fault);
  }
  function showStatus() {
    signalSave(modeName());
    if (older.length && !state.rev) w.toastr?.info('发现旧版数据，可到「设置」迁移。', '装帧架');
    if (mode === 'temporary')
      w.toastr?.warning('暂时无法保存。刷新前请到「设置」备份插件数据。', '装帧架 · 临时');
    if (mode === 'backup') w.toastr?.warning('已打开备用数据，原数据已保留。', '装帧架');
  }
  const pageTurns = new WeakSet();
  function restoreIndex(s) {
    if (!s?.volumeIndex || !Array.isArray(s.items)) return s;
    s.items = s.items.map((x) => {
      const idx = s.volumeIndex[x.id];
      if (
        !x.series ||
        !Number.isInteger(idx) ||
        idx < 0 ||
        idx > x.series.others.length ||
        idx === x.series.index
      )
        return x;
      return bindVolumes(x, volumes(x), idx, x.series.author);
    });
    delete s.volumeIndex;
    return s;
  }
  function primary(next) {
    return new Promise((ok, no) => {
      const tx = db.transaction('books', next ? 'readwrite' : 'readonly'),
        store = tx.objectStore('books'),
        q = store.get('nav');
      const library = next ? null : store.get('library');
      const art = next ? null : store.get('art');
      let conflict = false;
      q.onsuccess = () => {
        if (!next) return;
        if (q.result?.rev !== state?.rev) {
          conflict = true;
          tx.abort();
          return;
        }
        next.rev = uid();
        const { items, ...nav } = next;
        if (nav.art) {
          if (!q.result || state.art !== nav.art) store.put(nav.art, 'art');
          delete nav.art;
        }
        nav.volumeIndex = Object.fromEntries(
          items.filter((x) => x.series).map((x) => [x.id, x.series.index]),
        );
        store.put(nav, 'nav');
        if (!q.result || (items !== state.items && !pageTurns.has(items))) store.put(items, 'library');
      };
      tx.oncomplete = () => {
        if (!next && !q.result && library.result !== undefined)
          return no(Error('插件数据不完整，原记录已保留。'));
        ok(
          next ||
            restoreIndex(q.result && { ...q.result, items: library.result, art: art.result || q.result.art }),
        );
      };
      tx.onabort = () =>
        no(
          conflict
            ? Error('其他标签页已保存，请刷新酒馆再试。')
            : tx.error || Error('浏览器未能保存，请检查存储空间。'),
        );
    });
  }
  let cancelPosition = () => {};
  // Script bridge. The global library is read only; no dummy assistant scripts.
  let nativeSession = null,
    switching = false,
    trial = null;
  function stopNativeScript() {
    const a = nativeSession;
    nativeSession = null;
    if (a)
      for (const release of a.undo.reverse())
        try {
          release();
        } catch (e) {
          console.warn(e);
        }
  }
  function helperButton(parent, accept) {
    const b = btn(parent, '从酒馆助手选', () => {
      if (!helper()?.getScriptTrees) err('酒馆助手未就绪。仍可导入普通 JS 或脚本 JSON。');
      const options = globalScripts().filter((s) => !legacy(s));
      const sheet = add(dialog.parentNode, 'dialog', 'choose');
      const head = add(sheet, 'header');
      add(head, 'h1', '', '全局脚本');
      btn(head, '', () => sheet.close(), 'close').ariaLabel = '关闭';
      sheet.onclose = () => sheet.remove();
      const body = add(sheet, 'main');
      para('选择一份停用中的脚本，复制到装帧架。助手原件和开关保持原样，更新后可在这里重新选取。', body);
      const input = add(body, 'input');
      input.placeholder = '按名称查找';
      input.type = 'search';
      const list = add(body, 'div', 'nativeList');
      const draw = () => {
        list.replaceChildren();
        for (const s of options.filter((s) =>
          s.name.toLowerCase().includes(input.value.trim().toLowerCase()),
        )) {
          const b = btn(list, (s.folder ? s.folder + ' · ' : '') + s.name, () => {
            const { running, folder, ...script } = s;
            sheet.close();
            return accept({ ...script, enabled: false });
          });
          b.disabled = !!s.running;
          add(b, 'small', 'badge', s.running ? '已启用' : '选择');
        }
        if (!list.childElementCount) para('没有匹配的全局脚本。', list);
      };
      input.oninput = draw;
      draw();
      sheet.showModal();
    });
    b.title = '读取酒馆助手 · 全局脚本库';
  }
  async function checkLaunch(s) {
    if (!s?.content?.trim() || legacy(s) || s.content.includes('__bindingShelf01'))
      err('请选择有效的美化脚本。');
    if (/^\s*(import\s*['"{*]|export\s+)/m.test(s.content)) err('暂不支持模块导入，请使用独立 JS。');
    if (
      !helper() &&
      /\b(?:getVariables|replaceVariables|triggerSlash|getChatMessages|getScriptId|eventEmitAndWait)\s*\(/.test(
        s.content,
      )
    )
      err('这份脚本可能需要酒馆助手。请启用助手，或选择不启用脚本。');
    if (globalScripts().some((e) => e.running && (e.content === s.content || (s.id && s.id === e.id))))
      err('这份脚本已在酒馆助手启用。请先停用那一份，或选择不启用脚本。');
  }
  async function attachScript(a, x) {
    const frame = el('iframe');
    frame.hidden = true;
    frame.style.setProperty('display', 'none', 'important');
    frame.id = 'binding-shelf-runner';
    frame.setAttribute('aria-hidden', 'true');
    d.body.append(frame);
    const child = frame.contentWindow;
    // Some browsers also dispatch pagehide when removing an iframe.
    let closed = false;
    child.addEventListener(
      'pagehide',
      (e) => {
        if (closed) e.stopImmediatePropagation();
        closed = true;
      },
      true,
    );
    a.child = child;
    a.source = x.script.content;
    const th = helper(),
      api = { ...th };
    const id = 'bibliotheque-' + (x.scriptOwner || x.id);
    const off = th?._bind?._eventClearAll?.bind(child);
    a.undo.push(() => {
      try {
        child.dispatchEvent(new child.Event('pagehide'));
      } finally {
        try {
          off?.();
        } finally {
          frame.remove();
        }
      }
    });
    child.$ = child.jQuery = w.jQuery;
    child.toastr = w.toastr;
    child._ = w._;
    child.SillyTavern = w.SillyTavern;
    if (th) {
      // Adapter for JS-Slash-Runner 4.13. Only bind the functions needing a frame context.
      for (const name of [
        'eventOn',
        'eventOnce',
        'eventMakeFirst',
        'eventMakeLast',
        'eventEmit',
        'eventEmitAndWait',
        'eventRemoveListener',
        'eventClearEvent',
        'eventClearListener',
        'eventClearAll',
        'waitGlobalInitialized',
        'initializeGlobal',
        'errorCatched',
      ]) {
        const fn = th._bind?.['_' + name];
        if (typeof fn === 'function' && (!name.startsWith('event') || off)) api[name] = fn.bind(child);
      }
      api.getScriptId = () => id;
      api.getScriptName = () => x.script.name || x.name;
      api.getScriptInfo = () => x.script.info || '';
      api.getIframeName = () => frame.id;
      api.getScriptButtons = () => structuredClone(x.script.button?.buttons || []);
      api.getButtonEvent = (name) => id + ':' + name;
      api.eventOnButton = (name, fn) => api.eventOn(api.getButtonEvent(name), fn);
      bindLocalVariables(api, th, id, x.script, a);
      child.TavernHelper = api;
      for (const [k, v] of Object.entries(api)) if (!k.startsWith('_') && !(k in child)) child[k] = v;
    }
    let problem;
    child.addEventListener('error', (e) => {
      problem = e.error || Error(e.message);
    });
    const code = child.document.createElement('script');
    code.textContent = '"use strict";\n' + runSource(x, child) + '\n;window.__bindingLoaded=true;';
    child.document.body.append(code);
    if (problem || !child.__bindingLoaded)
      throw problem || Error('脚本没有启动。仅支持可独立运行的普通 JS。');
    await Promise.resolve();
  }
  function showButtons(parent) {
    const child = (active || nativeSession)?.child;
    if (!child?.eventEmit || !child.getScriptButtons) return;
    const buttons = child.getScriptButtons().filter((b) => b.visible);
    if (!buttons.length) return;
    const r = row(parent);
    for (const b of buttons)
      btn(r, b.name, () => {
        dialog.close();
        return child.eventEmit(child.getButtonEvent(b.name));
      });
  }
  function nativeKey() {
    return 'n:' + (hostSettings().theme || hostSelect()?.value || '');
  }
  function binding(k, ds = desk()) {
    const c = cardOf(k, ds);
    return c.script || c.muted ? c : shared(k, 'script', ds);
  }
  async function launchNative(k, ask = false) {
    stopNativeScript();
    const group = binding(k);
    if (!group?.script || group.muted) return;
    if (!group.allowed) {
      if (!ask || !w.confirm('启用「' + group.script.name + '」？脚本能访问酒馆页面和对话。仅同意可信代码。'))
        return;
      await saveDesk({}, trustedDesk(k, group));
    }
    await checkLaunch(group.script);
    if (active || k !== nativeKey() || disposed || trial) return;
    const x = {
      id: group.id,
      name: k.slice(2),
      theme: { name: k.slice(2), custom_css: node('custom-style')?.textContent || '' },
      native: true,
      script: group.script,
    };
    const a = (nativeSession = { undo: [], id: group.id });
    try {
      await attachScript(a, x);
      if (nativeSession === a) bindMenu(known(x), a);
    } catch (e) {
      stopNativeScript();
      throw e;
    }
  }
  async function restoreNativeScript() {
    if (!active)
      try {
        await launchNative(nativeKey());
      } catch (e) {
        report(e);
      }
  }
  async function chooseNative(k) {
    const opt = nativeOptions().find((o) => 'n:' + o.value === k);
    if (!opt) err('酒馆主题列表有变化，请重新打开「全部美化」。');
    switching = true;
    try {
      if (active) await select(null);
      stopNativeScript();
      if (nativeKey() !== k) {
        const s = hostSelect();
        s.value = opt.value;
        s.dispatchEvent(new w.Event('change', { bubbles: true }));
        await exiting;
      }
      await saveDesk({}, withRecent(k));
      dialog.close();
      switched(k);
      await launchNative(k, true);
    } finally {
      switching = false;
    }
  }
  let nativeGeneration = 0;
  function followNative() {
    stopNativeScript();
    const seq = ++nativeGeneration;
    if (trial) endPreviewUI();
    setTimeout(async () => {
      if (disposed || switching || trial || seq !== nativeGeneration) return;
      await exiting;
      if (!active) {
        switched(nativeKey());
        await restoreNativeScript();
        if (!busy) await guard(() => saveDesk({}, withRecent(nativeKey())));
      }
    }, 60);
  }

  // A copied script owns its local variables. Never mutate a disabled original in Helper.
  function bindLocalVariables(api, th, id, script, a) {
    const key = 'bibliotheque.vars.' + JSON.stringify([libraryId, id]);
    const read = () =>
      JSON.parse(w.localStorage.getItem(key) || 'null') ?? structuredClone(script.data || {});
    const write = (v) => {
      if (a.detached) throw Error('脚本已退出');
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('脚本变量需要对象。');
      w.localStorage.setItem(key, JSON.stringify(v));
      return read();
    };
    const local = (o) => o?.type === 'script' && (!o.script_id || o.script_id === id);
    a.undo.unshift(() => {
      a.detached = true;
    });
    api.getVariables = (o) => (local(o) ? read() : th.getVariables(o));
    api.replaceVariables = (v, o) => {
      if (local(o)) write(v);
      else return th.replaceVariables(v, o);
    };
    api.updateVariablesWith = (fn, o) => {
      if (!local(o)) return th.updateVariablesWith(fn, o);
      const value = fn(read());
      return typeof value?.then === 'function' ? value.then(write) : write(value);
    };
    const merge = (a, b) => w._.mergeWith(a, b, (old, n) => (Array.isArray(n) ? n : undefined));
    api.insertOrAssignVariables = (v, o) =>
      local(o) ? write(merge(read(), v)) : th.insertOrAssignVariables(v, o);
    api.insertVariables = (v, o) =>
      local(o) ? write(merge(merge({}, v), read())) : th.insertVariables(v, o);
    api.deleteVariable = (path, o) => {
      if (!local(o)) return th.deleteVariable(path, o);
      const v = read();
      const delete_occurred = w._.unset(v, path);
      return { variables: write(v), delete_occurred };
    };
  }

  function rememberReading() {
    cancelPosition();
    const chat = d.getElementById('chat');
    if (!chat || !chat.clientHeight) return () => {};
    const atEnd = chat.scrollHeight - chat.clientHeight - chat.scrollTop < 6;
    const top = () => chat.getBoundingClientRect().top,
      ratio = 0.33,
      mark = () => top() + ratio * chat.clientHeight;
    const line = mark(),
      rows = chat.querySelectorAll(':scope>.mes[mesid]');
    let left = 0,
      right = rows.length - 1;
    while (left < right) {
      const mid = (left + right) >> 1;
      if (rows[mid].getBoundingClientRect().bottom <= line) left = mid + 1;
      else right = mid;
    }
    const node = rows[left],
      rect = node?.getBoundingClientRect(),
      part = rect?.height ? (line - rect.top) / rect.height : 0;
    const atStart = chat.scrollTop <= 1 && !atEnd;
    function align() {
      if (!node?.isConnected || node.parentElement !== chat) return;
      if (atEnd || atStart) {
        chat.scrollTop = atEnd ? chat.scrollHeight : 0;
        return;
      }
      const r = node.getBoundingClientRect();
      chat.scrollTop += r.top + r.height * part - mark();
    }
    return () => {
      cancelPosition();
      const bound = active;
      let frame, timer;
      const input = new w.AbortController();
      const cancel = () => {
        input.abort();
        w.cancelAnimationFrame(frame);
        w.clearTimeout(timer);
        cancelPosition = () => {};
      };
      cancelPosition = cancel;
      for (const evt of ['wheel', 'pointerdown', 'touchstart', 'keydown'])
        d.addEventListener(evt, cancel, { signal: input.signal, capture: true, passive: true });
      let n = 0;
      function settle() {
        if (disposed || bound !== active) {
          cancel();
          return;
        }
        align();
        if (++n < 5) frame = w.requestAnimationFrame(settle);
      }
      settle();
      timer = w.setTimeout(() => {
        if (!disposed && bound === active) align();
        cancel();
      }, 155);
    };
  }
  const colors = {
    main_text_color: 'Body',
    italics_text_color: 'Em',
    underline_text_color: 'Underline',
    quote_text_color: 'Quote',
    blur_tint_color: 'BlurTint',
    chat_tint_color: 'ChatTint',
    user_mes_blur_tint_color: 'UserMesBlurTint',
    bot_mes_blur_tint_color: 'BotMesBlurTint',
    shadow_color: 'Shadow',
    border_color: 'Border',
  };
  function overlay(t, undo) {
    const base = d.getElementById('custom-style');
    if (base) {
      const media = base.getAttribute('media');
      base.media = 'not all';
      undo.push(() => {
        if (media === null) base.removeAttribute('media');
        else base.media = media;
      });
    }
    const style = el('style');
    style.id = 'binding-shelf-style';
    style.textContent = t.custom_css;
    d.head.append(style);
    undo.push(() => style.remove());
  }
  function paintTheme(t, undo) {
    function prop(k, v) {
      const css = root.style,
        old = css.getPropertyValue(k),
        p = css.getPropertyPriority(k);
      css.setProperty(k, String(v));
      const set = css.getPropertyValue(k);
      undo.push(() => {
        if (css.getPropertyValue(k) === set) {
          if (old) css.setProperty(k, old, p);
          else css.removeProperty(k);
        }
      });
    }
    for (const [k, s] of Object.entries(colors))
      if (typeof t[k] === 'string' && w.CSS.supports('color', t[k])) prop('--SmartTheme' + s + 'Color', t[k]);
    const rgba = t.main_text_color?.match?.(/^rgba?\(([^)]+)\)$/)?.[1].split(',');
    if (rgba?.length >= 3)
      [...'RGBA'].forEach((c, i) => prop('--SmartThemeCheckboxBgColor' + c, rgba[i]?.trim() || 1));
    for (const [k, v] of Object.entries({
      font_scale: 'fontScale',
      shadow_width: 'shadowWidth',
      blur_strength: 'blurStrength',
      chat_width: 'sheldWidth',
    }))
      if (Number.isFinite(+t[k])) prop('--' + v, k === 'chat_width' ? (+t[k] || 50) + 'vw' : +t[k]);
    function cls(k, b, e = d.body) {
      if (!e) return;
      const old = e.classList.contains(k);
      e.classList.toggle(k, b);
      undo.push(() => {
        if (e.classList.contains(k) === b) e.classList.toggle(k, old);
      });
    }
    for (const [k, s] of Object.entries({
      timer_enabled: '!no-timer',
      timestamps_enabled: '!no-timestamps',
      timestamp_model_icon: '!no-modelIcons',
      message_token_count_enabled: '!no-tokenCount',
      mesIDDisplay_enabled: '!no-mesIDDisplay',
      hideChatAvatars_enabled: 'hideChatAvatars',
      expand_message_actions: 'expandMessageActions',
      fast_ui_mode: 'no-blur',
      noShadows: 'noShadows',
      waifuMode: 'waifuMode',
      hotswap_enabled: '!no-hotswap',
    }))
      if (typeof t[k] === 'boolean') cls(s.replace('!', ''), s.startsWith('!') ? !t[k] : t[k]);
    if (t.avatar_style != null)
      ['big-avatars', 'square-avatars', 'rounded-avatars'].forEach((s, i) =>
        cls(s, +t.avatar_style === i + 1),
      );
    if (t.chat_display != null) {
      cls('bubblechat', +t.chat_display === 1);
      cls('documentstyle', +t.chat_display === 2);
    }
    if (typeof t.compact_input_area === 'boolean')
      cls('compact', t.compact_input_area, d.querySelector('#send_form'));
  }
  async function run(x, onlyCSS, ds = desk(), trusted = state.trusted) {
    const extra = extraScript(x, ds);
    if (extra) {
      onlyCSS = !!extra.muted || !extra.allowed || !extra.script;
      x = { ...x, script: extra.script, scriptOwner: extra.id };
    }
    if (!extra && x?.script && !trusted.includes(x.id)) onlyCSS = true;
    if (x && !onlyCSS && x.script) await checkLaunch(x.script);
    if (reuseProof(x, onlyCSS)) return;
    stop();
    if (!x || disposed) return;
    if (!onlyCSS && isProof(x) && w.__csProofV1)
      err('请先停用独立的「尺素 · 校样」，保留装帧架内的共用脚本。');
    if (w.__astraFolioStudio || w.__ppBook02)
      err('请先在酒馆助手关闭独立的鲜花圣母、白夜装帧脚本，再启用这里的版本。');
    const a = (active = { id: x.id, onlyCSS, undo: [] });
    try {
      setLayer(x, a);
      a.cut = a.undo.length;
      if (!onlyCSS && x.script) {
        await attachScript(a, x);
        if (disposed || active !== a) err('已停止加载');
        const kind = known(x);
        bindMenu(kind, a);
        if (isProof(x) && !node('cs-proof')) err('校样未加载，请检查尺素主题标记。');
        if (
          (kind === 'af' && !d.querySelector('#af-folio')) ||
          (kind === 'pp' && !d.querySelector('#pp-head'))
        )
          err('装帧控件没有出现，请检查主题和脚本是否配套。');
      }
    } catch (e) {
      if (active === a) stop();
      throw e;
    }
  }
  async function commit(next, restart = false) {
    const old = state,
      restore = restart ? rememberReading() : null;
    try {
      if (restart) await run(get(next.selected, next), next.onlyCSS, next.desk || desk(), next.trusted);
      if (disposed) err('已停用');
      restore?.();
      await transact(next);
      state = next;
    } catch (e) {
      if (restart && !disposed)
        try {
          await run(get(old.selected, old), old.onlyCSS);
          restore?.();
        } catch {
          stop();
        }
      if (!old.selected && !disposed) await restoreNativeScript();
      throw e;
    }
  }
  function download(obj, label) {
    const url = w.URL.createObjectURL(
      new w.Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }),
    );
    const a = el('a');
    a.href = url;
    a.download = label.replace(/[\\/:*?"<>|]/g, '-') + '.json';
    d.body.append(a);
    a.click();
    a.remove();
    w.setTimeout(() => w.URL.revokeObjectURL(url), 20000);
  }
  function parse(text) {
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (e) {
      err('JSON 格式有误，' + e.message.slice(0, 100));
    }
  }
  function validate(x) {
    if (x.series) validateSeries(x);
    if (typeof x.name !== 'string' || !x.name.trim() || typeof x.version !== 'string')
      err('请填写美化名称和有效的版本信息。');
    if (typeof x.theme?.custom_css !== 'string' || !x.theme.custom_css.trim())
      err('需要主题 JSON（含 custom_css）或 CSS 文本。');
    if (
      x.script != null &&
      (typeof x.script.content !== 'string' ||
        !x.script.content.trim() ||
        (x.script.type && x.script.type !== 'script'))
    )
      err('脚本需要含 content 的酒馆助手 JSON 或 JS 文本。');
    if (x.script?.content.includes('__bindingShelf01')) err('这里需要装帧脚本，请勿导入管理器自身。');
    if (x.script?.content.match(/^\s*(import\s*['"{*]|export\s+)/m))
      err('该文件含模块导入，请使用离线打包的普通 JS。');
    if (x.script) {
      const k = known(x),
        c = x.script.content;
      if ((k === 'af' && c.includes('__ppBook02')) || (k === 'pp' && c.includes('__astraFolioStudio')))
        err('鲜花圣母和白夜的文件配错了。');
    }
    return x;
  }
  async function unpack(files, multi = false) {
    const parts = [];
    let size = 0;
    for (const f of files) {
      if ((size += f.size) > 60e6) err('一次最多导入 60 MB。');
      if (/\.zip$/i.test(f.name)) {
        if (!window.JSZip) await import(hostUrl('/lib/jszip.min.js'));
        const zip = await window.JSZip.loadAsync(new Uint8Array(await f.arrayBuffer()));
        for (const e of Object.values(zip.files)) {
          if (
            e.dir ||
            /(^|\/)(源码|source)\//i.test(e.name) ||
            !/\.(json|css|js)$/i.test(e.name) ||
            e.name.includes('__MACOSX') ||
            e.name.split('/').pop() === '可选-序曲-追加到user.css'
          )
            continue;
          if ((size += e._data?.uncompressedSize || 0) > 65e6 || parts.length >= 100)
            err('压缩包过大，请单独选择文件。');
          parts.push([e.name, await e.async('string')]);
        }
      } else parts.push([f.name, await f.text()]);
    }
    if (!parts.length) err('未找到可导入的文件。');
    const result = multi ? { themes: [] } : {};
    for (const [file, txt] of parts) {
      const obj = /\.css$/i.test(file)
        ? { name: file, custom_css: txt }
        : /\.js$/i.test(file)
          ? { name: file, type: 'script', content: txt }
          : parse(txt);
      if (obj?.format === 'binding-shelf/3' && Array.isArray(obj.items) && parts.length === 1)
        return { items: obj.items.map((x) => validate(single(x))), collection: obj };
      if (
        ['binding-shelf/1', 'binding-shelf/2'].includes(obj?.format) &&
        Array.isArray(obj.items) &&
        parts.length === 1
      )
        return { items: obj.items.map((x) => validate(single(x))) };
      const k =
        typeof obj?.custom_css === 'string' ? 'theme' : typeof obj?.content === 'string' ? 'script' : null;
      if (!k) err('无法识别 ' + file);
      if (multi && k === 'theme') {
        obj.name = String(obj.name || file.replace(/\.(css|json)$/i, '')).trim();
        if (result.themes.some((t) => t.name === obj.name)) err('选中的文件中有同名主题：' + obj.name);
        result.themes.push(obj);
        continue;
      }
      if (result[k]) err(multi ? '请只选一份共用脚本。' : '多份主题请从「新建系列」批量导入。');
      result[k] = obj;
    }
    return result;
  }
  let dialog,
    main,
    heading,
    dirty = false;
  function message(txt, error = false) {
    notice.className = 'note' + (error ? ' error' : '');
    notice.textContent = txt;
    dialog.scrollTop = 0;
  }
  async function guard(fn) {
    if (busy || disposed) return;
    busy = true;
    try {
      await exiting;
      if (writing) await waiting;
      await fn();
    } catch (e) {
      if (!dialog.open) report(e);
      else message(e.message || String(e), true);
    } finally {
      busy = false;
    }
  }
  function add(parent, tag, cls = '', text = '') {
    const n = el(tag, cls, text);
    parent.append(n);
    return n;
  }
  function btn(parent, label, fn, cls = '') {
    const b = add(parent, 'button', cls, label);
    b.type = 'button';
    b.onclick = () => guard(fn);
    return b;
  }
  function row(p = main) {
    return add(p, 'div', 'row');
  }
  function para(s, p = main) {
    return add(p, 'p', '', s);
  }
  function view(t) {
    dialog.classList.remove('quick', 'catalog', 'fullSet', 'library', 'organize', 'leaf', 'preferences');
    dirty = false;
    heading.textContent = t;
    dialog.scrollTop = 0;
    main.scrollTop = 0;
    main.replaceChildren();
    message('');
  }
  function close() {
    if (!dirty || w.confirm('放弃本次未保存的改动？')) {
      dirty = false;
      dialog.close();
    }
  }
  function pick(cb, multi = false) {
    const f = el('input');
    f.type = 'file';
    f.multiple = true;
    f.accept = '.json,.css,.js,.zip';
    f.hidden = true;
    f.onchange = () => {
      const files = [...f.files];
      f.remove();
      if (files.length) guard(async () => cb(await unpack(files, multi)));
    };
    f.oncancel = () => f.remove();
    main.append(f);
    f.click();
  }
  async function select(x, onlyCSS = !!x?.script && !!state.muted?.includes(x.id)) {
    let reading = x ? withRecent(itemKey(x)) : desk();
    const extra = extraScript(x, reading);
    if (extra?.script && !extra.muted && !extra.allowed && permission(extra.script))
      reading = trustedDesk(itemKey(x), extra, reading);
    if (
      !extra &&
      x?.script &&
      !onlyCSS &&
      !state.trusted.includes(x.id) &&
      !w.confirm('启用「' + title(x) + '」的脚本？它可访问酒馆页面和对话，请确认来源可信。')
    )
      return;
    const trusted = !extra && x?.script && !onlyCSS ? [...new Set([...state.trusted, x.id])] : state.trusted;
    const recent = x
      ? [x.id, ...(state.recent || []).filter((i) => i !== x.id && get(i))]
      : state.recent || [];
    const muted = (state.muted || []).filter((i) => i !== x?.id);
    if (x && onlyCSS) muted.push(x.id);
    const items =
      x?.series && get(x.id) !== x ? state.items.map((y) => (y.id === x.id ? x : y)) : state.items;
    if (items !== state.items) pageTurns.add(items);
    await commit(
      {
        ...state,
        desk: reading,
        items,
        selected: x?.id || null,
        onlyCSS,
        trusted,
        recent,
        muted,
      },
      true,
    );
    if (!switching) switched(currentKey());
    if (!x && !switching) await restoreNativeScript();
    dialog.close();
    return true;
  }
  let fontStyle;
  function bindAssets() {
    applyDecor();
    box.style.setProperty(
      '--grain',
      'url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27160%27 height=%27160%27%3E%3Cfilter id=%27n%27%3E%3CfeTurbulence type=%27fractalNoise%27 baseFrequency=%27.83%27 numOctaves=%273%27 stitchTiles=%27stitch%27/%3E%3CfeColorMatrix type=%27saturate%27 values=%270%27/%3E%3C/filter%3E%3Cpath filter=%27url(%23n)%27 opacity=%27.95%27 d=%27M0 0H160V160H0Z%27/%3E%3C/svg%3E")',
    );
    fontStyle = el('style');
    fontStyle.id = 'binding-shelf-fonts';
    fontStyle.textContent =
      '@font-face{font-family:ShelfSong;src:url(' +
      new URL('./ShelfSong.woff2', import.meta.url).href +
      ');font-weight:200 900;font-display:swap}';
    d.head.append(fontStyle);
  }
  function bindMenu(kind, a) {
    const room = d.querySelector(kind === 'af' ? '#af-room' : '#pp-dialog');
    if (!room || !kind) return;
    const launch = el('button', '', '美化');
    launch.type = 'button';
    launch.dataset.shelfLink = '';
    launch.title = '打开装帧架';
    launch.onclick = (e) => {
      e.stopPropagation();
      if (trial) return;
      room.close();
      quick();
      dialog.showModal();
    };
    if (kind === 'af') {
      const h = room.querySelector('header');
      if (!h) return;
      h.insertBefore(launch, h.lastElementChild);
      h.style.columnGap = 'clamp(11px,4.2vw,21px)';
    } else {
      launch.style.cssText =
        'position:absolute;left:5%;top:16px;width:auto;min-height:39px;padding:0 5px;border:none;color:#813019;font-size:14px;letter-spacing:.14em';
      const attach = () => {
        if (room.classList.contains('pp-bind') && !launch.isConnected) room.append(launch);
      };
      const mo = new w.MutationObserver(attach);
      mo.observe(room, { childList: true, attributes: true, attributeFilter: ['class'] });
      attach();
      a.undo.push(() => mo.disconnect());
    }
    a.undo.push(() => launch.remove());
  }
  function cover(parent, x, index, current = false) {
    if (x.series) return slipcase(parent, x, current);
    const kind = known(x),
      orig = kind === 'af' ? '鲜花圣母' : kind === 'pp' ? '白夜' : '';
    const special = state.art?.fleur && orig && x.name === orig;
    const book = add(parent, 'span', 'volume ' + (special ? kind : 'custom'));
    book.setAttribute('aria-hidden', 'true');
    if (!special) {
      const palette = ['#314339', '#26334a', '#733722', '#643453', '#4d3c2a', '#374e52'];
      const n = Array.from(x.name).reduce((v, k) => (v * 31 + k.codePointAt(0)) >>> 0, 0);
      book.style.setProperty('--cloth', palette[n % palette.length]);
    }
    for (const k of ['engrave', 'art']) add(book, 'span', k);
    const fl = add(book, 'span', 'flourish');
    if (!special)
      fl.innerHTML =
        '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="1.1"><path d="M50 5Q55 33 85 15Q66 43 95 50Q66 57 85 85Q55 67 50 95Q45 67 15 85Q34 57 5 50Q34 43 15 15Q45 33 50 5Z"/><circle cx="50" cy="50" r="27"/><circle cx="50" cy="50" r="30"/><path fill="currentColor" d="M50 26Q53 49 70 50Q53 51 50 74Q47 51 30 50Q47 49 50 26"/></svg>';
    add(book, 'span', 'bookname', x.name);
    add(
      book,
      'span',
      'imprint',
      !special ? 'BIBLIOTHÈQUE' : kind === 'af' ? 'Notre-Dame-des-Fleurs' : 'БЕЛЫЕ НОЧИ',
    );
    add(book, 'span', 'roman', index + 1 <= 30 ? roman(index + 1) : String(index + 1));
    if (current) add(book, 'span', 'mark');
  }
  function roman(n) {
    return (
      'X'.repeat(Math.floor(n / 10)) + ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10]
    );
  }
  // Keys keep native themes, independent works, series, and volumes separate.
  const bookKey = (x) => (x.series ? 's:' : 'b:') + x.id;
  const itemKey = (x) => (x.series ? 'v:' + x.id + ':' + x.theme.name : bookKey(x));
  const settingsDefault = () => ({
    groups: [],
    favorites: [],
    pins: [],
    recent: [],
    hidden: false,
    covers: {},
  });
  const desk = () => state.desk || settingsDefault();
  const withRecent = (k) => ({
    ...desk(),
    recent: [k, ...desk().recent.filter((r) => r !== k)].slice(0, 20),
  });
  async function saveDesk(patch, base = desk()) {
    await commit({ ...state, desk: { ...base, ...patch } });
  }
  const unique = (list) => [...new Set(list)];
  async function pin(keys, yes) {
    await saveDesk({
      pins: yes ? unique([...desk().pins, ...keys]) : desk().pins.filter((k) => !keys.includes(k)),
    });
  }
  function currentKey() {
    const x = get(active?.id);
    return x ? itemKey(x) : nativeKey();
  }
  function indexBooks() {
    const index = new Map();
    const insert = (r) => {
      const alias = cardOf(r.key).alias;
      if (alias && !r.whole && !r.g) {
        r.original = r.name;
        r.name = alias;
      }
      index.set(r.key, r);
    };
    for (const x of state.items) {
      insert({
        key: bookKey(x),
        name: x.name,
        x,
        t: x.theme,
        whole: !!x.series,
        tag: x.series ? x.series.author || '系列' : x.version || '美化',
      });
      if (x.series)
        volumes(x).forEach((t, i) =>
          insert({
            key: 'v:' + x.id + ':' + t.name,
            name: t.name,
            x,
            t,
            i,
            tag: x.name,
            extra: x.series.author,
          }),
        );
    }
    for (const o of nativeOptions())
      insert({ key: 'n:' + o.value, name: o.textContent, native: true, t: { name: o.value }, tag: '酒馆' });
    for (const g of desk().groups) insert({ key: 'g:' + g.id, name: g.name, g, tag: '分组' });
    return index;
  }
  function asWork(r) {
    return r.i == null ? r.x : bindVolumes(r.x, volumes(r.x), r.i, r.x.series.author);
  }
  async function activate(r) {
    if (!r) return;
    if (r.g) return catalogue(r.key);
    if (r.whole) return openSeries(r.x);
    if (r.native) return chooseNative(r.key);
    return select(asWork(r));
  }
  async function previous() {
    const index = indexBooks(),
      r = desk()
        .recent.map((k) => index.get(k))
        .find((r) => r && r.key !== currentKey());
    if (r) await activate(r);
    else if (!dialog.open && !trial) {
      quick();
      dialog.showModal();
    }
  }
  function applyDecor() {
    chisuGroups = new Map(Object.entries(state.categories || {}));
    dialog.classList.toggle('decor', !!state.art?.split);
    for (const [k, src] of Object.entries({
      edge: 'border',
      woman: 'woman',
      split: 'split',
      silver: 'silver',
      fleur: 'fleur',
    })) {
      const val = state.art?.[src];
      if (imageData(val)) box.style.setProperty('--' + k, 'url("' + val + '")');
    }
  }
  function imageData(v) {
    return typeof v === 'string' && /^data:image\/(?:jpeg|webp|png|gif);base64,[a-z0-9+/=]+$/i.test(v);
  }
  function quick() {
    view('装帧架');
    dialog.classList.add('quick');
    const index = indexBooks(),
      cur = get(active?.id),
      pins = desk()
        .pins.map((k) => index.get(k))
        .filter(Boolean);
    const count = [...index.values()].filter((r) => !r.whole && !r.g).length;
    if (!pins.length) {
      const plate = btn(main, '', () => catalogue(), 'plate');
      plate.ariaLabel = '打开全部美化';
      add(plate, 'span', 'plate-top', 'EX   LIBRIS');
      add(plate, 'span', 'rosette', '❦');
      add(plate, 'strong', '', '全 部 美 化');
      add(plate, 'span', 'plate-line', '共 ' + count + ' 款');
      add(main, 'div', 'invitation', '点名称看详情，点「启用」切换美化。');
    } else {
      const list = add(main, 'div', 'books' + (pins.length === 3 ? ' trio' : pins.length > 3 ? ' many' : ''));
      for (const [i, r] of pins.entries()) {
        const here = r.key === currentKey() || !!(cur && cur === r.x && r.whole);
        const collection = !!(r.g || r.whole);
        const slot = add(list, 'div', 'book' + (here ? ' current' : ''));
        const b = btn(
          slot,
          '',
          () => {
            if (collection) return activate(r);
            const top = list.scrollTop;
            leaf(r.key, () => {
              quick();
              const books = main.querySelector('.books');
              if (books) books.scrollTop = top;
            });
          },
          'bookFace',
        );
        b.ariaLabel = collection ? r.name : r.name + ' · 查看详情';
        const entries = r.g?.members.map((k) => index.get(k)?.t).filter(Boolean);
        const x =
          r.g && entries.length
            ? bindVolumes({ name: r.name }, entries, 0, '分组')
            : r.i != null || !r.x
              ? { name: r.name, theme: { custom_css: '' } }
              : r.x;
        cover(b, x, i, here);
        const cloth = desk().covers[r.key];
        if (cloth) {
          const face = b.querySelector('.volume');
          if (imageData(cloth)) face.style.setProperty('--picture', 'url("' + cloth + '")');
          else face.style.setProperty('--cover-color', cloth);
          face.classList.add(imageData(cloth) ? 'picture' : 'dyed');
        }
        const c = add(
          b,
          'span',
          'caption',
          x.series
            ? (r.g ? '分组' : '系列') + ' · ' + (x.series.others.length + 1) + ' 款'
            : r.x && known(x)
              ? x.version
              : r.name,
        );
        if (collection && here) add(c, 'em', '', '在用');
        if (collection) btn(slot, '展开', () => activate(r), 'openSet').ariaLabel = '展开 · ' + r.name;
        else useButton(slot, r.name, here, () => activate(r));
      }
    }
    if (cur?.series) {
      const tr = add(main, 'div', 'turnRow');
      btn(tr, '‹', () => flip(-1));
      btn(tr, cur.theme.name, () => openSeries(cur));
      btn(tr, '›', () => flip(1));
    }
    const a = add(main, 'footer', 'controls');
    btn(a, '全部美化 · ' + count, () => catalogue(), 'primary');
    btn(a, '导入美化', choosePack, 'link');
    const links = add(main, 'div', 'readingNav');
    if (index.has(currentKey())) btn(links, '当前美化', () => leaf(currentKey(), quick));
    btn(links, '使用报告', () => reportPage());
    btn(links, '设置', settings);
    if (cur) {
      const actions = add(main, 'div', 'readingNav currentActions');
      if (cur.script && !extraScript(cur))
        btn(actions, active.onlyCSS ? '启用脚本' : '暂停脚本', () => select(cur, !active.onlyCSS));
      btn(actions, '恢复原外观', () => select(null));
    }
    showButtons(main);
  }
  function settings() {
    view('设置');
    dialog.classList.add('leaf', 'preferences');
    btn(main, '‹ 首页', quick, 'backLeaf');
    leafRow(main, '首页布局与封面', '', shelfEdit);
    leafRow(main, '管理已导入的美化', state.items.length + ' 项', () => home());
    const nativeMenu = leafRow(main, '酒馆原生主题菜单', desk().hidden ? '已隐藏' : '已显示', async () => {
      await saveDesk({ hidden: !desk().hidden });
      syncPicker();
      settings();
    });
    nativeMenu.setAttribute('role', 'switch');
    nativeMenu.setAttribute('aria-checked', String(!desk().hidden));
    nativeMenu.ariaLabel = '显示酒馆原生主题菜单';
    add(main, 'div', 'rubric', '数据与备份');
    leafRow(main, '备份插件数据', '', backupAll);
    leafRow(main, '恢复备份', '', () =>
      pick((data) => {
        if (!data.collection?.desk)
          err('请选择「备份插件数据」或旧版「备份书库」导出的文件。美化包请从首页导入。');
        return packPreview(data);
      }),
    );
    if (
      !listed ||
      libraryId !== defaultLibrary ||
      [...libraries, ...legacyLibraries].some((id) => id !== defaultLibrary)
    )
      leafRow(main, '选择本机数据', '', chooseLibrary);
    if (older.length && !state.migrated) leafRow(main, '迁移旧版数据', '', migrate);
    statusNote();
    para('备份包含已导入的美化、脚本、分组和首页布局。酒馆原生主题和背景图片需另行保存。');
    leafRow(main, '酒馆助手', helper()?.getScriptTrees ? '已连接' : '未连接');
    leafRow(main, '当前版本', '1.0.0-beta.6');
  }

  let hiddenPicker;
  function restorePicker() {
    if (hiddenPicker) {
      hiddenPicker.el.style.display = hiddenPicker.display;
      hiddenPicker = null;
    }
  }
  function syncPicker() {
    restorePicker();
    const el = hostSelect();
    if (bridge?.isConnected && el && desk().hidden) {
      hiddenPicker = { el, display: el.style.display };
      el.style.display = 'none';
    }
  }
  function shelfEdit() {
    view('首页布局与封面');
    btn(main, '‹ 设置', settings);
    para('在这里调整顺序、更换封面。从首页移除不会删除美化。');
    const idx = indexBooks();
    for (const [i, k] of desk().pins.entries()) {
      const r = idx.get(k);
      if (!r) continue;
      const s = add(main, 'section'),
        body = add(s, 'div', 'grow');
      add(body, 'h2', '', r.name);
      const line = row(body);
      const move = async (n) => {
        const pins = desk().pins.slice();
        pins.splice(i, 1);
        pins.splice(n, 0, k);
        await saveDesk({ pins });
        shelfEdit();
      };
      if (i) btn(line, '前移', () => move(i - 1));
      if (i < desk().pins.length - 1) btn(line, '后移', () => move(i + 1));
      const paint = async (val) => {
        const covers = { ...desk().covers };
        if (val) covers[k] = val;
        else delete covers[k];
        await saveDesk({ covers });
        shelfEdit();
      };
      const c = add(line, 'input', 'dye');
      c.type = 'color';
      c.title = '封面颜色';
      c.value = /^#[a-f0-9]{6}$/i.test(desk().covers[k]) ? desk().covers[k] : '#654539';
      c.onchange = () => guard(() => paint(c.value));
      btn(line, '选封面', () => {
        const f = el('input');
        f.type = 'file';
        f.accept = 'image/jpeg,image/webp,image/png';
        f.onchange = () =>
          guard(async () => {
            const file = f.files?.[0];
            if (!file) return;
            if (file.size > 8e6) err('封面原图请小于 8 MB。');
            const pic = await createImageBitmap(file);
            const canvas = el('canvas');
            canvas.width = 520;
            canvas.height = 745;
            const scale = Math.max(520 / pic.width, 745 / pic.height),
              cw = pic.width * scale,
              ch = pic.height * scale;
            canvas.getContext('2d').drawImage(pic, (520 - cw) / 2, (745 - ch) / 2, cw, ch);
            pic.close();
            await paint(canvas.toDataURL('image/jpeg', 0.89));
          });
        f.click();
      });
      if (desk().covers[k]) btn(line, '恢复默认封面', () => paint(null));
      btn(line, '从首页移除', async () => {
        await pin([k], false);
        shelfEdit();
      });
    }
    btn(main, '选择要固定的美化', () => catalogue('all', true), 'primary');
  }
  function backupAll() {
    download(
      {
        ...archive(state.items),
        format: 'binding-shelf/3',
        desk: desk(),
        art: state.art,
        categories: state.categories,
      },
      '装帧架-插件备份',
    );
  }
  function choosePack() {
    pick((data) => {
      if (data.items) return packPreview(data);
      const { themes, script } = data;
      if (!themes.length) err('单独绑定脚本请点美化名称，再选「配套脚本」。');
      if (themes.length === 1) return edit(null, derive({ theme: themes[0], script }), true);
      const draft = { ...derive({ script }), name: themes.every((t) => isChisu(t.custom_css)) ? '尺素' : '' };
      editSeries(null, bindVolumes(draft, themes), true);
    }, true);
  }
  function readDesk(ds) {
    const ids = (a) => unique((a || []).filter((x) => typeof x === 'string'));
    const groups = ds.groups.map((g) => ({
      id: String(g.id),
      name: String(g.name),
      members: ids(g.members),
      bg: safeBG(g.bg) ? g.bg : undefined,
      script: g.script
        ? { ...g.script, name: String(g.script.name), content: String(g.script.content), type: 'script' }
        : null,
      allowed: false,
      muted: !!g.muted,
    }));
    const covers = Object.fromEntries(
      Object.entries(ds.covers || {}).filter(([k, v]) => imageData(v) || /^#[0-9a-f]{6}$/i.test(v)),
    );
    return {
      groups,
      cards: readCards(ds.cards),
      pins: ids(ds.pins),
      favorites: ids(ds.favorites),
      recent: ids(ds.recent),
      hidden: false,
      covers,
    };
  }
  function packPreview(data) {
    const { items, collection: c } = data;
    if (!c) return preview(items);
    view('恢复插件备份');
    const entries = items.map((x) => {
      const found = match(x);
      const line = add(main, 'label', 'checkline'),
        input = add(line, 'input');
      input.type = 'checkbox';
      input.checked = !found;
      add(
        line,
        'span',
        '',
        (found ? '替换　' : '新增　') +
          title(x) +
          (x.series ? ' · ' + volumes(x).length + ' 款' : '') +
          (x.script ? '　含脚本' : ''),
      );
      return { input, x };
    });
    if (items.some(match)) para('勾选要导入的美化。同名美化默认保留，勾选后才会替换。');
    const extra = {};
    if (c.art) extra.art = Object.fromEntries(Object.entries(c.art).filter(([k, v]) => imageData(v)));
    if (c.categories)
      extra.categories = Object.fromEntries(
        Object.entries(c.categories).filter(([k, v]) => typeof v === 'string'),
      );
    let restore;
    if (c.desk) {
      const l = add(main, 'label', 'checkline');
      restore = add(l, 'input');
      restore.type = 'checkbox';
      restore.checked = !state.desk;
      add(l, 'span', '', '用备份中的分组、绑定、收藏和首页布局替换当前设置。脚本需要重新确认。');
    }
    const line = row();
    btn(
      line,
      '确认导入',
      async () => {
        if (restore?.checked) extra.desk = readDesk(c.desk);
        if (
          !(await merge(
            entries.filter((e) => e.input.checked).map((e) => e.x),
            false,
            extra,
          ))
        )
          return;
        syncPicker();
        applyBackground(currentKey(), true);
        if (!active) await restoreNativeScript();
        quick();
      },
      'primary',
    );
    btn(line, '取消', quick);
  }
  async function migrate() {
    const s = restoreIndex(inspect(await readEarlier(legacyPrefix + libraryId, true)));
    if (
      !w.confirm(
        '复制旧版的 ' +
          s.items.length +
          ' 项美化和脚本开关设置？保留当前同名美化，旧版数据不变。脚本需要重新确认。',
      )
    )
      return;
    const items = s.items.filter((x) => !match(x));
    const pins = unique([
      ...desk().pins,
      ...(s.pins || [])
        .map((id) => items.find((x) => x.id === id))
        .filter(Boolean)
        .map(bookKey),
      ...items.map(bookKey),
    ]);
    await merge(items, false, {
      ...legacyDecor(),
      migrated: true,
      desk: { ...desk(), pins },
      muted: unique([
        ...(state.muted || []),
        ...(s.muted || []).filter((k) => items.some((x) => x.id === k)),
      ]),
    });
    older = [];
    quick();
  }

  // Collection suggestions operate on names only. Explicit membership takes priority.
  // Match the wording, not the ornamental border. Keep original titles and group IDs untouched.
  const fold = (s) =>
    s
      .normalize('NFKC')
      .replace(/[\u200b-\u200f\ufe0e\ufe0f\ufeff]/gu, '')
      .trim()
      .toLowerCase();
  const plainText = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, '');
  function titleIncludes(title, keyword) {
    const key = plainText(keyword);
    return fold(title).includes(fold(keyword)) || (key.length >= 2 && plainText(title).includes(key));
  }
  function seriesTerms(name) {
    const title = name
      .normalize('NFKC')
      .replace(/[\u200b-\u200f\ufe0e\ufe0f\ufeff]/gu, '')
      .replace(/(?:v(?:er(?:sion)?)?\s*\d+(?:\.\d+)*|\d+\.\d+(?:\.\d+)*)(?=$|[^\p{L}\p{N}])/giu, ' ')
      .replace(/([a-zA-Z])([\p{Script=Han}])|([\p{Script=Han}])([a-zA-Z])/gu, '$1$3 $2$4');
    const terms = [];
    for (const m of title.matchAll(/(@\s*)?([\p{L}\p{N}]+)/gu)) {
      const word = m[2],
        key = fold(word);
      if (
        key.length < 2 ||
        !/\p{L}/u.test(key) ||
        /^(?:ui|theme[s]?|sillytavern|dark|light|lite|default|css|ver|by|美化|主题|酒馆|酒馆美化|美化主题|默认主题|纯色|毛玻璃|浅色|深色|暗色|亮色|白色|黑色|蓝色|粉色|夜色|粉棕|日间|夜间|日间版|夜间版|浅色版|深色版|透明|渐变|背景|无背景|手机|电脑|手机版|电脑版|通用|自用|新版|旧版|更新|测试版|修改版|作者|系列|合集|版本|第[一二三四五六七八九十\d]+版)$/iu.test(
          key,
        )
      )
        continue;
      terms.push({ name: word, author: !!m[1], first: terms.length === 0 });
    }
    return terms;
  }
  function rankedTerms(rows, groups) {
    const known = new Map();
    for (const group of groups) {
      const k = plainText(group.name);
      if (k.length >= 2) known.set(k, known.has(k) ? null : group.name);
    }
    const candidates = new Map();
    function record(r, name, score, min) {
      const k = fold(name);
      let v = candidates.get(k);
      if (!v) {
        const existing = known.get(k);
        v = { name: existing || name, existing: !!existing, score, min, rows: new Set() };
        candidates.set(k, v);
      }
      v.rows.add(r);
      v.score = Math.max(v.score, score);
      v.min = Math.min(min, v.min);
    }
    for (const r of rows) {
      for (const t of seriesTerms(r.name)) {
        record(r, t.name, t.author ? 12 : t.first ? 27 : 25, 2);
        if (t.author) continue;
        // Attached Chinese names may share a stem without any separators.
        const letters = Array.from(t.name);
        for (let n = 2; n < Math.min(letters.length, 19); n++) {
          for (const stem of [letters.slice(0, n).join(''), letters.slice(-n).join('')]) {
            if (
              !/^\p{Script=Han}+$/u.test(stem) ||
              /^(?:酒馆|美化|默认|浅色|深色|毛玻璃|主题|手机版|电脑版|背景|渐变)/u.test(stem)
            )
              continue;
            if (n === 2 && !known.get(stem) && stem[0] !== stem[1]) continue;
            record(r, stem, 14, 3);
          }
        }
      }
    }
    const rank = (v) =>
      (v.existing ? 60 : 0) + v.score + Math.min(12, plainText(v.name).length) * 2 + Math.min(v.rows.size, 6);
    return [...candidates.values()]
      .filter((v) => v.rows.size >= (v.existing ? 1 : v.min))
      .sort((a, b) => rank(b) - rank(a));
  }
  function suggestions(rows) {
    const assigned = new Set(),
      result = [];
    for (const candidate of rankedTerms(rows, desk().groups)) {
      const members = [...candidate.rows].filter((r) => !assigned.has(r.key));
      if (members.length < (candidate.existing ? 1 : candidate.min)) continue;
      result.push({ name: candidate.name, rows: members });
      for (const r of members) assigned.add(r.key);
    }
    return result;
  }

  // Selecting a range works with a thumb and does not depend on native text selection in a shadow root.
  function titlePicker(body, selected, keyword, input) {
    const names = unique(selected.map((r) => r.name));
    const update = (value) => {
      input.value = value.trim();
      input.setCustomValidity('');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const hints = add(body, 'div', 'nameHints');
    const shared = rankedTerms(selected, [])
      .filter((v) => v.rows.size === selected.length)
      .map((v) => v.name);
    if (keyword && selected.every((r) => titleIncludes(r.name, keyword))) shared.unshift(keyword);
    if (!shared.length && selected.length === 1) shared.push(...seriesTerms(names[0]).map((t) => t.name));
    const words = unique(shared)
      .filter((s) => s.length <= 24)
      .filter(
        (s, i, all) =>
          !all.some((t, j) => i !== j && fold(t).includes(fold(s)) && (t.length > s.length || j < i)),
      )
      .slice(0, 4);
    if (words.length) {
      add(hints, 'span', '', selected.length > 1 ? '共同字样' : '取名');
      for (const word of words) btn(hints, word, () => update(word));
    }
    const source = add(body, 'div', 'nameSource');
    const top = add(source, 'div', 'sourceTop');
    let page = 0,
      anchor = null;
    if (names.length > 1) btn(top, '‹', () => show(-1)).ariaLabel = '上一个名称';
    const tip = add(top, 'span');
    if (names.length > 1) btn(top, '›', () => show(1)).ariaLabel = '下一个名称';
    const strip = add(source, 'div', 'letters');
    const segmenter =
      typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'grapheme' }) : null;
    function show(delta) {
      page = (page + delta + names.length) % names.length;
      const title = names[page];
      anchor = null;
      strip.replaceChildren();
      const chars = segmenter ? Array.from(segmenter.segment(title), (s) => s.segment) : Array.from(title);
      const prompt = () => {
        tip.textContent =
          (names.length > 1 ? page + 1 + ' / ' + names.length + '　' : '') +
          (anchor === null ? '点首尾两字取名' : '再点末字取名');
      };
      prompt();
      chars.forEach((c, i) => {
        const b = btn(strip, c, () => {
          const from = Math.min(anchor ?? i, i),
            to = Math.max(anchor ?? i, i);
          Array.from(strip.children).forEach((el, n) => (el.ariaPressed = String(n >= from && n <= to)));
          update(chars.slice(from, to + 1).join(''));
          anchor = anchor === null ? i : null;
          prompt();
        });
        b.ariaLabel = c.trim() || '空格';
      });
      strip.scrollTop = 0;
    }
    show(0);
  }

  // A temporary background belongs to this tab. Never edit chat metadata or global settings.
  const cardOf = (k, ds = desk()) => ds.cards?.[k] || {};
  const shared = (k, prop, ds = desk()) => ds.groups.find((g) => g[prop] && g.members.includes(k));
  function backgroundFor(k, ds = desk()) {
    const own = cardOf(k, ds).bg;
    if (own !== undefined) return own;
    if (k.startsWith('v:')) {
      const series = cardOf('s:' + k.split(':')[1], ds).bg;
      if (series !== undefined) return series;
    }
    return shared(k, 'bg', ds)?.bg;
  }
  const safeBG = (s) =>
    typeof s === 'string' && !!s && s.length < 512 && !/[\\/\x00-\x1f]/.test(s) && s !== '.' && s !== '..';
  const lockedBG = () => !!ctx().chatMetadata?.custom_background;
  const bgName = (s) => s?.replace(/\.[a-z0-9]+$/i, '') || '';
  const bgUrl = (s) => 'backgrounds/' + encodeURIComponent(s);
  const bgLayer = () => node('bg1')?.style;
  let painted = null,
    bgSeq = 0,
    manualFor = '',
    bgList = null;
  function globalBG() {
    if (lockedBG()) return '';
    const url = bgLayer()?.backgroundImage || '';
    const m = url.match(/backgrounds\/([^"')]+)["']?\)$/);
    try {
      if (m) return decodeURIComponent(m[1]);
    } catch {}
    return d.querySelector('#bg_menu_content .selected-background')?.getAttribute('bgfile') || '';
  }
  function clearPainting() {
    ++bgSeq;
    const style = bgLayer();
    if (painted && style?.backgroundImage === painted.image && !lockedBG())
      style.backgroundImage = painted.old;
    painted = null;
  }
  async function listBackgrounds(refresh = false) {
    if (bgList && !refresh) return bgList;
    const res = await fetch(hostUrl('/api/backgrounds/all'), {
      method: 'POST',
      headers: ctx().getRequestHeaders(),
      body: '{}',
      signal: ctrl.signal,
    });
    if (!res.ok) throw Error('未能读取酒馆背景库。');
    const data = await res.json();
    return (bgList = new Set((data.images || data).map((x) => x.filename || x).filter(safeBG)));
  }
  function applyBackground(k = currentKey(), force = false) {
    const name = backgroundFor(k);
    if (force || manualFor !== k) manualFor = '';
    const style = bgLayer(),
      seq = ++bgSeq;
    if (!style || disposed) return;
    if (lockedBG()) {
      painted = null;
      return;
    }
    if (painted && painted.image !== style.backgroundImage) {
      if (painted.k === k && !force) manualFor = k;
      painted = null;
    }
    if (!safeBG(name) || manualFor === k) {
      if (painted) clearPainting();
      return;
    }
    if (painted?.name === name) {
      painted.k = k;
      return;
    }
    const previous = style.backgroundImage;
    // The gallery can show just one folder. Verify unseen filenames against the full list.
    const paint = () => {
      if (disposed || seq !== bgSeq || lockedBG() || currentKey() !== k || style.backgroundImage !== previous)
        return;
      const old = painted?.old ?? previous;
      style.backgroundImage = 'url("' + bgUrl(name) + '")';
      painted = { old, k, name, image: style.backgroundImage };
    };
    if (
      bgList?.has(name) ||
      Array.from(d.querySelectorAll('#bg_menu_content .bg_example')).some(
        (e) => e.getAttribute('bgfile') === name,
      )
    )
      paint();
    else
      listBackgrounds(true)
        .then((list) => {
          if (seq !== bgSeq || disposed) return;
          if (list.has(name)) paint();
          else {
            clearPainting();
            w.toastr?.warning('酒馆背景库里找不到「' + name + '」，已保留原背景。', '装帧架');
          }
        })
        .catch(() => {
          if (!disposed && seq === bgSeq) clearPainting();
        });
  }
  function watchBackground() {
    const { eventSource, eventTypes } = ctx();
    const change = () => {
      if (!disposed) applyBackground();
    };
    const reset = () => {
      if (painted && bgLayer()?.backgroundImage !== painted.image) painted = null;
      change();
    };
    const chat = () => {
      if (disposed) return;
      if (lockedBG() || painted?.image !== bgLayer()?.backgroundImage) painted = null;
      applyBackground();
    };
    if (eventTypes?.CHAT_CHANGED && eventSource) {
      eventSource.on(eventTypes.CHAT_CHANGED, chat);
      ctrl.signal.addEventListener('abort', () => eventSource.removeListener(eventTypes.CHAT_CHANGED, chat));
    }
    on(d, 'click', (e) => {
      const item = e.target.closest?.('.bg_example');
      if (!item) return;
      if (e.target.closest('[data-action="unlock"],.bg_button_unlock')) {
        setTimeout(reset, 0);
        return;
      }
      if (
        !item.closest('#bg_menu_content') ||
        e.target.closest('[data-action],button,.mobile-only-menu-toggle,.bg_button') ||
        lockedBG()
      )
        return;
      if (
        painted &&
        bgLayer()?.backgroundImage === painted.image &&
        item.getAttribute('bgfile') !== painted.name
      )
        return;
      if (painted || backgroundFor(currentKey())) {
        ++bgSeq;
        painted = null;
        manualFor = currentKey();
      }
    });
    change();
  }
  function bgGrid(parent, choose) {
    const input = add(parent, 'input');
    input.type = 'search';
    input.placeholder = '搜索酒馆背景';
    const grid = add(parent, 'div', 'bgGrid');
    para('正在用取背景库…', grid);
    listBackgrounds(true)
      .then((files) => {
        if (!grid.isConnected) return;
        function draw() {
          grid.replaceChildren();
          const q = input.value.toLowerCase().trim();
          for (const file of files) {
            if (!file.toLowerCase().includes(q)) continue;
            const b = btn(grid, '', () => choose(file));
            b.title = file;
            const img = add(b, 'img');
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.src = ctx().getThumbnailUrl('bg', file);
            add(b, 'span', '', bgName(file));
          }
          if (!grid.childElementCount) para('没有找到背景。', grid);
        }
        input.oninput = draw;
        draw();
      })
      .catch((e) => {
        grid.textContent = e.message;
      });
  }
  function bgChoices(parent, value, choose, inherited) {
    if (lockedBG()) para('当前聊天已锁定背景。关联仅在未锁定时显示。', parent);
    const tools = row(parent);
    const now = globalBG();
    const bind = btn(tools, '绑定当前背景', () => choose(now), 'primary');
    bind.disabled = !safeBG(now);
    if (value !== undefined) btn(tools, inherited ? '恢复共用背景' : '解除绑定', () => choose(undefined));
    if (inherited && value !== null) btn(tools, '仅用酒馆背景', () => choose(null));
    bgGrid(parent, choose);
  }
  function removeCards(x) {
    const cards = { ...desk().cards };
    delete cards[bookKey(x)];
    if (x.series) for (const k of Object.keys(cards)) if (k.startsWith('v:' + x.id + ':')) delete cards[k];
    return { ...desk(), cards };
  }
  function readCards(data) {
    const cards = {};
    for (const [key, value] of Object.entries(data || {})) {
      if (!/^[nbsv]:.+/.test(key) || !value) continue;
      const card = (cards[key] = {});
      if (typeof value.alias === 'string') card.alias = value.alias.trim().slice(0, 90);
      if (safeBG(value.bg) || value.bg === null) card.bg = value.bg;
      if (value.script?.content && typeof value.script.content === 'string' && /^[nv]:/.test(key)) {
        card.script = { ...value.script, name: String(value.script.name || '独立脚本'), type: 'script' };
        card.id = uid();
      }
      if (value.muted) card.muted = true;
    }
    return cards;
  }
  async function patchCard(k, patch) {
    const cards = { ...desk().cards, [k]: { ...cardOf(k), ...patch } };
    await saveDesk({ cards });
    if ('bg' in patch) applyBackground(currentKey(), currentKey() === k || k === 's:' + active?.id);
  }
  function editBackground(r, back) {
    const k = r.key,
      own = cardOf(k).bg,
      from = shared(k, 'bg')?.name || (r.x?.series && r.i != null && cardOf(bookKey(r.x)).bg ? r.x.name : '');
    view('专属背景');
    btn(main, '‹ ' + r.name, back, 'backLeaf');
    para(
      '当前设置　' +
        (own === null ? '仅用酒馆背景' : bgName(backgroundFor(k)) || '未绑定') +
        (from && own === undefined ? ' · 跟随' + from : ''),
    );
    bgChoices(
      main,
      own,
      async (bg) => {
        await patchCard(k, { bg });
        back();
      },
      from,
    );
  }

  // Separate from the library revision. A failed statistics write cannot block switching.
  const dateKey = (date = new Date()) =>
    [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-');
  const journalKey = () => 'bibliotheque.reads.' + encodeURIComponent(libraryId) + ':';
  let lastRead = '',
    statError = false;
  function switched(k) {
    if (!k || k === 'n:' || k === lastRead || trial || disposed) return;
    lastRead = k;
    applyBackground(k, true);
    try {
      const date = dateKey(),
        id = journalKey() + date.slice(0, 7);
      const days = JSON.parse(w.localStorage.getItem(id) || '{}');
      const day = (days[date] ??= { counts: {}, pairs: {} });
      day.counts[k] = (day.counts[k] || 0) + 1;
      const bg = !lockedBG() && backgroundFor(k) && painted?.k !== k ? '' : globalBG();
      if (safeBG(bg) && !/^__(transparent)\./.test(bg)) {
        const pair = JSON.stringify([k, bg]);
        day.pairs[pair] = (day.pairs[pair] || 0) + 1;
      }

      w.localStorage.setItem(id, JSON.stringify(days));
    } catch {
      statError = true;
    }
  }
  function records(prefix = '') {
    const data = [];
    try {
      const base = journalKey();
      for (let i = 0; i < w.localStorage.length; i++) {
        const k = w.localStorage.key(i);
        if (!k?.startsWith(base + prefix) || !/^\d{4}-\d{2}$/.test(k.slice(base.length))) continue;
        const days = JSON.parse(w.localStorage.getItem(k));
        for (const [date, day] of Object.entries(days || {})) data.push({ date, ...day });
      }
    } catch {
      statError = true;
    }
    return data.sort((a, b) => a.date.localeCompare(b.date));
  }
  function bookTotal(key) {
    const reads = records().filter((day) => day.counts[key]);
    const total = reads.reduce((n, d) => n + d.counts[key], 0);
    return total
      ? '启用 ' + total + ' 次　·　最近 ' + reads.at(-1).date.replaceAll('-', '.')
      : '还没有切换记录';
  }
  function figures(days) {
    const totals = new Map(),
      pairs = new Map(),
      streaks = new Map();
    let count = 0,
      peak = 0,
      peakDate = '',
      streak = 0,
      longest = '';
    for (const day of days) {
      let sum = 0;
      for (const [k, n] of Object.entries(day.counts)) {
        sum += n;
        totals.set(k, (totals.get(k) || 0) + n);
        const before = streaks.get(k),
          date = Date.parse(day.date);
        const length = before && date - before.date === 86400000 ? before.length + 1 : 1;
        streaks.set(k, { date, length });
        if (length > streak) {
          streak = length;
          longest = k;
        }
      }
      count += sum;
      if (sum > peak) {
        peak = sum;
        peakDate = day.date;
      }
      for (const [k, n] of Object.entries(day.pairs)) pairs.set(k, (pairs.get(k) || 0) + n);
    }
    const rank = (map) => [...map].sort((a, b) => b[1] - a[1]);
    return { count, peak, peakDate, streak, longest, top: rank(totals), pair: rank(pairs)[0] };
  }
  function reportPage(period = dateKey().slice(0, 7)) {
    view('使用报告');
    dialog.classList.add('leaf');
    const monthly = period.length === 7,
      now = dateKey(),
      year = period.slice(0, 4);
    const idx = indexBooks(),
      titleOf = (k) => idx.get(k)?.name || (k.startsWith('n:') ? k.slice(2) : '已移除的美化');
    const bar = add(main, 'div', 'leafNav');
    btn(bar, '‹ 首页', quick);
    for (const [label, value] of [
      ['月度', monthly ? period : year + '-' + (year === now.slice(0, 4) ? now.slice(5, 7) : '12')],
      ['年度', year],
    ])
      btn(bar, label, () => reportPage(value), value === period ? 'primary' : '');
    const line = add(main, 'div', 'dates');
    const move = (by) => {
      const t = new Date(+year, monthly ? Number(period.slice(5)) - 1 : 0, 1);
      t.setMonth(t.getMonth() + by * (monthly ? 1 : 12));
      return reportPage(dateKey(t).slice(0, period.length));
    };
    btn(line, '‹', () => move(-1)).ariaLabel = '上一期';
    const label = year + ' 年' + (monthly ? ' ' + Number(period.slice(5)) + ' 月' : '');
    add(line, 'span', '', label);
    const next = btn(line, '›', () => move(1));
    next.ariaLabel = '下一期';
    next.disabled = period >= now.slice(0, period.length);
    const days = records(period);
    if (statError) para('浏览器存储不可用，部分记录可能缺失。');
    if (!days.length) {
      para('这一期还没有记录。每次换到另一款美化，都会在这里记一笔。预览和刷新不计入。');
      return;
    }
    const { count, top, peak, peakDate, pair, streak, longest } = figures(days);
    const hero = add(main, 'div', 'front');
    add(hero, 'small', '', 'EX LIBRIS   ·   ' + (monthly ? 'MENSIS' : 'ANNUS'));
    add(hero, 'h2', '', titleOf(top[0][0]));
    add(hero, 'span', '', '最常使用　·　' + top[0][1] + ' 次');
    const metrics = add(main, 'div', 'measures');
    for (const [n, text] of [
      [top.length, '款美化'],
      [count, '次切换'],
      [days.length, '天有记录'],
    ]) {
      const span = add(metrics, 'span');
      add(span, 'strong', '', n);
      add(span, 'small', '', text);
    }
    const facts = [['切换最多', peakDate.slice(5).replace('-', ' 月 ') + ' 日　' + peak + ' 次']];
    if (streak > 1) facts.push(['连续启用', titleOf(longest) + ' · ' + streak + ' 天']);
    if (pair) {
      const [k, bg] = JSON.parse(pair[0]);
      facts.push(['常用搭配', titleOf(k) + ' × ' + bgName(bg) + ' · ' + pair[1] + ' 次']);
    }
    for (const [name, val] of facts) leafRow(main, name, val);
    if (top.length > 1) {
      add(main, 'div', 'rubric', '常用美化');
      for (const [k, n] of top.slice(0, 5)) {
        const r = leafRow(main, titleOf(k), n + ' 次');
        r.classList.add('meter');
        r.style.setProperty('--amount', (100 * n) / top[0][1] + '%');
      }
    }
    const foot = add(main, 'footer', 'leafNav');
    btn(
      foot,
      '保存报告图片',
      () => saveTicket(label, titleOf(top[0][0]), top[0][1], count, top.length, days.length),
      'primary',
    );
    btn(foot, '清空记录', () => {
      if (!w.confirm('清空这份数据的所有月份和年度记录？无法撤销。美化与绑定不受影响。')) return;
      for (let i = w.localStorage.length - 1; i >= 0; i--) {
        const k = w.localStorage.key(i);
        if (k?.startsWith(journalKey())) w.localStorage.removeItem(k);
      }
      reportPage(period);
    });
    para('仅记录本机正式切换。图片只展示本期最常用的美化名和统计数字。');
  }
  function saveTicket(label, title, n, count, size, days) {
    const canvas = el('canvas');
    canvas.width = 1024;
    canvas.height = 1360;
    const c = canvas.getContext('2d');
    c.fillStyle = '#f5eddb';
    c.fillRect(0, 0, 1024, 1360);
    c.strokeStyle = '#a38160';
    c.lineWidth = 2;
    for (const m of [43, 53]) c.strokeRect(m, m, 1024 - 2 * m, 1360 - 2 * m);
    function print(text, y, px, red = false) {
      c.fillStyle = red ? '#842d2c' : '#473529';
      c.textAlign = 'center';
      c.font = px + 'px Georgia, ShelfSong, SimSun, serif';
      c.fillText(text, 512, y, 835);
    }
    print('E X    L I B R I S', 175, 34, true);
    print('❦', 285, 72, true);
    print(label + '   ·   借 阅 报 告', 375, 37);
    print('最 常 翻 阅', 528, 32, true);
    print(title, 650, 75);
    print('启用 ' + n + ' 次', 748, 36);
    print('·    ─────    ❦    ─────    ·', 868, 26, true);
    print(size + ' 款美化     ' + count + ' 次切换     ' + days + ' 天有记录', 999, 39);
    print('装 帧 架   ·   Bibliothèque', 1215, 36, true);
    const a = el('a');
    a.download = '装帧架-' + label + '.png';
    a.href = canvas.toDataURL();
    a.click();
  }

  function leafRow(parent, label, value, fn) {
    const line = fn ? btn(parent, '', fn, 'ledger action') : add(parent, 'div', 'ledger');
    add(line, 'span', '', label);
    add(line, 'span', '', value);
    return line;
  }
  function useButton(parent, name, current, use) {
    if (current) return add(parent, 'span', 'usingNow', '在用');
    let press;
    const button = btn(parent, '启用', use, 'useTheme');
    button.ariaLabel = '启用 · ' + name;
    // Ignore clicks produced at the end of a long press or drag. Keyboard activation has detail 0.
    button.onpointerdown = (e) => {
      press = { x: e.clientX, y: e.clientY, start: e.timeStamp };
    };
    button.onpointermove = (e) => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) press.dragged = true;
    };
    button.onpointercancel = () => {
      press = null;
    };
    button.addEventListener(
      'click',
      (e) => {
        if (e.detail && press && (press.dragged || e.timeStamp - press.start >= 480))
          e.stopImmediatePropagation();
        press = null;
      },
      true,
    );
    return button;
  }
  function leaf(k, back) {
    const r = indexBooks().get(k);
    if (!r) return back();
    const redraw = () => leaf(k, back);
    view('美化详情');
    dialog.classList.add('leaf');
    const nav = add(main, 'div', 'leafNav');
    btn(nav, '‹ 返回', back);
    const fav = desk().favorites.includes(k);
    btn(
      nav,
      fav ? '已收藏' : '收藏',
      async () => {
        await saveDesk({
          favorites: fav ? desk().favorites.filter((i) => i !== k) : [...desk().favorites, k],
        });
        redraw();
      },
      fav ? 'primary' : '',
    );
    const front = add(main, 'div', 'front');
    const groups = desk().groups.filter((g) => g.members.includes(k));
    add(front, 'small', '', 'EX     LIBRIS');
    const name = add(front, 'h2');
    const rename = btn(
      name,
      r.name,
      () => {
        const input = add(front, 'input');
        input.placeholder = '留空恢复原名';
        input.maxLength = 90;
        input.value = r.name;
        name.hidden = true;
        const tools = row(front);
        btn(tools, '取消', redraw);
        btn(
          tools,
          '保存显示名',
          async () => {
            const label = input.value.trim();
            await patchCard(k, { alias: label === (r.original || r.name) ? undefined : label || undefined });
            redraw();
          },
          'primary',
        );
        input.select();
      },
      'bookName',
    );
    rename.title = '更改显示名，不改原文件';
    if (r.original) add(front, 'span', '', r.original);
    const meta = [r.i != null ? r.x.name : '', ...groups.map((g) => g.name)].filter(Boolean);
    if (meta.length) add(front, 'span', '', meta.join('　·　'));
    const book = r.x;
    leafRow(
      main,
      '美化文件',
      r.native ? '酒馆原生' : r.i != null ? '系列美化' : book?.version || '本地美化',
      book ? () => (book.series ? editSeries(book) : edit(book)) : null,
    );
    const info = scriptInfo(r);
    const script = info.script;
    leafRow(
      main,
      '配套脚本',
      script
        ? (info.muted ? '已暂停 · ' : info.source ? info.source + ' · ' : '') + (script.name || '独立脚本')
        : info.muted
          ? '不启用脚本'
          : '＋ 添加',
      () => scriptPage(k, redraw),
    );
    if (r.native && script && !info.muted && !info.allowed) para('下次从装帧架启用时确认脚本。');
    const bg = backgroundFor(k);
    leafRow(
      main,
      '专属背景',
      bg
        ? (cardOf(k).bg === undefined ? '共用 · ' : '') + bgName(bg)
        : bg === null
          ? '仅用酒馆背景'
          : '＋ 绑定',
      () => editBackground(r, redraw),
    );
    if (lockedBG() && bg) para('此聊天已锁定背景，离开后再显示绑定图。');
    btn(main, bookTotal(k) + '　›', () => reportPage(), 'counts');
    const foot = add(main, 'footer', 'leafNav'),
      pinned = desk().pins.includes(k);
    btn(foot, '预览', () => beginTrial([r]));
    btn(foot, pinned ? '从首页移除' : '固定到首页', async () => {
      await pin([k], !pinned);
      redraw();
    });
    btn(foot, '启用美化', () => activate(r), 'primary');
  }
  function scriptInfo(r) {
    const c = cardOf(r.key);
    if (c.script || c.muted) return c;
    if (r.x?.script)
      return { script: r.x.script, muted: state.muted?.includes(r.x.id), source: r.x.series ? '系列' : '' };
    const g = shared(r.key, 'script');
    return g ? { ...g, source: g.name } : {};
  }
  function scriptPage(k, back) {
    const r = indexBooks().get(k),
      card = cardOf(k),
      s = scriptInfo(r),
      book = r.x,
      standalone = !!book && !book.series;
    const inherited = book?.script && !standalone ? book.name : shared(k, 'script')?.name;
    view('配套脚本');
    btn(main, '‹ ' + r.name, back, 'backLeaf');
    const own = card.script || (standalone && book.script);
    leafRow(
      main,
      own ? '独立脚本' : s.source ? '跟随' + s.source : '当前设置',
      s.script?.name || '不启用脚本',
    );
    if (s.muted) para('这款美化的脚本已暂停。');
    const update = async (patch) => {
      const oldCards = desk().cards;
      await patchCard(k, patch);
      try {
        if (currentKey() === k) {
          if (r.native) await launchNative(k, true);
          else if (!(await select(asWork(r)))) {
            await saveDesk({ cards: oldCards });
            return;
          }
        }
      } catch (e) {
        await saveDesk({ cards: oldCards });
        if (r.native) await restoreNativeScript();
        else if (currentKey() === k) await run(get(active.id), state.onlyCSS);
        throw e;
      }
      if (dialog.open) back();
    };
    const accept = async (script) => {
      if (!script?.content?.trim() || legacy(script) || script.content.includes('__bindingShelf01'))
        err('请选一份配套脚本。');
      if (/^\s*(import\s*['"{*]|export\s+)/m.test(script.content)) err('请使用无需模块导入的独立脚本。');
      if (standalone) {
        if (
          await merge([{ ...book, script }], false, {
            muted: (state.muted || []).filter((x) => x !== book.id),
            desk: { ...desk(), cards: { ...desk().cards, [k]: { ...card, muted: false } } },
          })
        )
          back();
      } else await update({ id: card.id || uid(), script, muted: false, allowed: false });
    };
    const tools = row();
    btn(tools, own ? '替换脚本' : '导入脚本', () => pick((data) => accept(data.script)), 'primary');
    helperButton(tools, accept);
    const more = row();
    if (own && standalone) {
      const muted = state.muted?.includes(book.id);
      btn(more, muted ? '启用脚本' : '暂停脚本', async () => {
        if (currentKey() === k) return select(book, !muted);
        await commit({
          ...state,
          muted: muted ? state.muted.filter((i) => i !== book.id) : [...(state.muted || []), book.id],
        });
        back();
      });
      btn(more, '解除关联', async () => {
        if (!w.confirm('解除这款美化的脚本绑定？助手原件不受影响。')) return;
        if (
          await merge([{ ...book, script: null }], false, {
            muted: (state.muted || []).filter((i) => i !== book.id),
          })
        )
          back();
      });
    } else {
      if (own || inherited || card.muted)
        btn(more, card.muted ? (own ? '启用脚本' : '恢复共用脚本') : own ? '暂停脚本' : '不启用脚本', () =>
          update({ muted: !card.muted }),
        );
      if (own)
        btn(more, inherited ? '恢复共用脚本' : '解除关联', async () => {
          if (
            !w.confirm(
              '移除独立脚本' + (inherited ? '，恢复跟随「' + inherited + '」' : '') + '？助手原件不受影响。',
            )
          )
            return;
          await update({ script: null, allowed: false, muted: false });
        });
    }
    para('可导入助手脚本 JSON 或独立 JS。从酒馆助手选择时，先停用全局库里的原件。装帧架只保存一份副本。');
    if (inherited && !standalone) para('单独设置不会影响「' + inherited + '」的其他成员。');
  }
  // Imported works retain their original script and trust. Overrides have separate identities.
  function extraScript(x, ds = desk()) {
    if (!x || x.previewNative) return;
    const k = itemKey(x),
      card = cardOf(k, ds);
    return card.script || card.muted ? card : !x.script ? shared(k, 'script', ds) : undefined;
  }
  function trustedDesk(k, link, ds = desk()) {
    return cardOf(k, ds) === link
      ? { ...ds, cards: { ...ds.cards, [k]: { ...link, allowed: true } } }
      : { ...ds, groups: ds.groups.map((g) => (g === link ? { ...g, allowed: true } : g)) };
  }
  function permission(script) {
    return w.confirm('启用「' + script.name + '」？脚本能访问酒馆页面和对话。仅同意可信代码。');
  }

  function groupForm(g, done) {
    view(g ? '管理分组' : '新建分组');
    const input = add(main, 'input');
    input.placeholder = '分组名称';
    input.value = g?.name || '';
    const base = g || { id: uid(), members: [] };
    let bg = base.bg;
    let script = base.script,
      muted = !!base.muted;
    const label = para('');
    const actions = row();
    const show = () => {
      label.textContent = script ? '关联脚本 · ' + script.name + '（首次切换时确认）' : '未绑定共用脚本';
    };
    show();
    const accept = (s) => {
      if (typeof s?.content !== 'string' || !s.content.trim() || legacy(s)) err('请选一份配套脚本。');
      script = s;
      show();
    };
    btn(actions, '导入共用脚本', () => pick((data) => accept(data.script)));
    helperButton(actions, accept);
    btn(actions, '解除关联', () => {
      script = null;
      show();
    });
    const l = add(main, 'label', 'checkline'),
      check = add(l, 'input');
    check.type = 'checkbox';
    check.checked = muted;
    add(l, 'span', '', '暂停共用脚本');
    const bgBox = add(main, 'details', 'groupBG'),
      summary = add(bgBox, 'summary'),
      inside = add(bgBox, 'div');
    const labelBg = () => {
      summary.textContent = '共用背景　' + (bgName(bg) || '＋ 绑定');
    };
    labelBg();
    bgBox.ontoggle = () => {
      inside.replaceChildren();
      if (bgBox.open)
        bgChoices(
          inside,
          bg,
          (v) => {
            bg = v;
            labelBg();
            bgBox.open = false;
          },
          false,
        );
    };
    para('单独设置的脚本和背景优先。更改后点「保存分组」。');
    const line = row();
    btn(
      line,
      '保存分组',
      async () => {
        const name = input.value.trim();
        if (!name || desk().groups.some((h) => h.name === name && h.id !== base.id))
          err('请填写分组名称，并避开已有的名称。');
        const group = {
          ...base,
          name,
          script,
          bg,
          muted: check.checked,
          allowed: script === base.script && !!base.allowed,
        };
        const groups = g ? desk().groups.map((x) => (x.id === g.id ? group : x)) : [...desk().groups, group];
        await updateGroups(groups);
        done('g:' + group.id);
      },
      'primary',
    );
    btn(line, '取消', () => done());
    if (g)
      btn(
        line,
        '解散分组',
        async () => {
          if (!w.confirm('解散「' + g.name + '」并移除这份脚本关联？主题和其他分组不受影响。')) return;
          await updateGroups(
            desk().groups.filter((x) => x.id !== g.id),
            { pins: desk().pins.filter((k) => k !== 'g:' + g.id) },
          );
          done('all');
        },
        'danger',
      );
  }
  async function updateGroups(groups, extra = {}) {
    for (const prop of ['script', 'bg']) {
      const seen = new Set();
      for (const g of groups)
        if (g[prop])
          for (const k of g.members) {
            if (seen.has(k))
              err(
                '「' +
                  (indexBooks().get(k)?.name || k.slice(2)) +
                  '」已有另一份共用' +
                  (prop === 'script' ? '脚本' : '背景') +
                  '。请先解除旧关联。',
              );
            seen.add(k);
          }
    }
    const k = currentKey(),
      prev = binding(k),
      before = backgroundFor(k);
    const next = { ...desk(), groups, ...extra };
    const after = binding(k, next);
    const changed = prev?.script !== after?.script || prev?.muted !== after?.muted || prev?.id !== after?.id;
    if (active && changed && !get(active.id)?.script) await commit({ ...state, desk: next }, true);
    else await saveDesk({}, next);
    if (!active && changed) await restoreNativeScript();
    if (before !== backgroundFor(k)) applyBackground(k, true);
  }
  function propose(list, back) {
    view('智能分组');
    para('按名称和作者匹配未分组的美化。展开检查，确认后才会分组。');
    const decisions = [];
    for (const s of list) {
      const details = add(main, 'details', 'suggest'),
        summary = add(details, 'summary');
      const all = add(summary, 'input');
      all.type = 'checkbox';
      all.checked = true;
      add(summary, 'span', 'grow', s.name + '　·　' + s.rows.length + ' 款');
      const checks = s.rows.map((r) => {
        const l = add(details, 'label', 'checkline'),
          c = add(l, 'input');
        c.type = 'checkbox';
        c.checked = true;
        c.onchange = () => {
          all.checked = checks.every((x) => x.c.checked);
          all.indeterminate = !all.checked && checks.some((x) => x.c.checked);
        };
        add(l, 'span', '', r.name);
        return { c, r };
      });
      all.onchange = () => checks.forEach((x) => (x.c.checked = all.checked));
      decisions.push({ name: s.name, checks });
    }
    const line = add(main, 'footer');
    btn(
      line,
      '确认分组',
      async () => {
        const groups = desk().groups.slice();
        for (const { name, checks } of decisions) {
          const keys = checks.filter((x) => x.c.checked).map((x) => x.r.key);
          if (!keys.length) continue;
          const i = groups.findIndex((g) => g.name === name);
          if (i < 0) groups.push({ name, id: uid(), members: keys });
          else {
            if (
              groups[i].script &&
              !w.confirm('分组「' + name + '」有关联脚本，仍要加入这 ' + keys.length + ' 款吗？')
            )
              continue;
            groups[i] = { ...groups[i], members: unique([...groups[i].members, ...keys]) };
          }
        }
        await updateGroups(groups);
        back();
      },
      'primary',
    );
    btn(line, '返回', back);
  }
  function catalogue(scope = 'all', editing = false, target = null, resume = null) {
    const ds = desk(),
      index = indexBooks(),
      all = [...index.values()].filter((r) => !r.g && !r.whole);
    const group = index.get(scope)?.g;
    const used = new Set(ds.groups.flatMap((g) => g.members));
    const loose = all.filter((r) => r.i == null && !used.has(r.key));
    const proposals = suggestions(loose);
    const getRows = (keys) => keys.map((k) => index.get(k)).filter(Boolean);
    const chosen = new Set();
    let rows = [];
    view(target ? '添加美化' : group?.name || '全部美化');
    dialog.classList.add('library');
    const top = add(main, 'div', 'row tools');
    btn(top, target ? '‹ 返回分组' : group ? '‹ 全部美化' : '‹ 首页', () =>
      target ? catalogue('g:' + target.id) : group ? catalogue() : quick(),
    );
    const count = add(top, 'span', 'folioCount');
    const toggle = btn(top, '多选', () => {
      if (target) return catalogue('g:' + target.id);
      if (!editing && scope === 'all' && !search.value.trim()) scope = 'loose';
      editing = !editing;
      chosen.clear();
      render();
    });
    const search = add(main, 'input', 'lookup');
    search.type = 'search';
    search.placeholder = group ? '搜索组内美化' : '搜索美化、分组或作者…';
    search.autocomplete = 'off';
    const tabs = add(main, 'div', 'tabs');
    if (!group) {
      for (const [k, v] of [
        ['all', '全部'],
        ['recent', '最近'],
        ['favorites', '收藏'],
        ['loose', '未分组'],
      ]) {
        const b = btn(tabs, v, () => {
          scope = k;
          render(true);
        });
        b.dataset.scope = k;
      }
    } else {
      btn(tabs, '管理分组', () => groupForm(group, (s) => catalogue(s || scope)));
      const pinned = ds.pins.includes(scope);
      btn(tabs, pinned ? '从首页移除' : '整组固定到首页', async () => {
        await pin([scope], !pinned);
        catalogue(scope);
      });
      btn(tabs, '添加美化', () => catalogue('loose', true, group));
    }
    const bar = add(main, 'div', 'arrange');
    const list = add(main, 'div', 'sheets');
    const foot = add(main, 'footer', 'shelfActions');
    function redraw(k) {
      catalogue(k || scope);
    }
    function addTo(keys = [...chosen]) {
      if (!keys.length) err('请先选择美化。');
      const sheet = add(dialog.parentNode, 'dialog', 'choose naming');
      sheet.onkeydown = (e) => e.stopPropagation();
      sheet.onclose = () => sheet.remove();
      const head = add(sheet, 'header');
      add(head, 'h1', '', '加入分组');
      btn(head, '', () => sheet.close(), 'close').ariaLabel = '关闭';
      const body = add(sheet, 'main');
      const info = para('已选 ' + keys.length + ' 款，原有分组保留。', body);
      info.tabIndex = -1;
      info.autofocus = true;
      const selected = getRows(keys);
      const query = search.value.trim();
      const line = row(body),
        input = add(line, 'input', 'grow');
      input.placeholder = '新分组名称';
      input.autocomplete = 'off';
      input.ariaLabel = '新分组名称';
      if (query && selected.every((r) => titleIncludes(r.name, query))) input.value = query;
      titlePicker(body, selected, query, input);
      const go = async (g) => {
        const name = input.value.trim();
        if (!g && (!name || ds.groups.some((h) => h.name === name))) {
          input.setCustomValidity('请填写新分组名称，已有分组直接点下方名称。');
          input.reportValidity();
          input.oninput = () => input.setCustomValidity('');
          return;
        }
        if (g?.script && !w.confirm('加入后，组中的原生主题会关联「' + g.script.name + '」。继续吗？'))
          return;
        const target = g
          ? { ...g, members: unique([...g.members, ...keys]) }
          : { name, id: uid(), members: keys };
        try {
          await updateGroups(g ? ds.groups.map((h) => (h === g ? target : h)) : [...ds.groups, target]);
        } catch (e) {
          info.textContent = e.message;
          info.classList.add('error');
          sheet.scrollTop = 0;
          return;
        }
        sheet.close();
        redraw('g:' + target.id);
      };
      btn(line, '新建并加入', () => go(), 'primary');
      if (ds.groups.length) {
        const filter = add(body, 'input', 'groupSearch');
        filter.type = 'search';
        filter.placeholder = '查找已有分组…';
        filter.ariaLabel = '查找已有分组';
        const menu = add(body, 'div', 'nativeList');
        const draw = () => {
          menu.replaceChildren();
          for (const g of ds.groups.filter((g) => titleIncludes(g.name, filter.value.trim()))) {
            const b = btn(menu, g.name, () => go(g));
            add(b, 'small', '', getRows(g.members).length + ' 款　›');
          }
          if (!menu.childElementCount) para('没有匹配的分组。', menu);
          menu.scrollTop = 0;
        };
        filter.oninput = draw;
        draw();
      }
      sheet.showModal();
    }
    function actionBar() {
      bar.replaceChildren();
      foot.replaceChildren();
      toggle.textContent = target ? '取消' : editing ? '完成' : '多选';
      search.placeholder =
        scope === 'loose' ? '搜索未分组的美化…' : group ? '搜索组内美化' : '搜索美化、分组或作者…';
      search.ariaLabel = search.placeholder;
      count.textContent = editing
        ? '已选 ' + chosen.size + ' 款'
        : (scope === 'all' && !search.value ? all.length : rows.length) + ' 款';
      if (editing) {
        const allSelected = rows.length && rows.every((r) => chosen.has(r.key));
        btn(bar, allSelected ? '取消本页全选' : '全选结果', () => {
          for (const r of rows) allSelected ? chosen.delete(r.key) : chosen.add(r.key);
          mark();
        });
        if (search.value.trim()) add(bar, 'span', 'hits', rows.length + ' 款匹配');
        btn(bar, '清空', () => {
          chosen.clear();
          mark();
        });
        const keys = [...chosen];
        if (target) {
          btn(
            foot,
            '加入「' + target.name + '」',
            async () => {
              if (!keys.length) return;
              if (target.script && !w.confirm('这个分组有关联脚本，仍要加入吗？')) return;
              await updateGroups(
                ds.groups.map((h) => (h === target ? { ...h, members: unique([...h.members, ...keys]) } : h)),
              );
              catalogue('g:' + target.id);
            },
            'primary',
          ).disabled = !keys.length;
          return;
        }
        btn(foot, '加入分组', () => addTo(), 'primary');
        const fav = keys.length && keys.every((k) => ds.favorites.includes(k));
        btn(foot, fav ? '取消收藏' : '收藏', async () => {
          if (!keys.length) return;
          await saveDesk({
            favorites: fav ? ds.favorites.filter((k) => !chosen.has(k)) : unique([...ds.favorites, ...keys]),
          });
          redraw();
        });
        const pinned = keys.length && keys.every((k) => ds.pins.includes(k));
        btn(foot, pinned ? '从首页移除' : '固定到首页', async () => {
          if (!keys.length) return;
          await pin(keys, !pinned);
          quick();
        });
        if (group)
          btn(foot, '移出分组', async () => {
            if (!keys.length) return;
            await updateGroups(
              ds.groups.map((g) =>
                g === group ? { ...g, members: g.members.filter((k) => !chosen.has(k)) } : g,
              ),
            );
            redraw();
          });
        for (const b of foot.children) b.disabled = !keys.length;
      } else {
        if (scope === 'loose' && search.value.trim() && rows.length) {
          btn(foot, '将这 ' + rows.length + ' 款加入分组', () => addTo(rows.map((r) => r.key)), 'primary');
          btn(foot, '手动选择', () => {
            editing = true;
            render();
          });
          return;
        }
        if (!group) btn(foot, '新建分组', () => groupForm(null, (s) => redraw(s)));
        if (!group && proposals.length)
          btn(foot, '智能分组 ' + proposals.length, () => propose(proposals, () => catalogue()));
        if (group?.script) {
          const g = group;
          btn(foot, g.muted ? '启用脚本' : '暂停脚本', async () => {
            await updateGroups(ds.groups.map((h) => (h === g ? { ...g, muted: !g.muted } : h)));
            redraw();
          });
        }
        if (rows.length) btn(foot, '预览', () => beginTrial(rows), 'primary');
      }
    }
    function mark() {
      for (const b of list.querySelectorAll('[data-key]')) {
        const yes = chosen.has(b.dataset.key);
        if (editing) b.setAttribute('aria-pressed', String(yes));
        b.lastChild.textContent = editing ? (yes ? '✓' : '○') : b.dataset.state;
      }
      actionBar();
    }
    function render(reset = false) {
      const scroll = reset ? 0 : list.scrollTop;
      const q = search.value.trim();
      const overview = scope === 'all' && !q && !editing;
      rows = group
        ? getRows(group.members)
        : scope === 'recent'
          ? getRows(ds.recent)
          : scope === 'favorites'
            ? getRows(ds.favorites)
            : scope === 'loose'
              ? loose
              : all;
      if (target) rows = rows.filter((r) => !target.members.includes(r.key));
      if (q && scope === 'loose')
        rows = rows.filter((r) => titleIncludes(r.name, q) || (r.original && titleIncludes(r.original, q)));
      else if (q)
        rows = rows.filter((r) =>
          [
            r.name,
            r.original,
            r.tag,
            r.extra,
            r.i == null ? r.x?.theme?.name : null,
            ...ds.groups.filter((g) => g.members.includes(r.key)).map((g) => g.name),
          ].some((s) => s && titleIncludes(s, q)),
        );
      const visible = overview ? loose : rows;
      list.replaceChildren();
      for (const b of tabs.querySelectorAll('[data-scope]'))
        b.ariaPressed = String(b.dataset.scope === scope);
      if (overview) {
        const groups = [
          ...ds.groups.map((g) => index.get('g:' + g.id)),
          ...[...index.values()].filter((r) => r.whole),
        ];
        if (groups.length) {
          add(list, 'div', 'rubric', '分组与系列　·　' + groups.length);
          for (const r of groups) {
            const b = btn(
              list,
              '',
              () => (r.whole ? openSeries(r.x, { fromList: true }) : activate(r)),
              'folio',
            );
            add(b, 'span', 'caseSign', 'Ⅲ');
            add(b, 'span', 'grow', r.name);
            add(b, 'small', '', (r.g ? getRows(r.g.members).length : volumes(r.x).length) + ' 款　›');
          }
        }
        if (visible.length) add(list, 'div', 'rubric', '未分组　·　' + visible.length);
      }
      for (const [i, r] of visible.entries()) {
        let timer, x, y;
        const holder = editing ? list : add(list, 'div', 'themeRow');
        const b = btn(
          holder,
          '',
          () => {
            if (editing) {
              if (chosen.has(r.key)) chosen.delete(r.key);
              else chosen.add(r.key);
              mark();
            } else {
              const saved = { q: search.value, top: list.scrollTop };
              return leaf(r.key, () => catalogue(scope, false, null, saved));
            }
          },
          'chapter',
        );
        b.dataset.key = r.key;
        b.ariaLabel = editing ? r.name : r.name + ' · 查看详情';
        const sample = add(b, 'span', 'sample');
        sample.style.setProperty(
          '--spine',
          r.x && known(r.x) === 'af' ? '#8c2534' : r.x && known(r.x) === 'pp' ? '#8c7855' : tint(r.t),
        );
        add(sample, 'i', '', String(i + 1).padStart(2, '0'));
        add(b, 'span', 'chapterTitle', r.name);
        b.dataset.state = ds.favorites.includes(r.key) ? '☆' : r.i != null ? r.tag : '';
        if (!editing && (scriptInfo(r).script || backgroundFor(r.key))) {
          sample.classList.add('paired');
          sample.title = '已关联脚本或背景';
        }
        add(b, 'span', 'chapterState', b.dataset.state);
        if (!editing) useButton(holder, r.name, r.key === currentKey(), () => activate(r));
        b.oncontextmenu = (e) => e.preventDefault();
        b.onpointerdown = (e) => {
          if (editing || e.button) return;
          x = e.clientX;
          y = e.clientY;
          timer = setTimeout(() => {
            if (!b.isConnected || !dialog.open) return;
            if (overview) scope = 'loose';
            editing = true;
            chosen.add(r.key);
            render();
          }, 480);
        };
        b.onpointermove = (e) => {
          if (Math.hypot(e.clientX - x, e.clientY - y) > 8) clearTimeout(timer);
        };
        b.onpointerup = b.onpointercancel = b.onpointerleave = () => clearTimeout(timer);
      }
      if (!list.childElementCount)
        para(
          group && !q
            ? '这个分组还没有美化。点「添加美化」开始选择。'
            : scope === 'favorites' && !q
              ? '点美化名称，再点「收藏」，就能在这里找到它。'
              : scope === 'recent' && !q
                ? '最近启用过的美化会显示在这里。'
                : scope === 'loose'
                  ? '没有匹配的未分组美化。切到「全部」可查找已分组的美化。'
                  : '没有找到匹配的美化。',
          list,
        );
      mark();
      list.scrollTop = scroll;
    }
    search.oninput = () => render(true);
    if (resume) search.value = resume.q;
    render();
    if (resume) list.scrollTop = resume.top;
  }

  // 0.5.1 kept its cover images and section labels in constants outside the database.
  // Decode only the named JSON literals, never execute any legacy text.
  function legacyDecor() {
    try {
      const source = globalScripts().find(
        (s) => legacy(s) && !s.running && s.content.includes('const chisuGroups='),
      )?.content;
      if (!source) return {};
      const literal = (name) => {
        const marker = 'const ' + name + '=',
          i = source.indexOf(marker);
        if (i < 0) return '';
        return source
          .slice(i + marker.length, source.indexOf('\n', i))
          .trim()
          .replace(/;$/, '');
      };
      const paper = JSON.parse(literal('paper')),
        art = { fleur: 'data:image/jpeg;base64,' + JSON.parse(literal('painting')) };
      for (const k of ['border', 'woman', 'silver', 'split'])
        art[k] = paper.match(new RegExp('--pp-' + k + ':url\\("([^"]+)"\\)'))?.[1];
      if (!Object.values(art).every(imageData)) return {};
      const json = literal('chisuGroups');
      const categories = JSON.parse(json.slice(json.indexOf('{'), json.lastIndexOf('}') + 1));
      return { art, categories };
    } catch {
      return {};
    }
  }

  function home(msg = '') {
    view('已导入的美化');
    const cur = get(active?.id);
    const top = add(main, 'div', 'row tools');
    btn(top, '‹ 设置', settings, 'link');
    btn(top, '新建系列', () => editSeries(null), 'primary').setAttribute('aria-label', '新建系列');
    btn(top, '新建美化', () => edit(null), 'primary');
    if (!state.items.length) para('这里管理通过装帧架导入的文件。酒馆里已有的主题请到「全部美化」查看。');
    btn(main, '全部美化', () => catalogue(), 'link');
    for (const [i, x] of state.items.entries()) {
      const here = cur === x;
      const s = add(main, 'section'),
        pic = btn(s, '', () => (x.series ? openSeries(x) : leaf(bookKey(x), () => home())), 'mini');
      pic.ariaLabel = x.name + (x.series ? ' · 查看系列' : ' · 查看详情');
      cover(pic, x, i);
      const body = add(s, 'div', 'grow'),
        t = add(body, 'div', 'title');
      add(t, 'h2', '', x.name);
      add(t, 'span', 'version', x.version);
      if (here) add(t, 'span', 'badge', '在用');
      const clean = (str) =>
        String(str || '')
          .replace(x.name, '')
          .replace(/^[·\s]+/, '');
      const theme = x.theme.name || '自定义样式';
      para(
        (x.series ? x.series.others.length + 1 + ' 款 · ' + (x.series.author || '系列') : theme) +
          '　／　' +
          (x.script ? clean(x.script.name) || '装帧脚本' : '无脚本'),
        body,
      );
      const a = row(body),
        k = bookKey(x),
        pinned = desk().pins.includes(k);
      if (x.series) btn(a, '管理系列', () => editSeries(x), 'primary');
      else btn(a, '编辑 / 更新', () => edit(x), 'primary');
      btn(a, pinned ? '从首页移除' : '固定到首页', async () => {
        await pin([k], !pinned);
        home();
      });
      if (!here) useButton(a, x.name, false, () => select(x));
      else if (x.script && !extraScript(x))
        btn(a, active.onlyCSS ? '启用脚本' : '不启用脚本', () => select(x, !active.onlyCSS));
      btn(a, '导出', () => download(archive([x]), title(x)));
    }
    const f = add(main, 'footer');
    if (state.items.length) btn(f, '导出全部美化', () => download(archive(state.items), '装帧架-已导入美化'));
    btn(f, '导入美化', choosePack);
    if (msg) message(msg);
  }
  function match(x) {
    return state.items.find((y) => y.id === x.id || y.name === x.name);
  }
  function derive(parts, base) {
    const t = parts.theme || base?.theme,
      s = parts.script === undefined ? base?.script : parts.script;
    const n = t?.name || s?.name || '',
      tag = s?.name?.match(/(?:^|\s)v?(\d+(?:\.\d+)*)\s*$/i)?.[1];
    const name =
      base?.name ||
      (/鲜花圣母/.test(n) ? '鲜花圣母' : /白夜/.test(n) ? '白夜' : n.replace(/\.(css|js)$/i, ''));
    return {
      id: base?.id || uid(),
      theme: t,
      script: s || null,
      name,
      version: parts.script && tag ? (/^0\d$/.test(tag) ? '0.' + tag[1] : tag) : base?.version || '',
    };
  }
  function edit(old, draft = old || derive({}), changed = false) {
    if (draft.series) return editSeries(old, draft, changed);
    if (old?.series) err('同名系列请从「管理系列」更新。');
    view(old ? '编辑美化' : '添加美化');
    dirty = changed;
    const bar = row();
    btn(
      bar,
      old ? '选择替换文件' : '选择文件',
      () =>
        pick((data) => {
          if (data.items) {
            if (!old) return packPreview(data);
            if (data.items.length !== 1) err('编辑时只可选择一个美化包。');
            edit(old, { ...data.items[0], id: old.id }, true);
            return;
          }
          const values = read();
          const next = derive(data, values);
          if (!values.name) next.name = derive(data).name;
          if (!old && next.theme && match(next))
            return edit(
              match(next),
              derive({ ...data, theme: next.theme, script: next.script || match(next).script }, match(next)),
              true,
            );
          edit(old, next, true);
        }),
      'primary',
    );
    btn(bar, '返回', () => {
      if (!dirty || w.confirm('放弃未保存的改动？')) home();
    });
    para('可单换主题或脚本，也可同时选两份文件。支持 JSON、CSS、JS 和单套 ZIP。');
    const fields = row(),
      cache = {};
    let remove = false;
    function input(label, val) {
      const l = add(fields, 'label', 'grow', label),
        i = add(l, 'input');
      i.value = val || '';
      i.oninput = () => (dirty = true);
      return i;
    }
    const name = input('美化名称', draft.name),
      version = input('版本', draft.version);
    function area(k, label, field) {
      const detail = add(main, 'details');
      add(detail, 'summary', '', label + ' · ' + (draft[k]?.name || '未添加'));
      const ta = add(detail, 'textarea');
      ta.spellcheck = false;
      ta.placeholder = k === 'theme' ? '粘贴 CSS 或主题 JSON' : '粘贴 JS 或酒馆助手脚本 JSON';
      detail.ontoggle = () => {
        if (detail.open && !cache[k]) {
          ta.value = draft[k]?.[field] || '';
          cache[k] = ta;
        }
      };
      ta.oninput = () => {
        dirty = true;
        ta.dataset.edited = '1';
      };
      if (draft[k]) btn(detail, '导出原文件', () => download(draft[k], draft[k].name || label), 'link');
      return detail;
    }
    area('theme', '主题 / CSS', 'custom_css');
    const sc = area('script', '脚本 / JS', 'content');
    helperButton(sc, (s) => edit(old, { ...read(), script: s }, true));
    if (draft.script)
      btn(
        sc,
        '移除脚本',
        () => {
          remove = true;
          edit(old, read(), true);
        },
        'danger',
      );
    function read() {
      const next = { ...single(draft), name: name.value.trim(), version: version.value.trim() };
      for (const k of ['theme', 'script']) {
        if (!cache[k]?.dataset.edited) continue;
        const val = cache[k].value,
          field = k === 'theme' ? 'custom_css' : 'content';
        if (val.trim().startsWith('{')) next[k] = parse(val);
        else next[k] = { ...draft[k], name: draft[k]?.name || next.name, [field]: val };
      }
      if (remove) next.script = null;
      return next;
    }
    para('脚本可访问酒馆页面，请只使用可信文件。保存后可回退一版。');
    const actions = row();
    btn(
      actions,
      old && state.selected === old.id ? '保存并应用' : '保存',
      async () => {
        const x = validate(read());
        if (state.items.some((y) => y.name === x.name && y.id !== x.id))
          err('已有同名美化，请从原条目更新。');
        await merge([x]);
      },
      'primary',
    );
    if (old?.prev) btn(actions, '换回 ' + (old.prev.version || '上一版'), () => merge([old.prev], true));
    if (old)
      btn(
        actions,
        '删除',
        async () => {
          if (!w.confirm('删除「' + old.name + '」和它的上一个版本？原个性化设置和图片会保留。')) return;
          const off = state.selected === old.id;
          await commit(
            {
              ...state,
              desk: removeCards(old),
              items: state.items.filter((y) => y.id !== old.id),
              selected: off ? null : state.selected,
              trusted: state.trusted.filter((i) => i !== old.id),
            },
            off,
          );
          if (off) {
            switched(nativeKey());
            await restoreNativeScript();
          }
          home('已删除 ' + old.name);
        },
        'danger',
      );
    if (changed) message('文件已读入，核对美化名称和版本后保存。');
  }
  function preview(items) {
    if (!items.length) err('包里没有美化。');
    view('核对导入内容');
    for (const x of items) {
      const y = match(x);
      para(y ? '更新　' + title(y) + ' → ' + title(x) : '新增　' + title(x));
    }
    para('按美化标识或同名条目合并。未列出的美化保持不变。当前美化若有更新，确认后将立即应用。');
    const a = row();
    btn(a, '确认合并', () => merge(items), 'primary');
    btn(a, '取消', () => home());
  }
  async function merge(items, back = false, extra = {}) {
    const next = { ...state, ...extra, items: state.items.slice(), trusted: state.trusted.slice() };
    const seen = new Set();
    let restart = !!(
      extra.desk &&
      active &&
      (extraScript(get(active.id)) || extraScript(get(active.id), extra.desk))
    );
    for (const src of items) {
      validate(src);
      const old = match(src);
      const x = {
        ...single(src),
        id:
          old?.id || (/^[a-z\d-]{1,90}$/i.test(src.id || '') && typeof src.id === 'string' ? src.id : uid()),
      };
      if (seen.has(x.id) || next.items.some((y) => y.name === x.name && y.id !== x.id))
        err('包内条目重复或发生名称冲突。');
      seen.add(x.id);
      if (old && JSON.stringify(single(old)) === JSON.stringify(single(x))) continue;
      if (old) {
        x.prev = single(old);
        next.items[next.items.indexOf(old)] = x;
      } else next.items.push(x);
      if (x.script?.content !== old?.script?.content) next.trusted = next.trusted.filter((i) => i !== x.id);
      if (x.id === state.selected) {
        if (!x.script) next.onlyCSS = false;
        restart = true;
        if (
          !w.confirm(
            '立即' + (back ? '回退' : '更新') + '「' + title(x) + '」并应用到本机？仅确认可信的样式和代码。',
          )
        )
          return;
        if (x.script && !next.onlyCSS && !next.trusted.includes(x.id)) next.trusted.push(x.id);
      }
    }
    if (!extra.desk)
      next.desk = {
        ...desk(),
        pins: [...new Set([...desk().pins, ...next.items.filter((x) => !get(x.id)).map(bookKey)])],
      };
    await commit(next, restart);
    if (restart) applyBackground();
    applyDecor();
    home(
      mode === 'temporary'
        ? '仅本页有效，刷新前请备份插件数据。'
        : back
          ? '已换回上一版。'
          : mode === 'backup'
            ? '已保存到备用存储。'
            : '已保存到本机。',
    );
    return true;
  }
  // Native theme handoff. The host continues to own its settings and saved themes.
  const hostSettings = () => w.SillyTavern?.getContext?.().powerUserSettings || {};
  const node = (id) => d.getElementById(id);
  let bridge,
    selectWatch,
    writing = false,
    pendingSave = false,
    waiting = null;
  const hostSelect = () => node('themes');
  const nativeOptions = () =>
    Array.from(hostSelect()?.options || []).filter((o) => !o.hasAttribute('data-shelf') && !o.disabled);
  // Keep the two original settings formats. Only failed preference writes need a fallback.
  const prefKeys = new Set([
    'astra.ndf.st.v1',
    'astra.ndf.font.v2',
    'pp.whitenights.v2.layout',
    'pp.whitenights.v2.desktop',
    'pp.whitenights.v2.typography',
  ]);
  let rescue = {},
    warned = false;
  function readRescue() {
    return new Promise((ok, no) => {
      const q = db.transaction('books').objectStore('books').get('preferences');
      q.onsuccess = () => {
        rescue = q.result || {};
        ok();
      };
      q.onerror = () => no(q.error);
    });
  }
  function writePref(k, v) {
    try {
      if (v === null) w.localStorage.removeItem(k);
      else w.localStorage.setItem(k, v);
      if (!Object.hasOwn(rescue, k)) return;
      delete rescue[k];
    } catch (e) {
      if (!prefKeys.has(k)) throw e;
      rescue[k] = v;
    }
    try {
      const tx = db.transaction('books', 'readwrite');
      tx.objectStore('books').put(rescue, 'preferences');
      tx.onabort = () => report(Error('美化设置未能保存，请检查浏览器的存储空间。'));
      tx.oncomplete = () => {
        if (!warned && Object.keys(rescue).length) {
          warned = true;
          w.toastr?.info('浏览器常用存储写入失败，美化设置已改存到本机。', '装帧架');
        }
      };
    } catch (e) {
      report(Error('美化设置未能保存，请检查浏览器的存储空间。'));
      throw e;
    }
  }
  function runSource(x, child) {
    const source = x.script.content;
    if (isProof(x)) return proofSource(x, child, source);
    if (!known(x)) return source;
    child.__shelfPrefs = {
      getItem: (k) => (Object.hasOwn(rescue, k) ? rescue[k] : w.localStorage.getItem(k)),
      setItem: writePref,
      removeItem: (k) => writePref(k, null),
    };
    return source.replace(/\b(?:w|host)\.localStorage\./g, 'window.__shelfPrefs.');
  }
  function signalSave(s, problem = false) {
    if (bridge) {
      bridge.textContent = s;
      bridge.style.color = problem ? 'var(--SmartThemeQuoteColor)' : '';
    }
  }
  function saveLocalEdits() {
    pendingSave = true;
    if (writing) return waiting;
    writing = true;
    waiting = (async () => {
      try {
        while (pendingSave && !disposed) {
          pendingSave = false;
          const snapshot = { ...state, items: state.items.slice() };
          await transact(snapshot);
          state.rev = snapshot.rev;
        }
        if (active)
          signalSave(
            mode === 'temporary' ? '临时 · 请导出' : mode === 'backup' ? '备用 · 已保存' : '装帧架 · 已保存',
          );
      } catch (e) {
        signalSave('装帧架 · 保存失败', true);
        report(e);
        throw e;
      } finally {
        writing = false;
      }
    })();
    waiting.catch(() => {});
    return waiting;
  }
  const fieldMap = {
    font_scale: 'font_scale',
    blur_strength: 'blur_strength',
    shadow_width: 'shadow_width',
    chat_width: 'chat_width_slider',
    avatar_style: 'avatar_style',
    chat_display: 'chat_display',
    timer_enabled: 'messageTimerEnabled',
    timestamps_enabled: 'messageTimestampsEnabled',
    timestamp_model_icon: 'messageModelIconEnabled',
    message_token_count_enabled: 'messageTokensEnabled',
    mesIDDisplay_enabled: 'mesIDDisplayEnabled',
    hideChatAvatars_enabled: 'hideChatAvatarsEnabled',
    expand_message_actions: 'expandMessageActions',
    fast_ui_mode: 'fast_ui_mode',
    noShadows: 'noShadowsmode',
    waifuMode: 'waifuMode',
    hotswap_enabled: 'hotswapEnabled',
    compact_input_area: 'compact_input_area',
  };
  const colorFields = {
    main_text_color: 'main-text',
    italics_text_color: 'italics',
    underline_text_color: 'underline',
    quote_text_color: 'quote',
    blur_tint_color: 'blur-tint',
    chat_tint_color: 'chat-tint',
    user_mes_blur_tint_color: 'user-mes-blur-tint',
    bot_mes_blur_tint_color: 'bot-mes-blur-tint',
    shadow_color: 'shadow',
    border_color: 'border',
  };
  function themeControls(x, a) {
    const undo = a.undo,
      abort = new w.AbortController(),
      capture = (e, k, f) => e.addEventListener(k, f, { capture: true, signal: abort.signal });
    const picker = hostSelect(),
      native = hostSettings(),
      hostName = native.theme || picker?.value;
    const layer = node('binding-shelf-style');
    a.base = hostName;
    if (picker) {
      const temp = el('option', '', '装帧架 · ' + displayName(x));
      temp.value = '__shelf__' + x.id;
      temp.dataset.shelf = '';
      temp.disabled = true;
      picker.prepend(temp);
      temp.selected = true;
      undo.push(() => {
        const held = temp.selected;
        temp.remove();
        if (held && picker.isConnected) picker.value = hostSettings().theme || hostName;
      });
    }
    signalSave(modeName());
    undo.push(() => signalSave(modeName()));
    const fields = new Map();
    const setUI = (e, v) => {
      if (e.type === 'checkbox') e.checked = !!v;
      else e.value = String(v);
    };
    function input(k, v) {
      if (
        trial ||
        active !== a ||
        !state ||
        disposed ||
        busy ||
        x.theme[k] === v ||
        (picker && !picker.selectedOptions[0]?.hasAttribute('data-shelf')) ||
        (native.theme && native.theme !== a.base)
      )
        return;
      if (k === 'custom_css') {
        if (
          !v.trim() ||
          (isProof(x) && !isChisu(v)) ||
          (known(x) === 'af' && !/--af-theme\s*:\s*ndf(?:10|20)/.test(v)) ||
          (known(x) === 'pp' && !/--pp-edition\s*:\s*p02/.test(v))
        ) {
          signalSave('样式不完整 · 暂未保存', true);
          a.incomplete = true;
          return;
        }
        a.incomplete = false;
        layer.textContent = v;
      } else {
        for (const e of fields.get(k) || []) if (e !== d.activeElement) setUI(e, v);
        if (!a.changed) a.changed = new Map();
        for (const restore of (a.changed.get(k) || []).reverse()) restore();
        const changes = [];
        a.changed.set(k, changes);
        paintTheme({ [k]: v }, changes);
      }
      const actual = get(a.id);
      if (!actual) return;
      actual.theme = { ...actual.theme, [k]: v };
      signalSave('装帧架 · 保存中');
      saveLocalEdits();
    }
    for (const [k, id] of Object.entries(fieldMap)) {
      const v = x.theme[k];
      if (typeof v !== 'number' && typeof v !== 'boolean') continue;
      const pair = [node(id), node(id + '_counter')].filter(Boolean);
      fields.set(k, pair);
      for (const e of pair) {
        const old = e.type === 'checkbox' ? e.checked : e.value;
        setUI(e, v);
        undo.push(() => setUI(e, hostSettings()[k] ?? old));
        function update(evt) {
          if (active !== a) return;
          evt.stopImmediatePropagation();
          const val = e.type === 'checkbox' ? e.checked : Number(e.value);
          if (
            e.type !== 'checkbox' &&
            (!e.value || !Number.isFinite(val) || e.validity?.rangeUnderflow || e.validity?.rangeOverflow)
          )
            return;
          input(k, val);
        }
        capture(e, 'change', update);
        capture(e, 'input', update);
        if (e.type === 'range' && (k === 'chat_width' || k === 'font_scale')) {
          for (const event of ['touchend', 'mouseup'])
            capture(e, event, (evt) => evt.stopImmediatePropagation());
        }
      }
    }
    for (const [k, id] of Object.entries(colorFields)) {
      const e = node(id + '-color-picker');
      if (!e || !x.theme[k]) continue;
      const old = e.getAttribute('color');
      const initial = x.theme[k];
      capture(e, 'change', (evt) => {
        if (active !== a) return;
        evt.stopImmediatePropagation();
        const val = evt.detail?.rgba;
        if (
          typeof val === 'string' &&
          w.CSS.supports('color', val) &&
          val.replace(/\s/g, '').replace(',.', ',0.') !==
            String(x.theme[k]).replace(/\s/g, '').replace(',.', ',0.')
        )
          input(k, val);
      });
      e.setAttribute('color', initial);
      undo.push(() => {
        const v = hostSettings()[k] ?? old;
        if (v == null) e.removeAttribute('color');
        else e.setAttribute('color', v);
      });
    }
    const nativeCSS = node('customCSS');
    if (nativeCSS) {
      const e = nativeCSS.cloneNode(false);
      e.value = x.theme.custom_css;
      e.title = '装帧架 · ' + x.name + '　仅修改当前美化，自动保存到本机';
      nativeCSS.replaceWith(e);
      const update = () => {
        if (e.value === x.theme.custom_css.replace(/\r\n?/g, '\n')) {
          if (a.incomplete) signalSave(modeName());
          a.incomplete = false;
          return;
        }
        input('custom_css', e.value);
      };
      w.jQuery(e).on('input.shelf change.shelf', update);
      undo.push(() => {
        w.jQuery(e).off('.shelf');
        nativeCSS.value = hostSettings().custom_css ?? nativeCSS.value;
        e.replaceWith(nativeCSS);
      });
    }
    for (const name of [
      'ui-preset-update-button',
      'ui-preset-save-button',
      'ui-preset-delete-button',
      'ui_preset_export_button',
    ]) {
      const e = node(name);
      if (!e) continue;
      capture(e, 'click', (evt) => {
        if (active !== a) return;
        evt.preventDefault();
        evt.stopImmediatePropagation();
        if (trial) return;
        const actual = get(a.id);
        if (!actual) return;
        if (name === 'ui-preset-update-button') {
          if (a.incomplete) return report(Error('自定义 CSS 不完整，请保留主题标记。'));
          saveLocalEdits()
            .then(() =>
              mode === 'temporary'
                ? w.toastr?.warning('仅本页有效，刷新前请备份插件数据。')
                : w.toastr?.success('已保存到' + modeName() + ' · ' + x.name),
            )
            .catch(() => {});
        } else if (name === 'ui_preset_export_button') {
          download(actual.theme, actual.theme.name || actual.name);
        } else if (name === 'ui-preset-save-button') {
          const copy = w.structuredClone(single(actual));
          copy.id = uid();
          if (copy.series) {
            copy.name = copy.theme.name;
            delete copy.series;
          }
          copy.name += ' 副本';
          copy.theme.name = copy.name;
          edit(null, copy, true);
          dialog.showModal();
        } else {
          actual.series ? editSeries(actual) : edit(actual);
          dialog.showModal();
        }
      });
    }
    undo.push(() => {
      abort.abort();
      if (a.changed)
        for (const changes of a.changed.values()) for (const restore of changes.reverse()) restore();
    });
  }
  let exiting = Promise.resolve();
  // Preview draws a reversible layer. Never dispatch the host's change/save until accepted.
  async function nativeSamples() {
    const ac = new AbortController(),
      timer = setTimeout(() => ac.abort(), 15000);
    try {
      const res = await w.fetch('/api/settings/get', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: '{}',
        signal: ac.signal,
        cache: 'no-store',
      });
      if (!res.ok) err('酒馆未返回主题，请点美化名称右侧的「启用」切换。');
      const { themes } = await res.json();
      if (!Array.isArray(themes)) err('当前酒馆无法读取主题预览。');
      return new Map(themes.map((t) => [t.name, t]));
    } finally {
      clearTimeout(timer);
    }
  }
  function endPreviewUI() {
    if (!trial) return;
    trial.bar.remove();
    trial.ctrl.abort();
    trial = null;
  }
  async function beginTrial(rows) {
    if (!rows.length || trial) return;
    const samples = rows.some((r) => r.native) ? await nativeSamples() : new Map();
    rows = rows.filter((r) => !r.native || samples.has(r.key.slice(2)));
    if (!rows.length) err('没有可预览的主题。');
    const bar = add(dialog.parentNode, 'div', 'ribbon');
    const startAt = Math.max(
      0,
      rows.findIndex((r) => r.key === currentKey()),
    );
    const session = (trial = { bar, ctrl: new AbortController(), rows, i: startAt });
    const left = btn(bar, '‹', () => step(-1));
    left.ariaLabel = '上一款';
    const label = btn(bar, '', () => finish(false, true), 'label');
    const right = btn(bar, '›', () => step(1));
    right.ariaLabel = '下一款';
    btn(bar, '✓', () => finish(true), 'primary').ariaLabel = '确认使用';
    btn(bar, '×', () => finish(false)).ariaLabel = '退出预览';
    async function restore() {
      endPreviewUI();
      const x = get(state.selected);
      await run(x, (x?.script && !state.trusted.includes(x.id)) || state.onlyCSS);
      if (!x) await restoreNativeScript();
    }
    async function finish(use, open = false) {
      if (session !== trial) return;
      const r = rows[session.i];
      await restore();
      if (use) await activate(r);
      else if (open) {
        catalogue();
        dialog.showModal();
      }
    }
    async function step(delta) {
      if (session !== trial) return;
      session.i = (session.i + rows.length + delta) % rows.length;
      const r = rows[session.i];
      const x = r.native
        ? {
            name: r.name,
            id: 'sample',
            previewNative: true,
            theme: {
              ...samples.get(r.key.slice(2)),
              custom_css: samples.get(r.key.slice(2)).custom_css || '',
            },
          }
        : asWork(r);
      const onlyCSS = !!x.script && (state.muted?.includes(x.id) || !state.trusted.includes(x.id));
      const restoreView = rememberReading();
      try {
        await run(x, onlyCSS);
        restoreView();
        label.textContent = r.name;
        add(
          label,
          'small',
          '',
          session.i +
            1 +
            ' / ' +
            rows.length +
            (onlyCSS || (r.native && binding(r.key)) ? ' · 不启用脚本' : ''),
        );
      } catch (e) {
        await restore();
        throw e;
      }
    }
    dialog.close();
    if (bar.showPopover) {
      bar.popover = 'manual';
      bar.showPopover();
    }
    d.addEventListener(
      'keydown',
      (e) => {
        if (!trial || e.target?.matches?.('input,textarea,[contenteditable=true]')) return;
        const act = { Escape: () => finish(false), ArrowLeft: () => step(-1), ArrowRight: () => step(1) }[
          e.key
        ];
        if (act) {
          e.stopImmediatePropagation();
          e.preventDefault();
          guard(act);
        }
      },
      { signal: session.ctrl.signal, capture: true },
    );
    await step(0);
  }

  function releaseNative(after = false) {
    if (trial) endPreviewUI();
    if (!active) return;
    const read = rememberReading();
    stop();
    if (after) paintTheme(hostSettings(), []);
    const saveOff = async () => {
      if (writing) await waiting;
      if (disposed) return;
      const next = { ...state, selected: null, onlyCSS: false };
      await transact(next);
      state = next;
      if (dialog.open && !dirty) quick();
    };
    exiting = saveOff().catch(report);
    w.queueMicrotask(() => {
      if (!disposed && !active) read();
    });
  }
  function installNative(open) {
    const picker = hostSelect(),
      bar = node('UI-presets-block')?.querySelector('h4');
    if (bar) {
      bridge = el('button', '', '装帧架');
      bridge.type = 'button';
      bridge.id = 'binding-shelf-open';
      bridge.title = '装帧架 · 美化管理';
      bridge.style.cssText =
        'font:inherit;font-size:13px;cursor:pointer;background:none;border:none;padding:4px;line-height:1.45;white-space:normal';
      bridge.onclick = open;
      bar.firstElementChild?.after(bridge);
    }
    const check = (e) => {
      if (e.target === hostSelect()) stopNativeScript();
      if (e.target === hostSelect() && active && !e.target.selectedOptions[0]?.hasAttribute('data-shelf'))
        releaseNative();
    };
    d.addEventListener('change', check, { capture: true, signal: ctrl.signal });
    if (picker) {
      const afterChange = () => {
        if (!switching) followNative();
        if (active && !picker.selectedOptions[0]?.hasAttribute('data-shelf')) releaseNative(true);
      };
      w.jQuery(picker).on('change.bindingShelf', afterChange);
      ctrl.signal.addEventListener('abort', () => w.jQuery(picker).off('change.bindingShelf', afterChange));
      selectWatch = new w.MutationObserver((mutations) => {
        if (!active) return;
        const added = mutations
          .flatMap((m) => Array.from(m.addedNodes))
          .filter((n) => n.tagName === 'OPTION' && n.isConnected && !n.hasAttribute('data-shelf'));
        if (!added.length) return;
        // Import can set the host theme before it appends the (unselected) option.
        const imported = added.find((n) => n.value === hostSettings().theme && n.value !== active.base);
        if (imported) picker.value = imported.value;
        if (picker.selectedOptions[0] && !picker.selectedOptions[0].hasAttribute('data-shelf'))
          picker.dispatchEvent(new w.Event('change', { bubbles: true }));
      });
      selectWatch.observe(picker, { childList: true });
    }
    let base = node('custom-style');
    observer = new w.MutationObserver((events) => {
      const latest = node('custom-style'),
        replaced = latest !== base;
      if (
        !replaced &&
        !events.some((e) => e.target === root || e.target === base || e.target.parentNode === base)
      )
        return;
      base = latest;
      if (!active) return;
      const now = hostSettings();
      if (
        (now.theme && now.theme !== active.base) ||
        (hostSelect() && !hostSelect().selectedOptions[0]?.hasAttribute('data-shelf'))
      ) {
        releaseNative(true);
        return;
      }
      if (base && base.media !== 'not all') {
        const orig = base,
          media = orig.getAttribute('media');
        orig.media = 'not all';
        active.undo.push(() => {
          if (media === null) orig.removeAttribute('media');
          else orig.media = media;
        });
      }
    });
    observer.observe(d.head, { childList: true, subtree: true, characterData: true });
    observer.observe(root, { attributes: true, attributeFilter: ['style'] });
  }
  function open() {
    if (dialog.open || busy || trial) return;
    if (state) quick();
    else chooseLibrary();
    dialog.showModal();
  }
  function setup() {
    box = el('div');
    box.id = 'binding-shelf';
    d.body.append(box);
    const shadow = box.attachShadow({ mode: 'open' });
    add(shadow, 'style', '', styles);
    dialog = add(shadow, 'dialog');
    dialog.setAttribute('aria-label', '装帧架 · 美化管理');
    const head = add(dialog, 'header');
    heading = add(head, 'h1');
    heading.tabIndex = -1;
    heading.autofocus = true;
    btn(head, '', close, 'close').setAttribute('aria-label', '关闭');
    main = add(dialog, 'main');
    notice = el('div', 'note');
    notice.setAttribute('role', 'status');
    dialog.insertBefore(notice, main);
    dialog.oncancel = (e) => {
      e.preventDefault();
      if (!busy) close();
    };
    dialog.onkeydown = (e) => e.stopPropagation();
    dialog.onclick = (e) => {
      if (e.target !== dialog || busy) return;
      const rect = dialog.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
        close();
    };
    menu = el('div', 'list-group-item flex-container flexGap5');
    menu.id = 'binding-shelf-menu';
    add(menu, 'i', 'fa-solid fa-swatchbook');
    add(menu, 'span', '', '装帧架 · 美化管理');
    menu.onclick = open;
    menu.style.cursor = 'pointer';
    (d.querySelector('#extensionsMenu') || d.body).prepend(menu);
    entry = el('div', 'menu_button menu_button_icon', '装帧架 · 美化管理');
    entry.id = 'binding-shelf-entry';
    entry.onclick = open;
    entry.style.width = 'fit-content';
    (d.querySelector('#extensions_settings') || d.body).prepend(entry);
    on(d, 'keydown', (e) => {
      if (trial || !e.altKey || !e.shiftKey || e.repeat || e.isComposing) return;
      if (e.code === 'KeyB') {
        e.preventDefault();
        open();
      }
      if (state && e.code === 'KeyJ' && !dialog.open && !d.querySelector('dialog[open]')) {
        e.preventDefault();
        guard(previous);
      }
    });
  }
  function connectLibrary() {
    try {
      bindAssets();
    } catch (e) {
      fault = describe('加载封面', e);
    }
    d.addEventListener(
      'keydown',
      (e) => {
        if (
          e.target === node('cs-proof') &&
          e.altKey &&
          e.shiftKey &&
          !e.repeat &&
          !e.isComposing &&
          !dialog.open &&
          ['KeyB', 'KeyJ'].includes(e.code)
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (e.code === 'KeyB') open();
          else guard(previous);
          return;
        }
        if (
          !trial &&
          e.altKey &&
          e.shiftKey &&
          !e.repeat &&
          !e.isComposing &&
          get(active?.id)?.series &&
          !dialog.open &&
          !d.querySelector('dialog[open]') &&
          ['ArrowLeft', 'ArrowRight'].includes(e.code)
        ) {
          e.preventDefault();
          e.stopPropagation();
          guard(() => flip(e.code === 'ArrowRight' ? 1 : -1));
        }
      },
      { capture: true, signal: ctrl.signal },
    );
    installNative(open);
    syncPicker();
    on(w, 'pagehide', finishFields);
    on(d, 'visibilitychange', () => {
      if (d.hidden) finishFields();
    });
    on(d, 'input', (e) => {
      if (active && e.target.matches?.('#af-room input[type=range][data-af-choice]'))
        e.target.dispatchEvent(new w.Event('change'));
    });
  }
  async function startLibrary(id) {
    libraryId = id;
    await loadLibrary();
    if (disposed) {
      db?.close();
      return;
    }
    phase = '打开插件';
    if (!box) setup();
    connectLibrary();
    showStatus();
    phase = '恢复上次美化';
    const current = get(state.selected);
    if (!current) await restoreNativeScript();
    if (current) {
      try {
        await run(current, state.onlyCSS || (current.script && !state.trusted.includes(current.id)));
      } catch (e) {
        report(Error(describe(phase, e)));
      }
    }
    lastRead = currentKey();
    watchBackground();
  }
  try {
    const id = await localLibrary();
    if (disposed) return;
    if (id) await startLibrary(id);
    else setup();
  } catch (e) {
    cleanup();
    report(Error(describe(phase, e)));
  }
}
start();
