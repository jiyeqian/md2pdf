export const registrationPath = '/test-browser-registration';
export const registrationFragment = '#md2pdf-register=';
export const registrationToken = /^[a-f0-9]{64}$/;
export const registrationSites = Object.freeze({
  'official-static': 'https://md2pdf.qianjiye.de/',
  'official-server': 'https://md2pdf.app.workbuddy.host/',
  local: 'http://localhost:3000/',
});

export function takeRegistrationToken(env) {
  const hash = env.location?.hash;
  if (!hash?.startsWith(registrationFragment)) return null;
  const token = hash.slice(registrationFragment.length);
  const url = new URL(env.location.href);
  url.hash = '';
  env.history.replaceState(env.history.state, '', url.href);
  return registrationToken.test(token) ? token : null;
}

export function mountBrowserRegistration(doc, { token, endpoint, site, enabled, getTestBrowser, openPrivacy }) {
  if (!token || !(Object.hasOwn(registrationSites, site)) ||
      new URL(registrationSites[site]).origin !== doc.location.origin || !enabled()) return;
  const dialog = doc.createElement('dialog');
  dialog.className = 'analytics-dialog';
  dialog.setAttribute('aria-labelledby', 'analytics-registration-title');
  dialog.innerHTML = '<header class="analytics-heading"><h2 id="analytics-registration-title">登记测试浏览器</h2><button class="analytics-close" type="button" aria-label="关闭">×</button></header><p role="status"></p><div class="analytics-actions analytics-registration-actions"><button type="button" data-privacy>隐私与统计</button><button type="button" data-register>登记此浏览器</button></div>';
  const action = dialog.querySelector('[data-register]');
  const privacy = dialog.querySelector('[data-privacy]');
  const status = dialog.querySelector('[role="status"]');
  let grant = token;
  let busy = false;
  function update(message) {
    const needsConsent = !!grant && !getTestBrowser();
    privacy.hidden = !needsConsent;
    action.hidden = needsConsent || !grant;
    action.disabled = busy;
    status.textContent = message ?? (needsConsent ? '请先允许访问统计。' : '登记后，统计报表可排除此浏览器。');
  }
  dialog.querySelector('.analytics-close').onclick = () => dialog.close();
  privacy.onclick = () => { dialog.close(); openPrivacy(); };
  action.onclick = async () => {
    const visitorId = getTestBrowser();
    if (!grant || busy || !visitorId) { update(); return; }
    busy = true;
    update('登记测试浏览器…');
    let message;
    try {
      const response = await doc.defaultView.fetch(new URL(registrationPath, endpoint), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: grant, visitorId }),
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout?.(12000),
      });
      if (response.status === 204) {
        grant = null;
        message = '已登记。刷新统计报表即可生效。';
      } else if (response.status === 409) {
        grant = null;
        message = '链接已失效或名单已满，请在统计 App 核对后重新生成链接。';
      }
    } catch { /* A network or service failure can be retried while the grant is valid. */ }
    busy = false;
    update(message ?? '暂时无法登记，请重试。');
  };
  doc.body.append(dialog);
  update();
  dialog.showModal();
  return {
    reopen() { if (!grant || dialog.open || busy) return; update(); dialog.showModal(); },
    remove() { dialog.remove(); },
  };
}
