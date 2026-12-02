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
  const noticeLevel = (text, error) => error ? 'error' : /^请/.test(text) ? 'warning' : /^(正在|OneDrive 操作进行中)|已取消|有未保存更改/.test(text) ? 'info' : 'success';
  const status = (message, error = false) => {
    if (error) { listError = message; info = ''; }
    else info = message;
    renderCloud();
  };
  const cloudSidebars = new Map();
  let sidebar, cloudPane, wantOpen = false, preparing, connectionPromise, initializing = false, connecting = false;
  let rootId = '', folders = [], creatingFolder = false, confirmDelete = '', renameId = '', renameDraft = '', items = [], nextLink = '', loading = false, listError = '', info = '', retryPage = false, retryOpenItem = null;
  let listGeneration = 0, openGeneration = 0, visited = new Set(), lastHighlight = '', mutationBusy = false, closeMenu = null, closeRenameKey = null;
  let cloudTooltip, infoTimer, imageError = '';
  function expireInfo() {
    clearTimeout(infoTimer);
    if (info && !loading && !mutationBusy && !info.startsWith('正在')) { const shown = info; infoTimer = setTimeout(() => { if (info === shown) { info = ''; renderCloud(); } }, 4000); }
  }
  function hideTooltip() { cloudTooltip?.remove(); cloudTooltip = null; }
  function addTooltip(button, label) {
    button.dataset.tooltip = label;
    const show = () => {
      hideTooltip();
      const doc = button.ownerDocument, tip = doc.createElement('div');
      tip.className = 'md-cloud-tooltip'; tip.textContent = label; tip.setAttribute('role', 'tooltip');
      doc.body.append(tip); cloudTooltip = tip;
      const rect = button.getBoundingClientRect(), box = tip.getBoundingClientRect(), win = doc.defaultView;
      tip.style.left = Math.max(4, Math.min(rect.left, win.innerWidth - box.width - 4)) + 'px';
      tip.style.top = (rect.bottom + box.height + 4 <= win.innerHeight ? rect.bottom + 4 : Math.max(4, rect.top - box.height - 4)) + 'px';
    };
    button.addEventListener('mouseenter', show); button.addEventListener('focus', show);
    button.addEventListener('mouseleave', () => { if (button.ownerDocument.activeElement !== button) hideTooltip(); });
    button.addEventListener('blur', hideTooltip);
  }
  let lastNotice = '';
  function renderCloud() {
    const error = listError || imageError;
    const text = error || (loading ? '正在加载…' : info);
    const level = noticeLevel(text, error);
    const notice = text ? level + ':' + text : '';
    if (notice !== lastNotice) {
      lastNotice = notice;
      if (text) window.mdMessages?.publish({category:'cloud', level, text, key:'sidebar'});
    }
    if (!cloudPane) return;
    if (auth && !auth.connected() && (items.length || rootId || binding)) { rootId = ''; folders = []; items = []; nextLink = ''; visited.clear(); binding = null; imageError = ''; ++openGeneration; }
    const doc = cloudPane.ownerDocument;
    hideTooltip(); closeMenu?.(); closeRenameKey?.();
    const previousStatus = cloudPane.querySelector('.md-cloud-panel-status');
    cloudPane.replaceChildren();
    const addButton = (text, action, disabled = false, parent = cloudPane) => {
      const button = doc.createElement('button'); button.type = 'button'; button.className = 'md-cloud-panel-button';
      button.textContent = text; button.disabled = disabled; button.addEventListener('click', action); parent.append(button); return button;
    };
    const message = (text, error = false, parent = cloudPane) => {
      if (!text) return;
      const p = doc.createElement('p'); p.className = error ? 'md-cloud-panel-error' : 'md-sidebar-empty';
      p.setAttribute('role', error ? 'alert' : 'status'); p.textContent = text;
      if (error && text === ONEDRIVE_UNCONFIGURED) {
        const link = doc.createElement('a'); link.href = new URL('onedrive-setup.html', import.meta.url).href;
        link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = '配置说明';
        p.replaceChildren('OneDrive 尚未配置，请参照「', link, '」完成设置。');
      } else if (error && window.mdStatus) {
        const detail = doc.createElement('button');
        detail.type = 'button';
        detail.className = 'md-cloud-message-details';
        detail.setAttribute('aria-haspopup', 'dialog');
        detail.textContent = p.textContent;
        detail.addEventListener('click', () => window.mdStatus.showDetails(detail, text));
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
      statusRow.dataset.visible = String(!!(listError || info)); statusRow.dataset.error = String(!!listError);
      statusRow.replaceChildren(); cloudPane.append(statusRow);
      message(listError || info, !!listError, statusRow);
      expireInfo();
      if (listError && !auth) addButton('重试', () => { listError = ''; void prepare(); }, initializing);
      else addButton(initializing ? '正在准备…' : connecting ? '正在连接…' : '连接 OneDrive', connectFromClick, initializing || connecting || !auth);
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
    const action = (label, path, fn, disabled = false) => { const button = doc.createElement('button'); button.type = 'button'; button.className = 'icon-button md-cloud-icon-button'; addTooltip(button, label); button.setAttribute('aria-label', label); button.disabled = disabled; button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg>'; button.addEventListener('click', fn); actions.append(button); };
    action('刷新', 'M20 7v5h-5 M4 17v-5h5 M5 9a7 7 0 0 1 12-3l3 3 M19 15a7 7 0 0 1-12 3l-3-3', () => { void refresh('云文件列表已刷新。'); });
    action('保存到 OneDrive', 'M5 3h12l3 3v15H4V3z M8 3v6h8V3 M8 21v-8h8v8', () => { void save(); }, mutationBusy || busy);
    action('新建文件夹', 'M3 6h7l2 2h9v11H3z M12 10v7 M8.5 13.5h7', () => { if (!mutationBusy && !busy) { creatingFolder = true; renderCloud(); } }, mutationBusy || busy);
    action('断开', 'M10 4H5v16h5 M14 8l4 4-4 4 M8 12h10', () => { void logout(); });
    if (folders.length) {
      const nav = doc.createElement('nav'); nav.className = 'md-cloud-breadcrumb'; nav.setAttribute('aria-label', '云文件路径'); nav.dataset.nested = String(folders.length > 1); cloudPane.append(nav);
      for (const label of ['我的文件','Apps']) { const part=doc.createElement('span'); part.className=label==='Apps'?'md-cloud-prefix-apps':'md-cloud-prefix-home'; part.textContent=label; const separator=doc.createElement('span'); separator.className='md-cloud-separator'; separator.textContent=' › '; nav.append(part,separator); }
      const crumb = (index, container) => {
        const part = doc.createElement('button');
        part.type = 'button'; part.className = 'md-cloud-crumb';
        part.textContent = index === 0 ? 'md2pdf' : folders[index].name;
        if (index === 0) {
          const prefixes = [...nav.querySelectorAll('.md-cloud-prefix-home, .md-cloud-prefix-apps')];
          window.mdOverflowTip?.(part, {
            shortened: () => prefixes.some(prefix => !prefix.getClientRects().length),
            text: () => '我的文件 › Apps › md2pdf'
          });
        } else window.mdOverflowTip?.(part);
        part.addEventListener('click', () => {
          folders = folders.slice(0, index + 1); items = []; nextLink = ''; renameId = ''; void refresh();
        });
        container.append(part);
      };
      crumb(0,nav);
      if (folders.length>3) { nav.append(doc.createTextNode(' › ')); const details=doc.createElement('details'); details.className='md-cloud-path-more'; const summary=doc.createElement('summary'); summary.textContent='…'; summary.title=folders.slice(1,-1).map(folder=>folder.name).join(' › '); summary.setAttribute('aria-label','展开中间路径'); details.append(summary); const contents=doc.createElement('span'); for(let i=1;i<folders.length-1;i++){crumb(i,contents);contents.append(doc.createTextNode(' › '));} details.append(contents); details.addEventListener('toggle',()=>{if(!details.open)return;const r=summary.getBoundingClientRect(),box=contents.getBoundingClientRect();contents.style.left=Math.max(4,Math.min(r.left,doc.defaultView.innerWidth-box.width-4))+'px';contents.style.top=Math.max(4,Math.min(r.bottom,doc.defaultView.innerHeight-box.height-4))+'px';}); nav.append(details); }
      else for(let i=1;i<folders.length-1;i++){nav.append(doc.createTextNode(' › '));crumb(i,nav);}
      if(folders.length>1){nav.append(doc.createTextNode(' › '));crumb(folders.length-1,nav);}
    }
    if (creatingFolder) { const form = doc.createElement('form'); form.className = 'md-cloud-panel-actions'; const input = doc.createElement('input'); input.placeholder = '文件夹名称'; input.setAttribute('aria-label', '文件夹名称'); const submit = doc.createElement('button'); submit.type = 'submit'; submit.disabled = mutationBusy || busy; submit.className = 'md-cloud-panel-button'; submit.textContent = '创建'; const cancel = doc.createElement('button'); cancel.type = 'button'; cancel.className = 'md-cloud-panel-button'; cancel.textContent = '取消'; cancel.addEventListener('click', () => { creatingFolder = false; renderCloud(); }); form.append(input, submit, cancel); form.addEventListener('submit', e => { e.preventDefault(); void createFolder(input.value); }); cloudPane.append(form); }
    const statusRow = previousStatus || doc.createElement('div'); statusRow.className = 'md-cloud-panel-status'; cloudPane.append(statusRow);
    const errorText = listError || imageError;
    const statusText = errorText || (loading ? '正在加载…' : info);
    const wasVisible = statusRow.dataset.visible === 'true';
    statusRow.getAnimations().forEach(animation => animation.cancel());
    const motion = !doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (statusText) {
      statusRow.replaceChildren();
      message(statusText, !!errorText, statusRow);
      statusRow.dataset.error = String(!!errorText); statusRow.dataset.visible = 'true';
      if (!wasVisible && motion) statusRow.animate([{height:'0px',opacity:0},{height:'28px',opacity:1}], {duration:240,easing:'ease-out'});
    } else if (wasVisible && motion) {
      const animation = statusRow.animate([{height:'28px',opacity:1},{height:'0px',opacity:0}], {duration:240,easing:'ease-in',fill:'forwards'});
      animation.onfinish = () => { statusRow.dataset.visible = 'false'; statusRow.replaceChildren(); animation.cancel(); };
    } else { statusRow.dataset.visible = 'false'; statusRow.replaceChildren(); }
    const list = doc.createElement('div'); list.className = 'md-cloud-panel-list'; cloudPane.append(list);
    if (!items.length && !loading) { const empty = doc.createElement('p'); empty.className = 'md-sidebar-empty'; empty.textContent = nextLink ? '本页没有 Markdown 文件。' : '应用文件夹中没有 Markdown 文件。'; list.append(empty); }
    for (const item of items) {
      const row = doc.createElement('div'); row.className = 'md-cloud-panel-row'; list.append(row);
      const button = doc.createElement('button'); button.type = 'button'; button.className = 'md-cloud-panel-file'; button.disabled = mutationBusy && !item.folder; button.dataset.cloudId = item.id;
      if (binding?.draftId === current() && binding.id === item.id) { button.classList.add('is-current'); button.setAttribute('aria-current', 'true'); }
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
      button.append(icon, details); button.addEventListener('click', () => { if (item.folder) { folders.push({id:item.id,name:item.name}); items = []; nextLink = ''; renameId = ''; void refresh(); } else void openItem(item); }); row.append(button);
      const menu = doc.createElement('button'); menu.type = 'button'; menu.className = 'md-cloud-row-menu'; menu.textContent = '⋯'; menu.disabled = mutationBusy || busy; menu.setAttribute('aria-label', item.name + ' 更多操作'); addTooltip(menu, '更多操作'); row.append(menu);
      menu.addEventListener('click', () => {
        const old = row.querySelector('.md-cloud-popup'); if (old) { closeMenu?.(); return; } closeMenu?.();
        const popup=doc.createElement('div'); popup.className='md-cloud-popup'; popup.setAttribute('role','menu');
        const close=()=>{popup.remove();doc.removeEventListener('pointerdown',outside,true);doc.defaultView.removeEventListener('keydown',onkey,true);if(closeMenu===close)closeMenu=null;}; closeMenu=close;
        const outside=e=>{if(!row.contains(e.target)) close();}; const onkey=e=>{if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();close();menu.focus();}};
        for (const [label,fn] of [['重命名',()=>{renameId=item.id;renameDraft=item.folder?item.name:item.name.replace(/\.[^.]+$/,'');renderCloud();const input=cloudPane.querySelector('.md-cloud-rename input');input?.focus();input?.select();}], ['移到回收站',()=>{void deleteFile(item);} ]]) {const option=doc.createElement('button');option.type='button';option.setAttribute('role','menuitem');option.textContent=label;option.addEventListener('click',()=>{close();fn();});popup.append(option);}
        row.append(popup); const r=menu.getBoundingClientRect(); const bounds=popup.getBoundingClientRect(); popup.style.left=Math.max(4,Math.min(r.right-bounds.width,doc.defaultView.innerWidth-bounds.width-4))+'px'; popup.style.top=Math.max(4,Math.min(r.bottom,doc.defaultView.innerHeight-bounds.height-4))+'px';doc.addEventListener('pointerdown',outside,true);doc.defaultView.addEventListener('keydown',onkey,true);popup.querySelector('button').focus();
      });
      if(renameId===item.id){const form=doc.createElement('form');form.className='md-cloud-rename';const input=doc.createElement('input');input.value=renameDraft;input.addEventListener('input',()=>{renameDraft=input.value;});input.setAttribute('aria-label','重命名 '+item.name);input.enterKeyHint='done';input.disabled=mutationBusy||busy;const extension=item.folder?'':item.name.match(/\.[^.]+$/)?.[0]||'';const suffix=doc.createElement('span');suffix.className='md-cloud-extension';suffix.textContent=extension;input.addEventListener('keydown',e=>{if(e.isComposing && e.key==='Enter'){e.preventDefault();return;}if(e.key==='Escape'){e.preventDefault();renameId='';renameDraft='';renderCloud();}});form.addEventListener('submit',e=>{e.preventDefault();void renameItem(item,input.value+extension);});form.append(input,suffix); name.replaceWith(form); const editing = doc.createElement('div'); editing.className = button.className; editing.append(icon, details); button.replaceWith(editing); const onEscape=e=>{if(e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopImmediatePropagation();renameId='';renameDraft='';renderCloud();}};const outside=e=>{if(!form.contains(e.target)&&!mutationBusy){renameId='';renameDraft='';renderCloud();}};doc.addEventListener('pointerdown',outside,true);doc.defaultView.addEventListener('keydown',onEscape,true);closeRenameKey=()=>{doc.removeEventListener('pointerdown',outside,true);doc.defaultView.removeEventListener('keydown',onEscape,true);closeRenameKey=null;};}

    }
    lastHighlight = binding?.draftId === current() ? binding.id : '';
    if (nextLink) addButton(listError && retryPage && !retryOpenItem ? '重试加载' : '加载更多', () => { void loadMore(); }, loading);
    cloudPane.append(account);
    expireInfo();
  }
  function attachSidebar(value, target = 'editor') {
    if (!value || cloudSidebars.has(target)) return;
    if (!cloudPane) { cloudPane = document.createElement('div'); cloudPane.className = 'md-cloud-panel'; }
    const pane = value.addView({key:'cloud', label:'云文件', icon:'M7 18h10a4 4 0 0 0 .3-8A5.5 5.5 0 0 0 6.7 9 4.5 4.5 0 0 0 7 18z', onActive: active => {
      if (active) {
        // One cloud view follows the active panel, keeping account and folder state shared.
        if (sidebar !== value && sidebar?.selectedView === 'cloud') sidebar.close();
        sidebar = value; pane.append(cloudPane); renderCloud();
        if (!auth && !preparing) void prepare();
      } else if (sidebar === value) { closeMenu?.(); closeRenameKey?.(); renameId=''; renameDraft=''; }
    }});
    cloudSidebars.set(target, value);
    if (!sidebar) { sidebar = value; pane.append(cloudPane); renderCloud(); }
    if (wantOpen === target) showCloud(target);
  }
  function activeTarget() {
    const doc = window.mdWorkspaceHosts?.activeDocument() || document;
    const active = doc.activeElement;
    if (active?.closest?.('.preview-panel')) return 'preview';
    if (active?.closest?.('.editor-panel')) return 'editor';
    for (const [target, value] of cloudSidebars) {
      if (value.element.ownerDocument === doc && doc !== document) return target;
    }
    return sidebar?.isOpen() && sidebar.selectedView === 'cloud' && sidebar.element.ownerDocument === doc
      ? [...cloudSidebars].find(([, value]) => value === sidebar)?.[0] || 'editor' : 'editor';
  }
  function showCloud(target = 'editor') {
    const selected = cloudSidebars.get(target);
    if (!selected) { wantOpen = target; return; }
    wantOpen = false; selected.selectView('cloud'); selected.open();
  }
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
      status(errorMessage(error), true);
    };
    let task;
    try { task = Promise.resolve(instance.connect()); }
    catch (error) { connectFailed(error); return; }
    connecting = true; connectionPromise = task; listError = ''; info = ''; renderCloud();
    task.then(() => {
      if (started !== generation || auth !== instance) return;
      connecting = false; void refresh('已连接 OneDrive。');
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
  async function createFolder(name) {
    if (mutationBusy || busy) return; mutationBusy = true; renderCloud();
    const started = generation, request = listGeneration, client = graph, parent = folders.at(-1)?.id;
    try { await client.createFolder(parent, name); if (started !== generation || request !== listGeneration || client !== graph) return; creatingFolder = false; await refresh('文件夹已创建。'); }
    catch (error) { if (started === generation && request === listGeneration) { listError = errorMessage(error); renderCloud(); } }
    finally { mutationBusy = false; renderCloud(); }
  }
  async function renameItem(item, newName) {
    if (mutationBusy || busy) return;
    renameDraft = item.folder?newName:newName.slice(0,-(item.name.match(/\.[^.]+$/)?.[0].length||0));
    if (!item.folder && !/\.(md|markdown|mdown)$/i.test(newName)) { listError='文件名须保留 .md、.markdown 或 .mdown 扩展名。'; renderCloud(); return; }
    mutationBusy = true; ++openGeneration; info = '正在重命名…'; listError = ''; renderCloud();
    const started=generation, request=listGeneration, client=graph, parentId=folders.at(-1)?.id;
    try { const result=await client.rename({id:item.id,eTag:item.eTag,name:item.name,newName,parentId,folder:!!item.folder});
      if(started!==generation || client!==graph) return;
      if(binding?.id===item.id) {binding.name=result.name;binding.eTag=result.eTag;}
      if(request!==listGeneration) return;renameId='';renameDraft='';await refresh();info='已重命名。';renderCloud();
    } catch(error) {if(started===generation && request===listGeneration){listError=errorMessage(error);renderCloud();}}
    finally {mutationBusy=false;if (info === '正在重命名…') info = '';renderCloud();}
  }
  async function deleteFile(item) {
    if (mutationBusy || busy) return; mutationBusy = true; ++openGeneration; info = '正在移到回收站…'; listError = ''; renderCloud();
    const started = generation, request = listGeneration, client = graph;
    try { if (item.folder) await client.deleteFolder(item.id, item.eTag, item.name); else await client.deleteFile(item.id, item.eTag, item.name); if (started !== generation || client !== graph) return; if (binding?.id === item.id || item.folder && binding?.ancestors?.includes(item.id)) { binding = null; imageError = ''; status(''); } if (request !== listGeneration) return; confirmDelete = ''; await refresh(); info = '已移到 OneDrive 回收站。'; renderCloud(); }
    catch (error) { if (started === generation && request === listGeneration) { listError = errorMessage(error); renderCloud(); } }
    finally { mutationBusy = false; renderCloud(); }
  }
  function attachImages(target, client) {
    const parentId = target.rootId;
    target.loadImages = async () => {
      const marked = await import(new URL('vendor/marked.esm.js', import.meta.url));
      return createCloudImages({readImage:href => client.readImage(parentId,href),createReader:() => client.imageReader(parentId),lex:marked.lexer,walkTokens:marked.walkTokens});
    };
  }
  async function openItem(item) {
    if (mutationBusy) return;
    if (!window.mdDrafts || !graph) { listError = '本地草稿不可用，无法安全打开云端文件。'; renderCloud(); return; }
    retryOpenItem = null;
    const started = generation, request = ++openGeneration, client = graph, before = current(), beforeText = window.mdEditor?.getValue();
    try {
      await window.mdDrafts.flush();
      if (started !== generation || request !== openGeneration || client !== graph || (before ? current() !== before : window.mdEditor?.getValue() !== beforeText)) return;
      const draftId = current(); info = '正在打开…'; listError = ''; renderCloud();
      const file = await client.open(item.id);
      const valid = () => started === generation && request === openGeneration && client === graph && current() === draftId;
      if (!valid()) return;
      await window.mdDrafts.openFile(file.text, file.name, valid);
      if (started !== generation || request !== openGeneration || client !== graph) return;
      imageError = '';
      binding = { ...file, draftId: current(), rootId: folders.at(-1)?.id || rootId, ancestors: folders.map(folder => folder.id), savedText: file.text };
      attachImages(binding, client); info = ''; renderCloud(); status('已打开 OneDrive 文件。');
      const owner = sidebar?.element.ownerDocument.defaultView;
      if (owner?.matchMedia('(max-width: 600px)').matches) sidebar.close();
    } catch (error) { if (started === generation && request === openGeneration && error.name !== 'AbortError') { info = ''; listError = errorMessage(error); retryOpenItem = item; renderCloud(); } }
  }
  async function logout() {
    const old = auth, oldPrepare = preparing, oldConnection = connectionPromise, started = ++generation;
    const wasConnected = old?.connected(); ++listGeneration; ++openGeneration;
    auth = graph = binding = null; imageError = ''; rootId = ''; folders = []; creatingFolder = false; confirmDelete = ''; renameId = ''; renameDraft = ''; items = []; nextLink = ''; visited = new Set(); loading = connecting = false; initializing = true; listError = ''; retryOpenItem = null; info = '正在断开…'; renderCloud();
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
      if (!listError && sidebar?.isOpen() && sidebar.selectedView === 'cloud') void prepare();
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
    if (busy || mutationBusy) { status('OneDrive 操作进行中'); return; }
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
  async function save() {
    showCloud(activeTarget());
    await perform(async () => {
      if (!window.mdDrafts) throw new Error('本地草稿不可用，无法安全保存到 OneDrive。');
      await window.mdDrafts.flush();
      const draftId = current(), text = window.mdEditor.getValue(), operation = generation;
      const existing = binding?.draftId === draftId ? binding : null;
      status('正在保存到 OneDrive…');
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
      if (sidebar?.isOpen() && sidebar.selectedView === 'cloud') await refresh();
      if (current() === draftId && generation === operation) { status(window.mdEditor.getValue() === text ? '已保存到 OneDrive。' : 'OneDrive · 有未保存更改'); }
    });
  }
  function syncCloudState() {
    if (binding?.draftId === current()) status(window.mdEditor?.getValue() === binding.savedText ? 'OneDrive · 已保存' : 'OneDrive · 有未保存更改');
    else { imageError = ''; status(''); }
    const selected = binding?.draftId === current() ? binding.id : '';
    if (selected !== lastHighlight && cloudPane) {
      lastHighlight = selected;
      for (const button of cloudPane.querySelectorAll('.md-cloud-panel-file')) {
        const active = button.dataset.cloudId === selected; button.classList.toggle('is-current', active);
        if (active) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
      }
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
