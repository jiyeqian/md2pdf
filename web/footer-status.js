// 两种部署共用底栏状态；高优先级操作不会被后台就绪消息覆盖。
(() => {
  const states = new Map();
  const labels = {
    preparing:'获取离线资源…', update:'发现新版本，可保存并更新。', retry:'离线资源获取失败。',
    unsupported:'当前环境不支持离线启动。', checking:'检查更新…', latest:'已是最新版本。',
    applying:'保存草稿并更新…',
  };
  const actionLabels = {update:'保存并更新', retry:'点击重试'};
  const priority = {applying:9, saveError:8, updateSwitch:8, checking:7, latest:6, retry:5, update:4, preparing:2};
  const levels = {preparing:'info', update:'info', retry:'warning', unsupported:'warning', checking:'info', latest:'success', applying:'info'};
  const failures = {
    updateOffline: ['当前离线，无法检查更新。', '恢复网络连接后，重试检查更新。', '重试检查', 'warning'],
    updateUnsupported: ['当前环境不支持检查更新。', '通过 HTTPS 或 localhost 打开应用，并确认浏览器支持 Service Worker。', null, 'warning'],
    updateUnavailable: ['更新组件未就绪。', '等待页面加载完成后重试检查。若仍失败，先保存文档，再重新打开应用。', '重试检查', 'warning'],
    updateNotReady: ['更新资源尚未就绪。', '等待资源准备完成后，重试检查更新。', '重试检查', 'warning'],
    updateRequest: ['更新请求失败。', '检查网络和站点是否可访问，再重试检查更新。', '重试检查'],
    updateInstall: ['新版资源安装失败。', '检查网络连接和浏览器存储空间，再重试检查更新。', '重试检查'],
    updateInstallTimeout: ['新版资源安装超时。', '等待新版资源准备完成后，重试检查更新。', '重试检查'],
    updateQueryTimeout: ['获取版本状态超时。', '等待更新组件响应后，重试检查更新。', '重试检查'],
    updateState: ['无法读取版本状态。', '重试检查更新。若仍失败，先保存文档，再重新打开应用。', '重试检查'],
    saveError: ['草稿保存失败，更新已暂停。', '检查浏览器存储空间和设置，再重试保存。保存成功后将继续更新。', '重试保存'],
    updateSwitch: ['切换到新版失败。', '草稿已保存到浏览器。重试切换到新版。', '重试更新'],
  };
  const unresolved = new Map();
  let busy = false, applying = false;
  function normalizeIssue(issue) {
    if (!issue || !['request','integrity','storage'].includes(issue.stage)) return;
    const path = typeof issue.resource === 'string' && /^\/[a-zA-Z0-9_./%-]{0,200}$/.test(issue.resource) ? issue.resource : '';
    const reason = /^(?:redirect|mismatch|quota|[45][0-9]{2})$/.test(issue.reason) ? issue.reason : '';
    return {stage:issue.stage, resource:path, reason};
  }
  function updateDetails(state, entry) {
    const issue = normalizeIssue(entry?.issue);
    const failure = failures[state] || (state === 'retry' && issue && [
      labels.retry, '检查网络和浏览器存储空间，再重试。', '重试获取离线资源',
    ]);
    if (!failure) return;
    const [text, guidance, actionLabel] = failure;
    const stages = {request:'请求资源失败', integrity:'资源校验失败', storage:'写入浏览器缓存失败'};
    const reasons = {redirect:'资源请求被重定向', mismatch:'内容与资源清单不一致', quota:'浏览器存储空间不足'};
    const reason = issue?.reason && (reasons[issue.reason] || 'HTTP ' + issue.reason);
    const diagnostic = issue ? [stages[issue.stage], issue.resource, reason].filter(Boolean).join('，') + '。' : '';
    return {
      text, detailsText:diagnostic + guidance, hideSummary:true, actionLabel, action:entry?.action,
      canRetry:() => states.get(entry?.group) === entry && !busy && !applying,
    };
  }
  function rank(entry) { return priority[entry.state] ?? 6; }
  function resolve(group) {
    for (const state of unresolved.get(group) || []) {
      if (![...unresolved].some(([other, reasons]) => other !== group && reasons.has(state))) {
        window.mdMessages?.resolve?.('system', state);
      }
    }
    unresolved.delete(group);
  }
  function render() {
    const node = document.querySelector('#app-resource-status');
    if (!node) return;
    const current = [...states.values()].filter(entry=>entry.state!=='unsupported').sort((a,b)=>rank(b)-rank(a))[0];
    node.replaceChildren();
    const center = node.closest('.app-bottom-center');
    if (center) {
      center.dataset.mdTip = '';
      center.title = [...states.values()].some(entry => entry.state === 'unsupported') ? labels.unsupported : '';
    }
    if (!current) return;
    const details = updateDetails(current.state, current);
    const level = failures[current.state]?.[3] || levels[current.state] || 'error';
    const control = document.createElement(details || current.action ? 'button' : 'span');
    if (details || current.action) {
      control.type = 'button';
      control.disabled = busy;
      if (details) control.setAttribute('aria-haspopup', 'dialog');
      else if (actionLabels[current.state]) control.title = actionLabels[current.state];
    }
    control.dataset.level = level;
    const text = document.createElement('span');
    text.className = 'md-status-text';
    text.textContent = details?.text || labels[current.state];
    if (level === 'warning' || level === 'error') control.append(window.mdStatus.icon(document, level));
    control.append(text);node.append(control);
    if (details) control.addEventListener('click', () => window.mdStatus.showDetails(control, details));
    else if (current.action) control.addEventListener('click',async()=>{
      if(busy)return;
      busy=true;render();
      try { await current.action(); }
      catch { /* 保持原操作入口，便于再次尝试。 */ }
      finally {busy=false;render();}
    });
  }
  function set(group,state,action,issue) {
    const changed = states.get(group)?.state !== state;
    const entry = {group,state,action,issue};
    states.set(group,entry);
    if (state === 'latest') resolve(group);
    const dialog = updateDetails(state, entry);
    const level = failures[state]?.[3] || levels[state] || (dialog ? 'error' : undefined);
    const message = {category:'system', level, text:dialog?.text || labels[state], key:state, dialog, updateIssue:normalizeIssue(issue)};
    if (dialog) {
      if (!unresolved.has(group)) unresolved.set(group, new Set());
      unresolved.get(group).add(state);
    }
    if (changed && level) window.mdMessages?.publish(message);
    else if (dialog) window.mdMessages?.updateDetails?.(message);
    render();
  }
  function clear(group) {
    states.delete(group);
    resolve(group);
    render();
  }
  async function saveAndUpdate(activate) {
    if (applying) return;
    applying = true;
    const retry = () => saveAndUpdate(activate);
    set('save','applying');
    try {
      try {
        if (!window.mdDrafts) throw new Error('草稿尚未就绪');
        await window.mdDrafts.flush();
      } catch { set('save','saveError',retry); return; }
      try {
        await activate();
      } catch { set('save','updateSwitch',retry); return; }
      clear('update');
      clear('save');
    } finally { applying = false; }
  }
  window.mdFooterStatus={set,clear,saveAndUpdate,updateDetails,normalizeIssue};
})();


