// Shared, fail-closed profile for self-contained static SVG. Never inline user SVG
// into HTML: validated bytes are used only as an image resource (including PDF).
export const SVG_MIME = 'image/svg+xml';
export const SVG_MAX_BYTES = 1024 * 1024;
export const SVG_DATA_PREFIX = 'data:' + SVG_MIME + ';base64,';
const NS='http://www.w3.org/2000/svg';
const allowed=new Set('svg g defs title desc path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop clipPath'.split(' '));
const presentation=new Set('fill stroke color stop-color opacity fill-opacity stroke-opacity stop-opacity stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset fill-rule clip-rule clip-path vector-effect font-family font-size font-weight font-style text-anchor dominant-baseline'.split(' '));
const geometry=new Set('x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy width height offset pathLength'.split(' '));
const names=/^[A-Za-z][A-Za-z0-9-]*$/;
const id=/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const number='[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?';
const single=new RegExp('^('+number+')(?:px|%)?$');
const list=new RegExp('^\\s*'+number+'(?:(?:\\s*,\\s*|\\s+)'+number+')*\\s*$');
function values(v){return v.trim().split(/[\s,]+/).map(Number);}
function bounded(v){return Number.isFinite(v) && Math.abs(v)<=1e6;}
function length(v){const m=single.exec(v);return m&&bounded(Number(m[1]));}
function listOf(v,max){return list.test(v)&&values(v).length<=max&&values(v).every(bounded);}
function fail(code='svg'){throw new Error(code);}
const color=/^(?:#[\da-f]{3,8}|[a-z]{1,30}|(?:rgb|rgba|hsl|hsla)\([0-9.,% +/\-]+\))$/i;
const fragment=/^url\(#([A-Za-z_][A-Za-z0-9_.-]{0,127})\)$/;
function paint(name,v,refs){
  if (name==='fill'||name==='stroke'||name==='clip-path'){
    const m=fragment.exec(v);if(m){refs.push([m[1],name]);return true;}
    return name==='clip-path' ? v==='none' : color.test(v);
  }
  if(name==='color'||name==='stop-color')return color.test(v);
  if(name==='stroke-dasharray')return v==='none'||listOf(v,32);
  if(name==='font-family')return /^[A-Za-z0-9 "'_,\u0080-\uFFFF-]{1,160}$/.test(v);
  return length(v)||/^[a-z][a-z-]{0,31}$/.test(v);
}
function attr(name,v,tag,refs){
  if (presentation.has(name))return paint(name,v,refs);
  if (geometry.has(name))return length(v);
  if (name==='style')return v.split(';').filter(s=>s.trim()).every(s=>{
    const m=/^\s*([a-z-]+)\s*:\s*([^:]+)$/.exec(s);
    return m&&presentation.has(m[1])&&paint(m[1],m[2].trim(),refs);
  });
  if (name==='xmlns')return tag==='svg'&&v===NS;
  if (name==='id')return id.test(v);
  if (name==='viewBox')return tag==='svg'&&listOf(v,4)&&values(v).length===4;
  if (name==='d') {
    if(tag!=='path'||v.length>65536||!/^[MmZzLlHhVvCcSsQqTtAaEe0-9.,\s+\-]+$/.test(v))return false;
    const nums=v.match(new RegExp(number,'g'))||[];
    return nums.length<=8192&&nums.every(n=>bounded(Number(n)));
  }
  if (name==='points')return listOf(v,8192);
  if (name==='transform'||name==='gradientTransform'){
    const forms=v.match(/(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([^()]+\)/g)||[];
    return forms.length>0&&forms.length<=20&&v.replace(/(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([^()]+\)/g,'').replace(/[\s,]/g,'')===''&&forms.every(s=>listOf(s.slice(s.indexOf('(')+1,-1),6));
  }
  if (name==='preserveAspectRatio')return /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?:\s+(?:meet|slice))?)$/.test(v);
  if (name==='gradientUnits'||name==='clipPathUnits')return v==='userSpaceOnUse'||v==='objectBoundingBox';
  if (name==='spreadMethod')return /^(?:pad|reflect|repeat)$/.test(v);
  if (name==='version')return tag==='svg'&&/^(?:1\.[01]|2\.0)$/.test(v);
  if (name==='xml:space')return v==='default'||v==='preserve';
  return false;
}
export function looksLikeSvg(bytes){
  let start=new TextDecoder().decode(bytes.subarray(0,8192)).trimStart();
  if(start.startsWith('<?xml')){
    const end=start.indexOf('?>');
    if(end<0)return false;
    start=start.slice(end+2).trimStart();
  }
  while(start.startsWith('<!--')){
    const end=start.indexOf('-->',4);
    if(end<0)return false;
    start=start.slice(end+3).trimStart();
  }
  return /^<(?:svg\b|!DOCTYPE\s+svg\b)/i.test(start);
}
export function validateSvg(bytes){
  if (bytes.length>SVG_MAX_BYTES)fail('svgSize');
  let src;
  try{src=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail();}
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(src))fail();
  src=src.replace(/^<\?xml\s+version\s*=\s*(['"])1\.0\1(?:\s+encoding\s*=\s*(['"])utf-8\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*\?>/i,'');
  const token=/<!--(.*?)-->|<\/([A-Za-z][A-Za-z0-9-]*)\s*>|<([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z][A-Za-z0-9:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)/sy;
  const attribute=/\s+([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
  const stack=[],ids=new Map(),refs=[];
  let root=false,nodes=0;
  for(let p=0;p<src.length;){
    token.lastIndex=p;
    const m=token.exec(src);
    if(!m)fail();
    p=token.lastIndex;
    if(m[1]!==undefined){if(m[1].includes('--')||m[1].endsWith('-'))fail();continue;}
    if(m[2]){if(stack.pop()!==m[2])fail();continue;}
    if(m[6]!==undefined){
      if(m[6].includes(']]>') || /&(?!amp;|lt;|gt;|quot;|apos;|#(?:[0-9]{1,7}|x[\da-fA-F]{1,6});)/.test(m[6]))fail();
      if(m[6].trim()&&!['text','tspan','title','desc'].includes(stack.at(-1)))fail();
      continue;
    }
    const tag=m[3];
    if(!allowed.has(tag)||++nodes>4096||stack.length>=48||(!stack.length ? root||tag!=='svg' : tag==='svg')||
      ['title','desc'].includes(stack.at(-1)) || (tag==='tspan'&&!['text','tspan'].includes(stack.at(-1))))fail();
    attribute.lastIndex=0;
    const attrs=new Map(), beforeRefs=refs.length;
    for(let a;(a=attribute.exec(m[4]));){
      const key=a[1],v=a[2]??a[3], value=v.trim();
      if((!names.test(key)&&key!=='xml:space')||attrs.has(key)||v.includes('&')||!attr(key,value,tag,refs))fail();
      attrs.set(key,value);
    }
    if((tag==='clipPath'||stack.includes('clipPath'))&&refs.slice(beforeRefs).some(([,name])=>name==='clip-path'))fail();
    if(attrs.has('id')){
      const v=attrs.get('id');if(ids.has(v))fail();ids.set(v,tag);
    }
    if(!root){
      root=true;
      if(attrs.get('xmlns')!==NS)fail();
      const box=attrs.has('viewBox')?values(attrs.get('viewBox')):null;
      if(box&&(!(box[2]>0)||!(box[3]>0)))fail();
      const size=(key,i)=>{
        const raw=attrs.get(key);
        return !raw || raw.endsWith('%') ? box?.[i] : Number(raw.replace(/px$/,''));
      };
      const w=size('width',2),h=size('height',3);
      if(!(w>0)||!(h>0))fail();
      if(w>16384||h>16384||w*h>32_000_000)fail('pixels');
    }
    if(!m[5])stack.push(tag);
  }
  if(!root||stack.length)fail();
  for(const [ref,name] of refs){
    if(!(name==='clip-path'?['clipPath']:['linearGradient','radialGradient']).includes(ids.get(ref)))fail();
  }
  return SVG_MIME;
}
export function svgDataFailure(url){
  if(!url.startsWith(SVG_DATA_PREFIX))return 'svg';
  const payload=url.slice(SVG_DATA_PREFIX.length);
  if(payload.length>4*Math.ceil(SVG_MAX_BYTES/3))return 'svgSize';
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)||payload.length%4)return 'svg';
  try{validateSvg(Uint8Array.from(atob(payload),c=>c.charCodeAt(0)));return '';}
  catch(err){return ['svgSize','pixels'].includes(err.message)?err.message:'svg';}
}
