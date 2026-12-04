// 两种部署共用底栏状态；高优先级操作不会被后台就绪消息覆盖。
(() => {
  const states = new Map();
  const labels = {
    preparing:'获取离线资源…', update:'发现新版本，可保存并更新。', retry:'离线资源获取失败。',
    saveError:'保存失败，请重试。', checkError:'检查更新失败。', unsupported:'当前环境不支持离线启动。',
    checking:'检查更新…', latest:'已是最新版本。',
  };
  const actionLabels = {update:'保存并更新', retry:'点击重试', saveError:'重试保存', checkError:'重新检查更新'};
  const priority = {saveError:8, checking:7, checkError:6, latest:6, retry:5, update:4, preparing:2, unsupported:1};
  const levels = {preparing:'info', update:'info', retry:'warning', saveError:'error', checkError:'error', unsupported:'warning', checking:'info', latest:'success'};
  let busy = false;
  function render() {
    const node = document.querySelector('#app-resource-status');
    if (!node) return;
    const current = [...states.values()].filter(entry=>entry.state!=='unsupported').sort((a,b)=>priority[b.state]-priority[a.state])[0];
    node.replaceChildren();
    const center = node.closest('.app-bottom-center');
    if (center) {
      center.dataset.mdTip = '';
      center.title = [...states.values()].some(entry => entry.state === 'unsupported') ? labels.unsupported : '';
    }
    if (!current) return;
    const control = document.createElement(current.action ? 'button' : 'span');
    if (current.action) {
      control.type = 'button';
      control.disabled = busy;
      if (actionLabels[current.state]) control.title = actionLabels[current.state];
    }
    const icon = window.mdStatus.icon(document, levels[current.state]);
    control.dataset.level = levels[current.state];
    const text = document.createElement('span');
    text.className = 'md-status-text';
    text.textContent = labels[current.state];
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
    if (changed && levels[state]) window.mdMessages?.publish({category:'system', level:levels[state], text:labels[state], key:state});
    states.set(group,{state,action});
    render();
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
  const slots = { editor: new Map(), preview: new Map(), system: new Map(), templates: new Map() };
  const selectors = { editor: '#draft-save-status', preview: '#status', system: '#app-system-status', templates: '#app-template-status' };
  const priority = { error: 4, warning: 3, success: 2, info: 2 };
  const displayed = new WeakMap();
  function statusNode(slot) {
    const selector = selectors[slot];
    return window.mdWorkspaceHosts?.query(selector) || document.querySelector(selector);
  }
  function icon(doc, level) {
    const symbol = doc.createElement('span');
    symbol.className = 'md-message-level-icon';
    symbol.dataset.level = level;
    symbol.setAttribute('aria-hidden', 'true');
    return symbol;
  }
  function details(node, input) {
    const entry = typeof input === 'string' ? {text:input} : input;
    const doc = node.ownerDocument;
    const dialog = doc.createElement('dialog');
    dialog.className = 'template-confirm md-status-details';
    if (entry.className) dialog.classList.add(entry.className);
    dialog.setAttribute('aria-label', entry.label || '消息详情');
    if (!entry.hideSummary) {
      const message = doc.createElement('p');
      message.textContent = entry.text;
      dialog.append(message);
    }
    const detail = doc.createElement('p');
    if (entry.detailsText) detail.textContent = entry.detailsText;
    if (entry.detailsText || entry.href) dialog.append(detail);
    let restoreFocus = true;
    function close(options = {}) {
      restoreFocus = options.restoreFocus !== false;
      dialog.close();
    }
    entry.renderDetails?.(dialog, close);
    if (entry.href) {
      const link = doc.createElement('a');
      link.href = entry.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = entry.linkText || '查看说明';
      link.className = 'md-notice-link';
      detail.append(link);
      if (entry.detailsText) detail.append('。');
    }
    const actions = doc.createElement('div');
    actions.className = 'template-confirm-actions';
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'template-confirm-cancel';
    button.textContent = '关闭';
    button.addEventListener('click', () => close());
    actions.append(button);
    dialog.append(actions);
    doc.body.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (restoreFocus) (node.isConnected ? node : entry.focusFallback)?.focus({preventScroll:true});
    }, { once: true });
    dialog.showModal();
  }
  function render(slot) {
    const node = statusNode(slot);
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
    const hasDetails = entry.href || entry.renderDetails || entry.detailsText || entry.level === 'error' || entry.level === 'warning' || entry.text.length > 25;
    const control = doc.createElement(hasDetails ? 'button' : 'span');
    window.mdOverflowTip?.(control, {text: () => entry.text});
    const text = doc.createElement('span');
    text.className = 'md-status-text';
    text.textContent = entry.text;
    control.append(icon(doc, entry.level), text);
    if (hasDetails) {
      control.type = 'button';
      control.setAttribute('aria-haspopup', 'dialog');
      const levelLabel = window.mdMessages?.levelMeta?.(entry.level)?.label;
      if (levelLabel) control.setAttribute('aria-label', levelLabel + '：' + entry.text);
      control.addEventListener('click', () => details(control, entry));
    }
    node.append(control);
  }

  function set(slot, group, text, {level = 'info', category = slot, href, linkText, detailsText, hideSummary, renderDetails, baseline = false, rank, run} = {}) {
    text = window.mdMessages?.formatText?.(text) ?? text;
    const groups = slots[slot];
    const old = groups.get(group);
    const sameMessage = old && old.text === text && old.level === level && old.run === run;
    if (sameMessage && old.href === href && old.linkText === linkText && old.detailsText === detailsText && old.hideSummary === hideSummary && !renderDetails) return;
    clearTimeout(old?.timer);
    groups.delete(group);
    if (text) {
      const entry = {text, level, run, href, linkText, detailsText, hideSummary, renderDetails,
        rank:rank ?? (baseline && level !== 'error' ? (level === 'warning' ? 1.5 : 1) : priority[level])};
      const message = {category, level, text, key:slot + ':' + group, run};
      if (level === 'warning' || level === 'error') {
        message.dialog = {text, href, linkText, detailsText, hideSummary, renderDetails};
      }
      if (sameMessage) window.mdMessages?.updateDetails?.(message);
      else window.mdMessages?.publish(message);
      groups.set(group, entry);
      if (level === 'success') entry.timer = setTimeout(() => {
        if (groups.get(group) !== entry) return;
        groups.delete(group);
        render(slot);
      }, 4000);
    }
    render(slot);
  }
  window.mdStatus = {set, icon, showDetails:details, openDetails:slot => statusNode(slot)?.querySelector('button')?.click()};
})();
