const el = id => document.getElementById(id);
const number = new Intl.NumberFormat('zh-CN');
const timestamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
const siteNames = { all: '全部', local: '本地', 'official-static': '官方静态版', 'official-server': '官方服务器版', 'self-hosted': '自建', legacy: '历史记录' };
const deploymentNames = { all: '全部', server: '服务器版', static: '静态版' };
const eventNames = { all: '全部事件', page_view: '页面访问', template_selected: '选择模板', preview_finished: '预览完成', export_started: '开始导出', export_finished: '导出完成', export_failed: '导出失败', offline_ready: '离线就绪' };
const dimensionNames = { country: '国家或地区', device: '设备', browser: '浏览器', source: '来源', campaign: '活动', language: '语言', os: '系统', version: '版本', template: '模板', template_theme: '主题', preview_success: '预览结果', preview_duration: '预览耗时', export_method: '导出方式', export_error: '导出错误', offline_ready: '离线状态' };
const errors = {
  'login-required': '登录已失效，请重新登录。',
  'enrollment-required': '请先配置通行密钥。',
  'enrollment-denied': '登记密钥无效。',
  'challenge-expired': '请求已过期，请重试。',
  'credential-rejected': '通行密钥校验失败。',
  'rate-limit': '操作太频繁，请稍后再试。',
  'profile-name': '请输入 1 至 50 个字符的浏览器名称。',
  'profile-not-found': '这条浏览器记录已删除。',
};
let report;
let loadId = 0;
let series = [];
let applications = [];
let lastInvite;
let profilesById = new Map();
let managedProfile;
let pendingRemoval;
function status(message = '') { el('status').textContent = message; }

async function api(path, body) {
  const response = await fetch('./api/' + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) {
    if (response.status === 401) showLogin();
    throw new Error(errors[value.error] || '暂时无法完成操作，请稍后重试。');
  }
  return value;
}

