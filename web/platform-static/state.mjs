import { bindAppUpdates } from './manual-update.mjs';

const scope = window.__MD2PDF_STATIC_BASE__;
bindAppUpdates({
  script:new URL('service-worker.js', scope), scope, statusType:'APP_CACHE_STATUS', activation:true,
});
