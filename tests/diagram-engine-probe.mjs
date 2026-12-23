// Chromium's observed script SHA + a breakpoint in the actual Dagre graph algorithm.
// Checking config or the requested loader's name would miss Mermaid's silent fallback.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir} from 'node:fs/promises';
import {appendFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {join} from 'node:path';
const digest=text=>createHash('sha256').update(text).digest('hex');
export async function engineProbe(chrome) {
  const source=await readFile(new URL('../vendor/mermaid/mermaid.min.js',import.meta.url),'utf8');
  const audit=JSON.parse(await readFile(new URL('../vendor/mermaid/provenance.json',import.meta.url),'utf8'));
  const hash=digest(source);assert.ok(JSON.stringify(audit).includes(hash),'Unknown Mermaid artifact');
  const sig='function fT(e,t){var r=t&&t.debugTiming?',index=source.indexOf(sig);
  assert.ok(index>=0&&index===source.lastIndexOf(sig),'Re-audit the Dagre layout entry when changing vendor');
  const offset=index+'function fT(e,t){'.length;
  const lines=source.slice(0,offset).split('\n');const location={lineNumber:lines.length-1,columnNumber:lines.at(-1).length};
  const elk=await readFile(new URL('../vendor/mermaid-elk/mermaid-elk.min.js',import.meta.url),'utf8'), elkHash=digest(elk);
  const elkAudit=JSON.parse(await readFile(new URL('../vendor/mermaid-elk/provenance.json',import.meta.url),'utf8'));assert.equal(elkHash,elkAudit.sha256);
  const elkSig='ki=await o5.layout(Rs)',elkStart=elk.indexOf(elkSig);assert.ok(elkStart>=0&&elkStart===elk.lastIndexOf(elkSig),'Re-audit the upstream ELK graph layout call');
  const elkLines=elk.slice(0,elkStart).split('\n'),elkLoc={lineNumber:elkLines.length-1,columnNumber:elkLines.at(-1).length};
  // Opt-in audit: save the untouched CDP Debugger.paused messages (all callFrames) with
  // lossless compression. A case index ties raw messages to a fixture without rewriting them.
  const traceDir=process.env.MD2PDF_DIAGRAM_CDP_TRACE_DIR;
  if(traceDir){
    await mkdir(traceDir,{recursive:true});
    for(const f of ['case-index.ndjson','parsed-scripts.ndjson'])writeFileSync(join(traceDir,f),'');
  }
  let ordinal=0;
  const records=[],parsed=new Map(),known=new Map();
  const onMessage=e=>{
    const {method,params}=JSON.parse(e.data);
    if(method==='Debugger.scriptParsed'){
      parsed.set(params.scriptId,params.hash);
      if(traceDir&&[hash,elkHash].includes(params.hash)){
        const {scriptId,hash:scriptHash,executionContextId,startLine,startColumn,endLine,endColumn,length}=params;
        appendFileSync(join(traceDir,'parsed-scripts.ndjson'),JSON.stringify({method,scriptId,hash:scriptHash,executionContextId,startLine,startColumn,endLine,endColumn,length})+'\n');
      }
    }
    if(method==='Debugger.paused'){
      const frame=params.callFrames[0],engine=known.get((params.hitBreakpoints||[])[0]);
      const hit={engine,hash:parsed.get(frame.location.scriptId),name:frame.functionName,line:frame.location.lineNumber,column:frame.location.columnNumber};
      if(traceDir){
        hit.raw='pause-'+String(++ordinal).padStart(3,'0')+'.json.gz';
        writeFileSync(join(traceDir,hit.raw),gzipSync(e.data));
        // Strip potentially huge base64 script URLs only from this derived, readable index.
        hit.stack=params.callFrames.map(f=>({name:f.functionName,location:f.location,scriptHash:parsed.get(f.location.scriptId)}));
      }
      records.push(hit);
      void chrome.send('Debugger.resume').catch(()=>{});
    }
  };
  chrome.ws.addEventListener('message',onMessage);
  await chrome.send('Debugger.enable');
  // scriptHash selects the same unmodified vendor bytes for file: and data: script URLs.
  known.set((await chrome.send('Debugger.setBreakpointByUrl',{scriptHash:hash,...location})).breakpointId,'dagre');
  known.set((await chrome.send('Debugger.setBreakpointByUrl',{scriptHash:elkHash,...elkLoc})).breakpointId,'elk');
  if(traceDir){
    // Separate the upstream Mermaid/ELK adapter's call from entry into the actual elkjs API.
    const sig='return gn?this.worker.postMessage({cmd:"layout",graph:gn',at=elk.indexOf(sig);
    assert.ok(at>=0&&at===elk.lastIndexOf(sig),'Re-audit branded elkjs layout dispatch');
    const lines=elk.slice(0,at).split('\n'),loc={lineNumber:lines.length-1,columnNumber:lines.at(-1).length};
    known.set((await chrome.send('Debugger.setBreakpointByUrl',{scriptHash:elkHash,...loc})).breakpointId,'elkjs-layout');
  }
  return {
    take(caseName){
      const all=records.splice(0),hits=all.filter(h=>h.engine!=='elkjs-layout');
      if(traceDir){
        appendFileSync(join(traceDir,'case-index.ndjson'),JSON.stringify({caseName,hits:all})+'\n');
        assert.equal(all.filter(h=>h.engine==='elkjs-layout'&&h.hash===elkHash).length,hits.filter(h=>h.engine==='elk').length,'ELK wrapper and real elkjs dispatch counts disagree');
      }
      for(const h of hits)assert.ok(h.engine==='dagre'&&h.hash===hash&&h.name==='layout'||h.engine==='elk'&&h.hash===elkHash,'Unexpected script/frame: '+JSON.stringify(h));
      return hits;
    },
    async close(){chrome.ws.removeEventListener('message',onMessage);await chrome.send('Debugger.disable');}
  };
}