const from64 = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
const to64 = value => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function publicKeyOptions(options, create) {
  const parse = create ? window.PublicKeyCredential?.parseCreationOptionsFromJSON : window.PublicKeyCredential?.parseRequestOptionsFromJSON;
  if (parse) return parse.call(window.PublicKeyCredential, options);
  const key = { ...options, challenge: from64(options.challenge) };
  if (create) key.user = { ...options.user, id: from64(options.user.id) };
  const field = create ? 'excludeCredentials' : 'allowCredentials';
  if (options[field]) key[field] = options[field].map(entry => ({ ...entry, id: from64(entry.id) }));
  return key;
}
function credentialJSON(credential) {
  if (credential.toJSON) return credential.toJSON();
  const response = {};
  for (const key of ['clientDataJSON', 'attestationObject', 'authenticatorData', 'signature', 'userHandle']) {
    if (credential.response[key]) response[key] = to64(credential.response[key]);
  }
  if (credential.response.getTransports) response.transports = credential.response.getTransports();
  return { id: credential.id, rawId: to64(credential.rawId), type: credential.type, response, clientExtensionResults: credential.getClientExtensionResults() };
}
async function signIn(action, enrollmentKey) {
  status();
  const button = action === 'register' ? el('enrollment').querySelector('button') : el('signin');
  button.disabled = true;
  try {
    if (!window.PublicKeyCredential) throw new Error('此浏览器无法使用通行密钥，请使用支持通行密钥的浏览器。');
    const authorization = enrollmentKey ? { enrollmentKey } : {};
    const { options, attempt } = await api(action + '/options', authorization);
    const create = action === 'register';
    const publicKey = publicKeyOptions(options, create);
    const credential = create ? await navigator.credentials.create({ publicKey }) : await navigator.credentials.get({ publicKey });
    if (!credential) return;
    await api(action + '/verify', { ...authorization, attempt, credential: credentialJSON(credential) });
    await showDashboard();
  } catch (error) {
    status(error.name === 'NotAllowedError' ? '通行密钥操作已取消，请重试。' : error.message);
  } finally {
    button.disabled = false;
    el('enrollment').reset();
  }
}
function showLogin() {
  ++loadId;
  report = undefined;
  lastInvite = undefined;
  el('dashboard').hidden = true;
  el('registration').close();
  el('profile-management').close();
  el('logout').hidden = true;
  el('login').hidden = false;
}
function select(id, values, names, fallback = values[0]) {
  const control = typeof id === 'string' ? el(id) : id;
  const current = control.value;
  control.replaceChildren(...values.map(value => new Option(names[value] || value, value)));
  control.value = values.includes(current) ? current : fallback;
}
async function showDashboard() {
  const data = await api('applications');
  applications = data.applications;
  select('application', applications.map(app => app.id), Object.fromEntries(applications.map(app => [app.id, app.name])));
  el('login').hidden = true;
  el('logout').hidden = false;
  el('dashboard').hidden = false;
  await Promise.all([loadReport(), loadProfiles()]);
}
async function loadReport() {
  const id = ++loadId;
  el('refresh').disabled = true;
  status('读取报表…');
  el('report').hidden = true;
  el('browsers').hidden = true;
  el('timestamp').textContent = '';
  try {
    const path = 'report?' + new URLSearchParams({ application: el('application').value, days: el('days').value });
    let snapshot;
    for (let attempt = 0; attempt < 5 && id === loadId; attempt++) {
      snapshot = await api(path);
      if (!snapshot.pending) break;
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    if (id !== loadId) return;
    if (snapshot.pending) { status('报表仍在生成，请稍后刷新。'); return; }
    report = snapshot.report;
    const meta = report.metadata;
    el('timestamp').textContent = `${meta.source} · ${meta.startDay} 至 ${meta.endDay} · 更新于 ${timestamp.format(new Date(meta.generatedAt))}（北京时间）` +
      (snapshot.cache === 'stale' ? ' · 最近一次成功快照' : '');
    const sites = [...new Set(report.breakdowns?.map(value => value.site) || [])].filter(x => x !== 'all');
    select('event-site', ['all', ...sites], siteNames);
    select('deployment', ['all', ...new Set(report.breakdowns?.map(value => value.deployment).filter(value => value !== 'all') || [])], deploymentNames);
    const browsers = report.activeBrowsers?.period.map(entry => entry.site) || [];
    select('browser-site', browsers, siteNames);
    el('report').hidden = false;
    el('browsers').hidden = !browsers.length;
    renderEvents();
    renderBrowsers();
    status();
  } catch (error) { status(error.message); }
  finally { el('refresh').disabled = false; }
}
function metric(label, value) {
  const node = document.createElement('div');
  node.className = 'metric';
  node.textContent = label;
  const strong = document.createElement('strong');
  strong.textContent = number.format(value);
  node.append(strong);
  return node;
}
function table(rows, heading) {
  const node = document.createElement('table');
  const head = node.createTHead().insertRow();
  for (const value of heading) { const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = value; head.append(cell); }
  const body = node.createTBody();
  for (const [label, count] of rows) {
    const row = body.insertRow();
    row.insertCell().textContent = label;
    row.insertCell().textContent = number.format(count);
  }
  return node;
}
function renderEvents() {
  const site = el('event-site').value;
  const deployment = el('deployment').value;
  const scope = site === 'all' && deployment === 'all' ? report :
    report.breakdowns?.find(value => value.site === site && value.deployment === deployment);
  const counts = scope?.dailyEvents || [];
  select('event', ['all', ...new Set(counts.map(row => row.event))], eventNames);
  const selected = el('event').value;
  const total = event => counts.filter(row => event === 'all' || row.event === event).reduce((sum, row) => sum + row.count, 0);
  const metrics = selected === 'all' ? ['all', 'page_view', 'preview_finished', 'export_started'].filter(event => event === 'all' || counts.some(row => row.event === event)) : [selected];
  el('event-metrics').replaceChildren(...metrics.map(event => metric(eventNames[event] || event, total(event))));
  const byDay = new Map();
  for (const row of counts) {
    if (selected !== 'all' && row.event !== selected) continue;
    byDay.set(row.day, (byDay.get(row.day) || 0) + row.count);
  }
  series = [...byDay].sort(([left], [right]) => left.localeCompare(right));
  draw();
  el('details').replaceChildren(table([...series].reverse(), ['日期（UTC）', '次数']));
  el('dimensions').replaceChildren();
  for (const [key, rows] of Object.entries(scope?.dimensions || {})) {
    if (!rows.length) continue;
    const title = document.createElement('h3');
    title.textContent = dimensionNames[key] || key;
    el('dimensions').append(title, table(rows.map(row => [row.value, row.count]), ['类别', '次数']));
  }
}
function draw() {
  const chart = el('trend');
  if (!chart.clientWidth) return;
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  const ratio = devicePixelRatio || 1;
  chart.width = width * ratio; chart.height = height * ratio;
  const ctx = chart.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.fillStyle = '#5d6f86';
  ctx.font = '12px system-ui';
  chart.setAttribute('aria-label', series.length ? '每日使用趋势，数据见每日明细' : '当前筛选下没有数据');
  if (!series.length) { ctx.fillText('当前筛选下没有数据', 8, 24); return; }
  const max = Math.max(...series.map(([, count]) => count), 1);
  const pad = 12;
  const plotHeight = height - 32;
  const step = (width - pad * 2) / series.length;
  ctx.fillStyle = '#4f78a2';
  series.forEach(([, count], index) => {
    const bar = plotHeight * count / max;
    ctx.fillRect(pad + index * step, plotHeight - bar + 6, Math.max(1, step - 2), bar);
  });
  ctx.fillStyle = '#5d6f86';
  ctx.fillText(series[0][0], pad, height - 5);
  if (series.length > 1) {
    const last = series.at(-1)[0];
    ctx.fillText(last, width - pad - ctx.measureText(last).width, height - 5);
  }
}
function renderBrowsers() {
  const source = el('exclude').checked ? report.ordinaryBrowsers : report.activeBrowsers;
  const data = source?.period.find(row => row.site === el('browser-site').value);
  el('browser-metrics').replaceChildren(metric('周期活跃', data?.count ?? 0), metric('首次观察', data?.firstObserved ?? 0), metric('再次访问', data?.returning ?? 0));
}
async function loadProfiles() {
  const { profiles, sites } = await api('profiles');
  const grouped = new Map();
  for (const row of profiles) {
    if (!grouped.has(row.id)) grouped.set(row.id, { label: row.label, sites: [] });
    if (row.site) grouped.get(row.id).sites.push({ application: row.application, site: row.site });
  }
  profilesById = grouped;
  const invite = el('invite');
  select(invite.elements.profile, ['', ...grouped.keys()], Object.fromEntries([['', '新建浏览器记录'], ...Array.from(grouped, ([id, entry]) => [id, entry.label])]));
  select(invite.elements.site, sites, siteNames);
  const output = el('profiles');
  output.replaceChildren();
  for (const [id, profile] of grouped) {
    const row = document.createElement('li');
    row.className = 'profile-row';
    const label = document.createElement('span');
    label.className = 'profile-label';
    label.textContent = profile.label + ' · ' + (profile.sites.map(siteLabel).join('、') || '待关联');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '关联站点';
    button.setAttribute('aria-label', '关联站点：' + profile.label);
    button.onclick = () => openRegistration(id);
    const manage = document.createElement('button');
    manage.type = 'button';
    manage.textContent = '管理';
    manage.setAttribute('aria-label', '管理：' + profile.label);
    manage.onclick = () => openProfileManagement(id);
    const actions = document.createElement('span');
    actions.className = 'profile-actions';
    actions.append(button, manage);
    row.append(label, actions);
    output.append(row);
  }
  updateProfileField();
}
function siteLabel({ application, site }) {
  const name = applications.find(app => app.id === application)?.name || application;
  return `${name} · ${siteNames[site] || site}`;
}

function renderProfileManagement() {
  const profile = profilesById.get(managedProfile);
  el('profile-rename').elements.label.value = profile.label;
  const sites = el('profile-sites');
  sites.replaceChildren();
  if (!profile.sites.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = '暂无关联站点。';
    sites.append(empty);
  }
  for (const link of profile.sites) {
    const row = document.createElement('li');
    row.className = 'profile-row';
    const label = document.createElement('span');
    label.textContent = siteLabel(link);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.textContent = '解除关联';
    remove.setAttribute('aria-label', '解除关联：' + siteLabel(link));
    remove.onclick = () => confirmProfileRemoval(link);
    row.append(label, remove);
    sites.append(row);
  }
}

function openProfileManagement(id) {
  managedProfile = id;
  renderProfileManagement();
  el('profile-settings').hidden = false;
  el('profile-confirmation').hidden = true;
  el('profile-status').textContent = '';
  el('profile-management').showModal();
}

function confirmProfileRemoval(link) {
  const profile = profilesById.get(managedProfile);
  pendingRemoval = link;
  el('profile-confirm').textContent = link ? '解除关联' : '删除记录';
  el('profile-confirm-copy').textContent = link
    ? `解除「${profile.label}」与「${siteLabel(link)}」的关联后，该站点的访问会重新计入活跃浏览器。`
    : `删除「${profile.label}」并解除全部站点关联。各站点的访问会重新计入活跃浏览器。`;
  el('profile-status').textContent = '';
  el('profile-settings').hidden = true;
  el('profile-confirmation').hidden = false;
  el('profile-cancel').focus();
}

function showProfileSettings() {
  el('profile-confirmation').hidden = true;
  el('profile-settings').hidden = false;
  el('profile-rename').elements.label.focus();
}

el('profile-delete').onclick = () => confirmProfileRemoval();
el('profile-cancel').onclick = showProfileSettings;
el('profile-rename').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('profiles/rename', { profile: managedProfile, label: form.elements.label.value });
    await loadProfiles();
    if (profilesById.has(managedProfile)) renderProfileManagement();
    el('profile-status').textContent = '名称已保存。';
  } catch (error) {
    el('profile-status').textContent = error.message;
  } finally { button.disabled = false; }
};
el('profile-confirm').onclick = async () => {
  const button = el('profile-confirm');
  const link = pendingRemoval;
  button.disabled = true;
  el('profile-cancel').disabled = true;
  try {
    await api(link ? 'profiles/unlink' : 'profiles/delete', { profile: managedProfile, ...link });
    await loadProfiles();
    if (link && profilesById.has(managedProfile)) {
      renderProfileManagement();
      showProfileSettings();
      el('profile-status').textContent = '已解除关联。';
    } else {
      el('profile-management').close();
      el('manage').focus();
    }
    if (!link || link.application === el('application').value) await loadReport();
  } catch (error) {
    el('profile-status').textContent = error.message;
  } finally {
    button.disabled = false;
    el('profile-cancel').disabled = false;
  }
};

