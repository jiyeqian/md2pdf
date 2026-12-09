import { createOneDriveAuth, ONEDRIVE_UNCONFIGURED } from './onedrive-auth.mjs';
import { createOneDriveGraph, OneDriveError } from './onedrive-graph.mjs';
import { createCloudImages } from './onedrive-images.mjs';

export function formatOneDriveSize(size) {
  if (!Number.isSafeInteger(size) || size < 0) return '大小未知';
  if (size === 0) return '0 B · 空文件';
  if (size < 1024) return `${size} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = size / 1024, index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${Number(value.toFixed(1))} ${units[index]}`;
}

const cloudNameOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

export function orderOneDriveItems(values) {
  const ids = new Set();
  const timestamp = item => {
    const time = Date.parse(item.lastModifiedDateTime);
    return Number.isFinite(time) ? time : -Infinity;
  };
  return values.filter(item => !ids.has(item.id) && ids.add(item.id)).sort((a, b) =>
    Number(Boolean(b.folder)) - Number(Boolean(a.folder)) ||
    timestamp(b) - timestamp(a) ||
    cloudNameOrder.compare(a.name, b.name)
  );
}


export function initializeOneDrive() {
  let graph, auth, binding = null, busy = false, generation = 0;
  const current = () => window.mdDrafts?.current();
  const noticeLevel = (text, error) => error ? 'error' : /^请/.test(text) ? 'warning' : (text.endsWith('…') || /已取消|有未保存更改|操作进行中/.test(text)) ? 'info' : 'success';
  const status = (message, error = false) => {
    if (error) { listError = message; info = ''; }
    else info = message;
    renderCloud();
  };
  const cloudSidebars = new Map();
  let lastTarget = 'editor', wantOpen = false, preparing, connectionPromise, initializing = false, connecting = false;
  let rootId = '', folders = [], items = [], nextLink = '', loading = false, listError = '', info = '', retryPage = false, retryOpenItem = null;
  let listGeneration = 0, openGeneration = 0, visited = new Set(), mutationBusy = false;
  let infoTimer, imageError = '';
  function expireInfo() {
    clearTimeout(infoTimer);
    if (info && !loading && !mutationBusy && !info.endsWith('…')) { const shown = info; infoTimer = setTimeout(() => { if (info === shown) { info = ''; renderCloud(); } }, 4000); }
  }
  function addTooltip(button, label) { button.title = label; }
  let lastNotice = '';
  function clearRename(view) {
    view.closeRenameKey?.();
    view.renameId = '';
    view.renameDraft = '';
    view.inputFocus = null;
  }
  function beginRename(view, item) {
    for (const other of cloudSidebars.values()) {
      if (other === view || !other.renameId) continue;
      clearRename(other);
      renderCloud(other);
    }
    view.renameId = item.id;
    view.renameDraft = item.folder ? item.name : item.name.replace(/\.[^.]+$/, '');
    renderCloud(view);
    const input = view.cloudPane.querySelector('.md-cloud-rename input');
    input?.focus();
    input?.select();
  }
  function clearEditors(view) {
    view.closeMenu?.();
    clearRename(view);
    view.folderName = null;
  }
  function navigateFolders(path) {
    if (folders.at(-1)?.id === path.at(-1)?.id) return;
    for (const view of cloudSidebars.values()) clearEditors(view);
    folders = path; items = []; nextLink = '';
    void refresh();
  }
  function renderCloud(only) {
    if (auth && !auth.connected() && (items.length || rootId || binding)) {
      for (const view of cloudSidebars.values()) clearEditors(view);
      rootId = ''; folders = []; items = []; nextLink = ''; visited.clear(); binding = null; imageError = ''; ++openGeneration;
    }
    const error = listError || imageError;
    const messageText = error || (loading ? '加载云文件列表…' : info);
    const text = window.mdMessages?.formatText?.(messageText) ?? messageText;
    const level = noticeLevel(text, error);
    const notice = text ? level + ':' + text : '';
    if (notice !== lastNotice) {
      lastNotice = notice;
      if (text && text !== window.mdStatus?.operationDetails?.('onedrive-login')?.text) window.mdMessages?.publish({category:'cloud', level, text, key:'sidebar'});
    }
    for (const view of only ? [only] : cloudSidebars.values()) {
      if (view.active) renderView(view, text, error);
    }
    if (!only) expireInfo();
  }
  function renderView(view, text, error) {
    const {cloudPane, target} = view;
    const doc = cloudPane.ownerDocument;
    const folderId = folders.at(-1)?.id;
    if (view.folderId !== folderId) {
      view.folderId = folderId;
      view.scrollTop = 0;
    } else if (!view.restoreScroll && view.list?.getClientRects().length) view.scrollTop = view.list.scrollTop;
    const focused = doc.activeElement;
    const input = cloudPane.contains(focused) && focused.matches('input') ? focused : null;
    if (input) view.inputFocus = {label:input.getAttribute('aria-label'), selection:[input.selectionStart,input.selectionEnd]};
    else if (focused && focused !== doc.body) view.inputFocus = null;
    window.mdTips?.hide(doc); view.closeMenu?.(); view.closeRenameKey?.();
    const previousStatus = cloudPane.querySelector('.md-cloud-panel-status');
    cloudPane.replaceChildren();
    const addButton = (text, action, disabled = false, parent = cloudPane) => {
      const button = doc.createElement('button'); button.type = 'button'; button.className = 'md-cloud-panel-button';
      button.textContent = text; button.disabled = disabled; if (action) button.addEventListener('click', action); parent.append(button); return button;
    };
    const message = (text, error = false, parent = cloudPane) => {
      if (!text) return;
      const p = doc.createElement('p'); p.className = error ? 'md-cloud-panel-error' : 'md-sidebar-empty';
      p.setAttribute('role', error ? 'alert' : 'status'); p.textContent = text;
      if (error && text === ONEDRIVE_UNCONFIGURED) {
        const link = doc.createElement('a'); link.href = new URL('onedrive-setup.html', import.meta.url).href;
        link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = '配置说明';
        const [before, after] = text.split(link.textContent);
        p.replaceChildren(before, link, after);
      } else if (error && window.mdStatus) {
        const detail = doc.createElement('button');
        detail.type = 'button';
        detail.className = 'md-cloud-message-details';
        detail.setAttribute('aria-haspopup', 'dialog');
        detail.textContent = p.textContent;
        const authFailure = window.mdStatus.operationDetails?.('onedrive-login');
        detail.addEventListener('click', () => window.mdStatus.showDetails(detail, text === authFailure?.text ? authFailure.guidance : text));
        p.replaceChildren(detail);
      }
      window.mdOverflowTip?.(p.firstElementChild?.matches('button') ? p.firstElementChild : p);
      const icon = window.mdStatus?.icon?.(doc, noticeLevel(text, error));
      if (icon) parent.append(icon);
      parent.append(p);
    };
    if (!auth?.connected()) {
      cloudPane.classList.add('is-disconnected');
      const statusRow = previousStatus || doc.createElement('div'); statusRow.className = 'md-cloud-panel-status';
      statusRow.dataset.visible = String(!!text); statusRow.dataset.error = String(!!error);
      statusRow.replaceChildren(); cloudPane.append(statusRow);
      message(text, !!error, statusRow);
      if (listError && !auth) addButton('重试', () => { listError = ''; void prepare(); }, initializing);
      else addButton(initializing ? '准备 OneDrive…' : connecting ? '连接 OneDrive…' : '连接 OneDrive', connectFromClick, initializing || connecting || !auth);
      return;
    }
    cloudPane.classList.remove('is-disconnected');
    const account = doc.createElement('p'); account.className = 'md-cloud-panel-account';
    const username = auth.account() || 'Microsoft 账户';
    const prefix = doc.createElement('span'); prefix.className = 'md-cloud-account-prefix'; prefix.textContent = 'OneDrive 帐户 '; account.append(prefix);
    const at = username.lastIndexOf('@');
    if (at > 0) {
      const first = doc.createElement('span'); first.className = 'md-cloud-account-name'; first.textContent = username.slice(0, at);
      const domain = doc.createElement('span'); domain.textContent = username.slice(at);
      account.append(first, domain);
      window.mdOverflowTip?.(account, {target: first, text: () => username});
    } else {
      account.append(doc.createTextNode(username));
      window.mdOverflowTip?.(account, {text: () => username});
    }
    const actions = doc.createElement('div'); actions.className = 'md-cloud-panel-actions'; cloudPane.append(actions);
    const action = (label, path, fn, disabled = false) => { const button = doc.createElement('button'); button.type = 'button'; button.className = 'icon-button md-cloud-icon-button'; addTooltip(button, label); button.setAttribute('aria-label', label); button.disabled = disabled; if (path.startsWith('M')) button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg>'; else button.append(window.mdUi.icon(doc, path)); button.addEventListener('click', fn); actions.append(button); };
    action('刷新云文件', 'refresh', () => { void refresh('云文件列表已刷新。'); }, loading);
    action('保存到 OneDrive', 'save', () => { void save(target); }, mutationBusy || busy);
    action('新建文件夹', 'M3 6h7l2 2h9v11H3z M12 10v7 M8.5 13.5h7', () => { if (!mutationBusy && !busy) { view.folderName = ''; renderCloud(view); cloudPane.querySelector('.md-cloud-create-folder input')?.focus(); } }, mutationBusy || busy);
    action('断开', 'disconnect', () => { void logout(); });
    if (folders.length > 1) {
      const nav = doc.createElement('nav'); nav.className = 'md-cloud-breadcrumb'; nav.setAttribute('aria-label', '云文件路径'); cloudPane.append(nav);
      const home = doc.createElement('button');
      home.type = 'button';
      home.className = 'md-cloud-root md-cloud-icon-button';
      home.setAttribute('aria-label', '返回 md2pdf 应用目录');
      addTooltip(home, '我的文件›Apps›md2pdf');
      home.append(window.mdUi.icon(doc, 'home'));
      home.addEventListener('click', () => navigateFolders(folders.slice(0, 1)));
      nav.append(home);
      const crumb = (index, container) => {
        const part = doc.createElement('button');
        part.type = 'button'; part.className = 'md-cloud-crumb';
        part.textContent = folders[index].name;
        if (index === folders.length - 1) part.setAttribute('aria-current', 'location');
        window.mdOverflowTip?.(part);
        part.addEventListener('click', () => navigateFolders(folders.slice(0, index + 1)));
        container.append(part);
      };
      if (folders.length>3) { nav.append(doc.createTextNode(' › ')); const details=doc.createElement('details'); details.className='md-cloud-path-more'; const summary=doc.createElement('summary'); summary.textContent='…'; summary.title=folders.slice(1,-1).map(folder=>folder.name).join(' › '); summary.setAttribute('aria-label','展开中间路径'); details.append(summary); const contents=doc.createElement('span'); for(let i=1;i<folders.length-1;i++){crumb(i,contents);contents.append(doc.createTextNode(' › '));} details.append(contents); details.addEventListener('toggle',()=>{if(!details.open)return;const r=summary.getBoundingClientRect(),box=contents.getBoundingClientRect();contents.style.left=Math.max(4,Math.min(r.left,doc.defaultView.innerWidth-box.width-4))+'px';contents.style.top=Math.max(4,Math.min(r.bottom,doc.defaultView.innerHeight-box.height-4))+'px';}); nav.append(details); }
      else for(let i=1;i<folders.length-1;i++){nav.append(doc.createTextNode(' › '));crumb(i,nav);}
      nav.append(doc.createTextNode(' › '));
      crumb(folders.length - 1, nav);
    }
    if (view.folderName !== null) {
      const form = doc.createElement('form');
      form.className = 'md-cloud-panel-actions md-cloud-create-folder';
      const input = doc.createElement('input');
      input.placeholder = '文件夹名称'; input.setAttribute('aria-label', '文件夹名称');
      input.value = view.folderName;
      input.addEventListener('input', () => { view.folderName = input.value; });
      addButton('创建', null, mutationBusy || busy, form).type = 'submit';
      addButton('取消', () => { view.folderName = null; renderCloud(view); }, false, form);
      form.prepend(input);
      form.addEventListener('submit', event => { event.preventDefault(); void createFolder(view, input.value); });
      cloudPane.append(form);
    }
    const statusRow = previousStatus || doc.createElement('div'); statusRow.className = 'md-cloud-panel-status'; cloudPane.append(statusRow);
    const wasVisible = statusRow.dataset.visible === 'true';
    statusRow.getAnimations().forEach(animation => animation.cancel());
    const motion = !doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (text) {
      statusRow.replaceChildren();
      message(text, !!error, statusRow);
      statusRow.dataset.error = String(!!error); statusRow.dataset.visible = 'true';
      if (!wasVisible && motion) statusRow.animate([{height:'0px',opacity:0},{height:'28px',opacity:1}], {duration:240,easing:'ease-out'});
    } else if (wasVisible && motion) {
      const animation = statusRow.animate([{height:'28px',opacity:1},{height:'0px',opacity:0}], {duration:240,easing:'ease-in',fill:'forwards'});
      animation.onfinish = () => { statusRow.dataset.visible = 'false'; statusRow.replaceChildren(); animation.cancel(); };
    } else { statusRow.dataset.visible = 'false'; statusRow.replaceChildren(); }
    const list = doc.createElement('div'); list.className = 'md-cloud-panel-list'; cloudPane.append(list);
    view.list = list;
    list.addEventListener('scroll', () => { if (view.list === list && !view.restoreScroll) view.scrollTop = list.scrollTop; });
    const selectedId = binding && binding.draftId === current() ? binding.id : '';
    if (!items.length && !loading) { const empty = doc.createElement('p'); empty.className = 'md-sidebar-empty'; empty.textContent = nextLink ? '本页没有 Markdown 文件。' : '应用文件夹中没有 Markdown 文件。'; list.append(empty); }
    for (const item of items) {
      const row = doc.createElement('div'); row.className = 'md-cloud-panel-row'; list.append(row);
      const button = doc.createElement('button'); button.type = 'button'; button.className = 'md-cloud-panel-file'; button.disabled = mutationBusy && !item.folder; button.dataset.cloudId = item.id;
      if (selectedId === item.id) { button.classList.add('is-current'); button.setAttribute('aria-current', 'true'); }
      const details = doc.createElement('span'); details.className = 'md-cloud-panel-details';
      const name = doc.createElement('span'); name.className = 'md-cloud-panel-name';
      const extension = !item.folder && item.name.match(/\.md$/i)?.[0];
      const stem = doc.createElement('span'); stem.className = 'md-cloud-panel-ellipsis';
      stem.textContent = extension ? item.name.slice(0, -extension.length) : item.name;
      name.append(stem);
      if (extension) name.append(extension);
      window.mdOverflowTip?.(name, {target: stem});
      const icon=doc.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.classList.add('md-cloud-item-icon');const path=doc.createElementNS(icon.namespaceURI,'path');path.setAttribute('d',item.folder?'M3 6h7l2 2h9v11H3z':'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6');icon.append(path);
      const size = doc.createElement('span'); size.className = 'md-cloud-panel-size md-cloud-panel-ellipsis';
      const modified = Date.parse(item.lastModifiedDateTime);
      const time = Number.isFinite(modified) ? new Date(modified).toLocaleString('zh-CN', {year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
      size.textContent = [item.folder ? '' : formatOneDriveSize(item.size), time].filter(Boolean).join(' · ');
      if (size.textContent) window.mdOverflowTip?.(size);
      button.setAttribute('aria-label', [item.name, size.textContent].filter(Boolean).join('，'));
      details.append(name, size);
      button.append(icon, details); button.addEventListener('click', () => { if (item.folder) navigateFolders([...folders, {id:item.id,name:item.name}]); else void openItem(item, view); }); row.append(button);
      const menu = doc.createElement('button'); menu.type = 'button'; menu.className = 'md-cloud-row-menu'; menu.textContent = '⋯'; menu.disabled = mutationBusy || busy; menu.setAttribute('aria-label', item.name + ' 更多操作'); addTooltip(menu, '更多操作'); row.append(menu);
      menu.addEventListener('click', () => {
        const old = row.querySelector('.md-cloud-popup'); if (old) { view.closeMenu?.(); return; } view.closeMenu?.();
        const popup=doc.createElement('div'); popup.className='md-cloud-popup'; popup.setAttribute('role','menu');
        const close=()=>{popup.remove();doc.removeEventListener('pointerdown',outside,true);doc.defaultView.removeEventListener('keydown',onkey,true);if(view.closeMenu===close)view.closeMenu=null;}; view.closeMenu=close;
        const outside=e=>{if(!row.contains(e.target)) close();}; const onkey=e=>{if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();close();menu.focus();}};
        for (const [label,run] of [
          ['重命名', () => beginRename(view, item)],
          ['移到回收站', () => { void deleteFile(item); }],
        ]) {
          const option = doc.createElement('button');
          option.type = 'button'; option.setAttribute('role','menuitem'); option.textContent = label;
          option.addEventListener('click', event => { event.stopPropagation(); close(); run(); });
          popup.append(option);
        }
        row.append(popup); const r=menu.getBoundingClientRect(); const bounds=popup.getBoundingClientRect(); popup.style.left=Math.max(4,Math.min(r.right-bounds.width,doc.defaultView.innerWidth-bounds.width-4))+'px'; popup.style.top=Math.max(4,Math.min(r.bottom,doc.defaultView.innerHeight-bounds.height-4))+'px';doc.addEventListener('pointerdown',outside,true);doc.defaultView.addEventListener('keydown',onkey,true);popup.querySelector('button').focus();
      });
      if (view.renameId !== item.id) continue;
      const form = doc.createElement('form'); form.className = 'md-cloud-rename';
      const input = doc.createElement('input'); input.value = view.renameDraft;
      input.addEventListener('input', () => { view.renameDraft = input.value; });
      input.setAttribute('aria-label', '重命名 ' + item.name); input.enterKeyHint = 'done'; input.disabled = mutationBusy || busy;
      const suffix = doc.createElement('span'); suffix.className = 'md-cloud-extension';
      suffix.textContent = item.folder ? '' : item.name.match(/\.[^.]+$/)?.[0] || '';
      input.addEventListener('keydown', event => { if (event.isComposing && event.key === 'Enter') event.preventDefault(); });
      form.addEventListener('submit', event => { event.preventDefault(); void renameItem(view, item, input.value + suffix.textContent); });
      form.append(input, suffix); name.replaceWith(form);
      const editing = doc.createElement('div'); editing.className = button.className;
      editing.append(icon, details); button.replaceWith(editing);
      const cancel = () => { clearRename(view); renderCloud(view); };
      const outside = event => { if (!form.contains(event.target) && !mutationBusy) cancel(); };
      const onEscape = event => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault(); event.stopImmediatePropagation(); cancel();
      };
      doc.addEventListener('click', outside);
      doc.defaultView.addEventListener('keydown', onEscape, true);
      view.closeRenameKey = () => {
        doc.removeEventListener('click', outside);
        doc.defaultView.removeEventListener('keydown', onEscape, true);
        view.closeRenameKey = null;
      };
    }
    if (nextLink) addButton(listError && retryPage && !retryOpenItem ? '重试加载' : '加载更多', () => { void loadMore(); }, loading || mutationBusy);
    cloudPane.append(account);
    view.restoreScroll = !list.getClientRects().length;
    if (!view.restoreScroll) list.scrollTop = view.scrollTop;
    if (view.inputFocus) {
      const {label, selection} = view.inputFocus;
      const replacement = [...cloudPane.querySelectorAll('input')].find(element => element.getAttribute('aria-label') === label);
      if (replacement && !replacement.disabled) {
        replacement.focus({preventScroll:true});
        replacement.setSelectionRange(...selection);
      }
      if (!replacement?.disabled) view.inputFocus = null;
    }
  }
  function attachSidebar(sidebar, target = 'editor') {
    if (!sidebar || cloudSidebars.has(target)) return;
    const cloudPane = sidebar.element.ownerDocument.createElement('div'); cloudPane.className = 'md-cloud-panel';
    const view = {target, sidebar, cloudPane, active:false, scrollTop:0, folderName:null, renameId:'', renameDraft:''};
    cloudSidebars.set(target, view);
    new ResizeObserver(() => {
      if (!view.restoreScroll || !view.list?.getClientRects().length) return;
      view.restoreScroll = false;
      view.list.scrollTop = view.scrollTop;
    }).observe(cloudPane);
    sidebar.addView({key:'cloud', label:'云文件', icon:'M7 18h10a4 4 0 0 0 .3-8A5.5 5.5 0 0 0 6.7 9 4.5 4.5 0 0 0 7 18z',
      content:cloudPane, onActive:active => {
        view.active = active;
        if (active) {
          lastTarget = target;
          renderCloud(view);
          if (!auth && !preparing && !initializing) void prepare();
        } else {
          clearEditors(view);
          cloudPane.replaceChildren();
          view.list = null;
        }
      },
    });
    if (wantOpen === target) showCloud(target);
  }
  function activeTarget() {
    const doc = window.mdWorkspaceHosts?.activeDocument() || document;
    const active = doc.activeElement;
    if (active?.closest?.('.preview-panel')) return 'preview';
    if (active?.closest?.('.editor-panel')) return 'editor';
    for (const [target, view] of cloudSidebars) {
      if (view.sidebar.element.ownerDocument === doc && doc !== document) return target;
    }
    const recent = cloudSidebars.get(lastTarget);
    if (recent?.active && recent.cloudPane.ownerDocument === doc) return lastTarget;
    return [...cloudSidebars.values()].find(view => view.active && view.cloudPane.ownerDocument === doc)?.target || 'editor';
  }
  function showCloud(target = 'editor') {
    const view = cloudSidebars.get(target);
    if (!view) { wantOpen = target; return; }
    wantOpen = false; lastTarget = target;
    view.sidebar.selectView('cloud'); view.sidebar.open();
  }
  const anyCloudOpen = () => [...cloudSidebars.values()].some(view => view.active);
  function prepare() {
    if (auth || preparing) return preparing;
    const started = generation; initializing = true; listError = ''; renderCloud();
    const task = (async () => {
      try {
        const candidate = await createOneDriveAuth();
        if (started !== generation) { await candidate.logout(); return; }
        auth = candidate; graph = createOneDriveGraph({ token: () => candidate.token() });
      } catch (error) {
        if (started === generation) {
          listError = errorMessage(error);

        }
      }
      finally { if (preparing === task) preparing = null; if (started === generation) { initializing = false; renderCloud(); } }
    })();
    preparing = task; return task;
  }
  function connectFromClick() {
    if (!auth || connecting) return;
    const instance = auth, started = generation;
    // Call before any await so the Microsoft popup retains this user gesture.
    const connectFailed = error => {
      const cancelled = error?.name === 'AbortError' || error?.errorCode === 'user_cancelled' || /^(?:OneDrive )?登录已取消[。.]?$/.test(error?.message || '');
      if (cancelled) { status('OneDrive 登录已取消。'); return; }
      const failure = window.mdStatus?.operationDetails('onedrive-login');
      if (!failure) { status(errorMessage(error), true); return; }
      window.mdStatus.operation('onedrive-login');
      status(failure.text, true);
    };
    let task;
    try { task = Promise.resolve(instance.connect()); }
    catch (error) { connectFailed(error); return; }
    connecting = true; connectionPromise = task; listError = ''; info = ''; renderCloud();
    task.then(() => {
      if (started !== generation || auth !== instance) return;
      connecting = false; void refresh('已连接到 OneDrive。');
    }).catch(error => {
      if (started === generation && auth === instance) { connecting = false; connectFailed(error); }
    }).finally(() => { if (connectionPromise === task) connectionPromise = null; });
  }
  async function refresh(success = '') {
    if (!auth?.connected() || !graph) return;
    const started = generation, request = ++listGeneration, client = graph; ++openGeneration;
    loading = true; listError = ''; retryPage = false; retryOpenItem = null; info = ''; renderCloud();
    try {
      const root = await client.getRoot();
      if (started !== generation || request !== listGeneration || client !== graph) return;
      if (!folders.length || folders[0].id !== root) folders = [{id:root,name:'应用文件夹'}];
      const page = await client.listPage(folders.at(-1).id);
      if (started !== generation || request !== listGeneration || client !== graph) return;
      rootId = root; items = orderOneDriveItems(page.items); nextLink = page.nextLink; visited = new Set();
      if (nextLink) visited.add(nextLink);
      info = success;
    } catch (error) { if (started === generation && request === listGeneration) { listError = errorMessage(error); } }
    finally { if (started === generation && request === listGeneration) { loading = false; renderCloud(); } }
  }
  async function loadMore() {
    if (loading || !nextLink || !graph || !auth?.connected()) return;
    const started = generation, request = listGeneration, client = graph, link = nextLink;
    if (visited.size > 100) { listError = '文件列表超过分页上限，请整理应用文件夹。'; nextLink = ''; renderCloud(); return; }
    loading = true; listError = ''; retryPage = true; retryOpenItem = null; renderCloud();
    try {
      const page = await client.listPage(folders.at(-1).id, link);
      if (started !== generation || request !== listGeneration || client !== graph) return;
      if (page.nextLink && visited.has(page.nextLink)) throw new Error('OneDrive 返回了重复的分页地址，请刷新重试。');
      items = orderOneDriveItems([...items, ...page.items]); nextLink = page.nextLink; if (nextLink) visited.add(nextLink);
    } catch (error) { if (started === generation && request === listGeneration) listError = errorMessage(error); }
    finally { if (started === generation && request === listGeneration) { loading = false; renderCloud(); } }
  }
  async function createFolder(view, name) {
    if (mutationBusy || busy) return;
    const started = generation, client = graph, parent = folders.at(-1)?.id;
    const isCurrentFolder = () => started === generation && client === graph && parent === folders.at(-1)?.id;
    mutationBusy = true; renderCloud();
    try {
      await client.createFolder(parent, name);
      if (!isCurrentFolder()) return;
      view.folderName = null;
      await refresh('文件夹已创建。');
    } catch (error) {
      if (isCurrentFolder()) { listError = errorMessage(error); renderCloud(); }
    } finally {
      mutationBusy = false; renderCloud();
    }
  }
  async function renameItem(view, item, newName) {
    if (mutationBusy || busy) return;
    const extension = item.folder ? '' : item.name.match(/\.[^.]+$/)?.[0] || '';
    view.renameDraft = extension ? newName.slice(0, -extension.length) : newName;
    if (!item.folder && !/\.(md|markdown|mdown)$/i.test(newName)) {
      listError = '文件名须保留 .md、.markdown 或 .mdown 扩展名。';
      renderCloud();
      return;
    }
    const started = generation, client = graph, parentId = folders.at(-1)?.id;
    mutationBusy = true; ++openGeneration; info = '重命名…'; listError = ''; renderCloud();
    try {
      const result = await client.rename({id:item.id,eTag:item.eTag,name:item.name,newName,parentId,folder:!!item.folder});
      if (started !== generation || client !== graph) return;
      if (binding?.id === item.id) { binding.name = result.name; binding.eTag = result.eTag; }
      if (parentId !== folders.at(-1)?.id) return;
      clearRename(view);
      await refresh('已重命名。');
    } catch (error) {
      if (started === generation && client === graph && parentId === folders.at(-1)?.id) {
        listError = errorMessage(error); renderCloud();
      }
    } finally {
      mutationBusy = false;
      if (info === '重命名…') info = '';
      renderCloud();
    }
  }
  async function deleteFile(item) {
    if (mutationBusy || busy) return;
    const started = generation, client = graph, parent = folders.at(-1)?.id;
    mutationBusy = true; ++openGeneration; info = '移到 OneDrive 回收站…'; listError = ''; renderCloud();
    try {
      if (item.folder) await client.deleteFolder(item.id, item.eTag, item.name);
      else await client.deleteFile(item.id, item.eTag, item.name);
      if (started !== generation || client !== graph) return;
      if (binding?.id === item.id || item.folder && binding?.ancestors?.includes(item.id)) {
        binding = null; imageError = ''; status('');
      }
      if (parent === folders.at(-1)?.id) await refresh('已移到 OneDrive 回收站。');
    } catch (error) {
      if (started === generation && client === graph && parent === folders.at(-1)?.id) {
        listError = errorMessage(error); renderCloud();
      }
    } finally {
      mutationBusy = false;
      if (info === '移到 OneDrive 回收站…') info = '';
      renderCloud();
    }
  }
  function attachImages(target, client) {
    const parentId = target.rootId;
    target.loadImages = async () => {
      const marked = await import(new URL('vendor/marked.esm.js', import.meta.url));
      return createCloudImages({readImage:href => client.readImage(parentId,href),createReader:() => client.imageReader(parentId),lex:marked.lexer,walkTokens:marked.walkTokens});
    };
  }
  async function openItem(item, view) {
    if (mutationBusy) return;
    if (!window.mdDrafts || !graph) { listError = '本地草稿不可用，无法安全打开云端文件。'; renderCloud(); return; }
    retryOpenItem = null;
    const started = generation, request = ++openGeneration, client = graph, before = current(), beforeText = window.mdEditor?.getValue();
    try {
      await window.mdDrafts.flush();
      if (started !== generation || request !== openGeneration || client !== graph || (before ? current() !== before : window.mdEditor?.getValue() !== beforeText)) return;
      const draftId = current(); info = '打开云文件…'; listError = ''; renderCloud();
      const file = await client.open(item.id);
      const valid = () => started === generation && request === openGeneration && client === graph && current() === draftId;
      if (!valid()) return;
      await window.mdDrafts.openFile(file.text, file.name, valid);
      if (started !== generation || request !== openGeneration || client !== graph) return;
      imageError = '';
      binding = { ...file, draftId: current(), rootId: folders.at(-1)?.id || rootId, ancestors: folders.map(folder => folder.id), savedText: file.text };
      attachImages(binding, client); info = ''; renderCloud(); status('已打开 OneDrive 文件。');
      const owner = view.cloudPane.ownerDocument.defaultView;
      if (view.active && owner?.matchMedia('(max-width: 600px)').matches) view.sidebar.close();
    } catch (error) { if (started === generation && request === openGeneration && error.name !== 'AbortError') { info = ''; listError = errorMessage(error); retryOpenItem = item; renderCloud(); } }
  }
  async function logout() {
    const old = auth, oldPrepare = preparing, oldConnection = connectionPromise, started = ++generation;
    const wasConnected = old?.connected(); ++listGeneration; ++openGeneration;
    for (const view of cloudSidebars.values()) clearEditors(view);
    auth = graph = binding = null; imageError = ''; rootId = ''; folders = []; items = []; nextLink = ''; visited = new Set(); loading = connecting = false; initializing = true; listError = ''; retryOpenItem = null; info = '正在断开…'; renderCloud();
    try { await old?.logout(); }
    catch {
      if (started === generation) {
        listError = '无法清除本次连接，请重试。';
      }
    }
    await oldConnection?.catch(() => {});
    await oldPrepare?.catch(() => {});
    if (started === generation) {
      initializing = false;
      info = !listError && wasConnected ? '已断开 OneDrive。' : '';
      renderCloud();
      if (!listError && anyCloudOpen()) void prepare();
    }
  }
  function open(target = activeTarget()) { showCloud(target); }
  if (window.mdEditorSidebar) attachSidebar(window.mdEditorSidebar);
  else document.addEventListener('md-editor-sidebar-ready', () => attachSidebar(window.mdEditorSidebar), {once:true});
  if (window.mdPreviewSidebar) attachSidebar(window.mdPreviewSidebar, 'preview');
  else document.addEventListener('md-preview-sidebar-ready', () => attachSidebar(window.mdPreviewSidebar, 'preview'), {once:true});
  function errorMessage(error) {
    if ([ONEDRIVE_UNCONFIGURED,
      'OneDrive 回调地址与当前部署地址不匹配。',
      'OneDrive 登录需要 HTTPS 或 localhost 安全上下文。',
      'OneDrive 登录已过期，请重新连接；本地草稿仍保留。',
      '请先连接 OneDrive。'].includes(error?.message)) return error.message;
    if (error instanceof OneDriveError) return error.message.replace(/；?来源：https:\/\/[^）]+/g, '');
    if (error?.status === 409) return '操作失败：云端名称已存在。';
    if (error?.status === 412) return '操作失败：云端文件已变化，请刷新后重试。';
    if (error?.status === 413) return '操作失败：文件超过大小限制。';
    return 'OneDrive 操作失败，请检查连接后重试。';
  }
  async function perform(action) {
    if (busy || mutationBusy) { status('OneDrive 操作进行中。'); return; }
    if (auth?.connected()) listError = '';
    busy = true; renderCloud();
    try { await action(); } catch (error) { if (error?.name !== 'AbortError') { status(errorMessage(error), true); } }
    finally { busy = false; renderCloud(); }
  }
  async function filenameDialog(initial, path) {
    const doc = window.mdWorkspaceHosts?.activeDocument() || document;
    const dialog = doc.createElement('dialog'); dialog.className = 'template-confirm md-draft-confirm md-onedrive-dialog';
    dialog.setAttribute('aria-label', '保存到 OneDrive');
    const info = doc.createElement('p'); info.textContent = 'OneDrive / Apps / md2pdf' + path.map(name => ' / ' + name).join('') + ' · ' + (auth?.account() || 'Microsoft 账户') + '（保存副本）'; dialog.append(info);
    const label = doc.createElement('label'); label.className = 'md-onedrive-label'; label.textContent = '文件名';
    const input = doc.createElement('input'); input.value = initial; label.append(input); dialog.append(label);
    const actions = doc.createElement('div'); actions.className = 'template-confirm-actions';
    for (const [text, value] of [['取消', false], ['保存', true]]) {
      const button = doc.createElement('button'); button.type = 'button'; button.className = value ? 'primary' : 'template-confirm-cancel'; button.textContent = text;
      button.addEventListener('click', () => dialog.close(value ? input.value : '')); actions.append(button);
    }
    dialog.append(actions); doc.body.append(dialog); dialog.showModal(); input.focus(); input.select();
    return new Promise(resolve => dialog.addEventListener('close', () => { const value = dialog.returnValue; dialog.remove(); resolve(value); }, { once: true }));
  }
  async function choiceDialog(message, choices) {
    const doc = window.mdWorkspaceHosts?.activeDocument() || document;
    const dialog = doc.createElement('dialog'); dialog.className = 'template-confirm md-draft-confirm md-onedrive-dialog'; dialog.setAttribute('aria-label', 'OneDrive 保存冲突');
    const p = doc.createElement('p'); p.textContent = message; dialog.append(p);
    const actions = doc.createElement('div'); actions.className = 'template-confirm-actions';
    for (const [label, value] of choices) { const button = doc.createElement('button'); button.type = 'button'; button.className = 'template-confirm-cancel'; button.textContent = label; button.addEventListener('click', () => dialog.close(value)); actions.append(button); }
    dialog.append(actions); doc.body.append(dialog); dialog.showModal();
    return new Promise(resolve => dialog.addEventListener('close', () => { const value = dialog.returnValue; dialog.remove(); resolve(value); }, {once:true}));
  }
  async function save(target = activeTarget()) {
    showCloud(target);
    await perform(async () => {
      if (!window.mdDrafts) throw new Error('本地草稿不可用，无法安全保存到 OneDrive。');
      await window.mdDrafts.flush();
      const draftId = current(), text = window.mdEditor.getValue(), operation = generation;
      const existing = binding?.draftId === draftId ? binding : null;
      status('保存到 OneDrive…');
      if (!auth?.connected() || !graph) { status(''); info = '请连接后再次保存。'; renderCloud(); return; }
      const client = graph;
      if (current() !== draftId || generation !== operation) return;
      const targetPath = folders.slice(1).map(folder => folder.name);
      const targetAncestors = folders.map(folder => folder.id);
      const targetRootId = folders.at(-1)?.id || rootId || await client.getRoot();
      if (current() !== draftId || generation !== operation) return;
      let result, name;
      if (existing) {
        try { result = await client.overwrite({id:existing.id,eTag:existing.eTag,parentId:existing.rootId,name:existing.name,text}); name = existing.name; }
        catch (error) {
          if (![404,409,412,413].includes(error.status)) throw error;
          if (current() !== draftId || generation !== operation) return;
          const choice = await choiceDialog(error.status === 413 ? '文件超过 10 MiB，不能条件覆盖。请选择保存副本，或取消。' : '云端文件已变化、移动或删除。请选择保存副本，或取消。', [['保存副本','copy'],['取消','cancel']]);
          if (choice !== 'copy' || current() !== draftId || generation !== operation) { status(''); return; }
        }
      }
      if (!result) {
        const files = await import('./editor-files.mjs');
        const options = window.mdWorkspaceHosts?.query('#options') || document.querySelector('#options');
        let proposed = files.markdownDownloadName(text, new Date(), options?.elements.type?.value || '');
        while (!result) {
          name = await filenameDialog(proposed, targetPath);
          if (current() !== draftId || generation !== operation) return;
          if (!name) { status(''); return; }
          if (!/\.(md|markdown|mdown)$/i.test(name)) name += '.md';
          try { result = await client.save({rootId:targetRootId,name,text}); }
          catch (error) {
            if (error.status !== 409) throw error;
            if (current() !== draftId || generation !== operation) return;
            const item = await client.findByName(targetRootId,name);
            if (current() !== draftId || generation !== operation) return;
            const choice = await choiceDialog('文件“' + item.name + '”已存在。确认覆盖、改名或取消。', [['覆盖','overwrite'],['改名','rename'],['取消','cancel']]);
            if (current() !== draftId || generation !== operation) return;
            if (choice === 'cancel' || !choice) { status(''); return; }
            if (choice === 'rename') { proposed = name; continue; }
            result = await client.overwrite({id:item.id,eTag:item.eTag,parentId:targetRootId,name:item.name,text});
          }
        }
      }
      if (current() !== draftId || generation !== operation) return;
      binding = { id: result.id, eTag: result.eTag, name: result.name || name, rootId: existing && result.id === existing.id ? existing.rootId : targetRootId, ancestors: existing && result.id === existing.id ? existing.ancestors : targetAncestors, draftId, savedText: text };
      attachImages(binding, client);
      if (existing?.id === binding.id && existing.rootId === binding.rootId) binding.images = existing.images;
      if (anyCloudOpen()) await refresh();
      if (current() === draftId && generation === operation) { status(window.mdEditor.getValue() === text ? '已保存到 OneDrive。' : 'OneDrive 有未保存更改。'); }
    });
  }
  let lastDraft;
  function syncCloudState() {
    const draft = current();
    const switched = lastDraft !== draft;
    lastDraft = draft;
    if (binding && binding.draftId === draft) {
      const next = window.mdEditor?.getValue() === binding.savedText ? '已保存到 OneDrive。' : 'OneDrive 有未保存更改。';
      if (info !== next || switched) status(next);
    } else if (info || imageError || switched) {
      imageError = ''; status('');
    }
  }
  document.addEventListener('md-editor-change', syncCloudState);
  document.addEventListener('md-draft-active-change', syncCloudState);
  async function imageAssets(md, signal) {
    const selected = binding, operation = generation;
    if (!selected || selected.draftId !== current()) return {};
    selected.images ||= selected.loadImages?.();
    if (!selected.images) return {};
    let images;
    try { images = await (await selected.images)(md, signal); }
    catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      if (binding !== selected || operation !== generation || selected.draftId !== current()) throw new DOMException('云端文档已切换', 'AbortError');
      imageError = '云端图片加载失败，请检查连接或图片后重试。';
      renderCloud();
      const failure = new Error('云端图片加载失败。', {cause:error});
      failure.code = 'CLOUD_IMAGE_FAILED';
      throw failure;
    }
    signal?.throwIfAborted();
    if (binding !== selected || operation !== generation || selected.draftId !== current()) throw new DOMException('云端文档已切换', 'AbortError');
    if (imageError) { imageError = ''; renderCloud(); }
    return images;
  }
  return { open, save, logout, imageAssets };
}
