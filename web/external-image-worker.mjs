import { externalImageAddress, imageHeader, imageData, canDecodeImageBitmap, responseFailure, SINGLE_IMAGE_BYTES } from '../src/external-images.mjs';
self.onmessage = async ({data}) => {
  let code = 'read';
  try {
    const url = externalImageAddress(data);
    const response = await fetch(url, {mode:'cors', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error'});
    if (!response.ok) { code=responseFailure(response.status); throw Error(); }
    if (Number(response.headers.get('content-length')) > SINGLE_IMAGE_BYTES) {code='single';throw Error();}
    if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type')||'')) {code='html';throw Error();}
    const reader=response.body?.getReader(), chunks=[];
    if(!reader)throw Error();
    let size=0;
    try{
      for(;;){
        const {done,value}=await reader.read(); if(done)break;
        size+=value.length;
        if(size>SINGLE_IMAGE_BYTES){code='single';throw Error();}
        chunks.push(value);
      }
    } finally {void reader.cancel().catch(()=>{});}
    const bytes=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    code='decode';
    let mime;
    try{mime=imageHeader(bytes);}catch(error){code=error.message;throw error;}
    const needsDecode=mime==='image/svg+xml'||typeof createImageBitmap!=='function';
    if (!needsDecode && !await canDecodeImageBitmap(new Blob([bytes], {type:mime}))) throw new Error('decode');
    self.postMessage({data:imageData(bytes,mime),size,needsDecode});
  } catch {self.postMessage({code});}
};
