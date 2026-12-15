'use strict';

// md2pdf 工作台：编辑布局与预览位置关联
//
// 归属：本模块只负责「工作台外壳」——格式工具条、可拖拽分隔条、全屏（Markdown /
// 预览）模式，以及编辑器与预览之间的按章节位置桥接。编辑器内核（window.mdEditor）与专业
// 助手（window.mdEditorTools）由其它模块提供，本模块通过约定 API 调用，不修改它们。
//
// 约定：
//   window.mdEditor        {getValue,setValue,focus,getSelection,replaceSelection,
//                           replaceRange,setSelection,goToLine,getCursorLine,runCommand}
//   window.mdEditorTools   {insert(name)}
//   document 事件          md-editor-ready / md-editor-change / md-editor-cursor(detail.line)
//                          md-document-type(detail.type)
//                          md-preview-source(detail.line)  —— 由根应用校验 event.source 后派发
//   预览定位消息           parent -> iframe {type:'md2pdf-locate', line}
//                          iframe -> parent {type:'md2pdf-source', line}（由根应用转成上面的自定义事件）

(function () {
  if (window.__mdpdfWorkspace) return;
  window.__mdpdfWorkspace = true;

  var RATIO_KEY = 'md2pdf:editor-ratio';   // 与草稿键 md2pdf:draft 分离
  var FOCUS_CLASS = 'editor-focus';         // Markdown 全屏（原「专注写作」）
  var PREVIEW_FOCUS_CLASS = 'preview-focus'; // 预览全屏
  var MIN_EDITOR = 300;                    // 与 app.css 的 minmax(300px, …) 对齐
  var MIN_PREVIEW = 380;                   // 与 app.css 的 minmax(380px, …) 对齐
  var DIVIDER = 12;                        // 与 CSS 变量 --app-pane-gap 对齐
  var CURSOR_DEBOUNCE = 200;
  var EDITOR_BASE_FONT = 13;               // 与 editor-core 主题 '&': { fontSize: '13px' } 对齐
  var ZOOM_MIN = 20, ZOOM_MAX = 200, ZOOM_STEP = 5, ZOOM_DEFAULT = 100;

  var workspace = document.querySelector('.workspace');
  var editorPanel = workspace && workspace.querySelector('.editor-panel');
  var previewPanel = workspace && workspace.querySelector('.preview-panel');
  if (!workspace || !editorPanel || !previewPanel) return;
  workspace.classList.add('md-editor-workspace');

  var previewFrame = document.querySelector('#preview');
  var toolbar, divider, editorFullscreenBtn, previewFullscreenBtn, syncInput;
  var basicWrap, basicButton, basicMenu;
  var editorModeBtn, previewModeBtn;
  var independentButtons = [];
  function postPreview(data) {
    if (window.mdWorkspaceHosts) window.mdWorkspaceHosts.postPreview(data);
    else if (previewFrame && previewFrame.contentWindow) previewFrame.contentWindow.postMessage(data, '*');
  }
  function queryWorkspace(selector) { return window.mdWorkspaceHosts ? window.mdWorkspaceHosts.query(selector) : document.querySelector(selector); }
  function onWorkspaceDOM(type, listener, options) {
    if (window.mdWorkspaceHosts) window.mdWorkspaceHosts.on(type, listener, options);
    else document.addEventListener(type, listener, options);
  }
  var commandButtons = [];
  var ready = false;
  var dragging = false;
  var ratio = null;            // 编辑区占容器宽度的比例，null 表示用 CSS 默认
  var cursorTimer = null;
  var suppressUntil = 0;       // 预览→编辑器跳转期间，抑制光标回传，避免回环
  var currentType = 'general';
  var openMarkdownInput = null;
  var documentShortcut = null;
  var layoutRevision = 0;
  var pendingLayout = null;
  var lastEditorAnchor = null;
  var lastPreviewPosition = null;
  var outlineAnchor = null;
  var previewSelection = null;
  var oneDriveReady = import('./onedrive-ui.mjs').then(function (module) {
    return window.mdOneDrive = module.initializeOneDrive();
  }).catch(function () {
    console.warn('OneDrive 模块加载失败');
    return null;
  });
  window.mdOneDriveAction = async function (action, target) {
    var slot = target || (document.activeElement?.closest('.preview-panel') ? 'preview' : 'editor');
    var oneDrive = window.mdOneDrive || await oneDriveReady;
    if (!oneDrive) { window.mdStatus?.operation('onedrive-load', {slot}); return; }
    return oneDrive[action](target);
  };
  import('./workspace-navigation.mjs').then(function (module) { documentShortcut = module.documentShortcut; }).catch(function () { console.warn('文档快捷键模块加载失败'); });
  var cmEditor = null;                     // CodeMirror 根元素；缩放只改它的 font-size，不动渲染字号
  var markdownZoom = ZOOM_DEFAULT;         // 百分比
  var previewZoom = ZOOM_DEFAULT;          // 百分比，发往 iframe；与 Markdown 缩放相互独立
  var markdownZoomControl = null, previewZoomControl = null;

  // ---------------------------------------------------------------- 工具
  function make(tag, attrs, text) {
    var node = document.createElement(tag);
    if (attrs) for (var key in attrs) {
      if (key === 'class') node.className = attrs[key];
      else if (key === 'text') node.textContent = attrs[key];
      else node.setAttribute(key, attrs[key]);
    }
    if (text != null) node.textContent = text;
    return node;
  }
  function readStore(key) { try { return sessionStorage.getItem(key); } catch (e) { return null; } }
  function writeStore(key, value) { try { value == null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, value); } catch (e) { /* 隐私模式等：忽略 */ } }
  function hasEditor() { return !!(window.mdEditor && typeof window.mdEditor.runCommand === 'function'); }
  function hasTools() { return !!(window.mdEditorTools && typeof window.mdEditorTools.insert === 'function'); }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function isNarrow() { return window.matchMedia && window.matchMedia('(max-width: 900px)').matches; }

  function focusEditor() { if (hasEditor()) { try { window.mdEditor.focus(); } catch (e) { /* 忽略 */ } } }

  function runInsert(name) {
    if (!hasTools()) return;
    try { window.mdEditorTools.insert(name); } catch (e) { /* 片段失败不应中断界面 */ }
    if (name !== 'image') focusEditor();
  }
  function runCommand(name) {
    if (!hasEditor()) return;
    try { window.mdEditor.runCommand(name); } catch (e) { /* 忽略 */ }
    if (name !== 'find' && name !== 'replace' && name !== 'toggleSearch') focusEditor();
  }

  function setEnabled(on) {
    for (var i = 0; i < commandButtons.length; i++) commandButtons[i].disabled = !on;
    if (syncInput) syncInput.disabled = !on;
  }

  // ---------------------------------------------------------------- 工具条
  // 分组：撤销重做/查找替换 · 文字格式 · 插入 · 学术 · 视图。
  // 每个控件都是固定紧凑尺寸的 SVG 图标按钮：title 显示功能与快捷键，
  // aria-label 为中文。图片按钮由图片模块挂到
  // 插入组的挂载点上，本模块不参与图片导入管线。
  // 图标：路径 / 圆 / 矩形描述，统一 20×20 线性描边，颜色随文字（currentColor）。
  // 默认开启的同步定位是一个带 aria-pressed 的图标开关按钮。
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ICONS = {
    toolbarPanel: [{ d: 'M4 5h12M4 10h12M4 15h12' }, { d: 'M7 3.5v3M13 8.5v3M8.5 13.5v3' }],
    lineBreak: [{ d: 'M3 5h14v6a3 3 0 0 1-3 3H4m4-4-4 4 4 4' }],
    pageBreak: [{ d: 'M4 2h12v5H4zM4 13h12v5H4zM2 10h3m3 0h2m3 0h2m3 0h1' }],
    taskList: [{ d: 'M8 5h10M8 11h10M8 17h10M2 5l1.5 1.5L6 3M2 11h3v3H2zM2 17h3v3H2z' }],
    headingUp: [{ d: 'M2 4v12M9 4v12M2 10h7M13 8l3-4 3 4M16 4v12' }],
    headingDown: [{ d: 'M2 4v12M9 4v12M2 10h7M13 12l3 4 3-4M16 4v12' }],
    indentMore: [{ d: 'M8 4h9M8 10h9M8 16h9M2 7l3 3-3 3' }],
    indentLess: [{ d: 'M8 4h9M8 10h9M8 16h9M5 7l-3 3 3 3' }],
    open: [{ d: 'M3 6h5l2 2h7v7H3z' }, { d: 'M3 6V4h5l2 2h5v2' }],
    save: [{ d: 'M4 3h10l3 3v11H4z' }, { d: 'M7 3v5h6V3M7 17v-6h7v6' }],
    undo: [{ d: 'M7 5.2 3.6 8.6 7 12' }, { d: 'M3.6 8.6H12a4.4 4.4 0 0 1 0 8.8H9.4' }],
    redo: [{ d: 'M13 5.2 16.4 8.6 13 12' }, { d: 'M16.4 8.6H8a4.4 4.4 0 0 0 0 8.8h2.6' }],
    find: [{ circle: [8.8, 8.8, 4.8] }, { d: 'M12.5 12.5 16.4 16.4' }],
    heading: [{ d: 'M3.5 5v10M10 5v10M3.5 10H10' }, { d: 'M13 9a2.5 2.5 0 0 1 5 0c0 1.5-2 2.5-5 6h5' }],
    heading1: [{ d: 'M3.5 5v10M10 5v10M3.5 10H10' }, { d: 'M13 9l2-2v8M13 15h4' }],
    heading3: [{ d: 'M3.5 5v10M10 5v10M3.5 10H10' }, { d: 'M13 7h4l-3 4h1a2 2 0 0 1 0 4h-2' }],
    bold: [{ d: 'M7 5.2h3.6a2.4 2.4 0 0 1 0 4.8H7z' }, { d: 'M7 10h4a2.4 2.4 0 0 1 0 4.8H7z' }],
    strikethrough: [{ d: 'M14 6c-1-2-7-2-7 1 0 1.5 2 2 3 2M7 14c1 2 7 2 7-1 0-1-1-1.5-2-2M3 10h14' }],
    rule: [{ d: 'M3 10h14' }],
    italic: [{ d: 'M9.6 5.2h4.4' }, { d: 'M6 14.8h4.4' }, { d: 'M11.6 5.2 8.4 14.8' }],
    link: [{ d: 'M8.4 11.6a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1 1' }, { d: 'M11.6 8.4a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1-1' }],
    quote: [{ d: 'M6.2 7.4h2.6v2.6a2.6 2.6 0 0 1-2.6 2.6' }, { d: 'M11.6 7.4h2.6v2.6a2.6 2.6 0 0 1-2.6 2.6' }],
    code: [{ d: 'M8.4 6.2 5 10l3.4 3.8' }, { d: 'M11.6 6.2 15 10l-3.4 3.8' }],
    codeblock: [{ rect: [2.5, 3.5, 15, 13], rx: 1.6 }, { d: 'M7 8 5.5 10 7 12M13 8l1.5 2-1.5 2M11 7l-2 6' }],
    table: [{ rect: [4.2, 5.4, 11.6, 9.2], rx: 1.6 }, { d: 'M4.2 9.5h11.6' }, { d: 'M9.7 5.4v9.2' }],
    chartGroup: [{ rect: [2.8, 4.4, 12.2, 11.2], rx: 1.7 }, { circle: [6.4, 8, 1] }, { d: 'M4 13.8 7.7 10l2.3 2 1.4-1.4M16.3 7.5h3.1M17.85 6v3' }],
    localImage: [{ d: 'M2.7 6h5l1.4 2h8.2l-.8 7H3.5zM2.7 6V4.7h4.8L9 6h6.7v2M5.6 13l3-2.7 2.2 2 1.6-1.6 2.3 2.3' }],
    // Leave the lower-right corner open so the link badge doesn't cross the frame.
    imageLink: [{ d: 'M9.2 15.7H4.3a1.6 1.6 0 0 1-1.6-1.6V5.7a1.6 1.6 0 0 1 1.6-1.6h10.4a1.6 1.6 0 0 1 1.6 1.6v2.6' }, { circle: [6.1, 7.5, 0.8] }, { d: 'M4.8 13.7 8.2 10.2l2.1 2.1 1.5-1.5' }, { d: 'M14.3 12.1l1.6-1.6a1.7 1.7 0 0 1 2.4 2.4l-1.4 1.4M15.3 15.2l-1.6 1.6a1.7 1.7 0 0 1-2.4-2.4l1.4-1.4m.2 2.5 3.7-3.7' }],
    figure: [{ rect: [2.5, 3, 5, 4], rx: 1 }, { rect: [12.5, 3, 5, 4], rx: 1 }, { rect: [7.5, 13, 5, 4], rx: 1 }, { d: 'M7.5 5h5M5 7v3h5v3M15 7v3h-5' }],
    bibliographyGroup: [{ d: 'M3 4h6a3 3 0 0 1 2 1v11a3 3 0 0 0-2-1H3zM11 5a3 3 0 0 1 2-1h4v11h-4a3 3 0 0 0-2 1M5 7h3M13 7h2M5 10h3M13 10h2' }],
    referenceGroup: [{ d: 'M4 6h5v5H6l-2 3V6zM12 6h5v5h-3l-2 3V6z' }],
    footnote: [{ d: 'M4.4 7.8h8' }, { d: 'M4.4 10.9h8' }, { d: 'M4.4 14h5' }, { d: 'M13.8 5.4 15.6 4.4v5.4' }],

    formula: [{ d: 'M5 2h10M5 18h10M6 5h8l-4.5 5 4.5 5H6' }],
    // 基础格式（合并的标题 / 强调 / 列表 / 行内入口）与第二级面板使用。
    basicFormat: [{ d: 'M4 5.6h12' }, { d: 'M4 9.4h12' }, { d: 'M4 13.2h7' }],
    listStar: [{ circle: [3.6, 6, 1] }, { circle: [3.6, 10, 1] }, { circle: [3.6, 14, 1] }, { d: 'M7.4 6h9' }, { d: 'M7.4 10h9' }, { d: 'M7.4 14h9' }],
    listDash: [{ d: 'M2.6 6h2M2.6 10h2M2.6 14h2M7.4 6h9M7.4 10h9M7.4 14h9' }],
    listOl: [{ d: 'M3.2 5.6h1.3v3.2' }, { d: 'M3.2 14.6c1.6 0 1.6 1.3 0 1.3h1.6' }, { d: 'M7.4 6h9' }, { d: 'M7.4 10h9' }, { d: 'M7.4 14h9' }],
    inlineMath: [{ d: 'M6 5h8l-4.5 5 4.5 5H6' }],
    ref: [{ d: 'M3 4h9v11H3zM4 12l3-4 3 3' }, { d: 'M12 8h5m-2-2 2 2-2 2' }],
    noteref: [{ d: 'M4 5h7M4 9h7M4 13h5' }, { d: 'M12 10h5m-2-2 2 2-2 2' }],
    eqref: [{ d: 'M4 5h7l-4 5 4 5H4' }, { d: 'M12 10h5m-2-2 2 2-2 2' }],
    foldToggle: [{ d: 'M6.6 8.6 10 5.2l3.4 3.4' }, { d: 'M6.6 11.4 10 14.8l3.4-3.4' }],
    // Tabler arrows-exchange（24 网格）按 0.8333333333 缩放进 20 视图，路径数据未改动。
    unsync: [{ d: 'M7 12l-2 2a3 3 0 0 1-4-4l2-2M13 8l2-2a3 3 0 0 1 4 4l-2 2M7 3l1 2M12 15l1 2' }],
    sync: [{ d: 'M8 12l-2 2a3 3 0 0 1-4-4l3-3a3 3 0 0 1 4 0M12 8l2-2a3 3 0 0 1 4 4l-3 3a3 3 0 0 1-4 0M7 13l6-6' }],
    insert: [{ rect: [4, 4, 12, 12], rx: 2 }, { d: 'M10 7v6' }, { d: 'M7 10h6' }],
    templateGrid: [{ d: 'M3 3h14v14H3zM3 7h14M8 7v10' }, { d: 'M10.5 12h4M12.5 10v4' }],
    // 空白文档轮廓与加号。
    template: [{ d: 'M11.2 3.6H6.2a1.4 1.4 0 0 0-1.4 1.4v10a1.4 1.4 0 0 0 1.4 1.4h7.6a1.4 1.4 0 0 0 1.4-1.4V7.4z' }, { d: 'M11.2 3.6v3.8h3.4' }, { d: 'M7.8 11h4.4' }, { d: 'M10 8.8v4.4' }]
  };

  // SVG 文件图标：仅「参考文献」与「DOI 引用」两个按钮使用本地 SVG 资源，
  // 其余按钮仍走下面的内联路径图标，逻辑不受影响。
  var FILE_ICONS = {
    bibliography: { src: '/icons/bibtex.svg', label: 'BibTeX参考文献' },
    doi: { src: '/icons/doi.svg', label: 'DOI参考文献' }
  };

  function iconSvg(name) {
    if (window.mdUi && ['save', 'templateGrid'].includes(name)) return window.mdUi.icon(document, name === 'templateGrid' ? 'create' : name);
    var iconFile = FILE_ICONS[name];
    if (iconFile) {
      var img = document.createElement('img');
      img.setAttribute('class', 'md-wt-icon');
      img.setAttribute('src', iconFile.src);
      img.setAttribute('alt', '');
      img.setAttribute('aria-hidden', 'true');
      return img;
    }
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'md-wt-icon');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    (ICONS[name] || []).forEach(function (shape) {
      var parent = svg;
      if (shape.g) {
        parent = document.createElementNS(SVG_NS, 'g');
        parent.setAttribute('transform', shape.g);
        svg.appendChild(parent);
      }
      var node;
      if (shape.circle) {
        node = document.createElementNS(SVG_NS, 'circle');
        node.setAttribute('cx', shape.circle[0]);
        node.setAttribute('cy', shape.circle[1]);
        node.setAttribute('r', shape.circle[2]);
      } else if (shape.rect) {
        node = document.createElementNS(SVG_NS, 'rect');
        node.setAttribute('x', shape.rect[0]);
        node.setAttribute('y', shape.rect[1]);
        node.setAttribute('width', shape.rect[2]);
        node.setAttribute('height', shape.rect[3]);
        if (shape.rx != null) node.setAttribute('rx', shape.rx);
      } else {
        node = document.createElementNS(SVG_NS, 'path');
        node.setAttribute('d', shape.d);
      }
      node.setAttribute('fill', 'none');
      node.setAttribute('stroke', 'currentColor');
      node.setAttribute('stroke-width', '1.4');
      node.setAttribute('stroke-linecap', 'round');
      node.setAttribute('stroke-linejoin', 'round');
      parent.appendChild(node);
    });
    return svg;
  }

  function iconButton(name, label, title) {
    var button = make('button', { type: 'button', class: 'md-wt-button', title: title && title.replace(/^插入\s*/, ''), 'aria-label': label });
    button.appendChild(iconSvg(name));
    return button;
  }

  // 快捷键映射：仅登记真实存在的绑定（CodeMirror 内核或本模块拦截）。
  // 工具提示按平台显示 Mac（⌘/⌥/⇧）或 Windows（Ctrl/Alt/Shift）；无绑定的按钮只显示功能说明。
  // 无序 / 有序列表使用 Mod+Shift+8/9；Mod+Shift+7 保留为无序列表兼容键。
  // 行内代码 / 公式与引用块选用不与浏览器 / 系统保留键冲突的组合：⇧⌘E / ⇧⌘X / ⇧⌘. 。
  var SHORTCUTS = {
    undo: 'Mod-Z', redo: 'Mod-Shift-Z', find: 'Mod-F',
    bold: 'Mod-B', italic: 'Mod-I', link: 'Mod-K',
    strikethrough: 'Mod-Alt-S', codeblock: 'Mod-Alt-E', formula: 'Mod-Alt-M',
    code: 'Mod-Shift-E', 'inline-math': 'Mod-Shift-X', quote: 'Mod-Shift-.',
    h1: 'Mod-Alt-1', h2: 'Mod-Alt-2', h3: 'Mod-Alt-3',
    'ul-dash': 'Mod-Shift-8', ol: 'Mod-Shift-9'
  };
  var IS_MAC = (function () {
    try {
      var nav = typeof navigator !== 'undefined' ? navigator : null;
      var flag = nav && (nav.platform || nav.userAgent) || '';
      return /Mac|iPhone|iPad|iPod/i.test(flag);
    } catch (e) { return false; }
  })();
  function shortcutLabel(action) {
    var token = SHORTCUTS[action];
    if (!token) return '';
    if (action === 'redo' && !IS_MAC) return 'Ctrl+Y / Ctrl+Shift+Z';
    var parts = token.split('-');
    var mod = parts[0] === 'Mod';
    var alt = parts.indexOf('Alt') >= 0;
    var shift = parts.indexOf('Shift') >= 0;
    var key = parts[parts.length - 1];
    if (IS_MAC) {
      return (shift ? '⇧' : '') + (alt ? '⌥' : '') + (mod ? '⌘' : '') + key;
    }
    var names = [];
    if (mod) names.push('Ctrl');
    if (alt) names.push('Alt');
    if (shift) names.push('Shift');
    names.push(key);
    return names.join('+');
  }
  // 工具提示：有绑定 → 功能说明（快捷键）；否则 → 仅功能说明。
  function actionTitle(label, action) {
    var sc = action ? shortcutLabel(action) : '';
    return sc ? label + '（' + sc + '）' : label;
  }

  var HISTORY_ITEMS = [
    { icon: 'undo', label: '撤销', action: 'undo', command: 'undo' },
    { icon: 'redo', label: '重做', action: 'redo', command: 'redo' },
    { icon: 'find', label: '查找与替换', action: 'find', command: 'toggleSearch' }
  ];
  // 第一级只保留一个「基础格式」入口，展开第二级面板（标题 / 强调 / 列表 / 版面微调 / 缩进 / 行内）。
  var BASIC_GROUPS = [
    { label: '标题', items: [
      { icon: 'heading1', label: '一级标题', action: 'h1', insert: 'h1' },
      { icon: 'heading', label: '二级标题', action: 'h2', insert: 'h2' },
      { icon: 'heading3', label: '三级标题', action: 'h3', insert: 'h3' }
    ] },
    { label: '强调', items: [
      { icon: 'bold', label: '粗体', action: 'bold', insert: 'bold' },
      { icon: 'italic', label: '斜体', action: 'italic', insert: 'italic' },
      { icon: 'strikethrough', label: '删除线', action: 'strikethrough', insert: 'strikethrough' },
      { icon: 'rule', label: '分割线', action: 'rule', insert: 'rule' }
    ] },
    { label: '列表', items: [
      { icon: 'listDash', label: '无序列表', action: 'ul-dash', insert: 'ul-dash' },
      { icon: 'listOl', label: '有序列表', action: 'ol', insert: 'ol' },
      { icon: 'taskList', label: '任务列表', insert: 'task-list' }
    ] },
    { label: '版面微调', items: [
      { icon: 'lineBreak', label: '插入换行符', insert: 'linebreak' },
      { icon: 'pageBreak', label: '插入分页符', insert: 'pagebreak' }
    ] },
    { label: '缩进', items: [
      { icon: 'indentLess', label: '左缩进', command: 'indentLess' },
      { icon: 'indentMore', label: '右缩进', command: 'indentMore' },
      { icon: 'headingUp', label: '标题升级', hint: '标题升级（无选区时调整全文）', insert: 'heading-up' },
      { icon: 'headingDown', label: '标题降级', hint: '标题降级（无选区时调整全文）', insert: 'heading-down' }
    ] },
    { label: '行内元素', items: [
      { icon: 'link', label: '链接', action: 'link', insert: 'link' },
      { icon: 'quote', label: '引用块', action: 'quote', insert: 'quote' },
      { icon: 'code', label: '行内代码', action: 'code', insert: 'code' },
      { icon: 'inlineMath', label: '行内公式', action: 'inline-math', insert: 'inline-math' }
    ] }
  ];
  var CHART_GROUP = { id: 'md-wt-chart-menu', label: '插入图表', icon: 'chartGroup', items: [
    { icon: 'localImage', label: '本地图片', insert: 'image' },
    { icon: 'imageLink', label: '图片链接', insert: 'image-link' },
    { icon: 'figure', label: 'Mermaid 图表', insert: 'figure' }
  ] };
  window.mdChartTools = {
    item: function (name) { return CHART_GROUP.items.find(function (item) { return item.insert === name; }); },
    icon: function (name) { return iconSvg(name); }
  };
  var ACADEMIC_GROUPS = [
    { label: '插入参考文献', icon: 'bibliographyGroup', items: [
      { icon: 'footnote', label: '参考文献', insert: 'footnote' },
      { icon: 'bibliography', label: 'BibTeX参考文献', insert: 'bibliography' },
      { icon: 'doi', label: 'DOI参考文献' }
    ] },
    { label: '插入引用', icon: 'referenceGroup', items: [
      { icon: 'ref', label: '图表引用', insert: 'ref' },
      { icon: 'eqref', label: '公式引用', insert: 'eqref' },
      { icon: 'noteref', label: '文献引用', insert: 'noteref' }
    ] }
  ];
  function itemTitle(item) {
    var label = item.label.replace(/^插入\s*/, '');
    if (item.icon === 'codeblock' || item.icon === 'formula') label = '插入' + label;
    if (item.icon === 'figure') label = item.label;
    return item.hint || actionTitle(label, item.action);
  }

  function appendItem(group, item) {
    // 锚点项（从模板创建）：沿用图标按钮外观，但用 <a> 自带导航行为，
    // 不注册编辑器命令，也不参与启用/禁用（编辑器未就绪时也能进入模板库）。
    var button;
    if (item.href) {
      button = make('a', { class: 'md-wt-button', href: item.href, 'aria-label': item.label, title: item.hint || item.title || item.label });
      if (item.id) button.setAttribute('id', item.id);
      button.appendChild(iconSvg(item.icon));
    } else {
      button = iconButton(item.icon, item.label, itemTitle(item));
      if (item.insert) button.addEventListener('click', function () { runInsert(item.insert); });
      // DOI 按钮由 web/editor-doi.js 实现界面：这里只派发事件，不耦合实现。
      else if (item.icon === 'doi') button.addEventListener('click', function () {
        document.dispatchEvent(new CustomEvent('md-doi-open'));
      });
      else if (item.command) button.addEventListener('click', function () { runCommand(item.command); });
      commandButtons.push(button);
    }
    group.appendChild(button);
    return button;
  }

  function buildGroup(label, className, items) {
    var group = make('div', { class: 'md-wt-group ' + className, role: 'group', 'aria-label': label });
    items.forEach(function (item) { appendItem(group, item); });
    wireRovingTabindex(group);
    return group;
  }

  function buildInsertGroup() {
    var group = make('div', { class: 'md-wt-group md-wt-group--insert', role: 'group', 'aria-label': '插入' });
    appendItem(group, { icon: 'table', label: '表格', insert: 'table' });
    appendToolbarSubmenu(group, CHART_GROUP);
    wireRovingTabindex(group);
    return group;
  }

  // Each submenu aligns to its own trigger and stays within its panel.
  function positionToolbarSubmenu(trigger, menu, relative) {
    if (trigger.closest?.('.md-focus-popup')) relative = false;
    var view = trigger.ownerDocument.defaultView;
    var viewport = view.visualViewport;
    var viewLeft = viewport ? viewport.offsetLeft : 0;
    var viewTop = viewport ? viewport.offsetTop : 0;
    var viewRight = viewLeft + (viewport ? viewport.width : view.innerWidth);
    var viewBottom = viewTop + (viewport ? viewport.height : view.innerHeight);
    var focusPopup = trigger.closest?.('.md-focus-popup');
    if (focusPopup) {
      var focusBounds = focusPopup.getBoundingClientRect(), focusAnchor = trigger.getBoundingClientRect();
      var availableRight = Math.max(0, viewRight - 4 - focusBounds.right - 4);
      var availableLeft = Math.max(0, focusBounds.left - viewLeft - 8);
      menu.style.maxWidth = Math.max(0, viewRight - viewLeft - 8) + 'px';
      var menuRect = menu.getBoundingClientRect();
      var rightSide = menuRect.width <= availableRight || availableRight >= availableLeft;
      var available = rightSide ? availableRight : availableLeft;
      if (menuRect.width > available && available > 0) { menu.style.maxWidth = available + 'px'; menuRect = menu.getBoundingClientRect(); }
      var focusLeft = rightSide ? focusBounds.right + 4 : focusBounds.left - menuRect.width - 4;
      var focusTop = focusAnchor.top + menuRect.height <= viewBottom - 4 ? focusAnchor.top : focusAnchor.bottom - menuRect.height;
      menu.setAttribute('data-menu-align', rightSide ? 'left' : 'right');
      menu.style.left = Math.max(viewLeft + 4, Math.min(focusLeft, viewRight - menuRect.width - 4)) + 'px';
      menu.style.right = 'auto';
      menu.style.top = Math.max(viewTop + 4, Math.min(focusTop, viewBottom - menuRect.height - 4)) + 'px';
      return;
    }
    var panel = trigger.closest?.('.editor-panel, .preview-panel');
    var panelRect = panel?.getBoundingClientRect?.();
    var leftBound = Math.max(viewLeft + 4, panelRect ? panelRect.left + 4 : viewLeft + 4);
    var rightBound = Math.min(viewRight - 4, panelRect ? panelRect.right - 4 : viewRight - 4);
    if (rightBound <= leftBound) { leftBound = viewLeft + 4; rightBound = viewRight - 4; }
    menu.style.maxWidth = Math.max(0, rightBound - leftBound) + 'px';
    var anchor = trigger.getBoundingClientRect();
    var bar = trigger.closest?.('.md-wt-toolbar, .preview-toolbar');
    var overflow = trigger.closest?.('.md-wt-overflow-open') && bar?.querySelector('.md-wt-overflow-background:not([hidden])');
    var first = overflow ? overflow.getBoundingClientRect() : anchor;
    var rect = menu.getBoundingClientRect();
    var width = rect.width || menu.offsetWidth || 0;
    var left = anchor.left;
    var alignRight = left < leftBound || left + width > rightBound;
    if (alignRight) left = anchor.right - width;
    left = Math.max(leftBound, Math.min(left, rightBound - width));
    menu.setAttribute('data-menu-align', alignRight ? 'right' : 'left');
    menu.style.left = (relative ? left - anchor.left : left) + 'px';
    menu.style.right = 'auto';
    var top = first.bottom + 6;
    if (top + rect.height > viewBottom - 4) top = Math.max(viewTop + 4, first.top - rect.height - 6);
    menu.style.top = (relative ? top - anchor.top : top) + 'px';
  }
  window.mdPositionToolbarSubmenu = positionToolbarSubmenu;

  function overflowOwnedMenus(bar) {
    return Array.from(bar.querySelectorAll('[aria-expanded="true"][aria-controls]')).filter(function (trigger) { return trigger.closest('.md-wt-overflow-open'); }).map(function (trigger) { return trigger.ownerDocument.getElementById(trigger.getAttribute('aria-controls')); }).filter(function (menu) { return menu && !menu.hidden; });
  }

  // A short delay lets the pointer cross the gap between a trigger and its menu.
  function watchToolbarMenuPointer(trigger, getMenu, isOpen, close, includeChildren) {
    var timer = null;
    function inside(node, x, y) {
      if (!node || node.hidden || !node.getBoundingClientRect) return false;
      var rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }
    function cancel() { if (timer !== null) { clearTimeout(timer); timer = null; } }
    function check(event) {
      if (event.pointerType !== 'mouse' || !isOpen()) { if (!isOpen()) cancel(); return; }
      var doc = trigger.ownerDocument;
      if (event.target !== doc && event.target?.ownerDocument !== doc) return;
      if (event.buttons) { cancel(); return; }
      var menu = getMenu(), x = event.clientX, y = event.clientY;
      var regions = [trigger, menu];
      var bar = trigger.closest?.('.md-wt-toolbar, .preview-toolbar');
      if (bar && includeChildren) {
        regions.push.apply(regions, Array.from(bar.querySelectorAll('.md-wt-basic-menu:not([hidden]), details[open] .range-popover')).concat(overflowOwnedMenus(bar)));
      }
      if (regions.some(function (node) { return inside(node, x, y); })) { cancel(); return; }
      if (timer === null) timer = setTimeout(function () { timer = null; if (isOpen()) close(); }, 300);
    }
    trigger.addEventListener('click', cancel);
    onWorkspaceDOM('md-preview-pointer-enter', function () {
      if (isOpen() && timer === null) timer = setTimeout(function () { timer = null; if (isOpen()) close(); }, 300);
    });
    onWorkspaceDOM('pointermove', check, true);
    onWorkspaceDOM('pointerup', check, true);
    onWorkspaceDOM('pointerout', function (event) {
      if (event.pointerType !== 'mouse' || event.buttons || !isOpen()) return;
      var doc = trigger.ownerDocument;
      if (event.target !== doc && event.target?.ownerDocument !== doc) return;
      // Entering the preview iframe stops pointermove events from reaching this document.
      if (event.relatedTarget) { check(event); return; }
      if (timer === null) timer = setTimeout(function () { timer = null; if (isOpen()) close(); }, 300);
    }, true);
  }
  window.mdWatchToolbarMenuPointer = watchToolbarMenuPointer;

  function buildAcademicGroup() {
    var group = make('div', { class: 'md-wt-group md-wt-group--academic', role: 'group', 'aria-label': '学术' });
    ACADEMIC_GROUPS.forEach(function (entry) { appendToolbarSubmenu(group, entry); });
    wireRovingTabindex(group);
    return group;
  }

  function appendToolbarSubmenu(group, entry) {
    var wrap = make('div', { class: 'md-wt-basic' });
    var button = iconButton(entry.icon, entry.label, entry.label);
    var menu = make('div', { class: 'md-wt-basic-menu', role: 'menu', 'aria-label': entry.label, tabindex: '-1' });
    menu.hidden = true;
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    if (entry.id) {
      menu.setAttribute('id', entry.id);
      button.setAttribute('aria-controls', entry.id);
    }
    var row = make('div', { class: 'md-wt-menu-row' });
    entry.items.forEach(function (item) {
      var action = appendItem(row, item);
      action.classList.add('md-wt-menu-item');
      action.setAttribute('role', 'menuitem');
      action.addEventListener('click', function () { close(false); });
    });
    menu.appendChild(row);
    function close(restore) {
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      if (restore) button.focus();
    }
    button.addEventListener('click', function () {
      if (!menu.hidden) { close(true); return; }
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      positionToolbarSubmenu(button, menu, false);
      menu.focus({ preventScroll: true });
    });
    watchToolbarMenuPointer(button, function () { return menu; }, function () { return !menu.hidden; }, function () { close(false); });
    menu.addEventListener('md-toolbar-dismiss', function () { close(false); });
    menu.addEventListener('keydown', function (event) {
      var buttons = Array.prototype.slice.call(row.querySelectorAll('button:not(:disabled)'));
      var index = buttons.indexOf(menu.ownerDocument.activeElement);
      if (event.key === 'Escape') { event.preventDefault(); close(true); }
      else if (event.key === 'Tab') close(false);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); event.stopPropagation();
        buttons[index < 0 ? (event.key === 'ArrowRight' ? 0 : buttons.length - 1) : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    });
    onWorkspaceDOM('pointerdown', function (event) {
      if (!menu.hidden && !wrap.contains(event.target)) close(false);
    }, true);
    wrap.appendChild(button);
    wrap.appendChild(menu);
    group.appendChild(wrap);
    commandButtons.push(button);
  }

  // ---------------- 基础格式：第一级单入口 + 第二级多行面板 ----------------
  // 把标题 / 强调 / 列表 / 行内元素收敛到一个「基础格式」按钮；点击展开浅色多行面板。
  // 面板用 fixed 定位（不会撑高工具条、不被面板 overflow:hidden 裁剪），
  // 支持点击外部与 Esc 关闭、Esc 归还焦点、方向键导航。
  function buildBasicMenuRow(entry) {
    var row = make('div', { class: 'md-wt-menu-row', role: 'group', 'aria-label': entry.label });
    entry.items.forEach(function (item) {
      var button = make('button', { type: 'button', class: 'md-wt-button md-wt-menu-item', role: 'menuitem', title: itemTitle(item), 'aria-label': item.label, tabindex: '-1' });
      button.appendChild(iconSvg(item.icon));
      button.addEventListener('click', function () {
        if (item.command) runCommand(item.command); else runInsert(item.insert);
        closeBasicMenu(false); // 让 runInsert 的 focusEditor 保持焦点
      });
      commandButtons.push(button);
      row.appendChild(button);
    });
    return row;
  }

  function buildBasicFormatControl() {
    var group = make('div', { class: 'md-wt-group md-wt-group--format', role: 'group', 'aria-label': '基础格式' });
    basicWrap = make('div', { class: 'md-wt-basic' });
    basicButton = iconButton('basicFormat', '基础格式', actionTitle('基础格式'));
    basicButton.setAttribute('id', 'md-wt-basic-format');
    basicButton.setAttribute('aria-haspopup', 'true');
    basicButton.setAttribute('aria-expanded', 'false');
    basicButton.setAttribute('aria-controls', 'md-wt-basic-menu');
    basicMenu = make('div', { class: 'md-wt-basic-menu', role: 'menu', 'aria-label': '基础格式', id: 'md-wt-basic-menu', tabindex: '-1' });
    basicMenu.hidden = true;
    watchToolbarMenuPointer(basicButton, function () { return basicMenu; }, function () { return !basicMenu.hidden; }, function () { closeBasicMenu(false); });
    BASIC_GROUPS.forEach(function (entry) { basicMenu.appendChild(buildBasicMenuRow(entry)); });
    basicButton.addEventListener('click', function (event) {
      event.preventDefault();
      if (basicMenu.hidden) openBasicMenu(); else closeBasicMenu(true);
    });
    basicMenu.addEventListener('keydown', onBasicMenuKeydown);
    basicWrap.appendChild(basicButton);
    basicWrap.appendChild(basicMenu);
    group.appendChild(basicWrap);
    commandButtons.push(basicButton);
    wireRovingTabindex(group);
    return group;
  }

  function menuItems() {
    return Array.prototype.slice.call(basicMenu.querySelectorAll('.md-wt-menu-item'));
  }

  function openBasicMenu() {
    basicMenu.hidden = false;
    basicButton.setAttribute('aria-expanded', 'true');
    basicWrap.classList.add('is-open');
    positionBasicMenu();
    basicMenu.focus({ preventScroll: true });
  }

  function closeBasicMenu(restoreFocus) {
    if (!basicMenu || basicMenu.hidden) return;
    basicMenu.hidden = true;
    basicButton.setAttribute('aria-expanded', 'false');
    basicWrap.classList.remove('is-open');
    if (restoreFocus) basicButton.focus();
  }

  function positionBasicMenu() {
    if (!basicMenu || basicMenu.hidden) return;
    if (!basicButton.getBoundingClientRect || !basicMenu.getBoundingClientRect) return;
    positionToolbarSubmenu(basicButton, basicMenu, false);
  }

  function onBasicMenuKeydown(event) {
    var items = menuItems();
    if (!items.length) return;
    var current = items.indexOf(basicMenu.ownerDocument.activeElement);
    var next = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = current + 1;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = current - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Escape') { event.preventDefault(); closeBasicMenu(true); return; }
    else if (event.key === 'Tab') { closeBasicMenu(false); return; }
    else return;
    event.preventDefault();
    event.stopPropagation();
    if (next < 0) next = items.length - 1;
    if (next >= items.length) next = 0;
    items[next].focus();
  }

  function buildSyncButton() {
    // 带 aria-pressed 的图标开关按钮（有键盘语义），保留 #md-wt-sync 与 .checked 兼容访问器，
    // 不使用没有键盘语义的隐藏复选框冒充按钮。
    var button = iconButton('sync', '同步定位', '同步定位：按正文内容双向联动（点击开启 / 关闭）');
    button.setAttribute('id', 'md-wt-sync');
    function updateSync(on) {
      if (!on) { outlineAnchor = null; previewSelection = null; }
      button.setAttribute('aria-pressed', String(on));
      button.textContent = '';
      button.appendChild(iconSvg(on ? 'sync' : 'unsync'));
      button.title = on ? '断开同步定位' : '开启同步定位';
    }
    updateSync(true); // 默认开启；图标表示点击后的动作。
    Object.defineProperty(button, 'checked', {
      configurable: true,
      get: function () { return button.getAttribute('aria-pressed') === 'true'; },
      set: function (value) { updateSync(!!value); }
    });
    button.addEventListener('click', function () {
      var on = button.getAttribute('aria-pressed') !== 'true';
      updateSync(on);
      if (on) locateCurrentCursor();
    });
    commandButtons.push(button);
    return button;
  }

  function buildToolbar() {
    toolbar = make('div', { class: 'md-wt-toolbar', role: 'toolbar', 'aria-label': 'Markdown 格式与操作工具条', 'aria-orientation': 'horizontal' });

    var files = make('div', { class: 'md-wt-group', role: 'group', 'aria-label': '打开与模板' });
    buildFileButtons(files);
    var createButton = makeFileButton('创建 Markdown', 'templateGrid', function () {
      import('./document-create.mjs').then(function (module) { return module.openCreateMenu(createButton); }).catch(function (error) {
        window.mdStatus?.set('editor', 'document', '无法打开创建文档菜单。', {level:'error', category:'templates'});
      });
    });
    createButton.addEventListener('mousedown', function (event) { if (window.mdFallbackCompositionActive?.()) event.preventDefault(); });
    createButton.setAttribute('id', 'create-markdown');
    files.appendChild(createButton);
    toolbar.appendChild(files);
    toolbar.appendChild(buildGroup('撤销重做与查找替换', 'md-wt-group--history', HISTORY_ITEMS));
    var formatGroup = buildBasicFormatControl();
    appendItem(formatGroup, { icon: 'codeblock', label: '插入代码块', action: 'codeblock', insert: 'codeblock' });
    appendItem(formatGroup, { icon: 'formula', label: '公式块', action: 'formula', insert: 'formula' });
    toolbar.appendChild(formatGroup);
    toolbar.appendChild(buildInsertGroup());
    toolbar.appendChild(buildAcademicGroup());

    var heading = editorPanel.querySelector('.panel-heading');
    // insertBefore(node, null/undefined) 追加到末尾，避免依赖 after()。
    if (heading) editorPanel.insertBefore(toolbar, heading.nextSibling);
    else editorPanel.insertBefore(toolbar, editorPanel.firstChild);

  }

  // 键盘工具条：左右方向键在按钮间移动，Home/End 到首尾。
  var ROVING_SELECTOR = 'button:not(.md-wt-menu-item), a.md-wt-button';
  function wireRovingTabindex(group) {
    var buttons = function () { return Array.prototype.filter.call(group.querySelectorAll(ROVING_SELECTOR), function (b) { return !b.disabled; }); };
    Array.prototype.forEach.call(group.querySelectorAll(ROVING_SELECTOR), function (b, i) { b.tabIndex = i === 0 ? 0 : -1; });
    group.addEventListener('keydown', function (event) {
      var key = event.key;
      if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return;
      var list = buttons();
      if (!list.length) return;
      var current = list.indexOf(group.ownerDocument.activeElement);
      if (current < 0) current = 0;
      var next = key === 'ArrowRight' ? current + 1 : key === 'ArrowLeft' ? current - 1 : key === 'Home' ? 0 : list.length - 1;
      next = clamp(next, 0, list.length - 1);
      event.preventDefault();
      list.forEach(function (b, i) { b.tabIndex = i === next ? 0 : -1; });
      list[next].focus();
    });
  }

  // ---------------------------------------------------------------- 缩放（Markdown / 预览）
  // 两侧 panel-heading 各放一个缩放滑块，互不影响：
  //   * Markdown 缩放只改 .cm-editor 的显示字号（基准 13px × 比例），不动文档渲染
  //     字号、工具栏与标题栏；CodeMirror 活动时用 requestMeasure 重算度量，
  //     编辑器未挂载则回退到 textarea 字号。
  //   * 预览缩放通过 postMessage 把百分比发进 iframe，由 src/preview.mjs 在
  //     按固定页面基准显示；iframe 回传适配后的实际比例，用户选择单独保留。
  // 共享外观类 .ruler-control / .ruler-scale / .ruler-slider 由 app.css 统一提供，
  // 本模块只负责容器布局与数值 bubble 的定位。
  function clampZoom(value) {
    var n = Number(value);
    if (!isFinite(n)) return ZOOM_DEFAULT;
    n = Math.round(n / ZOOM_STEP) * ZOOM_STEP;
    return clamp(n, ZOOM_MIN, ZOOM_MAX);
  }

  // 复用 app.css 的共享直尺结构：.ruler-control（轨道行）内放滑块与数值 bubble，
  // 下面是 .ruler-scale（与轨道端点对齐的最小最大值）。
  function makeZoomControl(label, onZoom) {
    var root = make('div', { class: 'md-wt-zoom', role: 'group', 'aria-label': label });
    var control = make('div', { class: 'ruler-control' });
    var input = make('input', {
      type: 'range', class: 'ruler-slider',
      min: String(ZOOM_MIN), max: String(ZOOM_MAX), step: String(ZOOM_STEP),
      'aria-label': label, 'aria-valuetext': ZOOM_DEFAULT + '%',
    });
    input.value = String(ZOOM_DEFAULT);
    var output = make('output', { class: 'md-wt-zoom-value', 'aria-hidden': 'true' }, ZOOM_DEFAULT + '%');
    var scale = make('div', { class: 'ruler-scale', 'aria-hidden': 'true' });
    var minLabel = make('span', { class: 'ruler-label ruler-label--min' }, ZOOM_MIN + '%');
    var maxLabel = make('span', { class: 'ruler-label ruler-label--max' }, ZOOM_MAX + '%');

    function render(percent) {
      var text = Math.round(percent) + '%';
      output.textContent = text;
      input.setAttribute('aria-valuetext', text);
      var minimum = Number(input.getAttribute('min'));
      var pos = clamp((percent - minimum) / (ZOOM_MAX - minimum) * 100, 0, 100);
      root.style.setProperty('--zoom-pos', pos + '%');
    }

    function set(percent) {
      var pct = clampZoom(percent);
      input.setAttribute('min', String(ZOOM_MIN));
      input.setAttribute('step', String(ZOOM_STEP));
      minLabel.textContent = ZOOM_MIN + '%';
      input.value = String(pct);
      render(pct);
      onZoom(pct);
    }

    input.addEventListener('pointerdown', function () { root.classList.remove('md-zoom-keyboard'); });
    input.addEventListener('pointerleave', function () { root.classList.remove('md-zoom-keyboard'); });
    input.addEventListener('keydown', function (event) {
      if (/^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/.test(event.key)) root.classList.add('md-zoom-keyboard');
      if (input.getAttribute('step') === 'any' && /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown)$/.test(event.key)) {
        event.preventDefault();
        set(Number(input.value) + (/^(ArrowLeft|ArrowDown)$/.test(event.key) ? -ZOOM_STEP : ZOOM_STEP));
      }
    });
    input.addEventListener('blur', function () { root.classList.remove('md-zoom-keyboard'); });
    input.addEventListener('input', function () { set(input.value); });
    input.addEventListener('change', function () {
      // iframe 回写实际比例后，松手不能把临时适配值变成用户期望值。
      if (input.getAttribute('step') !== 'any') set(input.value);
    });

    control.appendChild(input);
    control.appendChild(output);
    scale.appendChild(minLabel);
    scale.appendChild(maxLabel);
    root.appendChild(control);
    root.appendChild(scale);
    render(ZOOM_DEFAULT);
    function display(percent) {
      if (!isFinite(percent) || percent <= 0 || percent > ZOOM_MAX) return;
      var minimum = ZOOM_MIN;
      input.setAttribute('min', String(minimum));
      input.setAttribute('step', 'any');
      minLabel.textContent = minimum + '%';
      input.value = String(percent);
      render(percent);
    }
    return { root: root, input: input, output: output, set: set, display: display };
  }

  // 只用现有 window.mdEditor 接口；缺失时退回厂商 EditorView.findFromDOM，
  // 避免去改 editor-core。字体尺寸变化后由 CodeMirror 重新度量，
  // 保证选中高亮、光标与滚动位置对齐。
  function measureEditor() {
    try {
      if (window.mdEditor && typeof window.mdEditor.requestMeasure === 'function') { window.mdEditor.requestMeasure(); return; }
      var V = window.MDEditorVendor;
      if (cmEditor && V && V.EditorView && typeof V.EditorView.findFromDOM === 'function') {
        var view = V.EditorView.findFromDOM(cmEditor);
        if (view && typeof view.requestMeasure === 'function') view.requestMeasure();
      }
    } catch (e) { /* 度量失败不影响缩放显示 */ }
  }

  function applyMarkdownZoom(percent) {
    markdownZoom = clampZoom(percent);
    var size = (EDITOR_BASE_FONT * markdownZoom / 100) + 'px';
    cmEditor = editorPanel.querySelector('.cm-editor');
    var target = cmEditor || editorPanel.querySelector('textarea');
    if (target && target.style) target.style.fontSize = size;
    measureEditor();
  }

  function sendPreviewZoom() {
    if (!previewFrame || !previewFrame.contentWindow) return;
    try { postPreview({ type: 'md2pdf-preview-zoom', zoom: previewZoom }); }
    catch (e) { /* 跨源异常忽略 */ }
  }

  function buildZoomControls() {
    var editorHeading = editorPanel.querySelector('.panel-heading');
    var previewHeading = previewPanel.querySelector('.panel-heading');
    markdownZoomControl = makeZoomControl('Markdown 缩放', function (pct) { applyMarkdownZoom(pct); });
    previewZoomControl = makeZoomControl('排版预览缩放', function (pct) { previewZoom = clampZoom(pct); sendPreviewZoom(); });
    insertZoom(editorHeading, markdownZoomControl);
    insertZoom(previewHeading, previewZoomControl);
  }

  function insertZoom(heading, control) {
    if (!heading || !control) return;
    var actions = heading.querySelector('.panel-actions');
    heading.insertBefore(control.root, actions || null);
  }

  function setupOverflow(bar, panel, editor) {
    if (!bar || typeof bar.matches !== 'function') return;
    var more = make('button', { type: 'button', class: 'md-wt-overflow-trigger', 'aria-label': '更多工具', 'aria-expanded': 'false', 'aria-haspopup': 'true', title: '更多工具' });
    more.textContent = '⋯';
    var background = make('div', { class: 'md-wt-overflow-background', hidden: '' });
    bar.appendChild(more); bar.appendChild(background);
    var open = false, overflow = [], boundDocument = null, boundView = null, panelObserver = null;
    var watchedDetails = new WeakSet();
    function controls() {
      if (!editor) return Array.from(bar.children).filter(function (node) { return node.matches('.toolbar-field, button:not(.md-wt-overflow-trigger)'); });
      var result = [];
      bar.querySelectorAll('.md-wt-group').forEach(function (group) {
        Array.from(group.children).forEach(function (node) {
          if (node.matches('.md-wt-mount')) result.push.apply(result, Array.from(node.children));
          else if (node.matches('button, a.md-wt-button, .md-wt-basic')) result.push(node);
        });
      });
      return result;
    }
    function close(restore) {
      overflowOwnedMenus(bar).forEach(function (menu) { menu.dispatchEvent(new Event('md-toolbar-dismiss')); });
      open = false; more.setAttribute('aria-expanded', 'false'); background.hidden = true;
      overflow.forEach(function (node) {
        node.querySelectorAll('.md-wt-basic-menu:not([hidden])').forEach(function (menu) { menu.hidden = true; menu.parentElement.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'false'); });
        node.querySelectorAll('details.range-pop[open]').forEach(function (details) { details.open = false; });
      });
      overflow.forEach(function (node) { node.classList.remove('md-wt-overflow-open'); node.querySelectorAll('[data-overflow-tabindex]').forEach(function (el) { el.tabIndex = Number(el.dataset.overflowTabindex); delete el.dataset.overflowTabindex; }); if (node.hasAttribute('data-overflow-tabindex')) { node.tabIndex = Number(node.dataset.overflowTabindex); delete node.dataset.overflowTabindex; } });
      if (restore && !more.hidden) more.focus();
    }
    function position() {
      if (!open) return;
      var view = bar.ownerDocument.defaultView, rect = more.getBoundingClientRect(), margin = 4;
      var metrics = view.getComputedStyle(background);
      var gap = parseFloat(metrics.getPropertyValue('--md-menu-icon-gap')) || 4;
      var viewport = view.visualViewport;
      var viewLeft = viewport ? viewport.offsetLeft : 0, viewTop = viewport ? viewport.offsetTop : 0;
      var viewRight = viewLeft + (viewport ? viewport.width : view.innerWidth);
      var viewBottom = viewTop + (viewport ? viewport.height : view.innerHeight);
      var panelRect = panel.getBoundingClientRect();
      var leftBound = Math.max(viewLeft + margin, panelRect.left + margin);
      var rightBound = Math.min(viewRight - margin, panelRect.right - margin);
      if (rightBound <= leftBound) { leftBound = viewLeft + margin; rightBound = viewRight - margin; }
      var buttonWidth = rect.width || 28, buttonHeight = rect.height || 28;
      var padding = parseFloat(metrics.getPropertyValue('--md-menu-icon-inset')) || 8;
      var inset = padding + (parseFloat(metrics.borderLeftWidth) || 1);
      var available = rightBound - leftBound;
      inset = Math.max(0, Math.min(inset, (available - buttonWidth) / 2));
      var columns = Math.max(1, Math.min(overflow.length, Math.floor((available - 2 * inset + gap) / (buttonWidth + gap))));
      var rows = Math.ceil(overflow.length / columns);
      var boxWidth = columns * buttonWidth + (columns - 1) * gap + 2 * inset;
      var boxHeight = rows * buttonHeight + (rows - 1) * gap + 2 * inset;
      var left = rect.left;
      var alignRight = left + boxWidth > rightBound || left < leftBound;
      if (alignRight) left = rect.right - boxWidth;
      left = Math.max(leftBound, Math.min(left, rightBound - boxWidth));
      background.setAttribute('data-menu-align', alignRight ? 'right' : 'left');
      var top = rect.bottom + 6;
      if (top + boxHeight > viewBottom - margin) top = Math.max(viewTop + margin, rect.top - boxHeight - 6);
      Object.assign(background.style, { left: left + 'px', top: top + 'px', width: boxWidth + 'px', height: boxHeight + 'px' });
      overflow.forEach(function (node, i) {
        var row = Math.floor(i / columns), column = i % columns;
        var rowCount = Math.min(columns, overflow.length - row * columns);
        var rowOffset = alignRight ? (columns - rowCount) * (buttonWidth + gap) : 0;
        node.style.setProperty('--md-overflow-left', (left + inset + rowOffset + column * (buttonWidth + gap)) + 'px');
        node.style.setProperty('--md-overflow-top', (top + inset + row * (buttonHeight + gap)) + 'px');
      });
    }
    function update() {
      bindDocument();
      bar.querySelectorAll('details.range-pop').forEach(function (details) {
        if (watchedDetails.has(details)) return;
        watchedDetails.add(details);
        details.addEventListener('toggle', function () {
          var popup = details.querySelector('.range-popover');
          if (!popup || !details.open) return;
          positionToolbarSubmenu(details, popup, true);
        });
      });
      if (workspace.classList.contains('md-focus-mode')) {
        if (open) close(false);
        overflow.forEach(function (node) { node.classList.remove('md-wt-overflow-item', 'md-wt-overflow-open'); });
        overflow = []; more.hidden = true; return;
      }
      var items = controls(), visible = items.filter(function (node) { return !node.hidden && getComputedStyle(node).display !== 'none'; });
      var columns = parseInt(panel.style.getPropertyValue?.('--panel-columns'), 10) || 1;
      var next = visible.length > columns ? visible.slice(Math.max(0, columns - 1)) : [];
      if (open && (next.length !== overflow.length || next.some(function (item, i) { return item !== overflow[i]; }))) close(false);
      items.forEach(function (node) { node.classList.remove('md-wt-overflow-item', 'md-wt-overflow-open'); });
      overflow = next;
      overflow.forEach(function (node) { node.classList.add('md-wt-overflow-item'); if (open) node.classList.add('md-wt-overflow-open'); });
      if (more.hidden !== !overflow.length) more.hidden = !overflow.length;
      position();
    }
    watchToolbarMenuPointer(more, function () { return background; }, function () { return open; }, function () { close(false); }, true);
    more.addEventListener('click', function () {
      if (open) { close(true); return; }
      open = true; more.setAttribute('aria-expanded', 'true'); background.hidden = false;
      overflow.forEach(function (node) { node.classList.add('md-wt-overflow-open'); var targets = node.matches('button, a, summary') ? [node] : Array.from(node.querySelectorAll('button, a, summary')); targets.forEach(function (el) { if (el.tabIndex < 0 && !el.disabled) { el.dataset.overflowTabindex = String(el.tabIndex); el.tabIndex = 0; } }); }); position();
    });
    function onPointer(event) { if (open && !bar.contains(event.target) && !overflowOwnedMenus(bar).some(function (menu) { return menu.contains(event.target); })) close(false); }
    function onKey(event) {
      if (open && event.key === 'Escape' && !event.target.closest('details[open], .md-wt-basic-menu:not([hidden])')) { event.preventDefault(); close(true); }
    }
    function bindDocument() {
      var doc = bar.ownerDocument;
      if (boundDocument === doc) return;
      if (boundDocument) { boundDocument.removeEventListener('pointerdown', onPointer); boundDocument.removeEventListener('keydown', onKey); }
      if (boundView) boundView.removeEventListener('resize', schedule);
      if (panelObserver) panelObserver.disconnect();
      boundDocument = doc; boundView = doc.defaultView;
      doc.addEventListener('pointerdown', onPointer); doc.addEventListener('keydown', onKey);
      boundView.addEventListener('resize', schedule);
      if (boundView.ResizeObserver) { panelObserver = new boundView.ResizeObserver(schedule); panelObserver.observe(panel); }
    }
    bar.addEventListener('click', function (event) {
      if (!open || more.contains(event.target)) return;
      var item = event.target.closest('.md-wt-overflow-item');
      if (item && !item.matches('.md-wt-basic') && !item.querySelector('details') && !event.target.closest('details')) close(false);
    });
    var scheduled = false;
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      var view = bar.ownerDocument.defaultView;
      view.requestAnimationFrame(function () { scheduled = false; updatePanelGrid(panel); update(); });
    }
    document.addEventListener('md-focus-change', schedule);
    panel.addEventListener('md-panel-owner-change', function () {
      scheduled = false;
      updatePanelGrid(panel);
      update();
    });
    if (window.MutationObserver) new MutationObserver(schedule).observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-document-type'] });
    schedule();
  }

  // 标题和工具条使用同一列节奏；只更新几何量，不重新创建控件。
  function updatePanelGrid(panel) {
    var width = panel.clientWidth || panel.getBoundingClientRect().width;
    if (!width) return;
    var view = panel.ownerDocument.defaultView || window;
    var mobile = view.matchMedia && view.matchMedia('(max-width: 600px)').matches;
    var tiny = view.matchMedia && view.matchMedia('(max-width: 390px)').matches;
    var button = 28;
    var inset = tiny ? 7 : mobile ? 8 : 10;
    var available = Math.max(button, width - inset * 2);
    var columns = Math.max(1, Math.round((available + 4) / (button + 4)));
    var gap = columns > 1 ? (available - columns * button) / (columns - 1) : 0;
    panel.style.setProperty('--panel-columns', String(columns));
    panel.style.setProperty('--panel-button', button + 'px');
    panel.style.setProperty('--panel-gap', gap + 'px');
    panel.style.setProperty('--panel-inset', inset + 'px');
    var actions = panel.querySelector('.panel-heading').querySelector('.panel-actions');
    var actionCount = Array.from(actions.children).filter(function (node) {
      return (node.tagName === 'BUTTON' || node.tagName === 'A') && !node.hidden;
    }).length;
    actionCount = Math.max(1, actionCount);
    panel.style.setProperty('--panel-actions-start', String(-actionCount - 1));
    var actionsWidth = actionCount * button + Math.max(0, actionCount - 1) * gap;
    var leftWidth = button + (panel.querySelector('.md-focus-tools:not([hidden])') ? button + 4 : 0);
    var empty = Math.max(0, available - leftWidth - actionsWidth);
    var zoomWidth = Math.min(Math.max(0, empty - gap * 2), empty * 0.3 + 62.334);
    panel.style.setProperty('--panel-zoom-display', zoomWidth >= 62.334 ? 'flex' : 'none');
    panel.style.setProperty('--panel-zoom-width', zoomWidth + 'px');
    panel.style.setProperty('--panel-zoom-left', (inset + leftWidth + empty / 2) + 'px');
  }

  function updatePanelGrids() {
    updatePanelGrid(editorPanel);
    updatePanelGrid(previewPanel);
  }

  function observePanelGrids() {
    updatePanelGrids();
    if (window.ResizeObserver) {
      var observer = new window.ResizeObserver(updatePanelGrids);
      observer.observe(editorPanel);
      observer.observe(previewPanel);
    }
    if (window.MutationObserver) {
      var actionsObserver = new window.MutationObserver(updatePanelGrids);
      [editorPanel, previewPanel].forEach(function (panel) {
        actionsObserver.observe(panel.querySelector('.panel-actions') || panel.querySelector('.panel-heading').querySelector('.panel-actions'), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
      });
    }
    window.addEventListener('resize', updatePanelGrids);
  }

  // 窄视口下按可见网页空间选择纵向面板高度；软键盘和浏览器地址栏变化时同步更新。
  var stackLayoutFrame = 0;
  function stackPanelMinimum(panel, bodySelector, minimumBodyHeight) {
    var body = panel.querySelector(bodySelector);
    var panelHeight = panel.getBoundingClientRect().height;
    var bodyHeight = body && body.getBoundingClientRect().height;
    if (!bodyHeight || !panelHeight) return 380;
    return Math.max(360, Math.ceil(panelHeight - bodyHeight + minimumBodyHeight));
  }

  function updateStackLayout() {
    var stacked = window.matchMedia && window.matchMedia('(max-width: 900px)').matches;
    if (fullscreenMode()) {
      workspace.classList.remove('md-wt-stack-fit', 'md-wt-stack-scroll');
      return;
    }

    var viewportHeight = window.visualViewport && window.visualViewport.height || window.innerHeight;
    var topbar = document.querySelector('#app-topbar');
    var main = workspace.parentElement;
    var footer = document.querySelector('.app-bottom');
    var mainStyle = main && window.getComputedStyle(main);
    var reserved = (topbar ? topbar.getBoundingClientRect().height : 0)
      + (mainStyle ? parseFloat(mainStyle.paddingTop) + parseFloat(mainStyle.paddingBottom) : 0);
    if (footer) reserved += footer.getBoundingClientRect().height;
    var available = Math.max(0, Math.floor(viewportHeight - reserved));
    workspace.style.setProperty('--md-wt-available-height', available + 'px');
    if (!stacked) {
      workspace.classList.remove('md-wt-stack-fit', 'md-wt-stack-scroll');
      return;
    }
    var editorMinimum = stackPanelMinimum(editorPanel, '.cm-editor, #markdown', 180);
    var previewMinimum = stackPanelMinimum(previewPanel, '.preview-surface', 150);
    var minimum = Math.max(editorMinimum, previewMinimum);
    var fits = available >= minimum * 2 + 32;

    workspace.style.setProperty('--md-wt-stack-fit-height', available + 'px');
    workspace.style.setProperty('--md-wt-stack-panel-height', Math.max(minimum, available) + 'px');
    workspace.classList.toggle('md-wt-stack-fit', fits);
    workspace.classList.toggle('md-wt-stack-scroll', !fits);
  }

  function scheduleStackLayout() {
    if (stackLayoutFrame) return;
    stackLayoutFrame = window.requestAnimationFrame(function () {
      stackLayoutFrame = 0;
      updateStackLayout();
    });
  }

  function observeStackLayout() {
    updateStackLayout();
    window.addEventListener('resize', scheduleStackLayout);
    window.addEventListener('orientationchange', scheduleStackLayout);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleStackLayout);
    if (window.ResizeObserver) {
      var observer = new window.ResizeObserver(scheduleStackLayout);
      var topbar = document.querySelector('#app-topbar');
      var footer = document.querySelector('.app-bottom');
      if (topbar) observer.observe(topbar);
      if (footer) observer.observe(footer);
      [editorPanel, previewPanel].forEach(function (panel) {
        Array.from(panel.children).forEach(function (child) {
          if (!child.classList.contains('cm-editor') && child.getAttribute('id') !== 'markdown'
            && !child.classList.contains('preview-surface')) observer.observe(child);
        });
      });
    }
  }

  // ---------------------------------------------------------------- 分隔条
  function buildDivider() {
    divider = make('div', {
      class: 'md-wt-divider', role: 'separator', tabindex: '0',
      'aria-orientation': 'vertical', 'aria-label': '调整编辑区与预览区宽度',
      'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '50',
      'aria-valuetext': '编辑区 50%',
    });
    workspace.insertBefore(divider, previewPanel);
    syncInput = buildSyncButton();
    syncInput.className += ' md-panel-sync';
    workspace.appendChild(syncInput);

    divider.addEventListener('pointerdown', function (event) {
      if (fullscreenMode()) return;
      dragging = true;
      try { divider.setPointerCapture(event.pointerId); } catch (e) { /* 忽略 */ }
      divider.classList.add('md-wt-dragging');
      event.preventDefault();
    });
    divider.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      var rect = workspace.getBoundingClientRect();
      var offset = workspace.classList.contains('panels-reversed') ? rect.right - event.clientX : event.clientX - rect.left;
      var width = clamp(offset, MIN_EDITOR, rect.width - MIN_PREVIEW - DIVIDER);
      applyWidth(width, rect.width, true);
    });
    function stopDrag(event) {
      if (!dragging) return;
      dragging = false;
      try { divider.releasePointerCapture(event.pointerId); } catch (e) { /* 忽略 */ }
      divider.classList.remove('md-wt-dragging');
    }
    divider.addEventListener('pointerup', stopDrag);
    divider.addEventListener('pointercancel', stopDrag);
    divider.addEventListener('keydown', function (event) {
      var rect = workspace.getBoundingClientRect();
      var current = currentWidth(rect);
      var step = workspace.classList.contains('panels-reversed') ? -24 : 24;
      if (event.key === 'ArrowLeft') { applyWidth(current - step, rect.width, true); event.preventDefault(); }
      else if (event.key === 'ArrowRight') { applyWidth(current + step, rect.width, true); event.preventDefault(); }
      else if (event.key === 'Home') { applyWidth(MIN_EDITOR, rect.width, true); event.preventDefault(); }
      else if (event.key === 'End') { applyWidth(rect.width - MIN_PREVIEW - DIVIDER, rect.width, true); event.preventDefault(); }
    });
  }

  function currentWidth(rect) {
    var editorRect = editorPanel.getBoundingClientRect();
    return editorRect.width || (MIN_EDITOR + MIN_PREVIEW) / 2;
  }

  function applyWidth(width, containerWidth, persist) {
    var bounded = clamp(Math.round(width), MIN_EDITOR, Math.max(MIN_EDITOR, containerWidth - MIN_PREVIEW - DIVIDER));
    workspace.style.setProperty('--md-wt-editor-width', bounded + 'px');
    ratio = containerWidth > 0 ? bounded / containerWidth : null;
    var percent = containerWidth > 0 ? Math.round((bounded / containerWidth) * 100) : 0;
    divider.setAttribute('aria-valuenow', String(percent));
    divider.setAttribute('aria-valuetext', '编辑区 ' + percent + '%');
    if (persist && ratio != null) writeStore(RATIO_KEY, ratio.toFixed(4));
  }

  function restoreRatio() {
    var stored = parseFloat(readStore(RATIO_KEY));
    if (!Number.isFinite(stored) || stored <= 0.1 || stored >= 0.9) return;
    var rect = workspace.getBoundingClientRect();
    if (rect.width <= 0) { ratio = stored; return; }
    applyWidth(stored * rect.width, rect.width, false);
  }

  // ---------------------------------------------------------------- 全屏（Markdown / 预览）
  // 两种全屏共用页面外框，只切换工作区状态类，互斥，
  // 且不触碰 iframe 的 srcdoc 或编辑器实例，因此进出全屏都不重载、不丢状态。
  function nextFullscreenMode(current, requested) {
    return current === requested ? null : requested;
  }

  function fullscreenMode() {
    if (workspace.classList.contains(FOCUS_CLASS)) return 'editor';
    if (workspace.classList.contains(PREVIEW_FOCUS_CLASS)) return 'preview';
    return null;
  }

  function applyFullscreen(mode) {
    if (window.mdWindowMode && (window.mdWindowMode.active || window.mdWindowMode.busy)) { window.mdWindowMode.exit(); return; }
    if (mode === fullscreenMode()) return;
    var id = ++layoutRevision;
    clearTimeout(cursorTimer);
    suppressUntil = Date.now() + 1000;
    if (fullscreenMode() !== 'preview' && hasEditor() && window.mdEditor.captureViewport) lastEditorAnchor = window.mdEditor.captureViewport();
    var anchor = lastEditorAnchor;
    pendingLayout = { id: id, mode: mode, previous: fullscreenMode(), anchor: anchor };
    if (previewFrame && previewFrame.contentWindow) {
      postPreview({ type: 'md2pdf-capture-position', id: id });
      setTimeout(function () { finishFullscreen(id, null); }, 150);
    } else finishFullscreen(id, null);
  }

  var splitViewScrollTop = 0;
  function finishFullscreen(id, position) {
    if (!pendingLayout || pendingLayout.id !== id) return;
    var pending = pendingLayout;
    pendingLayout = null;
    if (pending.previous !== 'editor' && position) lastPreviewPosition = position;
    position = pending.previous === 'editor' ? lastPreviewPosition : position;
    var mode = pending.mode;
    var page = workspace.closest('.app-page-scroll');
    if (page && !pending.previous && mode) splitViewScrollTop = page.scrollTop;
    var editorOn = mode === 'editor';
    var previewOn = mode === 'preview';
    workspace.classList.toggle(FOCUS_CLASS, editorOn);
    workspace.classList.toggle(PREVIEW_FOCUS_CLASS, previewOn);
    updateStackLayout();
    if (page && pending.previous && !mode) page.scrollTop = splitViewScrollTop;
    if (editorFullscreenBtn) {
      editorFullscreenBtn.setAttribute('aria-pressed', String(editorOn));
      editorFullscreenBtn.textContent = '';
      editorFullscreenBtn.appendChild(fullscreenIcon(editorOn));
      editorFullscreenBtn.setAttribute('aria-label', editorOn ? '退出全屏' : 'Markdown 全屏写作');
      editorFullscreenBtn.title = editorOn ? '退出全屏（Esc）' : '全屏写作（Esc 退出）';
    }
    if (previewFullscreenBtn) {
      previewFullscreenBtn.setAttribute('aria-pressed', String(previewOn));
      previewFullscreenBtn.textContent = '';
      previewFullscreenBtn.appendChild(fullscreenIcon(previewOn));
      previewFullscreenBtn.setAttribute('aria-label', previewOn ? '退出全屏' : '预览全屏');
      previewFullscreenBtn.title = previewOn ? '退出全屏（Esc）' : '全屏预览（Esc 退出）';
    }
    updatePanelModeButtons();
    independentButtons.forEach(function (button) { button.hidden = !!mode; });
    if (editorOn) focusEditor();
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      if (id !== layoutRevision) return;
      updatePanelGrids();
      measureEditor();
      if (pending.anchor && window.mdEditor.restoreViewport) window.mdEditor.restoreViewport(pending.anchor);
      if (position && Number.isSafeInteger(position.revision) && window.mdPreviewController && position.revision !== window.mdPreviewController.state().previewRevision) position = null;
      if (syncInput && syncInput.checked && outlineAnchor !== null) {
        window.mdEditor.revealPosition(outlineAnchor, 0, false);
        postContentLocate(outlineAnchor, outlineAnchor, 'outline', 0, true);
        return;
      }
      // The hidden editor could not measure this range at its final viewport size.
      if (syncInput && syncInput.checked && mode !== 'preview' && previewSelection) {
        window.mdEditor.revealPosition(previewSelection.from, previewSelection.ratio, false);
        window.mdEditor.highlightRange(previewSelection.from, previewSelection.to);
        if (position) {
          postPreview({ type: 'md2pdf-restore-position', position: position });
          postPreview({ type: 'md2pdf-restore-selection', revision: position.revision, selection: position.selection, highlight: position.highlight });
        }
        return;
      }
      // A layout change must not replace a user's selection with the old cursor.
      if (position && ((position.selection && position.selection.anchor !== position.selection.focus) || position.highlight)) {
        postPreview({ type: 'md2pdf-restore-position', position: position });
        postPreview({ type: 'md2pdf-restore-selection', revision: position.revision, selection: position.selection, highlight: position.highlight });
        return;
      }
      // 同步开启时，退出写作全屏以最新光标为准，不能恢复旧预览锚点。
      var followsCursor = syncInput && syncInput.checked && (pending.previous !== 'preview' || pending.mode === 'editor');
      if (!followsCursor && position && previewFrame.contentWindow) postPreview({ type: 'md2pdf-restore-position', position: position });
      if (syncInput && syncInput.checked) {
        if (position && pending.previous === 'preview' && pending.mode !== 'editor' && Number.isSafeInteger(position.from) && typeof window.mdEditor.revealPosition === 'function') {
          window.mdEditor.revealPosition(position.from, position.anchorRatio, false);
        } else if (position && Number.isSafeInteger(position.line) && position.line > 0 && pending.previous === 'preview' && pending.mode !== 'editor') {
          window.mdEditor.goToLine(position.line);
        } else if (pending.previous !== 'preview' || pending.mode === 'editor' || !position || !position.line) locateCurrentCursor(true);
      }
    }); });
  }

  function toggleFullscreen(mode) {
    applyFullscreen(nextFullscreenMode(fullscreenMode(), mode));
  }

  function fullscreenIcon(shrink) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'btn-icon');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', shrink ? 'M3.5 7.5h4v-4M16.5 7.5h-4v-4M3.5 12.5h4v4M16.5 12.5h-4v4' : 'M7.5 3.5H4.5v3M12.5 3.5h3v3M7.5 16.5H4.5v-3M12.5 16.5h3v-3');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function makeFullscreenButton(label, title) {
    var button = make('button', { type: 'button', class: 'icon-button', 'data-panel-fullscreen': '', 'aria-pressed': 'false', 'aria-label': label, title: title });
    button.appendChild(fullscreenIcon());
    return button;
  }

  function fileStatus(message, error, group = 'open') {
    window.mdStatus?.set('editor', group, message, {
      level: error ? 'error' : 'success'
    });
  }

  function makeFileButton(label, icon, action) {
    var button = make('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label });
    button.appendChild(iconSvg(icon));
    if (icon === 'save' || icon === 'open') button.title = label + '（' + (IS_MAC ? '⌘' : 'Ctrl+') + (icon === 'save' ? 'S' : 'O') + '）';
    button.addEventListener('click', action);
    return button;
  }

  function buildFileButtons(actions) {
    var input = make('input', { type: 'file', accept: '.md,.markdown,.mdown,text/markdown,text/plain', hidden: '' });
    openMarkdownInput = input;
    actions.appendChild(input);
    input.addEventListener('change', async function () {
      var file = input.files && input.files[0];
      input.value = ''; // 允许再次打开同一文件。
      if (!file) return;
      if (!/\.(md|markdown|mdown)$/i.test(file.name)) { fileStatus('请选择 Markdown 文件（.md）。', true); return; }
      try {
        var text = await file.text();
        if (!window.mdEditor || typeof window.mdEditor.setValue !== 'function') throw new Error('editor unavailable');
        text = text.replace(/^\uFEFF/, '');
        if (window.mdDrafts) await window.mdDrafts.openFile(text, file.name);
        else if (!window.mdOpenFallbackDocument?.({md:text, filename:file.name, opts:{}})) return;
        if (fullscreenMode() !== 'preview') focusEditor();
        fileStatus('已从本地打开 Markdown。', false);
      } catch (e) { fileStatus('无法读取 Markdown 文件，请重试。', true); }
    });
    function makeOpenButton() {
      var button = makeFileButton('打开 Markdown', 'open', function () {
        if (window.mdDrafts) window.mdDrafts.openMenu(button, input).catch(function (error) { fileStatus('无法打开本地草稿，请重试。', true); });
        else input.click();
      });
      return button;
    }
    actions.appendChild(makeOpenButton());
    var previewToolbar = previewPanel.querySelector('.preview-toolbar');
    if (previewToolbar) {
      var previewOpen = makeOpenButton();
      previewOpen.setAttribute('id', 'preview-open-markdown');
      previewToolbar.insertBefore(previewOpen, previewToolbar.firstChild);
    }
  }

  async function saveMarkdown() {
    if (!window.mdEditor || typeof window.mdEditor.getValue !== 'function') return;
    try {
      var text = window.mdEditor.getValue();
      var files = await import('./editor-files.mjs');
      var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
      var name = files.markdownDownloadName(text, new Date(), queryWorkspace('#options')?.elements.type?.value || '');
      if (window.mdAppShell && window.mdAppShell.offerFile(new File([blob], name, { type: blob.type }))) {
        fileStatus('Markdown 已生成，请选择保存或分享。', false, 'save');
        return;
      }
      var url = URL.createObjectURL(blob);
      var link = make('a', { href: url, download: name });
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      fileStatus('Markdown 下载已开始。', false, 'save');
    } catch {
      fileStatus('保存 Markdown 失败，请重试。', true, 'save');
    }
  }

  // 在两侧 panel-heading 的动作区注入全屏按钮：Markdown 侧位于最右，
  // 预览侧追加在下载按钮之后，全屏始终位于该栏最右。
  function updatePanelModeButtons() {
    var mode = fullscreenMode();
    if (window.mdWindowMode && window.mdWindowMode.active) {
      [editorModeBtn, previewModeBtn].forEach(function (button) { if (button) { button.title = '交换编辑与预览窗口'; button.setAttribute('aria-label', button.textContent + '：' + button.title); } });
      return;
    }
    if (editorModeBtn) editorModeBtn.title = mode ? '切换到预览' : '交换面板位置';
    if (previewModeBtn) previewModeBtn.title = mode ? '切换到 Markdown' : '交换面板位置';
    if (editorModeBtn) editorModeBtn.setAttribute('aria-label', 'Markdown（M）：' + editorModeBtn.title);
    if (previewModeBtn) previewModeBtn.setAttribute('aria-label', '预览（P）：' + previewModeBtn.title);
  }

  function switchPanelMode() {
    if (window.mdWindowMode && window.mdWindowMode.active) { window.mdWindowMode.swap(); return; }
    var mode = fullscreenMode();
    if (mode) { applyFullscreen(mode === 'editor' ? 'preview' : 'editor'); return; }
    var anchor = hasEditor() && window.mdEditor.captureViewport ? window.mdEditor.captureViewport() : null;
    if (!isNarrow()) {
      var rect = workspace.getBoundingClientRect();
      applyWidth(currentWidth(rect), rect.width, false);
    }
    workspace.classList.toggle('panels-reversed');
    requestAnimationFrame(function () {
      updatePanelGrids();
      measureEditor();
      if (anchor && window.mdEditor.restoreViewport) window.mdEditor.restoreViewport(anchor);
    });
  }

  function buildPanelModeButtons() {
    function attach(panel, text) {
      var heading = panel.querySelector('h2');
      if (!heading) return null;
      var button = make('button', { type: 'button', class: 'md-panel-mode' }, text);
      button.addEventListener('pointerdown', function (event) { event.preventDefault(); });
      button.addEventListener('click', switchPanelMode);
      heading.setAttribute('aria-label', text === 'M' ? 'Markdown' : '预览');
      heading.textContent = '';
      heading.appendChild(button);
      return button;
    }
    editorModeBtn = attach(editorPanel, 'M');
    previewModeBtn = attach(previewPanel, 'P');
    updatePanelModeButtons();
  }

  function buildFullscreenButtons() {
    var editorHeading = editorPanel.querySelector('.panel-heading');
    var previewHeading = previewPanel.querySelector('.panel-heading');
    var editorActions = editorHeading && editorHeading.querySelector('.panel-actions');
    var previewActions = previewHeading && previewHeading.querySelector('.panel-actions');

    editorFullscreenBtn = makeFullscreenButton('Markdown 全屏写作', '全屏写作（Esc 退出）');
    editorFullscreenBtn.addEventListener('click', function () { toggleFullscreen('editor'); });
    if (editorActions) {
      var saveButton = makeFileButton('保存 Markdown', 'save', function (activation) {
        if (saveButton._closeSaveMenu) { saveButton._closeSaveMenu(true); return; }
        var doc = saveButton.ownerDocument, menu = doc.createElement('div'), timer;
        function cancelClose() { clearTimeout(timer); }
        function scheduleClose(event) { if (event.pointerType !== 'mouse') return; cancelClose(); timer = setTimeout(function () { closeMenu(false); }, 300); }
        function previewLeave() { cancelClose(); timer = setTimeout(function () { closeMenu(false); }, 300); }
        document.addEventListener('md-preview-pointer-enter', previewLeave);
        function closeMenu(restore) { cancelClose(); document.removeEventListener('md-preview-pointer-enter', previewLeave); saveButton._closeSaveMenu = null; saveButton.setAttribute('aria-expanded', 'false'); menu.remove(); doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', escape, true); saveButton.removeEventListener('pointerleave', scheduleClose); saveButton.removeEventListener('pointerenter', cancelClose); if (restore) saveButton.focus(); }
        function outside(event) { if (!menu.contains(event.target) && event.target !== saveButton) closeMenu(false); }
        function escape(event) { if (event.key === 'Escape' && (menu.contains(event.target) || event.target === saveButton)) { event.preventDefault(); event.stopPropagation(); closeMenu(true); } }
        menu.className = 'md-drafts-menu md-action-menu'; menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', '保存 Markdown');
        [['保存到本地', IS_MAC ? '⌘S' : 'Ctrl+S', saveMarkdown], ['保存到 OneDrive', IS_MAC ? '⌥⌘S' : 'Ctrl+Alt+S', function () { return window.mdOneDriveAction('save'); }]].forEach(function (item) {
          var choice = window.mdUi.actionChoice(doc, item[0], item[1]);
          choice.addEventListener('click', function () { closeMenu(true); item[2](); }); menu.appendChild(choice);
        });
        menu.addEventListener('keydown', function (event) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(true); } });
        menu.addEventListener('pointerenter', cancelClose); menu.addEventListener('pointerleave', scheduleClose);
        saveButton.addEventListener('pointerenter', cancelClose); saveButton.addEventListener('pointerleave', scheduleClose);
        doc.body.appendChild(menu); saveButton._closeSaveMenu = closeMenu;
        saveButton.setAttribute('aria-expanded', 'true');
        var rect = saveButton.getBoundingClientRect(), view = doc.defaultView.visualViewport, left = view?.offsetLeft || 0, top = view?.offsetTop || 0, width = view?.width || doc.defaultView.innerWidth, height = view?.height || doc.defaultView.innerHeight;
        menu.style.maxWidth = Math.max(0, width - 16) + 'px'; menu.style.maxHeight = Math.max(0, height - 16) + 'px';
        menu.style.left = Math.max(left + 8, Math.min(rect.right - menu.offsetWidth, left + width - menu.offsetWidth - 8)) + 'px';
        menu.style.top = Math.max(top + 8, Math.min(rect.bottom + 4, top + height - menu.offsetHeight - 8)) + 'px';
        doc.addEventListener('pointerdown', outside, true); doc.addEventListener('keydown', escape, true);
        if (activation.detail === 0) { menu.tabIndex = -1; menu.focus({ preventScroll: true }); }
      });
      saveButton.setAttribute('aria-haspopup', 'dialog');
      saveButton.setAttribute('aria-expanded', 'false');
      editorActions.appendChild(saveButton);
      editorActions.appendChild(editorFullscreenBtn);
    }
    var privacySave = document.querySelector('#privacy-save');
    if (privacySave) privacySave.addEventListener('click', saveMarkdown);

    previewFullscreenBtn = makeFullscreenButton('预览全屏', '全屏预览（Esc 退出）');
    previewFullscreenBtn.addEventListener('click', function () { toggleFullscreen('preview'); });
    if (previewActions) previewActions.appendChild(previewFullscreenBtn);
    var download = document.querySelector('#download');
    if (download) download.title = '打印或下载 PDF';
    applyFullscreen(null); // 同步按钮初始 aria-pressed / title
  }

  function buildIndependentWindows() {
    if (!window.mdIndependentWorkspace) return;
    window.mdWindowMode = window.mdIndependentWorkspace.create({
      workspace: workspace, editorPanel: editorPanel, previewPanel: previewPanel, preview: previewFrame,
      beforeMove: function () { closeBasicMenu(false); },
      floating: function () { return [basicMenu]; },
      onError: function (message) {
        window.mdStatus?.set('preview', 'independent', '无法打开独立窗口。', {level:'error'});
      },
      onLayout: function () {
        updatePanelGrids(); measureEditor();
        requestAnimationFrame(function () { updatePanelGrids(); measureEditor(); });
      },
      onMode: function (state) {
        if (state.active) window.mdStatus?.set('preview', 'independent', '');
        [editorFullscreenBtn, previewFullscreenBtn].forEach(function (button, index) {
          if (!button) return;
          button.disabled = state.busy && !state.active;
          button.textContent = ''; button.appendChild(fullscreenIcon(state.active));
          button.setAttribute('aria-label', state.active ? '退出全屏' : index === 0 ? 'Markdown 全屏写作' : '预览全屏');
          button.setAttribute('aria-pressed', String(state.active));
          button.title = state.active ? '退出全屏（Esc）' : index === 0 ? '全屏写作（Esc 退出）' : '全屏预览（Esc 退出）';
        });
        independentButtons.forEach(function (button) { button.hidden = state.active || state.busy || !!fullscreenMode(); });
        [editorModeBtn, previewModeBtn].forEach(function (button) { if (button) button.disabled = state.busy; });
        updatePanelModeButtons();
      }
    });
    [editorPanel, previewPanel].forEach(function (panel, index) {
      var button = make('button', { type: 'button', class: 'icon-button', 'data-panel-independent': index === 0 ? 'editor' : 'preview', 'aria-label': '独立窗口', title: '将' + (index === 0 ? 'Markdown' : '预览') + '移到独立窗口' });
      var svg = document.createElementNS(SVG_NS, 'svg'); svg.setAttribute('class', 'btn-icon'); svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.4'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
      var path = document.createElementNS(SVG_NS, 'path'); path.setAttribute('d', 'M11 3.5h5.5V9M16 4l-7 7M7 4.5H4.5v11h11V13'); svg.appendChild(path); button.appendChild(svg);
      button.addEventListener('click', function () { window.mdWindowMode.open(index === 0 ? 'editor' : 'preview'); });
      panel.querySelector('[data-panel-fullscreen]').before(button);
      independentButtons.push(button);
    });
  }

  // 专注模式与单面板全屏相互独立；复用原工具条以保留全部操作和状态。
  function buildFocusMode() {
    var entries = [editorPanel, previewPanel].map(function (panel) {
      var heading = panel.querySelector('.panel-heading'), actions = heading.querySelector('.panel-actions');
      var bar = panel.querySelector('.md-wt-toolbar, .preview-toolbar');
      var placeholder = document.createComment('toolbar position');
      bar.before(placeholder);
      var focus = make('button', { type: 'button', class: 'icon-button md-focus-toggle', 'aria-label': '进入专注模式', 'aria-pressed': 'false', title: '进入专注模式' });
      var svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'btn-icon'); svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.4'); svg.setAttribute('stroke-linecap', 'round');
      var path = document.createElementNS(SVG_NS, 'path'); path.setAttribute('d', 'M3.5 7V4h3M13.5 4h3v3M16.5 13v3h-3M6.5 16h-3v-3M8 10h4'); svg.appendChild(path); focus.appendChild(svg);
      actions.insertBefore(focus, panel.querySelector('[data-panel-fullscreen]'));
      var launcher = make('button', { type: 'button', class: 'icon-button md-focus-tools', 'aria-label': '工具栏', 'aria-expanded': 'false', 'aria-haspopup': 'true', title: '工具栏', hidden: '' });
      launcher.appendChild(iconSvg('toolbarPanel')); heading.querySelector('h2').appendChild(launcher);
      var popup = make('div', { class: 'md-focus-popup', hidden: '' }); panel.appendChild(popup);
      function closeMenu() {
        popup.hidden = true; launcher.setAttribute('aria-expanded', 'false');
        bar.querySelectorAll('.md-wt-basic-menu:not([hidden])').forEach(function (menu) { menu.hidden = true; menu.parentElement.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'false'); });
        bar.querySelectorAll('details[open]').forEach(function (details) { details.open = false; });
        bar.querySelectorAll('[aria-expanded="true"][aria-controls]').forEach(function (button) { var menu = button.ownerDocument.getElementById(button.getAttribute('aria-controls')); if (menu) menu.dispatchEvent(new Event('md-toolbar-dismiss')); });
      }
      function position() {
        var r = launcher.getBoundingClientRect(), view = launcher.ownerDocument.defaultView;
        popup.style.left = Math.max(4, Math.min(r.left, view.innerWidth - popup.offsetWidth - 4)) + 'px';
        popup.style.top = Math.min(r.bottom + 4, view.innerHeight - 40) + 'px';
        popup.style.maxHeight = Math.max(40, view.innerHeight - r.bottom - 8) + 'px';
      }
      launcher.addEventListener('click', function () { if (!popup.hidden) { closeMenu(); return; } popup.hidden = false; launcher.setAttribute('aria-expanded', 'true'); position(); });
      focus.addEventListener('click', function () { setFocus(!workspace.classList.contains('md-focus-mode')); });
      var leaveTimer;
      function cancel() { clearTimeout(leaveTimer); }
      function leave(event) { if (event.pointerType !== 'mouse' || event.buttons) return; cancel(); leaveTimer = setTimeout(closeMenu, 300); }
      launcher.addEventListener('pointerenter', cancel); launcher.addEventListener('pointerleave', leave);
      popup.addEventListener('pointerenter', cancel); popup.addEventListener('pointerleave', function (event) {
        var target = event.relatedTarget;
        if (target && (popup.contains(target) || launcher.contains(target) || owned(target))) return;
        leave(event);
      });
      function owned(target) { return Array.from(bar.querySelectorAll('[aria-expanded="true"][aria-controls]')).some(function (button) { var menu = button.ownerDocument.getElementById(button.getAttribute('aria-controls')); return menu && !menu.hidden && menu.contains(target); }); }
      onWorkspaceDOM('pointermove', function (event) { if (!popup.hidden && event.pointerType === 'mouse' && owned(event.target)) cancel(); }, true);
      onWorkspaceDOM('md-preview-pointer-enter', function () { if (!popup.hidden) { cancel(); leaveTimer = setTimeout(closeMenu, 300); } });
      onWorkspaceDOM('pointerdown', function (event) {
        if (popup.hidden || popup.contains(event.target) || launcher.contains(event.target) || owned(event.target)) return;
        closeMenu();
      }, true);
      onWorkspaceDOM('keydown', function (event) { if (!popup.hidden && event.key === 'Escape' && !event.target.closest('.md-wt-basic-menu:not([hidden]), details[open]')) { event.preventDefault(); closeMenu(); launcher.focus(); } });
      return { bar: bar, placeholder: placeholder, focus: focus, launcher: launcher, popup: popup, close: closeMenu };
    });
    function setFocus(enabled) {
      entries.forEach(function (entry) {
        entry.close(); entry.launcher.hidden = !enabled;
        entry.focus.setAttribute('aria-pressed', String(enabled));
        entry.focus.title = enabled ? '退出专注模式' : '进入专注模式';
        entry.focus.setAttribute('aria-label', entry.focus.title);
        if (enabled) entry.popup.appendChild(entry.bar); else entry.placeholder.after(entry.bar);
      });
      workspace.classList.toggle('md-focus-mode', enabled);
      document.body.classList.toggle('md-focus-mode', enabled);
      document.dispatchEvent(new Event('md-focus-change'));
      updatePanelGrids(); scheduleStackLayout();
      requestAnimationFrame(function () { measureEditor(); updatePanelGrids(); });
    }
  }

  // ---------------------------------------------------------------- 位置桥接
  function locateCurrentCursor(instant) {
    if (!hasEditor() || !previewFrame || !previewFrame.contentWindow) return;
    if (typeof window.mdEditor.getCursorPosition === 'function') {
      var selection = window.mdEditor.getSelection();
      var cursor = window.mdEditor.getCursorPosition();
      postContentLocate(selection.from === selection.to ? cursor : selection.from, selection.to, 'cursor', .3, instant);
      return;
    }
    var line;
    try { line = window.mdEditor.getCursorLine(); } catch (e) { return; }
    if (!Number.isFinite(line)) return;
    postLocate(line, instant);
  }

  function postLocate(line, instant) {
    if (!previewFrame || !previewFrame.contentWindow) return;
    try { postPreview({ type: 'md2pdf-locate', line: line, instant: instant === true }); }
    catch (e) { /* 跨源异常忽略 */ }
  }

  function postContentLocate(from, to, reason, ratio, instant) {
    document.dispatchEvent(new CustomEvent('md-preview-locate', { detail: { from: from, to: to, reason: reason, ratio: ratio, instant: instant === true } }));
  }

  function onEditorScroll(event) {
    if (!ready || !syncInput || !syncInput.checked) return;
    var anchor = event.detail;
    if (!anchor || anchor.user !== true || !Number.isSafeInteger(anchor.from)) return;
    outlineAnchor = null;
    previewSelection = null;
    if (fullscreenMode()) return;
    suppressUntil = 0; // Explicit editor scrolling takes ownership immediately.
    clearTimeout(cursorTimer);
    postContentLocate(anchor.from, anchor.from, 'scroll', anchor.ratio, true);
  }

  function onPreviewContentSource(event) {
    var source = event.detail;
    if (!hasEditor() || !source || !Number.isSafeInteger(source.from)) return;
    if (source.reason !== 'activate' && (!syncInput || !syncInput.checked || fullscreenMode() === 'editor')) return;
    if (source.reason === 'outline') { outlineAnchor = source.from; previewSelection = null; }
    if (source.reason === 'selection') previewSelection = source.to > source.from ? {from:source.from,to:source.to,ratio:source.ratio} : null;
    else if (source.reason === 'scroll' || source.reason === 'activate' || (source.reason === 'selection' && source.to > source.from)) outlineAnchor = null;
    suppressUntil = Date.now() + 600;
    clearTimeout(cursorTimer);
    if (source.reason === 'selection' && source.from === source.to) { window.mdEditor.highlightRange(source.from, source.to); return; }
    if (source.reason === 'activate') window.mdEditor.goToPosition(source.from, source.ratio);
    else window.mdEditor.revealPosition(source.from, source.reason === 'outline' ? 0 : source.ratio, false);
    if (source.reason === 'selection' && Number.isSafeInteger(source.to)) window.mdEditor.highlightRange(source.from, source.to);
  }

  function onEditorOutline(event) {
    if (!hasEditor() || !event.detail || !Number.isSafeInteger(event.detail.line)) return;
    var lines = window.mdEditor.getValue().split('\n');
    var line = event.detail.line;
    if (line < 1 || line > lines.length) return;
    var from = lines.slice(0, line - 1).reduce(function (sum, text) { return sum + text.length + 1; }, 0);
    suppressUntil = Date.now() + 600;
    clearTimeout(cursorTimer);
    window.mdEditor.revealPosition(from, 0, false);
    previewSelection = null;
    outlineAnchor = syncInput && syncInput.checked ? from : null;
    if (syncInput && syncInput.checked) postContentLocate(from, from, 'outline', 0, true);
  }

  function onCursor(event) {
    if (!ready || !syncInput || !syncInput.checked) return;
    if (fullscreenMode() === 'editor' && !(event.detail && event.detail.from < event.detail.to)) { if (Date.now() >= suppressUntil) previewSelection = null; outlineAnchor = null; return; }
    if (Date.now() < suppressUntil && !(event.detail && event.detail.from < event.detail.to)) return; // A new source selection takes ownership immediately.
    var line = event.detail && event.detail.line;
    if (!Number.isFinite(line)) return;
    outlineAnchor = null;
    clearTimeout(cursorTimer);
    if (event.detail.from < event.detail.to) {
      previewSelection = null;
      lastPreviewPosition = null; // A new source range supersedes the saved preview selection.
      locateCurrentCursor(true);
      return;
    }
    cursorTimer = setTimeout(function () { locateCurrentCursor(); }, CURSOR_DEBOUNCE);
  }

  function onPreviewSource(event) {
    if (!hasEditor()) return;
    var line = event.detail && event.detail.line;
    if (!Number.isFinite(line) || line < 1) return;
    suppressUntil = Date.now() + 600;
    try { window.mdEditor.goToLine(line); } catch (e) { return; }
    focusEditor();
  }

  // ---------------------------------------------------------------- 快捷键
  function inEditorTarget(target) {
    if (!target || !target.closest) return false;
    // 基础格式面板属于编辑器上下文：焦点在菜单里时快捷键仍作用于编辑器选区。
    if (target.closest('.md-wt-basic-menu')) return true;
    if (target.closest('.md-wt-toolbar, .md-wt-details')) return false;
    var tag = (target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'SELECT') return false;
    if (tag === 'TEXTAREA') return target.id === 'markdown';
    return !!target.closest('.editor-panel');
  }

  // 物理键位判定：Shift 会改变 event.key（US 布局 ⇧7 → '&'、⇧. → '>'），
  // 因此数字与句点优先用 event.code，保证 Mac / Windows 各布局都命中同一动作。
  function digitFromEvent(event) {
    var match = /^Digit([0-9])$/.exec(event.code || '');
    if (match) return match[1];
    var key = event.key || '';
    return key >= '0' && key <= '9' ? key : null;
  }

  // 快捷键动作映射：沿用 CodeMirror / 浏览器既有约定（Mod+B/I/K；撤销重做与查找由内核 keymap
  // 提供），新增组合都刻意避开浏览器 / 系统保留键（Mod+L/P/T/W、⇧⌘4/5 截图、Firefox ⇧⌘M 等）。
  function shortcutAction(event) {
    var alt = event.altKey;
    var shift = event.shiftKey;
    var key = (event.key || '').toLowerCase();
    if (!alt && !shift) {
      if (key === 'b') return 'bold';
      if (key === 'i') return 'italic';
      if (key === 'k') return 'link';
      return null;
    }
    if (alt && !shift) {
      if (key === 's') return 'strikethrough';
      if (key === 'e') return 'codeblock';
      if (key === 'm') return 'formula';
      var digit = digitFromEvent(event);
      return digit === '1' || digit === '2' || digit === '3' ? 'h' + digit : null;
    }
    if (shift && !alt) {
      var shiftDigit = digitFromEvent(event);
      if (shiftDigit === '7') return 'ul-dash';
      if (shiftDigit === '8') return 'ul-dash';
      if (shiftDigit === '9') return 'ol';
      if (key === 'e') return 'code';
      if (key === 'x') return 'inline-math';
      if (key === '.' || key === '>' || event.code === 'Period') return 'quote';
      return null;
    }
    return null;
  }

  function onKeydown(event) {
    if (event.defaultPrevented) return;
    var docAction = documentShortcut && documentShortcut(event);
    if (docAction) { event.preventDefault(); runDocumentAction(docAction); return; }
    if (event.isComposing || event.keyCode === 229) return;   // 输入法组合中不拦截
    if (event.key === 'Escape' && (event.target.closest('.md-action-menu') || event.target._closeSaveMenu || event.target._closePdfMenu)) return;
    if (event.key === 'Escape' && basicMenu && !basicMenu.hidden) { event.preventDefault(); closeBasicMenu(true); return; }
    if (event.key === 'Escape' && window.mdWindowMode && (window.mdWindowMode.active || window.mdWindowMode.busy)) { window.mdWindowMode.exit(); return; }
    if (event.key === 'Escape' && fullscreenMode()) { applyFullscreen(null); return; }
    if (event.getModifierState && event.getModifierState('AltGraph')) return;
    if (!IS_MAC && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (event.key || '').toLowerCase() === 'y' && inEditorTarget(event.target)) {
      event.preventDefault();
      runCommand('redo');
      return;
    }
    var mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    var action = shortcutAction(event);
    if (!action) return;
    if (!hasTools() || !inEditorTarget(event.target)) return;
    event.preventDefault();
    runInsert(action);
  }

  function runDocumentAction(action) {
    if (action === 'cloud-save') window.mdOneDriveAction('save');
    else if (action === 'save') saveMarkdown();
    else if (action === 'open' && openMarkdownInput) openMarkdownInput.click();
    else if (action === 'pdf') window.mdPrintDocument?.();
    else if (action === 'pdf-download') window.mdDownloadPdf?.();
  }
  window.addEventListener('message', function (event) {
    if (!previewFrame || event.source !== previewFrame.contentWindow || !event.data) return;
    if (event.data.type === 'md2pdf-position' && pendingLayout && event.data.id === pendingLayout.id) finishFullscreen(event.data.id, event.data.position);
    if (event.data.type === 'md2pdf-document-action' && ['save', 'open', 'pdf', 'pdf-download', 'cloud-save'].indexOf(event.data.action) >= 0) runDocumentAction(event.data.action);
  });

  // Escape in the sandboxed iframe cannot bubble into the parent document.
  document.addEventListener('md-preview-exit-fullscreen', function () {
    if (window.mdWindowMode && window.mdWindowMode.active) { window.mdWindowMode.exit(); return; }
    if (fullscreenMode() === 'preview') applyFullscreen(null);
  });

  var previewFormatMenu = null;
  function closePreviewFormatMenu() {
    if (previewFormatMenu) previewFormatMenu.remove();
    previewFormatMenu = null;
  }
  function openPreviewFormatMenu(event) {
    closePreviewFormatMenu();
    var data = event.detail;
    if (!Object.values(data?.available || {}).some(Boolean)) return;
    var menu = make('div', { class: 'md-quick-actions md-preview-format-menu', role: 'menu', 'aria-label': '预览格式', tabindex: '-1' });
    previewFormatMenu = menu;
    var row = make('div', { class: 'md-preview-format-row' });
    var paths = { bold: 'M7 4h6a4 4 0 010 8H7zm0 8h7a4 4 0 010 8H7z', italic: 'M10 4h8M6 20h8M15 4L9 20', strike: 'M5 12h14M17 6c-6-5-14 4-6 6 8 2 4 11-3 6' };
    [['bold', '粗体'], ['italic', '斜体'], ['strike', '删除线']].forEach(function (entry) {
      var button = make('button', { type: 'button', role: 'menuitem', 'aria-label': entry[1], title: entry[1] });
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', paths[entry[0]]); svg.appendChild(path);
      var source = Array.prototype.slice.call(document.querySelectorAll('button[aria-label]')).find(function (button) { return !menu.contains(button) && button.getAttribute('aria-label') === entry[1]; });
      source = source && source.querySelector('svg,img');
      button.appendChild(source ? source.cloneNode(true) : svg);
      button.disabled = !data.available || !data.available[entry[0]];
      button.addEventListener('click', function () {
        closePreviewFormatMenu();
        document.dispatchEvent(new CustomEvent('md-preview-format-apply', { detail: { revision: data.revision, mapped: data.mapped, position: data.position, format: entry[0] } }));
      });
      row.appendChild(button);
    });
    menu.appendChild(row);
    document.body.appendChild(menu);
    var viewport = window.visualViewport;
    var left = viewport ? viewport.offsetLeft : 0, top = viewport ? viewport.offsetTop : 0;
    var right = left + (viewport ? viewport.width : window.innerWidth), bottom = top + (viewport ? viewport.height : window.innerHeight);
    var x = Math.max(left + 4, Math.min(data.x, right - menu.offsetWidth - 4));
    var y = data.y - menu.offsetHeight - 8;
    if (y < top + 4) y = data.bottom + 8;
    menu.style.left = x + 'px';
    menu.style.top = Math.max(top + 4, Math.min(y, bottom - menu.offsetHeight - 4)) + 'px';
    menu.focus({ preventScroll: true });
    menu.addEventListener('keydown', function (key) {
      if (key.key === 'Escape') { key.preventDefault(); key.stopPropagation(); closePreviewFormatMenu(); previewFrame.focus({ preventScroll: true }); return; }
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(key.key)) return;
      var items = Array.prototype.slice.call(menu.querySelectorAll('button:not(:disabled)'));
      if (!items.length) return;
      key.preventDefault();
      var index = items.indexOf(document.activeElement);
      var forward = ['ArrowDown', 'ArrowRight'].includes(key.key);
      items[index < 0 ? (forward ? 0 : items.length - 1) : (index + (forward ? 1 : items.length - 1)) % items.length].focus({ preventScroll: true });
    });
  }
  document.addEventListener('md-preview-format-menu', openPreviewFormatMenu);
  document.addEventListener('md-editor-change', closePreviewFormatMenu);
  document.addEventListener('md-preview-selection-intent', closePreviewFormatMenu);
  onWorkspaceDOM('pointerdown', function (event) {
    if (previewFormatMenu && !previewFormatMenu.contains(event.target)) closePreviewFormatMenu();
  }, true);

  // ---------------------------------------------------------------- 事件装配
  function onReady() {
    if (ready) return;
    ready = true;
    setEnabled(true);
    applyMarkdownZoom(markdownZoom); // 编辑器就绪后套用当前缩放（含 textarea 兜底）
  }

  function wireEvents() {
    document.addEventListener('md-editor-ready', onReady);
    document.addEventListener('md-editor-change', function () { outlineAnchor = null; previewSelection = null; });
    document.addEventListener('md-editor-reset', function () { outlineAnchor = null; previewSelection = null; });
    window.addEventListener('md-preview-ready', function () {
      if (window.mdWindowMode && window.mdWindowMode.restoring) return;
      if (syncInput && syncInput.checked && fullscreenMode() !== 'editor') locateCurrentCursor();
    });
    document.addEventListener('md-editor-outline', onEditorOutline);
    document.addEventListener('md-preview-selection-intent', function () { clearTimeout(cursorTimer); suppressUntil = Date.now() + 600; });
    document.addEventListener('md-editor-cursor', onCursor);
    document.addEventListener('md-editor-scroll', onEditorScroll);
    document.addEventListener('md-preview-content-source', onPreviewContentSource);
    document.addEventListener('md-preview-source', onPreviewSource);
    document.addEventListener('md-document-type', function (event) {
      var type = event.detail && event.detail.type;
      if (typeof type === 'string' && type) { currentType = type; workspace.setAttribute('data-document-type', type); }
    });
    onWorkspaceDOM('keydown', onKeydown, true);
    // 预览就绪后重新下发当前缩放：iframe 重载会丢失状态；只接受预览窗口的消息。
    window.addEventListener('message', function (event) {
      if (!previewFrame || event.source !== previewFrame.contentWindow) return;
      if (!event.data) return;
      if (event.data.type === 'md2pdf-ready') {
        sendPreviewZoom();
      }
      else if (event.data.type === 'md2pdf-preview-zoom-state' && typeof event.data.zoom === 'number' && previewZoomControl) previewZoomControl.display(event.data.zoom);
    });
    function updateSearchButton() {
      var button = toolbar.querySelector('[aria-label="查找与替换"]');
      if (!button) return;
      var open = !!editorPanel.querySelector('.cm-search');
      button.setAttribute('aria-expanded', String(open));
      button.classList.toggle('is-active', open);
    }
    if (window.MutationObserver) new window.MutationObserver(updateSearchButton).observe(editorPanel, { childList: true, subtree: true });
    updateSearchButton();
    // 点击面板外部关闭「基础格式」面板；面板内部与触发器不触发。
    onWorkspaceDOM('click', function (event) {
      if (!basicMenu || basicMenu.hidden) return;
      var target = event && event.target;
      if (basicWrap && basicWrap.contains && target && basicWrap.contains(target)) return;
      closeBasicMenu(false);
    });
    // 点击预览 iframe（独立文档）不会冒泡到父文档：窗口失焦时同样关闭面板。
    window.addEventListener('blur', function () { closeBasicMenu(false); });
    window.addEventListener('resize', function () {
      if (basicMenu && !basicMenu.hidden) positionBasicMenu();
      if (ratio == null || isNarrow() || fullscreenMode()) return;
      var rect = workspace.getBoundingClientRect();
      applyWidth(ratio * rect.width, rect.width, false);
    });
    // 已有 API 时立即就绪（脚本加载晚于内核的情况）。
    if (hasEditor() || hasTools()) onReady();
  }

  buildToolbar();
  buildDivider();
  buildFullscreenButtons();
  buildPanelModeButtons();
  buildIndependentWindows();
  buildFocusMode();
  buildZoomControls();
  restoreRatio();
  wireEvents();
  observePanelGrids();
  setupOverflow(toolbar, editorPanel, true);
  setupOverflow(previewPanel.querySelector('.preview-toolbar'), previewPanel, false);
  observeStackLayout();
  setEnabled(ready);
})();
