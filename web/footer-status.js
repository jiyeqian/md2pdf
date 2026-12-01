// 两种部署共用底栏状态；高优先级操作不会被后台就绪消息覆盖。
(() => {
  const states = new Map();
  const labels = {
    preparing:'准备离线资源…', update:'保存并更新', retry:'重试离线准备',
    saveError:'保存失败请重试', checkError:'检查更新失败，点击重试', unsupported:'不支持离线启动',
    checking:'正在检查更新…', latest:'已是最新版本',
  };
  const priority = {saveError:8, checking:7, checkError:6, latest:6, retry:5, update:4, preparing:2, unsupported:1};
  let busy = false;
  function render() {
    const node = document.querySelector('#app-resource-status');
    if (!node) return;
    const current = [...states.values()].filter(entry=>entry.state!=='unsupported').sort((a,b)=>priority[b.state]-priority[a.state])[0];
    node.replaceChildren();
    const center = node.closest('.app-bottom-center');
    if(center)center.title=[...states.values()].some(entry=>entry.state==='unsupported')?labels.unsupported:'';
    if (!current) return;
    const control = document.createElement(current.action ? 'button' : 'span');
    if (current.action) {control.type='button';control.disabled=busy;}
    const icon = document.createElement('span');icon.className='resource-icon';icon.setAttribute('aria-hidden','true');
    icon.textContent = ['retry','saveError','unsupported'].includes(current.state) ? '!' : '↻';
    const text = document.createElement('span');text.textContent=labels[current.state];
    control.append(icon,text);node.append(control);
    if (current.action) control.addEventListener('click',async()=>{
      if(busy)return;
      busy=true;render();
      try { await current.action(); }
      catch { /* 保持原操作入口，便于再次尝试。 */ }
      finally {busy=false;render();}
    });
  }
  function set(group,state,action) {
    const changed = states.get(group)?.state !== state;
    states.set(group,{state,action}); render();
    const level = {update:'info', retry:'warning', saveError:'error', checkError:'error', latest:'success'}[state];
    if (changed && level) window.mdMessages?.publish({category:'system', level, text:labels[state], key:state});
  }
  function clear(group) {states.delete(group);render();}
  async function saveAndUpdate(activate) {
    try {
      if(!window.mdDrafts)throw new Error('草稿尚未就绪');
      await window.mdDrafts.flush();
    } catch {set('save','saveError',()=>saveAndUpdate(activate));return;}
    clear('save');
    await activate();
  }
  window.mdFooterStatus={set,clear,saveAndUpdate};
})();


// A fixed footer can show one message while preserving the state of each operation.
(() => {
  const slots = { editor: new Map(), preview: new Map() };
  const selectors = { editor: '#draft-save-status', preview: '#status' };
  const priority = { error: 4, warning: 3, success: 2, info: 2 };
  const displayed = new WeakMap();
  function details(node, text) {
    const doc = node.ownerDocument;
    const dialog = doc.createElement('dialog');
    dialog.className = 'template-confirm md-status-details';
    dialog.setAttribute('aria-label', '消息详情');
    const message = doc.createElement('p');
    message.textContent = text;
    const actions = doc.createElement('div');
    actions.className = 'template-confirm-actions';
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'template-confirm-cancel';
    close.textContent = '关闭';
    close.addEventListener('click', () => dialog.close());
    actions.append(close);
    dialog.append(message, actions);
    doc.body.append(dialog);
    dialog.addEventListener('close', () => { dialog.remove(); if (node.isConnected) node.focus(); }, { once: true });
    dialog.showModal();
  }
  function render(slot) {
    const selector = selectors[slot];
    const node = window.mdWorkspaceHosts?.query(selector) || document.querySelector(selector);
    if (!node) return;
    const entry = [...slots[slot].values()].reverse().reduce((chosen, current) => (
      !chosen || current.rank > chosen.rank ? current : chosen
    ), null);
    if (displayed.has(node) && displayed.get(node) === entry) return;
    displayed.set(node, entry);
    node.replaceChildren();
    node.dataset.error = String(entry?.level === 'error');
    node.dataset.level = entry?.level || '';
    if (!entry) return;
    const doc = node.ownerDocument;
    if (entry.href) {
      const link = doc.createElement('a');
      link.href = entry.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = entry.text;
      link.title = entry.text;
      node.append(link);
    } else if (entry.level === 'error' || entry.level === 'warning' || entry.text.length > 25) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = entry.text;
      button.title = entry.text;
      button.setAttribute('aria-haspopup', 'dialog');
      button.addEventListener('click', () => details(button, entry.text));
      node.append(button);
    } else {
      node.textContent = entry.text;
    }
  }
  function set(slot, group, text, {level = 'info', history, href, baseline = false} = {}) {
    const groups = slots[slot];
    const old = groups.get(group);
    if (old && old.text === text && old.level === level && old.href === href) return;
    clearTimeout(old?.timer);
    groups.delete(group);
    if (text) {
      const rank = baseline && level !== 'error' ? (level === 'warning' ? 1.5 : 1) : priority[level];
      const entry = {text, level, href, rank};
      groups.set(group, entry);
      if (level === 'success') entry.timer = setTimeout(() => {
        if (groups.get(group) !== entry) return;
        groups.delete(group);
        render(slot);
      }, 4000);
      if (history) window.mdMessages?.publish({category:slot, level, text:history, key:group + ':' + level + ':' + history});
    }
    render(slot);
  }
  window.mdStatus = {set, showDetails:details};
})();
