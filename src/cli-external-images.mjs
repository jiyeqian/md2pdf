import { lookup } from 'node:dns';
import { get } from 'node:https';
import { BlockList } from 'node:net';
import { Marked } from '../vendor/marked.esm.js';
import { createImageSession, imageSources, imageHeader, imageData, responseFailure, SINGLE_IMAGE_BYTES } from './external-images.mjs';
import { imageBudget } from './image-budget.mjs';
const restricted=new BlockList();
for(const [address,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) restricted.addSubnet(address,bits);
const global6=new BlockList();global6.addSubnet('2000::',3,'ipv6');
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])restricted.addSubnet(address,bits,'ipv6');
function publicLookup(host,options,callback){
  lookup(host,{all:true},(error,answers)=>{
    const allowed=answers?.filter(({address,family})=>family===4?!restricted.check(address):global6.check(address,'ipv6')&&!restricted.check(address,'ipv6'));
    if(error || !allowed?.length){callback(error||new Error('nonpublic'));return;}
    // Connect directly to a checked address; do not resolve it again.
    if(options.all)callback(null,allowed);
    else callback(null,allowed[0].address,allowed[0].family);
  });
}
async function download(url, signal) {
  return new Promise(resolve=>{
    let settled=false;
    const finish=result=>{if(settled)return;settled=true;clearTimeout(timer);resolve(result);};
    const req=get(url,{lookup:publicLookup,agent:false,signal,headers:{accept:'image/png,image/jpeg,image/gif,image/webp,image/svg+xml'}},res=>{
      const fail=code=>{finish({code});res.destroy();};
      if(res.statusCode!==200){fail(responseFailure(res.statusCode));return;}
      if(Number(res.headers['content-length'])>SINGLE_IMAGE_BYTES){fail('single');return;}
      if(/^(?:text\/html|application\/xhtml\+xml)\b/i.test(res.headers['content-type']||'')){fail('html');return;}
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>SINGLE_IMAGE_BYTES)fail('single');else chunks.push(chunk);});
      res.on('error',()=>finish({code:'read'}));
      res.on('end', () => finish({bytes:Buffer.concat(chunks), size}));
    });
    const timer=setTimeout(()=>{finish({code:'timeout'});req.destroy();},10000);
    req.on('error',error=>finish({code:error.message==='nonpublic'?'nonpublic':'read'}));
  });
}
export async function resolveCliImages(md, decode) {
  let decoderError;
  async function load(url, signal) {
    if (decoderError) return {code:'read'};
    const {bytes, size, code} = await download(url, signal);
    if (code) return {code};
    let mime;
    try { mime = imageHeader(bytes); }
    catch (error) { return {code:error.message}; }
    try {
      // Validate the pixels before admitting this snapshot into the document.
      if (!await decode(bytes, mime)) return {code:'decode'};
    } catch (error) {
      decoderError = error;
      return {code:'read'};
    }
    return {data:imageData(bytes, mime), size};
  }
  const result = await createImageSession(load)('cli',imageSources(md,Marked),{bytes:imageBudget(md).totalBytes,count:0});
  if (decoderError) throw decoderError;
  return result;
}
