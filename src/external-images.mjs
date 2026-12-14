import { looksLikeSvg, validateSvg } from './svg-images.mjs';
export const IMAGE_FAILURE = '图片链接加载失败。';
export const IMAGE_GUIDE = '请确认链接可直接访问图片。若仍无法加载，可先下载图片，再用「插入图片」从本地插入。';
export const IMAGE_KEY = 'external-images';
export const LOCAL_IMAGE_NOTICE = Object.freeze({
  key:'local-images', text:'图片未加载。', guidance:'请重新插入本地或网络图片。'
});
export const SINGLE_IMAGE_BYTES = 10 * 1024 * 1024;
export const TOTAL_IMAGE_BYTES = 16 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 32_000_000;
export const FAILURE_CODES = new Set(['invalid','nonpublic','missing','denied','http401','http403','http404','http410','timeout','server','read','html','format','svg','svgSize','decode','single','total','pixels','count']);
export function imageFailureText(code) {
  return ({invalid:'仅支持公开的 HTTPS 图片直链。', nonpublic:'图片域名未解析到可用的公网地址。', missing:'图片链接已失效。', denied:'图片服务器拒绝访问。',
    http401:'图片需要登录（HTTP 401）。', http403:'图片服务器拒绝访问（HTTP 403）。',
    http404:'图片链接不存在（HTTP 404）。', http410:'图片链接已失效（HTTP 410）。',
    timeout:'图片加载超时。', server:'图片服务器暂时不可用。', read:'无法读取图片。', html:'链接返回的是网页，不是图片。',
    format:'仅支持 PNG、JPEG、GIF、WebP、SVG。', svg:'此 SVG 不是受支持的自包含静态图。', svgSize:'SVG 超过 1 MiB。', decode:'图片文件无法解码。', single:'图片超过 10 MiB。',
    total:'文档图片合计超过 16 MiB。', pixels:'图片分辨率过大。', count:'文档图片资源数量超过上限。'})[code] || '无法读取图片。';
}
export const isExternalImage = href => /^(?:https?:|\/\/)/i.test(href || '');
export function externalImageAddress(value) {
  const url = new URL(value.trim());
  const host = url.hostname.replace(/\.$/, '').toLowerCase();
  if (value.length > 2048 || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
    !host.includes('.') || host.includes('..') || /^\d+(?:\.\d+){3}$|^\[|(?:^|\.)(?:localhost|local|internal|test|invalid|onion|home\.arpa)$/.test(host)) throw new Error('invalid');
  url.hash = '';
  return url;
}
export function imageSources(md, Marked) {
  const marked = new Marked({gfm:true}), hrefs = new Map();
  marked.walkTokens(marked.lexer(md.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,'')), token => {
    if (token.type === 'image' && isExternalImage(token.href)) hrefs.set(token.href, (hrefs.get(token.href) || 0) + 1);
  });
  return hrefs;
}
export function imageHeader(bytes) {
  const t = (i,n) => String.fromCharCode(...bytes.subarray(i,i+n));
  const u16 = i => bytes[i] * 256 + bytes[i+1];
  const le = (i,n) => Array.from(bytes.subarray(i,i+n)).reduceRight((a,b) => a * 256 + b,0);
  const be = i => ((bytes[i] * 256 + bytes[i+1]) * 256 + bytes[i+2]) * 256 + bytes[i+3];
  let mime, w, h;
  if ([137,80,78,71,13,10,26,10].every((x,i)=>bytes[i]===x)) {
    mime='image/png'; if(t(12,4)==='IHDR'){w=be(16);h=be(20);}
  } else if (/^GIF8[79]a$/.test(t(0,6))) {
    mime='image/gif'; if(bytes.length>=13){w=le(6,2);h=le(8,2);}
  } else if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) {
    mime='image/jpeg';
    for(let i=2;i+8<bytes.length && bytes[i]===255;){
      const marker=bytes[++i]; if(marker===255)continue;
      i++; const len=u16(i);
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){h=u16(i+3);w=u16(i+5);break;}
      if(len<2 || marker===218 || marker===217)break; i+=len;
    }
  } else if(t(0,4)==='RIFF' && t(8,4)==='WEBP'){
    mime='image/webp';
    if(t(12,4)==='VP8X' && bytes.length>=30){w=1+le(24,3);h=1+le(27,3);}
    else if(t(12,4)==='VP8L' && bytes[20]===47 && bytes.length>=25){const n=le(21,4);w=(n&16383)+1;h=((n>>>14)&16383)+1;}
    else if(t(12,4)==='VP8 ' && bytes[23]===157 && bytes[24]===1 && bytes[25]===42){w=le(26,2)&16383;h=le(28,2)&16383;}
  }
  if (!mime && looksLikeSvg(bytes)) return validateSvg(bytes);
  if (!mime) throw new Error(/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(t(0,256)) ? 'html' : 'format');
  if(!w || !h)throw new Error('decode');
  if(w*h>MAX_IMAGE_PIXELS)throw new Error('pixels');
  return mime;
}
export function responseFailure(status) {
  return [401,403,404,410].includes(status) ? 'http'+status : status>=500 ? 'server' : 'read';
}
// Shared by the WebApp worker and the CLI's isolated Chromium context.
export async function canDecodeImageBitmap(blob) {
  try {
    // SVG with only a viewBox has no intrinsic bitmap dimensions. Decode it
    // as an image (not a document), without rasterizing the saved snapshot.
    if (blob.type === 'image/svg+xml' && typeof Image === 'function') {
      // The app's image policy allows data: but intentionally not blob:.
      const url = await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=reject;
        reader.readAsDataURL(blob);
      });
      return await new Promise(resolve=>{
        const image=new Image();
        image.onload=()=>resolve(true);
        image.onerror=()=>resolve(false);
        image.src=url;
      });
    }
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    return true;
  } catch {
    return false;
  }
}
export function imageData(bytes,mime) {
  let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return 'data:'+mime+';base64,'+btoa(binary);
}
const EXTERNAL_IMAGE_CONCURRENCY = 3;
const RETRY_AFTER_MS = 5000;
const transientFailure = new Set(['timeout','server','read']);

