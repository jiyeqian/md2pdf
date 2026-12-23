// The editor's srcdoc preview inherits this policy; document output has its own stricter CSP.
const BASE = "default-src 'self'; script-src 'self' 'unsafe-inline' data:; style-src 'self' 'unsafe-inline'; frame-src 'self' about: https://login.microsoftonline.com; img-src 'self' data:; connect-src 'self' https://login.microsoftonline.com https://graph.microsoft.com https://*.files.1drv.com https://*.up.1drv.com https://my.microsoftpersonalcontent.com; object-src 'none'; base-uri 'none'; form-action 'none'";
export function pageCsp(analytics, { callback = false, meta = false, touchIcon = '', diagramWorkers = false } = {}) {
  let policy = BASE;
  // Only the editor embeds Graphviz srcdoc. That child inherits the shell CSP,
  // then narrows it again (e.g. no network, and Worker/WASM only for DOT).
  if (diagramWorkers) policy = policy.replace("script-src 'self' 'unsafe-inline' data:", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' data:") + "; worker-src 'self' blob:";
  if (analytics?.enabled) policy = policy.replace("connect-src 'self'", "connect-src 'self' " + new URL(analytics.endpoint).origin);
  if (touchIcon) policy = policy.replace("img-src 'self' data:", "img-src 'self' data: " + touchIcon);
  return meta ? policy : policy + "; frame-ancestors " + (callback ? "'self'" : "'none'");
}
