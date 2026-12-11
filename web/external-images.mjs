import { Marked } from '../vendor/marked.esm.js';
import { imageBudget } from '../src/image-budget.mjs';
import { createImageSession, imageSources } from '../src/external-images.mjs';
function load(url,signal){
  return new Promise(resolve=>{
    if(signal.aborted){resolve({code:'read'});return;}
    let worker;
    try {worker=new Worker(new URL('./external-image-worker.mjs',import.meta.url),{type:'module'});}
    catch {resolve({code:'read'});return;}
    const finish=result=>{
      clearTimeout(timer);signal.removeEventListener('abort',abort);worker.terminate();resolve(result);
    };
    const abort=()=>finish({code:'read'});
    const timer=setTimeout(()=>finish({code:'timeout'}),10000);
    signal.addEventListener('abort',abort,{once:true});
    worker.onmessage=({data:result})=>{
      if(!result.needsDecode){finish(result);return;}
      const image=new Image();
      image.onload=()=>finish({data:result.data,size:result.size});
      image.onerror=()=>finish({code:'decode'});
      image.src=result.data;
    };
    worker.onerror=()=>finish({code:'read'});
    worker.postMessage(url.href);
  });
}
const session=createImageSession(load);
export function resolveExternalImages(md,scope,cloud,signal){
  let hrefs;
  try{hrefs=imageSources(md,Marked);}catch{hrefs=new Map();}
  const local=imageBudget(md);
  const bytes=Object.values(cloud).reduce((n,data)=>n+Math.floor(data.slice(data.indexOf(',')+1).replace(/=+$/,'').length*3/4),local.totalBytes);
  return session(scope,hrefs,{bytes,count:Object.keys(cloud).length},signal);
}

export { IMAGE_FAILURE, IMAGE_GUIDE, IMAGE_KEY, LOCAL_IMAGE_NOTICE } from '../src/external-images.mjs';