function updateProfileField() {
  const isNew = !el('invite').elements.profile.value;
  el('profile-name').hidden = !isNew;
  el('invite').elements.label.required = isNew;
}
el('signin').onclick = () => signIn('login');
el('enrollment').onsubmit = event => { event.preventDefault(); signIn('register', event.currentTarget.elements.key.value.trim()); };
el('logout').onclick = async () => {
  try { await api('logout', {}); showLogin(); status(); } catch (error) { status(error.message); }
};
for (const id of ['application', 'days']) el(id).onchange = loadReport;
el('refresh').onclick = () => { loadReport(); loadProfiles().catch(error => status(error.message)); };
for (const id of ['event-site', 'deployment', 'event']) el(id).onchange = renderEvents;
for (const id of ['browser-site', 'exclude']) el(id).onchange = renderBrowsers;
new ResizeObserver(draw).observe(el('trend'));
function openRegistration(profile = '') {
  const form = el('invite');
  form.elements.profile.value = profile;
  form.elements.label.value = '';
  updateProfileField();
  el('invite-status').textContent = '';
  el('invite-actions').hidden = true;
  el('registration').showModal();
  (profile ? form.elements.site : form.elements.label).focus();
}
el('manage').onclick = () => openRegistration();
el('invite').elements.profile.onchange = updateProfileField;
el('invite').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const buttons = [...form.querySelectorAll('button')];
  // Open during the click rather than after the asynchronous link request.
  const tab = event.submitter?.value === 'copy' ? null : window.open('about:blank', '_blank');
  if (tab) tab.opener = null;
  buttons.forEach(button => { button.disabled = true; });
  el('invite-status').textContent = '生成登记链接…';
  el('invite-actions').hidden = true;
  try {
    let profile = form.elements.profile.value;
    if (!profile) {
      const created = await api('profiles', { label: form.elements.label.value });
      form.elements.profile.add(new Option(created.label, created.id));
      form.elements.profile.value = profile = created.id;
      updateProfileField();
    }
    lastInvite = (await api('registration', { application: el('application').value, profile, site: form.elements.site.value })).link;
    el('invite-link').href = lastInvite;
    if (tab && !tab.closed) {
      tab.location.replace(lastInvite);
      el('registration').close();
      status('在新标签页点「登记此浏览器」。');
    } else {
      el('invite-status').textContent = '打开或复制链接。链接有效 5 分钟。';
    }
    el('invite-actions').hidden = false;
    await loadProfiles();
  } catch (error) {
    tab?.close();
    el('invite-status').textContent = error.message;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && lastInvite && !el('dashboard').hidden) {
    loadProfiles().catch(error => status(error.message));
  }
});
el('copy-link').onclick = async () => {
  try { await navigator.clipboard.writeText(lastInvite); el('invite-status').textContent = '已复制链接。'; }
  catch { el('invite-status').textContent = '无法复制。可右键或长按链接。'; }
};
showDashboard().catch(error => {
  showLogin();
  if (error.message !== errors['login-required']) status(error.message);
});