// AbortSignal.any is not available on all supported Node 18 and browser versions.
// Remove both upstream listeners on abort as well as normal completion.
function joinedSignal(first, second) {
  const ctrl=new AbortController();
  const abortFirst=()=>abort(first), abortSecond=()=>abort(second);
  function dispose() {
    first.removeEventListener('abort',abortFirst);
    second.removeEventListener('abort',abortSecond);
  }
  function abort(signal) {
    dispose();
    ctrl.abort(signal.reason);
  }
  if(first.aborted)abort(first);
  else if(second.aborted)abort(second);
  else {
    first.addEventListener('abort',abortFirst,{once:true});
    second.addEventListener('abort',abortSecond,{once:true});
  }
  return {signal:ctrl.signal,dispose};
}

function waitForImage(promise, signal) {
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    const close=()=>signal.removeEventListener('abort',abort);
    const abort=()=>{close();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    promise.then(result=>{close();resolve(result);},error=>{close();reject(error);});
  });
}

export function createImageSession(load) {
  let active, loading=0;
  const queue=[];
  function pump() {
    while(loading<EXTERNAL_IMAGE_CONCURRENCY && queue.length){
      const job=queue.shift();
      if(job.signal.aborted){job.resolve({code:'read'});continue;}
      if(Date.now()>=job.deadline){job.resolve({code:'timeout'});continue;}
      loading++;
      // Keep the slot until transport/decoding actually settles, including
      // when a newer preview has cancelled its interest in that transport.
      Promise.resolve().then(()=>job.signal.aborted ? {code:'read'} : load(job.url,job.signal))
        .catch(error=>({code:FAILURE_CODES.has(error?.message)?error.message:'read'}))
        .then(job.resolve).finally(()=>{loading--;pump();});
    }
  }
  return async (scope, hrefs, budget = {bytes:0,count:0}, signal) => {
    signal?.throwIfAborted();
    if(!active || active.scope!==scope){
      active?.controller.abort();
      active={scope,cache:new Map(),controller:new AbortController(),bytes:0};
    }
    const session=active, {cache,controller}=session;
    const assets=Object.create(null), failures=Object.create(null), fresh=[];
    let total=budget.bytes, count=budget.count;
    const started=Date.now(), deadline=started+12000;
    const entries=[...hrefs.keys()].map(href=>{
      try{return {href,url:externalImageAddress(href)};}
      catch{return {href};}
    });
    const stillUsed=new Set(entries.flatMap(({url})=>url?[url.href]:[]));
    const pending=new Map();
    const remove=(key,record)=>{
      if(cache.get(key)!==record)return;
      if(record.cached)session.bytes-=record.result.size;
      cache.delete(key);
    };
    for(const [key,record] of cache)if(!stillUsed.has(key) && !record.users)remove(key,record);

    function acquire(url) {
      let record=cache.get(url.href);
      if(record?.result && !record.users && record.retryAt !== undefined && started>=record.retryAt){
        const previous=record;
        remove(url.href,previous);
        record={previous};
      } else if(record) {
        record.users++;
        return record;
      }
      // Only complete sessions can admit snapshots to the bounded cache.
      // The speculative window holds at most three candidates per consumer.
      record ||= {};
      record.users=1;
      const local=new AbortController();
      record.abort=()=>local.abort();
      const {signal:transport,dispose}=joinedSignal(controller.signal,local.signal);
      record.promise=new Promise(resolve=>queue.push({url,signal:transport,deadline,resolve})).then(result=>{
        dispose();
        if(transport.aborted)return {code:'read'};
        record.result=result;
        if(result.code){
          if(transientFailure.has(result.code))record.retryAt=Date.now()+RETRY_AFTER_MS;
          if(record.previous?.result.code===result.code)record.reported=record.previous.reported;
        }
        delete record.previous;
        return result;
      });
      cache.set(url.href,record);
      pump();
      return record;
    }
    function retain(key,record) {
      if(record.cached || cache.get(key)!==record)return;
      // Bounded cache retention is separate from ordered document admission.
      // If edits change which images fit, stale snapshots cannot veto the
      // newly eligible earlier image just because its fetch finished last.
      for(const [old,entry] of cache){
        if(session.bytes+record.result.size<=TOTAL_IMAGE_BYTES)break;
        if(old!==key && entry.cached && !entry.users)remove(old,entry);
      }
      if(session.bytes+record.result.size<=TOTAL_IMAGE_BYTES){
        session.bytes+=record.result.size;
        record.cached=true;
      }
    }
    function release(index) {
      const record=pending.get(index);
      if(!record)return;
      pending.delete(index);
      if(--record.users)return;
      if(!record.result){record.abort();remove(entries[index].url.href,record);}
      else if(!record.cached && !record.result.code)remove(entries[index].url.href,record);
    }

    const join=signal ? joinedSignal(signal,controller.signal) : null;
    const combined=join?.signal || controller.signal;
    let cursor=0;
    try {
      for(let i=0;i<entries.length;i++){
        combined.throwIfAborted();
        const {href,url}=entries[i];
        if(!url){failures[href]='invalid';continue;}
        if(count>=100){failures[href]='count';continue;}
        cursor=Math.max(cursor,i);
        while(cursor<entries.length && pending.size<Math.min(EXTERNAL_IMAGE_CONCURRENCY,100-count)){
          const next=entries[cursor].url;
          if(next)pending.set(cursor,acquire(next));
          cursor++;
        }
        const record=pending.get(i);
        const result=await waitForImage(record.promise,combined);
        combined.throwIfAborted();
        if(result.code){failures[href]=result.code;if(!record.reported)fresh.push(record);}
        else if(total+result.size>TOTAL_IMAGE_BYTES)failures[href]='total';
        else {
          assets[href]=result.data; total+=result.size; count++;
          retain(url.href,record);
        }
        release(i);
      }
      return {assets,failures,count:Object.keys(failures).reduce((n,href)=>n+(hrefs.get(href)||0),0),
        report(){
          if(signal?.aborted || controller.signal.aborted)return false;
          const changed=fresh.some(item=>!item.reported);fresh.forEach(item=>{item.reported=true;});
          return changed;
        }};
    } finally {
      join?.dispose();
      for(const index of pending.keys())release(index);
    }
  };
}