// A fixed footer can show one message while preserving the state of each operation.
(() => {
  const slots = { editor: new Map(), preview: new Map(), system: new Map(), templates: new Map() };
  const selectors = { editor: '#draft-save-status', preview: '#status', system: '#app-system-status', templates: '#app-template-status' };
  const priority = { error: 4, warning: 3, success: 2, info: 2 };
  const displayed = new WeakMap();
  // Persist only a stable key and the short result, never document-specific inputs.
  const operationResults = {
    'pdf-share': ['preview','error','PDF 分享失败。','请选择「下载文件」保存 PDF。'],
    'doi-invalid': ['editor','error','DOI 无法识别。','请输入 DOI 编号（如 10.1000/182）或完整的 doi.org 链接。'],
    'doi-bibtex': ['editor','error','BibTeX 校验失败。','请填写完整的 BibTeX 条目。若填写了 doi 字段，请确认格式正确且与当前 DOI 一致。'],
    'doi-insert': ['editor','warning','DOI 引用未插入。','请把光标移到正文，确认插入位置后重试。'],
    'onedrive-login': ['cloud','error','OneDrive 登录失败。','请重新连接 OneDrive。'],
    'onedrive-load': ['cloud','error','OneDrive 无法打开。','请刷新页面后重试。'],
    'pdf-font-fallback': ['preview','warning','PDF 已使用替代字体生成。','分页和版式可能不同。请安装所需字体后重新导出。'],
    'print-font-fallback': ['preview','warning','已用替代字体打开打印。','分页和版式可能不同。请安装所需字体后重新打印。'],
    'toolbar-insert': ['editor','error','工具栏内容未插入。','请确认光标位置后重试。'],
    'editor-fallback': ['editor','warning','已切换为纯文本编辑。','请先保存 Markdown 正文，再刷新页面以恢复完整编辑功能。'],
    'layout-bibliography': ['preview','warning','文献列表未生成。','请给文献列表章节加上 role=bibliography，再重新预览。若仍有旧的 bibliography 开关，请删除。'],
    'layout-toc': ['preview','warning','目次未生成。','请给目次章节加上 role=toc，或关闭目次。'],
    'layout-legacy-bibliography': ['preview','warning','参考文献旧配置已忽略。','请删除 bibliography 开关，改用 role=bibliography 章节。'],
    'layout-gb-structure': ['preview','warning','标准章节需核对。','请核对附录性质、章节名称和章节顺序。'],
    'layout-gb-markup': ['preview','warning','部分章节标记未生效。','请在专业检查面板核对章节属性、角色或附录数量。'],
    'layout-author': ['preview','warning','部分作者单位未进入排版。','请在专业检查面板核对作者与单位的关联。'],
    'export-options': ['preview','error','请检查排版选项。','请修正无效的排版选项，再重新导出。']
  };
  function operationDetails(id) {
    if (!Object.hasOwn(operationResults, id)) return null;
    const [category, level, text, guidance] = operationResults[id];
    return {category, level, text, guidance, key:'operation:' + id};
  }
  function operation(id, {slot, group = id, node, note = ''} = {}) {
    const entry = operationDetails(id);
    if (!entry) return;
    const {text, guidance, level, category, key} = entry;
    if (slot) {
      set(slot, group, text, {level, category, detailsText:note ? guidance + ' ' + note : guidance, hideSummary:true, key, repeat:true});
      return;
    }
    window.mdMessages?.publish({text, level, category, key});
    if (!node) return;
    const doc = node.ownerDocument;
    const result = doc.createElement('button');
    result.type = 'button';
    result.className = 'md-operation-result';
    result.textContent = text;
    result.setAttribute('aria-expanded','false');
    const detail = doc.createElement('span');
    detail.className = 'md-operation-guidance';
    detail.textContent = guidance;
    detail.hidden = true;
    result.addEventListener('click', () => {
      detail.hidden = !detail.hidden;
      result.setAttribute('aria-expanded', String(!detail.hidden));
    });
    node.replaceChildren(result, detail);
  }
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
    if (entry.actionLabel && entry.action && (!entry.canRetry || entry.canRetry())) {
      const retry = doc.createElement('button');
      retry.type = 'button';
      retry.className = 'primary';
      retry.textContent = entry.actionLabel;
      retry.addEventListener('click', () => {
        const allowed = !entry.canRetry || entry.canRetry();
        close({restoreFocus:!allowed});
        if (allowed) entry.action();
      });
      actions.append(retry);
    }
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
    if (entry.level === 'warning' || entry.level === 'error') control.append(icon(doc, entry.level));
    control.append(text);
    if (hasDetails) {
      control.type = 'button';
      control.setAttribute('aria-haspopup', 'dialog');
      const levelLabel = window.mdMessages?.levelMeta?.(entry.level)?.label;
      if (levelLabel) control.setAttribute('aria-label', levelLabel + '：' + entry.text);
      control.addEventListener('click', () => { entry.beforeDetails?.(); details(control, entry); });
    }
    node.append(control);
  }

  function set(slot, group, text, {level = 'info', category = slot, href, linkText, detailsText, hideSummary, renderDetails, beforeDetails, baseline = false, rank, run, key = slot + ':' + group, repeat = false, history = true} = {}) {
    text = window.mdMessages?.formatText?.(text) ?? text;
    const groups = slots[slot];
    const old = groups.get(group);
    const sameMessage = old && old.text === text && old.level === level && old.run === run;
    if (!repeat && sameMessage && old.href === href && old.linkText === linkText && old.detailsText === detailsText && old.hideSummary === hideSummary && !renderDetails && old.beforeDetails === beforeDetails) return;
    clearTimeout(old?.timer);
    groups.delete(group);
    if (text) {
      const entry = {text, level, run, href, linkText, detailsText, hideSummary, renderDetails, beforeDetails,
        rank:rank ?? (baseline && level !== 'error' ? (level === 'warning' ? 1.5 : 1) : priority[level])};
      const message = {category, level, text, key, run};
      if (level === 'warning' || level === 'error') {
        message.dialog = {text, href, linkText, detailsText, hideSummary, renderDetails};
      }
      if (history) {
        if (sameMessage && !repeat) window.mdMessages?.updateDetails?.(message);
        else window.mdMessages?.publish(message);
      }
      groups.set(group, entry);
      if (level === 'success') entry.timer = setTimeout(() => {
        if (groups.get(group) !== entry) return;
        groups.delete(group);
        render(slot);
      }, 4000);
    }
    render(slot);
  }
  window.mdStatus = {set, icon, operation, operationDetails, showDetails:details, openDetails:slot => statusNode(slot)?.querySelector('button')?.click()};
})();
