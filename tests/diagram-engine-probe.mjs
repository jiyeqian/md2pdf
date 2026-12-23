// Chromium's observed script SHA + a breakpoint in the actual Dagre graph algorithm.
// Checking config or the requested loader's name would miss Mermaid's silent fallback.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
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
  const records=[],parsed=new Map(),known=new Map();
  const onMessage=e=>{
    const {method,params}=JSON.parse(e.data);
    if(method==='Debugger.scriptParsed')parsed.set(params.scriptId,params.hash);
    if(method==='Debugger.paused'){
      const frame=params.callFrames[0],engine=known.get((params.hitBreakpoints||[])[0]);
      records.push({engine,hash:parsed.get(frame.location.scriptId),name:frame.functionName,line:frame.location.lineNumber,column:frame.location.columnNumber});
      void chrome.send('Debugger.resume').catch(()=>{});
    }
  };
  chrome.ws.addEventListener('message',onMessage);
  await chrome.send('Debugger.enable');
  // scriptHash selects the same unmodified vendor bytes for file: and data: script URLs.
  known.set((await chrome.send('Debugger.setBreakpointByUrl',{scriptHash:hash,...location})).breakpointId,'dagre');
  known.set((await chrome.send('Debugger.setBreakpointByUrl',{scriptHash:elkHash,...elkLoc})).breakpointId,'elk');
  return {
    take(){const hits=records.splice(0);for(const h of hits)assert.ok(h.engine==='dagre'&&h.hash===hash&&h.name==='layout'||h.engine==='elk'&&h.hash===elkHash,'Unexpected script/frame: '+JSON.stringify(h));return hits;},
    async close(){chrome.ws.removeEventListener('message',onMessage);await chrome.send('Debugger.disable');}
  };
}
