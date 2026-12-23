import { imageFailureText, isExternalImage } from './external-images.mjs';
import { SVG_DATA_PREFIX, svgDataFailure } from './svg-images.mjs';
import { installSafeInlineHtml } from './safe-inline-html.mjs';
import { buildContentSourceMap } from './content-source-map.mjs';
import { installInlineScripts } from './inline-scripts.mjs';
import {prepareDocumentContent,prepareContentHeadings,finalizeContentNavigation,finalizeHeadingSubtitles} from './document-content.mjs';
import { gbSectionCatalog, gbSectionDiagnostics,HEADING_ATTRIBUTES,decodeHeadingText,protectHeadingAttributes } from './gb-sections.mjs';
import { calibrateGbProse, formatJjfReferences } from './gb-prose.mjs';
import { prepareGbContent, transformGbContent, separateGbBodyHeading } from './gb-content.mjs';
import { documentFonts } from './fonts.mjs';
import { GB_FONT_CHECKS, JJF_FONT_CHECKS, requireGbFonts } from './gb-fonts.mjs';
import { jjfTitleFrame } from './jjf-title-frame.mjs';
import { finalizeGbLayout, prepareGbLayout } from './gb-layout.mjs';
import { finalizeGbIndexLayout } from './gb-index-layout.mjs';
import { finalizeGbTableRules } from './gb-table-rules.mjs';
import { prepareGbBodyLayout, finalizeGbBodyLayout } from './gb-body-layout.mjs';
import { prepareGbBodyAudit, finalizeGbBodyAudit } from './gb-body-audit.mjs';
import { applyGbEquations, finalizeGbEquations, GB_EQUATION_CSS } from './gb-equations.mjs';
import { prepareGbFootnotes } from './gb-footnotes.mjs';
import { installPagedLayout, fitMermaidDiagrams } from './paged-layout.mjs';
import { normalizeMermaidSource, renderMermaidDiagrams, mermaidMayRequestElk } from './mermaid-diagrams.mjs';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { paperAuthorsHtml } from './paper-authors.mjs';
import { detectProfile } from './profiles.mjs';
import { resolveNumberScheme } from './numbering.mjs';
import { parseFrontmatter, resolveDocumentOptions, LEGACY_BIBLIOGRAPHY_WARNING } from './config.mjs';
import { stampPagedLists, finalizePagedCounters } from './paged-counters.mjs';
// 对外仍导出 defaultOptions（运行选项的空壳），方便旧调用方继续引用。
export { defaultOptions } from './options.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Web 落款占位文件名（document.md）指向的官方仓库。预览点击时按同一常量精确校验 href。
export const REPO_URL = 'https://github.com/jiyeqian/md2pdf';
const ASSETS = path.join(ROOT, 'assets');
const THEMES = path.join(ASSETS, 'themes');
const listThemes = () => readdirSync(THEMES).filter(f => /\.css$/.test(f)).map(f => f.replace(/\.css$/, '')).sort();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const stripTags = s => String(s).replace(/<[^>]+>/g, '').trim();
// 给标签属性串追加 class（属性串可能已有 class="…"，也可能为空）
const addClass = (attrs, cls) => /\sclass="/.test(attrs)
  ? attrs.replace(/\sclass="([^"]*)"/, (m, c) => ` class="${c} ${cls}"`)
  : `${attrs} class="${cls}"`;

// 文末落款右侧：本次渲染的生成时间（本机时区，带 ±HH:mm 偏移；整篇只取一次）。
function formatStamp(d) {
  const p = n => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const hh = p(Math.floor(Math.abs(off) / 60));
  const mm = p(Math.abs(off) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${hh}:${mm}`;
}

// 导语识别：取正文里第一个「顶层普通段落」。用标签栈扫描，而不是正则硬抓 <p>，
// 以免把 blockquote / 列表项里的段落误当导语。
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// 出现在这些容器内部的 <p> 不算顶层（含引用块、列表项、表格单元等）。
const LEAD_CONTAINERS = new Set(['blockquote', 'li', 'td', 'th', 'figure', 'figcaption', 'div', 'section', 'table', 'thead', 'tbody', 'tr', 'ul', 'ol', 'pre', 'main', 'article', 'aside', 'details', 'summary', 'nav', 'header', 'footer', 'p']);
function isOrdinaryParagraph(inner) {
  const raw = inner.trim();
  if (!raw) return false;
  if (/^\$\$[\s\S]*\$\$$/.test(raw)) return false;          // 块级公式段
  if (/^\$[^$]+\$$/.test(raw)) return false;                    // 纯行内公式段
  if (/^<img\b[^>]*>\s*$/.test(raw)) return false;              // 仅图片段
  if (!stripTags(raw).trim()) return false;                      // 只剩标签（如仅图标）
  return true;
}
function extractLead(html) {
  const tagRe = /<\/?([a-zA-Z][\w-]*)(?:\s[^>]*?)?\/?>/g;
  const stack = [];
  let m;
  while ((m = tagRe.exec(html))) {
    const name = m[1].toLowerCase();
    if (html[m.index + 1] === '/') {                 // 闭合标签：弹出到匹配处
      const at = stack.lastIndexOf(name);
      if (at >= 0) stack.length = at;
      continue;
    }
    const selfClose = /\/>$/.test(m[0]) || VOID_TAGS.has(name);
    if (name === 'p') {
      const end = html.indexOf('</p>', tagRe.lastIndex);
      const inner = end < 0 ? html.slice(tagRe.lastIndex) : html.slice(tagRe.lastIndex, end);
      const topLevel = !stack.some(t => LEAD_CONTAINERS.has(t));
      if (topLevel && isOrdinaryParagraph(inner)) {
        const full = end < 0 ? html.slice(m.index) : html.slice(m.index, end + 4);
        return { lead: inner, html: html.slice(0, m.index) + html.slice(m.index + full.length) };
      }
      if (end >= 0) tagRe.lastIndex = end + 4;       // 跳过整段，继续找下一个顶层段
      continue;
    }
    if (!selfClose) stack.push(name);
  }
  return null;
}

export function splitFrontmatter(src) {
  // 兼容旧调用方：对外只暴露 { fm, body }；配置解析与校验统一交给 config.parseFrontmatter。
  const { fm, body } = parseFrontmatter(src);
  return { fm, body };
}

// frontmatter 值统一成字符串（数组以顿号连接），供渲染/meta 使用
const fmStr = (v) => Array.isArray(v) ? v.join('、') : (v == null ? '' : String(v));

function buildMeta(fm, skillMeta) {
  if (!fm.name && !fm.description) return '';
  const items = [];
  if (fm.name) {
    items.push([skillMeta ? 'SKILL NAME' : 'NAME', `<code>${esc(fm.name)}</code>`]);
  }
  if (fm.description) {
    const d = fm.description;
    const suit = /适用于([^；。]+)/.exec(d);
    const notsuit = /不用于([^；。]+)/.exec(d);
    if (suit || notsuit) {
      if (suit) items.push(['适用', esc(suit[1].trim())]);
      if (notsuit) items.push(['不适用', esc(notsuit[1].trim())]);
    } else if (fm.name) {
      items.push(['说明', esc(d)]);
    } else {
      items.push(['DESCRIPTION', esc(d)]);
    }
  }
  if (!items.length) return '';
  const html = items.map(([l, v]) =>
    `<div class="meta-item"><span class="meta-label">${esc(l)}</span><span class="meta-value">${v}</span></div>`
  ).join('\n  ');
  return `<div class="meta">\n  ${html}\n</div>`;
}

function sectionize(html) {
  return html.split(/(?=<h2[\s>])/)
    .map(p => (p.trim().startsWith('<h2') ? `<section>\n${p}\n</section>` : p))
    .join('\n');
}

/* ---------------- 代码高亮 ---------------- */

// 反转 marked 输出的 HTML 实体（highlight.js 需要原始代码再自行转义）
function decodeEntities(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

// 对 <pre><code> 块调用 highlight.js；带语言标记用对应语法，否则自动识别
function highlightCode(html, hljs) {
  if (!hljs) return html;
  return html.replace(/<pre><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g, (m, attrs, code) => {
    const lm = /(?:language|lang)-([\w-]+)/.exec(attrs);
    const lang = lm ? lm[1] : '';
    const text = decodeEntities(code);
    let out;
    try {
      out = (lang && hljs.getLanguage(lang))
        ? hljs.highlight(text, { language: lang }).value
        : hljs.highlightAuto(text).value;
    } catch { return m; }
    const cls = 'hljs' + (lang ? ' language-' + lang : '');
    const tree = lang === 'text' && /[│├└┌┐┬┴┼─]/.test(text);
    return '<pre' + (tree ? ' class="md-tree-code"' : '') + '><code class="' + cls + '">' + out + '</code></pre>';
  });
}

/* ---------------- 图表编号 ---------------- */

// 图：<p><img></p> → <figure> + 题注「图 N：…」；表格前的「表：…」段 → <caption>「表 N：…」
// 题注里可带 {#fig:x} / {#tab:x} 标签，供 \ref{} 引用

function numberFloats(html, gb = false, jjf = false) {
  const sequence = new Map();
  const usedTableNumbers = new Set();
  const floatNumber = (kind, offset, source, fallback, explicit) => {
    if (!gb) return fallback;
    const heading = [...source.slice(0, offset).matchAll(/<h2([^>]*)>[\s\S]*?<\/h2>/g)].at(-1);
    const prefix = /data-gb-appendix="([A-Z])"/.exec(heading?.[1] || '')?.[1] || '';
    const key = kind + prefix;
    if (explicit) {
      if (!prefix || !explicit.startsWith(prefix + '.') || !/^[A-Z]\.[1-9]\d*\.[1-9]\d*$/.test(explicit)) {
        throw Object.assign(new Error('子表编号须属于当前附录，例如 E.3.1'), { status: 400 });
      }
      const group = Number(explicit.split('.')[1]);
      if (!Number.isSafeInteger(group)) throw Object.assign(new Error('子表编号超出范围'), { status: 400 });
      sequence.set(key, Math.max(sequence.get(key) || 0, group));
      return explicit;
    }
    const n = (sequence.get(key) || 0) + 1;
    sequence.set(key, n);
    return prefix ? prefix + '.' + n : n;
  };
  const refs = new Map();
  let figN = 0, tabN = 0;

  // 图：(a) 图片/SVG（alt 里带 {#fig:x}）或 (b) 「图：题注」+ Mermaid/DOT 代码块；统一编号
  const figRe = /(<p>\s*<img\b[^>]*>\s*<\/p>)|(<p>\s*图\s*[：:]\s*(?:(?!<\/p>)[\s\S])*<\/p>\s*<pre><code class="language-(?:mermaid|dot)">[\s\S]*?<\/code><\/pre>)/g;
  html = html.replace(figRe, (m, image, diagram, offset, source) => {
    let caption = '', label = '', body = '';
    if (image) {
      let tag = /<img\b[^>]*>/.exec(m)[0];
      const altM = /\balt="([^"]*)"/.exec(tag);
      caption = altM ? altM[1] : '';
      const labM = /\s*\{#(fig:[\w.-]+)\}\s*/.exec(caption);
      if (labM) {
        label = labM[1];
        caption = caption.replace(labM[0], ' ').replace(/\s+/g, ' ').trim();
        tag = tag.replace(/\balt="[^"]*"/, 'alt="' + caption + '"');
      }
      body = tag;
    } else {
      const capM = /<p>\s*图\s*[：:]\s*([\s\S]*?)<\/p>/.exec(m);
      caption = capM ? capM[1] : '';
      const labM = /\s*\{#(fig:[\w.-]+)\}\s*/.exec(caption);
      if (labM) { label = labM[1]; caption = caption.replace(labM[0], ' ').trim(); }
      const codeM = /<pre><code class="language-(mermaid|dot)">([\s\S]*?)<\/code><\/pre>/.exec(m);
      body = '<pre class="' + codeM[1] + '">' + codeM[2] + '</pre>';
    }
    figN++;
    const display = floatNumber('fig', offset, source, figN);
    if (gb && label && refs.has(label)) throw Object.assign(new Error('稳定标识重复：' + label), {status:400});
    if (label) refs.set(label, { num: display, id: 'fig-' + figN });
    return '<figure class="fig" id="fig-' + figN + '"' + (gb && label ? ' data-gb-stable-key="' + label + '"' : '') + '>' + body +
      '<figcaption>图 ' + display + (gb ? '　' : '：') + caption + '</figcaption></figure>';
  });

  html = html.replace(/<p>\s*表\s*[：:]\s*([\s\S]*?)<\/p>\s*<table>/g, (m, cap, offset, source) => {
    let label = '';
    const labM = /\s*\{#(tab:[\w.-]+)\}\s*/.exec(cap);
    if (labM) { label = labM[1]; cap = cap.replace(labM[0], ' ').trim(); }
    const numberAttr = jjf && /\s*\{number=([^{}]+)\}\s*$/.exec(cap);
    if (numberAttr) cap = cap.slice(0, numberAttr.index).trim();
    tabN++;
    const display = floatNumber('tab', offset, source, tabN, numberAttr?.[1]);
    if (jjf) {
      if (usedTableNumbers.has(display)) throw Object.assign(new Error('表编号重复：' + display), { status: 400 });
      usedTableNumbers.add(display);
    }
    if (gb && label && refs.has(label)) throw Object.assign(new Error('稳定标识重复：' + label), {status:400});
    if (label) refs.set(label, { num: display, id: 'tab-' + tabN });
    return '<table class="tbl" id="tab-' + tabN + '"' + (gb && label ? ' data-gb-stable-key="' + label + '"' : '') + '>\n<caption>表 ' + display + (gb ? '　' : '：') + cap + '</caption>';
  });

  if (jjf) html = html.replace(/<p(\s[^>]*)?>(表 [A-Z]\.[1-9]\d*)[：:]\s*([^<>]+)<\/p>/g,
    (_, attrs, id, title) => '<p' + addClass(attrs || '', 'jjf-table-group-title') + '>' + id + '　' + title + '</p>');
  return { html, refs };
}

function prepareGbHeadingTargets(html, sections) {
  const seen = new Set();
  let index = 0;
  return html.replace(/<h([2-6])([^>]*)>([\s\S]*?)<\/h\1>/g, (whole,level,attrs,inner) => {
    const section = sections[index++];
    if(section.error) throw Object.assign(new Error(section.error),{status:400});
    const {id:key,role,subtitle,number,appendix} = section;
    const suffix = HEADING_ATTRIBUTES.exec(inner);
    if (suffix) inner = inner.slice(0,suffix.index);
    if (role) attrs += ' data-gb-role="'+role+'"';
    if (subtitle!==undefined) attrs += ' data-heading-subtitle="'+esc(subtitle)+'"';
    if (appendix) attrs += ' data-gb-appendix="'+appendix+'"';
    if (number) attrs += ' data-gb-number="'+number+'"';
    if (key) {
      if (seen.has(key)) throw Object.assign(new Error('稳定标识重复：' + key), {status:400});
      seen.add(key);
      attrs = attrs.replace(/\s+id="[^"]*"/, '') + ' id="gb-'+key.replace(':','-')+'" data-gb-stable-key="'+key+'"';
    }
    return '<h'+level+attrs+'>'+inner+'</h'+level+'>';
  });
}

function collectGbHeadingReferences(html, refs) {
  for (const match of html.matchAll(/<h[2-6]([^>]*)>([\s\S]*?)<\/h[2-6]>/g)) {
    const key = /data-gb-stable-key="([^"]+)"/.exec(match[1])?.[1];
    const id = /\bid="([^"]+)"/.exec(match[1])?.[1];
    const number = /data-gb-number="([^"]+)"/.exec(match[1])?.[1];
    if (key && id && number) refs.set(key, {id,num:number.replace(/\s/g,'')});
  }
}

/* ---------------- 章节编号 ---------------- */

// 标题编号前缀识别（阿拉伯/中文/罗马数字、第X章、括号编号等）
const HEADING_NUM_RE = /^\s*(?:\d+(?:\.\d+)*[、．.)]\s?|[一二三四五六七八九十百]+[、．.]|第[一二三四五六七八九十百\d]+[章节篇]|\([一二三四五六七八九十\d]+\)|[IVX]+[.、])\s*/;

// 章节编号：mode 为 auto（默认，识别到已有编号则不动）/ force（强制编号）/ none（不动）
function numberHeadings(html, mode, scheme, gb = false, paper = false) {
  if (mode === 'none') return html;
  const re = /<h([2-6])([^>]*)>([\s\S]*?)<\/h\1>/g;
  if (gb) {
    let bodyStart=false;
    return html.replace(re,(_,level,attrs,inner)=>{
      const role=/data-gb-role="([^"]+)"/.exec(attrs)?.[1];
      const number=/data-gb-number="([^"]+)"/.exec(attrs)?.[1];
      const clean=inner.replace(HEADING_NUM_RE,'');
      if(role==='appendix') {
        const letter=/data-gb-appendix="([A-Z])"/.exec(attrs)?.[1];
        const subtitle=/data-heading-subtitle="([^"]*)"/.exec(attrs)?.[1];
        attrs=attrs.replace(/ data-heading-subtitle="[^"]*"/,'');
        return '<h'+level+addClass(attrs,'appendix')+'><span class="gb-appendix-number">附录 '+letter+'</span>'+(subtitle?'<span class="gb-appendix-kind">'+subtitle+'</span>':'')+'<span class="gb-appendix-title">'+clean+'</span></h'+level+'>';
      }
      if(role) return '<h'+level+addClass(attrs,'unnumbered '+(['preface','introduction','toc'].includes(role)?'front':'back'))+'>'+clean+'</h'+level+'>';
      if(+level===2 && !bodyStart) { attrs=addClass(attrs,'body-start'); bodyStart=true; }
      return '<h'+level+attrs+'>'+ (number ? number+'　' : '')+clean+'</h'+level+'>';
    });
  }
  const all = [...html.matchAll(re)];
  if (!all.length) return html;
  if (mode !== 'force' && all.some(m => HEADING_NUM_RE.test(stripTags(m[3])))) return html;
  const raw = resolveNumberScheme(scheme || 'arabic');
  const fmt = typeof raw === 'function' ? raw : raw.fmt;
  const fullWidthSpace = typeof raw !== 'function';
  const counters = [0, 0, 0, 0, 0];
  let markedBodyStart = false;
  return html.replace(re, (m, level, attrs, inner) => {
    if(paper && /data-document-role="bibliography"/.test(attrs))return '<h'+level+addClass(attrs,'unnumbered')+'>'+inner+'</h'+level+'>';
    const lvl = parseInt(level, 10) - 2;
    const clean = inner.replace(HEADING_NUM_RE, '');
    counters[lvl]++;
    for (let k = lvl + 1; k < 5; k++) counters[k] = 0;
    const num = fmt({ counters, lvl, text:stripTags(inner) });
    if(fullWidthSpace && !markedBodyStart && lvl===0) { attrs=addClass(attrs,'body-start'); markedBodyStart=true; }
    return '<h' + level + attrs + '>' + (fullWidthSpace ? num.replace(/ $/, '　') : num) + clean + '</h' + level + '>';
  });
}

/* ---------------- 脚注与参考文献 ---------------- */

// 解析 markdown 脚注：[^id]: 定义（后续缩进行为内容）与正文 [^id] 引用
function parseFootnotes(body, gb = false) {
  const footnotes = [];
  const lines = body.split('\n');
  const out = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const boundary = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (gb && boundary) {
      if (!fence) fence = boundary[1];
      else if (boundary[1][0] === fence[0] && boundary[1].length >= fence.length) fence = null;
      out.push(lines[i]); continue;
    }
    if (gb && fence) { out.push(lines[i]); continue; }
    const m = /^\[\^([^\]]+)\]:[ \t]*(.*)$/.exec(lines[i]);
    if (!m || (gb && m[1].startsWith('@'))) { out.push(lines[i]); continue; }
    const id = m[1];
    let content = m[2];
    while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) {
      content += '\n' + lines[i + 1].trim();
      i++;
    }
    footnotes.push({ id, content });
  }
  return { body: out.join('\n'), footnotes };
}

// 脚注内容是否为 BibTeX（@type{...}）
function isBibTeX(content) {
  return /^\s*@[A-Za-z]+\s*\{/.test(content);
}

// 解析 BibTeX 条目（支持嵌套花括号、双引号与无引号数值）
function parseBibTeX(content) {
  const t = content.trim();
  const m = /^@([A-Za-z]+)\s*\{\s*([^,]*),\s*([\s\S]*)\}\s*$/.exec(t);
  if (!m) return null;
  const type = m[1].toLowerCase();
  const key = m[2].trim();
  const body = m[3];
  const fields = {};
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(body[i])) i++;
    const nm = /^[A-Za-z][A-Za-z0-9_-]*/.exec(body.slice(i));
    if (!nm) break;
    const name = nm[0].toLowerCase();
    i += nm[0].length;
    while (i < n && /\s/.test(body[i])) i++;
    if (body[i] !== '=') break;
    i++;
    while (i < n && /\s/.test(body[i])) i++;
    let value = '';
    if (body[i] === '{') {
      let depth = 0, j = i;
      while (j < n) {
        if (body[j] === '\\') { j += 2; continue; }
        if (body[j] === '{') depth++;
        else if (body[j] === '}') { depth--; if (depth === 0) { j++; break; } }
        j++;
      }
      value = body.slice(i + 1, j - 1);
      i = j;
    } else if (body[i] === '"') {
      const j = body.indexOf('"', i + 1);
      if (j < 0) break;
      value = body.slice(i + 1, j);
      i = j + 1;
    } else {
      const vm = /^[^,\s}]+/.exec(body.slice(i));
      value = vm ? vm[0] : '';
      i += value.length;
    }
    fields[name] = value.trim().replace(/\\([&%#_{}])/g, '$1');
  }
  return { type, key, fields };
}

// 单个作者 → GB/T 7714 姓名格式（中文照写，西文「姓 名缩写.」）
function formatOneAuthor(a) {
  const name = a.trim();
  if (!name) return '';
  if (name.startsWith('{') && name.endsWith('}')) return name.slice(1, -1);
  if (/[\u4e00-\u9fa5]/.test(name)) return name;
  const initials = g => g.split(/\s+/).map(w => (w[0] ? w[0].toUpperCase() + '.' : '')).join('');
  if (name.includes(',')) {
    const parts = name.split(',').map(s => s.trim());
    return parts[1] ? parts[0].toUpperCase() + ' ' + initials(parts[1]) : parts[0].toUpperCase();
  }
  const words = name.split(/\s+/);
  const last = words.pop();
  return last.toUpperCase() + ' ' + initials(words.join(' '));
}

// 作者列表 → GB/T 7714（≤3 全列，>3 前 3 + 等/et al.）
function formatAuthors(authorStr) {
  if (!authorStr) return '';
  const authors = authorStr.split(/\s+and\s+/i).map(s => s.trim()).filter(Boolean);
  if (!authors.length) return '';
  const isCjk = /[\u4e00-\u9fa5]/.test(authors[0]);
  if (authors.length <= 3) return authors.map(formatOneAuthor).join(', ');
  return authors.slice(0, 3).map(formatOneAuthor).join(', ') + (isCjk ? ', 等' : ', et al.');
}

// BibTeX 条目 → GB/T 7714-2025 著录字符串
function formatGB7714(entry) {
  const f = entry.fields;
  const authors = formatAuthors(f.author);
  // 作者与题名之间用「. 」分隔：西文末位缩写已带句点则只留空格，中文作者需补句点
  const ap = authors ? (authors.endsWith('.') ? authors + ' ' : authors + '. ') : '';
  const title = f.title || '';
  const year = f.year || '';
  const withDoi = text => f.doi ? text.replace(/\.$/, '') + '. DOI: ' + f.doi + '.' : text;
  switch (entry.type) {
    case 'article': {
      const vol = f.volume || '';
      const num = f.number || '';
      const volIssue = vol ? (num ? vol + '(' + num + ')' : vol) : (num ? '(' + num + ')' : '');
      const pages = f.pages ? ': ' + f.pages : '';
      let s = ap + title + '[J]. ' + (f.journal || '') + ', ' + year + (volIssue ? ', ' + volIssue : '') + pages;
      s += '.';
      return withDoi(s);
    }
    case 'inproceedings':
    case 'conference': {
      const pages = f.pages ? ': ' + f.pages : '';
      const publisher = f.address && f.publisher ? f.address + ': ' + f.publisher : (f.address || f.publisher || '');
      return withDoi(ap + title + '[C]//' + (f.booktitle || '') + '. ' + [publisher, year].filter(Boolean).join(', ') + pages + '.');
    }
    case 'phdthesis':
    case 'mastersthesis': {
      return withDoi(ap + title + '[D]. ' + (f.address || '') + ': ' + (f.school || '') + ', ' + year + '.');
    }
    case 'book': {
      let s = ap + title + '[M]. ';
      if (f.edition) s += f.edition + '. ';
      const pub = f.address && f.publisher ? f.address + ': ' + f.publisher : (f.address || f.publisher || '');
      s += pub + (pub ? ', ' : '') + year + '.';
      return withDoi(s);
    }
    case 'techreport': {
      return withDoi(ap + title + '[R]. ' + (f.institution || '') + ', ' + year + '.');
    }
    default: {
      let s = ap + title + '[EB/OL]. ';
      if (f.urldate) s += '(' + f.urldate + ')';
      if (f.url) s += f.url;
      s += '.';
      return withDoi(s);
    }
  }
}

// 渲染脚注列表，统一作为「参考文献」章节；title 为空串时只去标题、保留条目与链接。
function renderFootnotes(footnotes, title, marked, gb = false) {
  if (!footnotes.length) return '';
  const items = footnotes.map((fn, i) => {
    const num = i + 1;
    let content;
    if (isBibTeX(fn.content)) {
      const entry = parseBibTeX(fn.content);
      content = entry ? esc(formatGB7714(entry)) : esc(fn.content);
    } else {
      content = marked.parseInline(fn.content, { gfm: true });
    }
    return '<li id="fn-' + num + '"><a href="#fnref-' + num + '" class="fnref-back">[' + num + ']</a>' + (gb ? '　' : ' ') + content + '</li>';
  }).join('\n');
  const list = '<ol class="references">\n' + items + '\n</ol>';
  return (title ? '<h2'+(gb ? ' data-gb-role="bibliography"' : '')+'>' + title + '</h2>\n' : '') + list;
}

/* ---------------- Chrome ---------------- */

// CSS 字符串字面量转义（标准号里可能有引号）
const cssString = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\3c ') + '"';

// GB 页眉：命名页 gb-front / gb-body 的 margin box 里放标准号，
// 奇数页（:right）靠右、偶数页（:left）靠左。空标准号则不生成（页面无页眉）。
function gbHeaderCss(stdno) {
  if (!stdno) return '';
  const t = cssString(stdno);
  const tr = '@top-right { content: ' + t + '; }';
  const tl = '@top-left { content: ' + t + '; }';
  const trNone = '@top-right { content: none; }';
  return [
    // 奇数页（右页）：标准号靠右
    '@page gb-front { ' + tr + ' }',
    '@page gb-body { ' + tr + ' }',
    // 偶数页（左页）：标准号靠左
    '@page gb-front:left { ' + trNone + ' ' + tl + ' }',
    '@page gb-body:left { ' + trNone + ' ' + tl + ' }',
  ].join('\n');
}

// GB 封面（仅 gb profile）：标准号 / 中英文名称 / ICS·CCS / 发布·实施日期 / 发布机构
// 尺寸与字号见 GB/T 1.1—2020 图 E.5、表 F.1；封面专用字仍须发布部门确认。
function buildCover(fm, title, useDefaults = true, bannerSvg = '', issuerAssets = {groups:[]}) {
  const stdno = fm['标准号'] || fm.standard || '';
  const cn = fm['中文名称'] || (useDefaults ? (title || fm.title || '') : '');
  const en = fm['英文名称'] || fm.title_en || '';
  // 采标信息：仿官方封面排在英文名称下方，格式 (国际标准号, 采标英文名称, 程度)。
  // 数据一致性：括号内全部取 frontmatter 原值、原样显示；如需封面用拉丁码（IDT/MOD/NEQ），
  // frontmatter 的 采标程度 直接存码 —— 不做任何存储值到显示值的转换。
  const iso = fmStr(fm['采标国际标准']);
  const isoEn = fmStr(fm['采标英文名称']);
  const isoCn = fmStr(fm['采标中文名称']);
  const isoDeg = fmStr(fm['采标程度']);
  const isoHtml = iso
    ? '<div class="cover-iso">(' + esc(iso) +
      (isoEn ? ', ' + esc(isoEn) : '') +
      (isoDeg ? ', ' + esc(isoDeg) : '') + ')</div>'
    : '';
  const ics = fmStr(fm['国际标准分类号'] || fm.ICS || fm.ics);
  const ccs = fmStr(fm['中国标准分类号'] || fm.CCS || fm.ccs);
  const issued = fm['发布日期'] || fm.date || '';
  const impl = fm['实施日期'] || '';
  const sup = fmStr(fm['全部代替标准'] || fm['代替标准']);
  // 机构两行 + 居间「发布」；发布机构可覆盖第一行
  // 发布单位：封面机构块各行（数组或标量）；旧键 发布机构/发布机构2 仍兼容
  const orgSrc = fm['发布单位'] ?? fm['发布机构'];
  const orgs = Array.isArray(orgSrc) ? orgSrc : (orgSrc ? [fmStr(orgSrc)] : []);
  const orgA = orgs[0] || (useDefaults ? '国家市场监督管理总局' : '');
  const orgB = orgs[1] || fm['发布机构2'] || (useDefaults && !orgSrc ? '国家标准化管理委员会' : '');
  const normalizedIssuers = [orgA,orgB].map(name => String(name).trim().replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,''));
  const issuerProfile = issuerAssets.groups.find(group => group.names.every((name,index) => name === normalizedIssuers[index]));
  const issuerRow = (name,index) => {
    if (!issuerProfile) return '<div class="cover-org-name">'+esc(name)+'</div>';
    const row = issuerProfile.rows[index];
    return '<div class="cover-org-name cover-org-vector" role="img" aria-label="'+esc(row.name)+'" style="width:'+(row.inkBoundsMm.x+row.inkBoundsMm.width)+'mm">'+row.svg+
      '<span class="gb-issuer-text" aria-hidden="true">'+esc(row.name)+'</span></div>';
  };
  // 「中华人民共和国国家标准」按字均分撑满两边距，短语间留一个双倍空位
  const bannerText = fm['文件类别'] || (useDefaults ? '中华人民共和国国家标准' : '');
  const fixedBanner = bannerText === '中华人民共和国国家标准';
  const head = fixedBanner ? bannerSvg + '<span class="gb-cover-banner-text" aria-hidden="true">' + bannerText + '</span>'
    : bannerText.split('').map(c => '<span>' + esc(c) + '</span>').join('<i class="cover-head-gap"></i>');
  const icsHtml = (ics || ccs)
    ? '<div class="cover-ics">' + (ics ? 'ICS ' + esc(ics) : '') + (ccs ? '<br>CCS ' + esc(ccs) : '') + '</div>'
    : '';
  const datesHtml = (issued || impl)
    ? '<div class="cover-dates">' +
      (issued ? '<span>' + esc(issued) + ' 发布</span>' : '<span></span>') +
      (impl ? '<span>' + esc(impl) + ' 实施</span>' : '<span></span>') +
      '</div>'
    : '';
  const coverNumber = value => esc(value).replace(/\b(GB(?:\/[TZ])?)\s+(?=\d)/g, '$1<span class="gb-number-gap"> </span>');
  const supHtml = sup ? '<div class="cover-sup">代替 ' + coverNumber(sup) + '</div>' : '';
  const logoUrl = pathToFileURL(path.join(ASSETS, 'gb-logo.svg')).href;
  return [
    '<section class="cover">',
    icsHtml,
    '<img class="cover-logo" src="' + logoUrl + '" alt="GB">',
    '  <div class="cover-head' + (fixedBanner ? ' cover-head-vector' : '') + '"' + (fixedBanner ? ' role="img" aria-label="中华人民共和国国家标准"' : '') + '>' + head + '</div>',
    '  <div class="cover-numbers"><div class="cover-stdno">' + coverNumber(stdno) + '</div>' + supHtml + '</div>',
    '  <div class="cover-rule"></div>',
    '  <div class="cover-main"><div class="cover-cn">' + esc(cn) + '</div>' +
      (en ? '<div class="cover-en">' + esc(en) + '</div>' : '') +
      isoHtml + '</div>',
    '  <div class="cover-foot">',
    datesHtml,
    (datesHtml ? '<div class="cover-date-rule"></div>' : ''),
    '  <div class="cover-org"><div class="cover-org-names">' + issuerRow(orgA,0) + issuerRow(orgB,1) + '</div>' +
      ((orgA || orgB) ? '<div class="cover-org-pub"><span>发</span><span>布</span></div>' : '') + '</div>',
    '  </div>',
    '</section>',
  ].filter(Boolean).join('\n');
}

function jjfCoverArtwork(artwork, text) {
  const [left, top, width, height] = artwork.box;
  const [dx, dy, scaleX, scaleY] = artwork.fit;
  const paths = artwork.glyphs.map(([x, y, d]) => `<path stroke="#000" stroke-width=".05" stroke-linejoin="round" transform="translate(${x} ${y})" d="${d}"/>`).join('');
  return `<div class="jjf-cover-artwork" style="left:${left}pt;top:${top}pt;width:${width}pt;height:${height}pt">
    <svg viewBox="${artwork.box.join(' ')}" style="transform:translate(${dx}pt,${dy}pt) scale(${scaleX},${scaleY})" aria-hidden="true">${paths}</svg>
    <span class="jjf-cover-ink-text">${esc(text)}</span>
  </div>`;
}

function buildJjfCover(fm, title, coverOutlines) {
  const value = key => esc(fmStr(fm[key]));
  const pageTitle = (key, fallback) => {
    const text = fmStr(fm[key]).trim() || fallback;
    return esc(text).replace(/\r?\n/g, '<br>');
  };
  const english = fmStr(fm['英文名称']);
  const logo = pathToFileURL(path.join(ASSETS, 'jjf-logo.svg')).href;
  const values = field => (Array.isArray(field) ? field : [field]).map(fmStr).filter(Boolean);
  const lines = field => values(field).map(text => `<div>${esc(text)}</div>`).join('');
  const organizations = (label, field) => {
    const items = lines(field);
    return items && `<dt><span>${label}</span>：</dt><dd>${items}</dd>`;
  };
  const people = (label, field) => {
    const items = values(field).map(text => {
      const person = /^\s*([^（(]+?)\s*[（(]([^）)]+)[）)]\s*$/.exec(text);
      if (!person) return `<div>${esc(text)}</div>`;
      const shortName = /^\p{Script=Han}{2}$/u.test(person[1]);
      return `<div><span class="jjf-author-name${shortName ? ' jjf-author-name-short' : ''}">${esc(person[1])}</span>（${esc(person[2])}）</div>`;
    }).join('');
    return items && `<div class="jjf-author-label">${label}：</div><div class="jjf-author-names">${items}</div>`;
  };
  const code = value('标准号') || value('standard');
  const replacement = value('全部代替标准') || value('代替标准');
  const replacementText = replacement.replace(/^(JJF[ \t]*[\d×]+(?:\.[\d×]+)?[ \t]*[—–-][ \t]*[\d×]{4})(?=\s|[（(]|$)/iu,
    '<span class="jjf-replaced-number">$1</span>');
  const compact = Array.from(title).length > 16 && !replacement;
  const publishing = (label, key) => value(key) ? `<span><time>${value(key)}</time> ${label}</span>` : '';
  const principalOrganizations = fm['主要起草单位'] || fm['起草单位'];
  const participantCount = values(fm['参加起草单位']).length;
  const separateOrganizations = participantCount > 0;
  const organizationCount = values(fm['归口单位']).length + values(principalOrganizations).length + participantCount;
  const markedPublisher = fmStr(fm['发布单位'] || fm['发布机构']).trim();
  const publisherOutline = Object.hasOwn(coverOutlines.publishers, markedPublisher) ? coverOutlines.publishers[markedPublisher] : null;
  const publisher = publisherOutline
    ? `<div class="jjf-cover-publisher jjf-cover-publisher-vector">${jjfCoverArtwork(publisherOutline, markedPublisher)}<small style="left:${publisherOutline.labelLeft}pt">发布</small></div>`
    : markedPublisher ? `<div class="jjf-cover-publisher"><span class="jjf-cover-publisher-name">${[...markedPublisher].map(glyph => `<span>${esc(glyph)}</span>`).join('')}</span><small>发布</small></div>` : '';
  return `<section class="jjf-cover">
  <img class="jjf-logo" src="${logo}" alt="JJF">
  <div class="jjf-cover-banner">${jjfCoverArtwork(coverOutlines.banner, "中华人民共和国国家计量技术规范")}</div>
  <div class="jjf-cover-code">${code}</div>
  <div class="jjf-cover-names">
    <div class="jjf-cover-title">${pageTitle('封面中文标题', title)}</div>
    <div class="jjf-cover-en">${pageTitle('封面英文标题', english)}</div>
  </div>
  <div class="jjf-cover-dates">${publishing('发布', '发布日期')}${publishing('实施', '实施日期')}</div>
  ${publisher}
</section>
<section class="jjf-title-sheet">
  <div class="jjf-title-top${compact ? ' jjf-title-top-compact' : ''}">
    <div class="jjf-title-labels"><div class="jjf-title-name">${pageTitle('扉页中文标题', title)}</div><div class="jjf-title-en">${pageTitle('扉页英文标题', english)}</div></div>
    <div class="jjf-title-code">${jjfTitleFrame(compact)}<div class="jjf-title-code-text"><div>${code}</div>${replacement ? `<p><span class="jjf-replaced-label">代替</span>${replacementText}</p>` : ''}</div></div>
  </div>
  <dl class="jjf-title-meta${separateOrganizations ? ' jjf-title-meta-participating' : ''}" style="--jjf-unit-count: ${organizationCount}">
    ${organizations('归口单位', fm['归口单位'])}
    ${organizations(separateOrganizations ? '主要起草单位' : '起草单位', principalOrganizations)}
    ${organizations('参加起草单位', fm['参加起草单位'])}
  </dl>
  ${fmStr(fm['解释单位']) ? `<div class="jjf-title-explanation">本规范委托${value('解释单位')}负责解释</div>` : ''}
</section>
<section class="jjf-authors-sheet${fm['起草人行距'] === '紧凑' ? ' jjf-authors-sheet-tight' : ''}">
  ${people('本规范主要起草人', fm['主要起草人'] || fm['起草人'])}
  ${people('参加起草人', fm['参加起草人'])}
</section>`;
}

function prepareJjfLayout() {
  const explanation = document.querySelector('.jjf-title-explanation');
  if (explanation) {
    const lineHeight = parseFloat(getComputedStyle(explanation).lineHeight);
    const extraLines = Math.round(explanation.getBoundingClientRect().height / lineHeight) - 1;
    if (extraLines > 0) explanation.style.setProperty('--jjf-explanation-extra-lines', extraLines);
  }
  for (const figure of document.querySelectorAll('figure.fig')) {
    let after = figure.querySelector(':scope > figcaption');
    if (!after) continue;
    for (const note of figure.querySelectorAll(':scope > .gb-figure-note')) {
      note.dataset.gbNoteAlign = 'center';
      after.after(note);
      after = note;
    }
  }
}

function finalizeJjfLayout(standard) {
  const pages = [...document.querySelectorAll('.pagedjs_page')];
  const roman = number => {
    const digits = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    let label = '';
    for (const [value, glyph] of digits) {
      label += glyph.repeat(Math.floor(number / value));
      number %= value;
    }
    return label;
  };
  const circled = number => {
    if (number <= 20) return String.fromCodePoint(0x2460 + number - 1);
    if (number <= 35) return String.fromCodePoint(0x3251 + number - 21);
    if (number <= 50) return String.fromCodePoint(0x32b1 + number - 36);
    return `(${number})`;
  };
  let front = 0;
  let body = 0;
  for (const page of pages) {
    if (page.matches('.pagedjs_blank_page, .pagedjs_jjf-cover_page')) continue;
    const titlePage = page.classList.contains('pagedjs_jjf-title_page');
    const isFront = page.classList.contains('pagedjs_gb-front_page');
    const ordinal = titlePage ? 0 : isFront ? ++front : ++body;
    const label = titlePage ? '' : isFront ? roman(ordinal) : String(ordinal);
    page.dataset.gbPage = label;
    for (const margin of page.querySelectorAll('.pagedjs_margin-content')) margin.style.visibility = 'hidden';
    const calls = [...page.querySelectorAll('[data-footnote-call].gb-footnote')];
    const notes = new Map([...page.querySelectorAll('.pagedjs_footnote_area .gb-footnote')].map(note => [note.getAttribute('data-footnote-marker'), note]));
    calls.forEach((call, index) => {
      call.dataset.jjfNote = circled(index + 1);
      const marker = notes.get(call.getAttribute('data-footnote-call'))?.querySelector('.gb-footnote-label');
      if (marker) marker.textContent = call.dataset.jjfNote;
    });
    const box = page.querySelector('.pagedjs_pagebox');
    const header = document.createElement('div');
    header.className = 'jjf-fixed-header';
    const leftSide = titlePage ? Boolean(page.querySelector('.jjf-authors-sheet')) : ordinal % 2 === 0;
    header.dataset.side = leftSide ? 'left' : 'right';
    const standardText = String(standard);
    const prefix = /^JJF(?=\s|[\d×]|$)/i.exec(standardText);
    if (prefix) {
      const mark = document.createElement('span');
      mark.className = 'jjf-fixed-header-prefix';
      mark.textContent = prefix[0];
      header.append(mark, standardText.slice(prefix[0].length));
    } else {
      header.textContent = standardText;
    }
    box.appendChild(header);
    if (label) {
      const footer = document.createElement('div');
      footer.className = 'gb-fixed-page-number jjf-folio';
      footer.dataset.side = ordinal % 2 ? 'right' : 'left';
      footer.textContent = label;
      box.appendChild(footer);
    }
  }
  for (const anchor of document.querySelectorAll('.pagedjs_pages .toc a[href^="#"]')) {
    const id = CSS.escape(anchor.getAttribute('href').slice(1));
    const target = document.querySelector(`.pagedjs_page [id="${id}"]`);
    const folio = target?.closest('.pagedjs_page').dataset.gbPage;
    if (folio) anchor.dataset.gbPage = `(\u2002${folio}\u2002)`;
  }
}

export async function render(src, options = {}, context = {}) {
  const throwIfAborted = () => context.signal?.throwIfAborted();
  throwIfAborted();
  const mdPath = context.filename || 'document.md';
  const { Marked } = await import(pathToFileURL(path.join(ROOT, 'vendor', 'marked.esm.js')).href);
  throwIfAborted();
  const marked = new Marked({ gfm: true });
  let inTableHeader = false;
  installInlineScripts(marked);
  installSafeInlineHtml(marked);
  const require = createRequire(import.meta.url);
  const hljs = require(path.join(ROOT, 'vendor', 'highlight', 'highlight.cjs'));
  marked.use({
    extensions: [{
      name: 'md2pdfPagebreak', level: 'block',
      start(src) {
        const match = /(?:^|\n) {0,3}<!-- pagebreak -->[ \t]*(?=\n|$)/.exec(src);
        return match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : undefined;
      },
      tokenizer(src) {
        const match = /^ {0,3}<!-- pagebreak -->[ \t]*(?:\n|$)/.exec(src);
        if (match) return { type: 'md2pdfPagebreak', raw: match[0] };
      },
      renderer() { return '<div class="md2pdf-pagebreak" aria-hidden="true"></div>\n'; },
    }],
    renderer: {
      tablecell(token) {
        if (!token.header) return false;
        inTableHeader = true;
        try {
          const content = this.parser.parseInline(token.tokens);
          const align = token.align ? ` align="${token.align}"` : '';
          return `<th${align}>${content}</th>\n`;
        } finally {
          inTableHeader = false;
        }
      },
      html(token) {
        if (inTableHeader && /^<br ?\/?>$/i.test(token.text)) return '<br>';
        return context.webSafe ? esc(token.text) : token.text;
      },
    },
  });
  const invalidEmbeddedSvg = new Set();
  marked.use({ renderer: {
    image(token) {
      const external = isExternalImage(token.href);
      const imageHref = Object.hasOwn(context.imageAssets || {}, token.href) ? context.imageAssets[token.href] : token.href;
      const svg = imageHref.startsWith(SVG_DATA_PREFIX);
      if (!context.webSafe && !svg && (!external || !context.imageAssets)) return false;
      const svgError = svg ? svgDataFailure(imageHref) : '';
      if (svgError && !external) invalidEmbeddedSvg.add(svgError);
      const embedded = svg ? !svgError : /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(imageHref);
      // Preserve figure labels while making unsupported resources visible to the author.
      const placeholder = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
      const localMissing = context.webSafe && !embedded && !external;
      const localReason = /^file:|^\\/i.test(token.href) || token.href.startsWith('/')
        ? '无法从本机路径读取图片。'
        : /^[a-z][a-z\d+.-]*:/i.test(token.href) ? '不支持此图片来源或格式。' : '无法从相对路径读取图片。';
      const reason = localMissing || (external && !embedded && context.formatProvenance)
        ? ' data-external-image-failed="' + esc(svgError ? imageFailureText(svgError) : localMissing ? localReason : imageFailureText(context.imageFailures?.[token.href]))
          + '" data-external-image-href="' + esc(svg ? (external ? token.href : '') : token.href) + '"' + (localMissing ? ' data-local-image-failed="true"' : '') : '';
      return `<img src="${embedded ? esc(imageHref) : placeholder}" alt="${esc(token.text)}"${reason}>`;
    },
    link(token) { if (!context.webSafe) return false; const label = this.parser.parseInline(token.tokens); return /^(https?:|mailto:|#)/i.test(token.href) ? `<a href="${esc(token.href)}">${label}</a>` : label; },
  } });
  // 配置解析与校验统一走 config 模块：YAML 语法/重复键/类型冲突在此抛 ConfigError。
  const reusableParse = context.parsedFrontmatter?.source === src ? context.parsedFrontmatter.parsed : undefined;
  const { fm, body: sourceBody, positions, warnings: parseWarnings = [] } = reusableParse || parseFrontmatter(src);
  const warnings=[...parseWarnings];
  const content=prepareDocumentContent(sourceBody);
  const rawBody=content.body;
  const profile = detectProfile({ body:rawBody, basename: path.basename(mdPath), fm, explicit: options.type || fm.type });
  // 有效配置：explicit(CLI/Web) > FM > profile.defaults > 全局默认，统一由 config.resolveDocumentOptions 合并。
  const eff = resolveDocumentOptions(options, fm, profile, { ...context, positions });
  const effTheme = eff.theme ?? profile.defaults.theme ?? 'elegant';
  // GB 强制版式：国家标准不用导语，enable/disable 与 FM 都不能绕过。
  const effLead = profile.gbDoc ? false : (eff.lead ?? profile.defaults.lead ?? false);
  const effNumbering = eff.numbering ?? profile.defaults.numbering ?? 'auto';
  const effScheme = eff.numberScheme ?? profile.defaults.numberScheme ?? 'arabic';
  const useToc = eff.toc ?? profile.defaults.toc ?? false;
  // 页边距：explicit > FM > profile 默认 > 内置兜底（左右各自取值，gb 为左宽右窄）
  const effMarginTop = eff.marginTop ?? profile.defaults.marginTop ?? 20;
  const effMarginBottom = eff.marginBottom ?? profile.defaults.marginBottom ?? 18;
  const effMarginLeft = eff.marginLeft ?? profile.defaults.marginLeft
    ?? eff.marginSide ?? profile.defaults.marginSide ?? 18;
  const effMarginRight = eff.marginRight ?? profile.defaults.marginRight
    ?? eff.marginSide ?? profile.defaults.marginSide ?? 18;

  // 数学公式：检测 $...$ 或 $...$，命中则注入 MathJax（SVG 输出，零字体依赖）
  const hasMath = /\$\$|\$[^$\n]+\$/.test(rawBody);

  // 脚注：提取 [^id]: 定义，正文 [^id] 引用替换为编号上标
  const gbNotes = profile.gbDoc ? prepareGbFootnotes(rawBody, { jjf: profile.jjfDoc }) : null;
  const { body, footnotes } = parseFootnotes(gbNotes ? gbNotes.body : rawBody, profile.gbDoc);
  // Each preprocessing stage supplies line origins; inserted lines stay unmapped.
  let sourcePositions = null;
  const mapLines = (input, positions, origins, output) => {
    const lines = input.split('\n'), starts = []; let at = 0;
    for (const line of lines) { starts.push(at); at += line.length + 1; }
    const result = [], outputLines = output?.split('\n');
    for (let i = 0; i < origins.length; i++) {
      const origin = origins[i];
      if (i) {
        const prior = origins[i - 1];
        result.push(Number.isInteger(prior) && origin === prior + 1 ? positions[starts[prior] + lines[prior].length] : null);
      }
      if (Number.isInteger(origin)) for (let j = 0; j < lines[origin].length; j++) result.push(positions[starts[origin] + j]);
      else for (let j = 0; j < (outputLines?.[i].length || 0); j++) result.push(null);
    }
    return result;
  };
  if (context.webSafe && context.formatProvenance === true && src.endsWith(sourceBody)) {
    const before = sourceBody.split('\n'), after = rawBody.split('\n');
    // Document content blocks replace whole lines with empty lines. Preserve
    // offsets only when that invariant holds, including their original newlines.
    if (before.length === after.length && before.every((line, i) => line === after[i] || after[i] === '')) {
      sourcePositions = []; let offset = src.length - sourceBody.length;
      for (let i = 0; i < before.length; i++) {
        if (before[i] === after[i]) for (let j = 0; j < before[i].length; j++) sourcePositions.push(offset + j);
        offset += before[i].length;
        if (i + 1 < before.length) sourcePositions.push(offset++);
      }
    }
    let input = rawBody;
    if (gbNotes && sourcePositions) sourcePositions = mapLines(input, sourcePositions, gbNotes.origins);
    if (gbNotes) input = gbNotes.body;
    const lines = input.split('\n'), origins = []; let fence = null;
    for (let i = 0; i < lines.length; i++) {
      const boundary = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
      if (profile.gbDoc && boundary) {
        if (!fence) fence = boundary[1];
        else if (boundary[1][0] === fence[0] && boundary[1].length >= fence.length) fence = null;
        origins.push(i); continue;
      }
      if (profile.gbDoc && fence) { origins.push(i); continue; }
      const m = /^\[\^([^\]]+)\]:[ \t]*(.*)$/.exec(lines[i]);
      if (!m || (profile.gbDoc && m[1].startsWith('@'))) { origins.push(i); continue; }
      while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) i++;
    }
    if (sourcePositions && origins.map(i => lines[i]).join('\n') === body) sourcePositions = mapLines(input, sourcePositions, origins);
    else sourcePositions = null;
  }
  const mappedReplace = (input, pattern, replace) => {
    let delta = 0;
    return input.replace(pattern, (...args) => {
      const match = args[0], offset = args.at(-2), replacement = replace(...args);
      if (sourcePositions && replacement !== match) {
        const at = offset + delta;
        const original = sourcePositions.slice(at, at + match.length);
        const atomic = /^(?:\\ref\{[\w:.-]+\}|\[\^[^\]]+\]|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)$/.test(match) && original.length && original.every((pos, index) => Number.isInteger(pos) && pos === original[0] + index);
        const substituted = atomic ? Array.from({ length: replacement.length }, (_, index) => ({ start: original[0], end: original.at(-1) + 1, first: index === 0 })) : Array(replacement.length).fill(null);
        sourcePositions = sourcePositions.slice(0, at).concat(substituted, sourcePositions.slice(at + match.length));
        delta += replacement.length - match.length;
      }
      return replacement;
    });
  };
  // 编号按正文「首次引用顺序」自动排序（类 LaTeX）；md 里的定义顺序保持不变
  const defIds = new Set(footnotes.map(fn => fn.id));
  const fnIndex = new Map();
  const fnRefCount = new Map();
  const fnMarkup = [];
  const headingAttributes=protectHeadingAttributes(body);
  if (sourcePositions && headingAttributes.body !== body) {
    const before = body.split('\n'), after = headingAttributes.body.split('\n');
    if (before.length !== after.length) sourcePositions = null;
    else {
      let mapped = []; let offset = 0;
      for (let i = 0; i < before.length; i++) {
        mapped = mapped.concat(before[i] === after[i] ? sourcePositions.slice(offset, offset + before[i].length) : Array(after[i].length).fill(null));
        offset += before[i].length;
        if (i + 1 < before.length) mapped.push(sourcePositions[offset++]);
      }
      sourcePositions = mapped;
    }
  }
  const bodyWithRefs = mappedReplace(headingAttributes.body, /\[\^([^\]]+)\]/g, (m, id) => {
    if (!defIds.has(id)) return m;
    if (!fnIndex.has(id)) fnIndex.set(id, fnIndex.size + 1);
    const n = fnIndex.get(id);
    const c = (fnRefCount.get(id) || 0) + 1;
    fnRefCount.set(id, c);
    const refId = c === 1 ? 'fnref-' + n : 'fnref-' + n + '-' + c;
    const markup = '<sup class="fnref" id="' + refId + '"><a href="#fn-' + n + '">[' + n + ']</a></sup>';
    if (!context.webSafe) return markup;
    fnMarkup.push(markup);
    return '\u0003FOOTNOTE' + (fnMarkup.length - 1) + '\u0003';
  });
  // 未被正文引用的脚注：按定义顺序补到末尾
  footnotes.forEach(fn => { if (!fnIndex.has(fn.id)) fnIndex.set(fn.id, fnIndex.size + 1); });
  const orderedFootnotes = footnotes.slice().sort((a, b) => fnIndex.get(a.id) - fnIndex.get(b.id));

  // 保护数学公式与图表引用：markdown 的转义处理会破坏 \, \\ 与 \ref（多行公式塌行、引用失效）
  const mathStore = [];
  const refStore = [];
  const mathProtected = mappedReplace(bodyWithRefs, /\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, (m) => {
      const i = mathStore.length;
      mathStore.push(m);
      return '\u0001MATH' + i + '\u0001';
    });
  const bodyProtected = mappedReplace(mathProtected, /\\ref\{([\w:.-]+)\}/g, (m, label) => {
      const i = refStore.length;
      refStore.push(label);
      return '\u0002REF' + i + '\u0002';
    });

  if (gbNotes) marked.use({extensions:[gbNotes.extension]});
  const gbBlocks = profile.gbDoc ? prepareGbContent(bodyProtected) : null;
  if (gbBlocks && sourcePositions) {
    sourcePositions = mapLines(bodyProtected, sourcePositions, gbBlocks.origins, gbBlocks.body);
    // Synthetic block markers have no source positions.
    if (sourcePositions.length !== gbBlocks.body.length) sourcePositions = null;
  }
  const parserBody = gbBlocks ? gbBlocks.body : bodyProtected;
  // Marked normalizes both CRLF and CR before block lexing. Keep each output
  // character's exact source span so ranges remain in original UTF-16 units.
  let lexBody = '', lexPositions = [], lexWidths = [];
  if (sourcePositions?.length === parserBody.length) {
    for (let i = 0; i < parserBody.length; i++) {
      const origin = sourcePositions[i], crlf = parserBody[i] === '\r' && parserBody[i + 1] === '\n';
      const atomic = origin && typeof origin === 'object';
      const start = atomic ? (origin.first ? origin.start : origin.end) : origin;
      const valid = Number.isInteger(start) && (!crlf || sourcePositions[i + 1] === start + 1);
      lexBody += parserBody[i] === '\r' ? '\n' : parserBody[i];
      lexPositions.push(valid ? start : null);
      lexWidths.push(atomic ? (origin.first ? origin.end - origin.start : 0) : crlf ? 2 : 1);
      if (crlf) i++;
    }
  }

  let html;
  let formatSourceIds = [], sourceMap;
  const layoutDiagnostics = [];
  // Provenance is issued only for unchanged top-level paragraphs, from the
  // actual token objects subsequently passed to the parser.
  const canIdentifyParagraphs = context.webSafe && context.formatProvenance === true
    && sourcePositions?.length === parserBody.length;
  if (canIdentifyParagraphs) {
    const tokens = marked.lexer(lexBody);
    const inlineSafe = list => list.every(token => ['text', 'strong', 'em', 'del', 'link', 'safeInlineHtml', 'gbPageFootnote'].includes(token.type) && (token.type !== 'link' || /^\[/.test(token.raw))
      && (!token.tokens || inlineSafe(token.tokens)));
    if (tokens.map(token => token.raw).join('') === lexBody) {
      const map = sourceMap = buildContentSourceMap(src, { type: profile.gbDoc ? 'gb' : profile.type });
      const byRange = new Map();
      for (const item of map) {
        const key = item.from + ':' + item.to;
        byRange.set(key, byRange.has(key) ? null : item);
      }
      const identities = new WeakMap(), candidateIds = [];
      // Keyword sections remove their paragraph wrapper during postprocessing.
      // Keep that wrapper unannotated so validation and rendering stay identical.
      const sections = map.filter(item => item.kind === 'heading' && /^h[12]$/.test(item.tag));
      const isKeywordSection = from => {
        let role;
        for (const section of sections) { if (section.from >= from) break; role = section.role; }
        return role === 'keywords';
      };
      let offset = 0;
      for (const token of tokens) {
        const positions = lexPositions.slice(offset, offset + token.raw.length);
        const widths = lexWidths.slice(offset, offset + token.raw.length);
        const start = positions[0]; let end = start;
        const contiguous = Number.isInteger(start) && positions.every((position, index) => {
          if (position !== end) return false;
          end += widths[index]; return true;
        });
        const original = positions.map((position, index) => widths[index] ? src.slice(position, position + widths[index]) : '').join('');
        const verified = positions.every((position, index) => widths[index] === 0 || widths[index] > 2 || src.slice(position, position + widths[index]).replace(/\r\n|\r/g, '\n') === token.raw[index]);
        let item = contiguous && verified && original === src.slice(start, end) ? byRange.get(start + ':' + end) : null;
        if (!item && token.type === 'paragraph' && contiguous && verified && original === src.slice(start, end) && /\n$/.test(token.raw)) {
          let trimmedEnd = end; while (trimmedEnd > start && /[\r\n]/.test(src[trimmedEnd - 1])) trimmedEnd--;
          item = byRange.get(start + ':' + trimmedEnd);
        }
        if (token.type === 'paragraph' && (!profile.gbDoc || !/^\s*[图表]\s*[：:]/.test(token.text)) && inlineSafe(token.tokens || []) && item?.kind === 'text' && item.tag === 'p' && !isKeywordSection(item.from)) { identities.set(token, item.id); candidateIds.push(item.id); }
        offset += token.raw.length;
      }
      const baseline = profile.gbDoc ? null : marked.parser(tokens);
      marked.use({ renderer: { paragraph(token) {
        const id = identities.get(token);
        return id === undefined ? false : '<p data-md2pdf-format-source-id="' + id + '">' + this.parser.parseInline(token.tokens) + '</p>\n';
      } } });
      const identified = marked.parser(tokens);
      if (profile.gbDoc || identified.replace(/ data-md2pdf-format-source-id="\d+"/g, '') === baseline) { html = identified; formatSourceIds = candidateIds; }
      else html = baseline;
    }
  }
  if (html === undefined) html = marked.parse(gbBlocks ? gbBlocks.body : bodyProtected, { gfm: true, breaks: false, async: false });
  if (gbBlocks) html = gbBlocks.restore(html, marked, profile.jjfDoc);
  html=headingAttributes.restore(html);

  if (context.webSafe) html = html.replace(/\u0003FOOTNOTE(\d+)\u0003/g, (m, i) => fnMarkup[+i] ?? m);

  const common=prepareContentHeadings(html,profile.gbDoc);
  html=common.html;
  if (warnings.includes(LEGACY_BIBLIOGRAPHY_WARNING)) layoutDiagnostics.push({code:'legacy-bibliography',message:LEGACY_BIBLIOGRAPHY_WARNING});
  if(!profile.gbDoc && orderedFootnotes.length && !common.roles.has('bibliography')) {
    const message = '存在文献引用，但未声明 role=bibliography；文献列表未生成。';
    warnings.push(message);
    layoutDiagnostics.push({code:'missing-bibliography',message});
  }
  if (profile.gbDoc) {
    // Code examples are literal, including references to identifiers not in the document.
    html = html.replace(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/g, code => code.replace(/\u0002REF(\d+)\u0002/g, (_,i)=>esc('\\ref{' + refStore[+i] + '}')));
    const headings=[...html.matchAll(/<h([2-6])[^>]*>([\s\S]*?)<\/h\1>/g)].map(m=>({level:+m[1],text:decodeHeadingText(stripTags(m[2]))}));
    if (context.webSafe) {
      sourceMap ||= buildContentSourceMap(src, {type:'gb'});
      const candidates = sourceMap.filter(item => item.kind === 'heading' && /^h[2-6]$/.test(item.tag) && !['abstract','keywords'].includes(item.role));
      if (candidates.length === headings.length && candidates.every((item,i)=>item.tag === 'h'+headings[i].level)) {
        headings.forEach((heading,i)=>{
          const visible = heading.text.replace(HEADING_ATTRIBUTES, '').trim().replace(/\s+/g,' ');
          if (candidates[i].text === visible) heading.line = candidates[i].line;
        });
      }
    }
    const sections=gbSectionCatalog(headings, { jjf: profile.jjfDoc });
    const issues=gbSectionDiagnostics(headings,{tocEnabled:useToc,referenceLine:orderedFootnotes.length ? 1 : undefined},sections);
    if (issues.some(d=>d.code==='gb-section-duplicate')) throw Object.assign(new Error(issues.find(d=>d.code==='gb-section-duplicate').message),{status:400});
    const notices = issues.filter(d => !profile.jjfDoc || !['gb-section-title', 'gb-appendix-subtitle'].includes(d.code));
    warnings.push(...notices.map(d=>d.message));
    layoutDiagnostics.push(...notices.map(({code,message,line})=>({code,message,...(line > 0 && !code.startsWith('gb-missing-') ? {line} : {})})));
    html = prepareGbHeadingTargets(html,sections);
  }

  // 图/表自动编号与题注（收集标签）
  const floats = eff.floatNumbering === false
    ? { html, refs: new Map() }
    : numberFloats(html, profile.gbDoc, profile.jjfDoc);
  html = floats.html;
  // Bare diagram fences and captioned figures share the same rendering in CLI and Web.
  html = html.replace(/<pre><code class="language-(mermaid|dot)">([\s\S]*?)<\/code><\/pre>/g, '<pre class="$1">$2</pre>');

  const restoreReferences = html => html.replace(/\u0002REF(\d+)\u0002/g, (m, i) => {
    const key = refStore[+i], info = floats.refs.get(key);
    if (!info && profile.gbDoc && /^(?:fig|tab|sec):/.test(key)) throw Object.assign(new Error('引用的稳定标识不存在或未编号：' + key), {status:400});
    return info ? '<a href="#' + info.id + '" class="ref">' + info.num + '</a>' : '?';
  });
  if (!profile.gbDoc) html = restoreReferences(html);

  // 还原数学公式（原样交回 MathJax 渲染）
  html = html.replace(/\u0001MATH(\d+)\u0001/g, (m, i) => context.webSafe ? esc(mathStore[+i] ?? m) : (mathStore[+i] ?? m));

  // 代码高亮：对带语言标记的代码块做 highlight.js 着色
  html = highlightCode(html, hljs);

  // All templates fill references only at the explicitly declared bibliography.
  // The declared heading supplies both the visible title and insertion point.
  const bibliography = /(<h2[^>]*(?:data-gb-role|data-document-role)="bibliography"[^>]*>[\s\S]*?<\/h2>)/;
  html = html.replace(bibliography, heading => heading + renderFootnotes(orderedFootnotes, '', marked, profile.gbDoc));
  html = html.replace(/<h2(?=[\s>])/g, '<h2 data-chapter');

  // 章节编号：H2 起编号，H1 作为文档标题不动
  html = numberHeadings(html, effNumbering, effScheme, profile.gbDoc, profile.paperHeader);

  if (profile.jjfDoc) {
    let appendix = '', number = 0;
    html = html.replace(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<h2\b[^>]*>[\s\S]*?<\/h2>|\$\$[\s\S]*?\$\$/g, part => {
      if (part.startsWith('<h2')) {
        const letter = /data-gb-appendix="([A-Z])"/.exec(part)?.[1] || '';
        if (letter !== appendix) { appendix = letter; number = 0; }
        return part;
      }
      if (!appendix || !part.startsWith('$$') || /\\(?:notag|nonumber)\b/.test(part)) return part;
      number++;
      return /\\tag\*?\s*\{/.test(part) ? part : part.slice(0, -2) + '\\tag{' + appendix + '.' + number + '}$$';
    });
  }


  if (profile.gbDoc) { collectGbHeadingReferences(html, floats.refs); html = restoreReferences(html); }

  // 标题：显式 title（含显式空串）优先，空串即隐藏文档标题、不再回退 H1/文件名；否则取首个 H1 → GB 中文名称 → 文件名/网页提示。
  const h1 = /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/.exec(html);
  let title;
  if (eff.title !== undefined) {
    title = eff.title;                                  // 显式（含显式空串）：空串即隐藏，不再回退
  } else if (h1) {
    title = fmStr(fm['中文名称']) || stripTags(h1[1]);  // 有 H1：GB 中文名称优先，其次 H1（空 H1 保持空 = 隐藏）
  } else {
    title = fmStr(fm['中文名称']) || (context.webSafe ? '设置一级标题为文档标题' : path.basename(mdPath, path.extname(mdPath)));
  }
  if (h1) html = html.replace(h1[0], '');

  // 导语：正文里第一个顶层普通段落（可位于章节下），跳过标题/代码/列表/引用/表格/块公式/仅图片段/参考文献定义。
  let lead = '';
  if (effLead) {
    const r = extractLead(html);
    if (r) { lead = r.lead; html = r.html; }
  }

  // 链接 / 图片
  html = html.replace(/<a\s+href="([^"]*)"([^>]*)>/g, (m, href, rest) => {
    const cls = /\sclass=/.test(rest) ? '' : ' class="ref"';
    return `<a href="${href}"${cls}${rest}>`;
  });
  if (eff.linkUrls) {
    html = html.replace(/<a\s+href="(https?:\/\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/g,
      (m, href, text) => `${m} <span class="link-url">(${esc(href)})</span>`);
  }
  const dir = context.resourceBase || path.dirname(path.resolve(mdPath));
  const localImageFailures = [];
  html = html.replace(/(<img\b[^>]*?) data-external-image-failed="([^"]+)" data-external-image-href="([^"]*)"( data-local-image-failed="true")?([^>]*>)/g,
    (_, image, reason, href, local, suffix) => {
      if (local) {
        localImageFailures.push(href);
        if (!context.formatProvenance) return image + suffix;
      }
      return '<span class="md-external-image-failed' + (local ? ' md-local-image-failed' : '') + '">' + reason +
        (href ? '<small class="md-external-image-source" dir="ltr">' + href + '</small>' : '') + '</span>';
    });
  html = html.replace(/<img\s+([^>]*?)src="([^"]+)"([^>]*)>/g, (m, pre, src, post) => {
    if (/^(https?:|data:|file:)/.test(src)) return m;
    const abs = path.resolve(dir, src);
    return `<img ${pre}src="${pathToFileURL(abs).href}"${post}>`;
  });

  // 目录从 H2–H6 中实际存在的最高层级开始，H1 不进入目录。
  const secIds = [];
  html = html.replace(/<h([2-6])(\s[^>]*)?>([\s\S]*?)<\/h\1>/g, (m, level, attrs = '', inner = '') => {
    const front = /\bclass="[^"]*\bfront\b/.test(attrs);
    const existing = /\sid="([^"]+)"/.exec(attrs);
    const id = existing ? existing[1] : `sec-${secIds.length + 1}`;
    secIds.push({ id, text: stripTags(inner), front, level: +level, appendix:/data-gb-appendix="([A-Z])"/.exec(attrs)?.[1], role:/data-gb-role="([^"]+)"/.exec(attrs)?.[1],
      number: profile.jjfDoc ? /data-gb-number="([^"]+)"/.exec(attrs)?.[1] : undefined });
    return existing ? m : `<h${level}${attrs} id="${id}">${inner}</h${level}>`;
  });
  let toc = '';
  const tocHeading = profile.gbDoc ? secIds.find(s=>s.role==='toc') : null;
  if (useToc && secIds.length && (!profile.gbDoc || tocHeading)) {
    const levels = [...new Set(secIds.map(s => s.level))].sort((a, b) => a - b);
    const included = levels.slice(0, eff.tocDepth || 1);
    const items = secIds.filter(s => included.includes(s.level) && s.role!=='toc' && (!profile.jjfDoc || s.role !== 'additional') && (!profile.jjfDoc || !s.appendix || s.role === 'appendix'));
    const tocItem = s => {
      const level = included.indexOf(s.level);
      const front = profile.gbDoc && s.front ? ' class="toc-front"' : '';
      let text = esc(s.text);
      if (profile.jjfDoc) {
        const appendixPrefix = s.role === 'appendix' && s.appendix ? '附录 ' + s.appendix : '';
        const numberPrefix = s.number ? s.number + '　' : '';
        if (appendixPrefix && s.text.startsWith(appendixPrefix)) {
          text = `<span class="jjf-toc-appendix">${appendixPrefix}</span>${esc(s.text.slice(appendixPrefix.length).trimStart())}`;
        } else if (numberPrefix && s.text.startsWith(numberPrefix)) {
          text = `<span class="jjf-toc-number">${s.number}</span>${esc(s.text.slice(numberPrefix.length))}`;
        }
      }
      return `<li class="toc-level-${level}${s.float ? ' toc-float' : ''}"><a href="#${s.id}"${front}><span class="toc-text">${text}</span><span class="toc-dots"></span></a></li>`;
    };
    const floatLists = profile.gbDoc && !profile.jjfDoc ? ['fig', 'tab'].map(kind => {
      const entries = [...html.matchAll(kind === 'fig' ? /<figure class="fig" id="([^"]+)"[^>]*>[\s\S]*?<figcaption>([\s\S]*?)<\/figcaption>/g : /<table class="tbl" id="([^"]+)"[^>]*>\s*<caption>([\s\S]*?)<\/caption>/g)];
      return entries.length ? '<ol class="gb-float-toc">' + entries.map(m => tocItem({id:m[1],text:decodeHeadingText(stripTags(m[2])),level:2,float:true})).join('') + '</ol>' : '';
    }).join('') : '';
    const jjfTocLine = profile.jjfDoc ? fm['目录行距'] : undefined;
    let tocStyle = '';
    if (jjfTocLine != null && jjfTocLine !== '') {
      const line = typeof jjfTocLine === 'string' && jjfTocLine.trim() ? Number(jjfTocLine) : jjfTocLine;
      if (typeof line !== 'number' || !Number.isFinite(line) || line < 12) {
        throw Object.assign(new Error('JJF 目录行距须为不小于 12 的磅数。'), { status: 400 });
      }
      tocStyle = ` style="--jjf-toc-line: ${line}pt"`;
    }
    toc = `<div class="toc"${tocStyle}>${profile.gbDoc ? '<h2 class="toc-title" data-gb-role="toc" id="'+tocHeading.id+'">'+esc(tocHeading.text)+'</h2>' : '<div class="toc-title">'+(profile.tocTitle || '目  录')+'</div>'}<ol>` + items.map(tocItem).join('') + '</ol>' + floatLists + '</div>';
  }

  if (profile.gbDoc) {
    const variant = { jjf: profile.jjfDoc };
    html = applyGbEquations(transformGbContent(html, title, variant), variant);
  }
  if (gbNotes) html = gbNotes.finalize(html);
  html = finalizeHeadingSubtitles(finalizeContentNavigation(sectionize(html)));
  if (profile.gbDoc) {
    html = separateGbBodyHeading(html);
    if (profile.jjfDoc) html = formatJjfReferences(html);
    html = calibrateGbProse(html);
  }
  if (profile.gbDoc && /data-gb-role="toc"/.test(html)) {
    const contentsSection = /<section>\s*<h2[^>]*data-gb-role="toc"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)<\/section>/;
    const contents = contentsSection.exec(html);
    // Keep the usual first contents outside main: nested named pages create an empty front sheet.
    if (contents && !html.slice(0,contents.index).trim()) html = html.replace(contentsSection, (_,rest)=>rest);
    else {
      html = html.replace(contentsSection, (_,rest)=>toc ? '<section class="gb-toc-section">'+toc+rest+'</section>' : rest);
      toc = '';
    }
  }
  if (profile.gbDoc && !(fm.gb_source_cover === true || fm.gb_source_cover === 'true') && /class="[^"]*body-start/.test(html)) {
    const line = '<div class="gb-end-line" aria-label="文件终结线"></div>';
    if (profile.jjfDoc && /<section>\s*<h2[^>]*data-gb-role="additional"/.test(html)) html = html.replace(/(<section>\s*)(<h2[^>]*data-gb-role="additional")/, '$1' + line + '$2');
    else html = html.replace(/<\/section>\s*$/, line + '</section>');
  }

  // CSS
  const themeFile = path.join(THEMES, `${effTheme}.css`);
  if (!existsSync(themeFile)) throw new Error(`未知主题：${effTheme}（可用：${listThemes().join(', ')}）`);
  const base = await readFile(path.join(ASSETS, 'base.css'), 'utf8');
  throwIfAborted();
  const theme = (profile.jjfDoc ? await readFile(path.join(THEMES, 'gb.css'), 'utf8') + '\n' : '') + await readFile(themeFile, 'utf8');
  const equationGlyphs = profile.gbDoc && hasMath ? JSON.parse(await readFile(path.join(ASSETS, 'gb-equation-glyphs.json'), 'utf8')).glyphs : null;
  throwIfAborted();
  // 正文行距：webapp 选项 opts.lineHeight（有限数字 1.0–2.5，server 已校验范围）。
  // 省略 / 非有限数字回落到 1.9 —— 与旧硬编码一致。GB 固定值由 themes/gb.css 的
  // body{line-height:1.62} 直接覆盖，且 server 拒绝为 gb 传入 lineHeight。
  const effLineHeight = Number.isFinite(eff.lineHeight) ? eff.lineHeight : 1.9;
  const fontPlan = documentFonts(eff.fonts, profile.gbDoc && !profile.jjfDoc, profile.jjfDoc);
  const fontChecks = [...(profile.jjfDoc ? JJF_FONT_CHECKS : profile.gbDoc ? GB_FONT_CHECKS : []), ...fontPlan.checks];
  const fontScript = fontChecks.length ? '<script>\nwindow.__md2pdfFontsReady=false;\n' + requireGbFonts.toString() + '\nwindow.__md2pdfFontCheck=requireGbFonts(' + JSON.stringify(fontChecks) + ');\nwindow.__md2pdfFontCheck.then(function(){window.__md2pdfFontsReady=true;},function(){window.__md2pdfFontsReady=true;});\n</script>\n' : '';
  const css = (base + '\n' + theme + (profile.gbDoc ? '\n' + GB_EQUATION_CSS : ''))
    .replace(/\{\{PAGE_SIZE\}\}/g, eff.landscape ? 'A4 landscape' : 'A4')
    .replace(/\{\{MARGIN_TOP\}\}/g, `${effMarginTop}mm`)
    .replace(/\{\{MARGIN_BOTTOM\}\}/g, `${effMarginBottom}mm`)
    .replace(/\{\{MARGIN_LEFT\}\}/g, `${effMarginLeft}mm`)
    .replace(/\{\{MARGIN_RIGHT\}\}/g, `${effMarginRight}mm`)
    .replace(/\{\{FONT_SIZE\}\}/g, `${eff.fontSize ?? 10.5}pt`)
    .replace(/\{\{LINE_HEIGHT\}\}/g, `${effLineHeight}`);

  // GB 页眉标准号：奇数页靠右、偶数页靠左。Chrome 原生 headerTemplate 只有单一模板，
  // 做不到奇偶差异，改由 Paged.js 的命名页 margin box 绘制（故标准号在这里动态成 CSS）。
  const stdno = fm['标准号'] || fm.standard || '';
  const pageCss = profile.gbDoc && !profile.jjfDoc ? gbHeaderCss(stdno) : '';
  let finalCss = (pageCss ? css + '\n' + pageCss : css) + (gbNotes ? '\n' + gbNotes.css : '') + (fontPlan.css ? '\n' + fontPlan.css : '');

  const chapterStart = eff.chapterStart;
  if (chapterStart !== 'continuous') {
    finalCss += '\nmain > section:not([data-first-chapter]):has(> h2[data-chapter]) { break-before: ' + (chapterStart === 'odd-page' ? 'right' : 'page') + '; }';
  }
  // Intentional parity pages stay entirely blank, including custom margin boxes.
  if (chapterStart === 'odd-page') finalCss += '\n@page :blank { @top-left { content: none; } @top-center { content: none; } @top-right { content: none; } @bottom-left { content: none; } @bottom-center { content: none; } @bottom-right { content: none; } }\n.pagedjs_blank_page .pagedjs_margin-content { visibility: hidden !important; }';

  const kicker = content.kicker ?? (fmStr(fm.category) || (profile.kicker ?? ''));

  // Author affiliations remain structured metadata; summaries live in Markdown.
  const authorsHtml = profile.paperHeader ? paperAuthorsHtml(fm, esc) : '';
  const sourceCover = fm.gb_source_cover === true || fm.gb_source_cover === 'true';
  const coverHtml = profile.jjfDoc && eff.gbCover !== false ? buildJjfCover(fm, title, JSON.parse(await readFile(path.join(ASSETS, 'jjf-cover-outlines.json'), 'utf8'))) : profile.gbDoc && eff.gbCover !== false && !sourceCover ? buildCover(fm, title, eff.gbDefaults !== false, await readFile(path.join(ASSETS, 'gb-cover-banner.svg'), 'utf8'), JSON.parse(await readFile(path.join(ASSETS, 'gb-issuer-outlines.json'), 'utf8'))) : '';
  if (profile.gbDoc && sourceCover) {
    // Unsectioned source evidence uses the body page without a generated cover.
    const header = stdno ? '@top-right { content: ' + cssString(stdno) + '; font: 10.5pt/1 var(--font-head); }' : '';
    finalCss += '\nbody, main { page: gb-body; }\nmain > section:first-child { break-before: auto; }\nmain img { max-height: 230mm; object-fit: contain; }\n@page { ' + header + ' @bottom-right { content: counter(page); } }';
  }

  // 文末落款：CLI 与 Web 默认一致 —— 左侧官方仓库口号，右侧本次渲染生成时间（本机时区，带偏移）。
  // 文字与整栏开关分别解析；关闭整栏不影响保存的文字。
  const stamp = formatStamp(context.generatedAt instanceof Date ? context.generatedAt : new Date());
  const colophonLeftDefault = `make <a href="${REPO_URL}" data-md2pdf-open-repo="1">md2pdf</a> great`;
  const version = typeof fm.version==='string'||(typeof fm.version==='number'&&Number.isFinite(fm.version)) ? String(fm.version) : '';
  const cellHtml=value=>{
    const result=marked.parseInline(esc(value));
    if(/<img\b|class="md-external-image-failed\b/.test(result))throw Object.assign(new Error('colophon 仅支持行内文字，不支持图片'),{status:400});
    return result.replace(/href="([^"]*)"/g,(attribute,url)=>{
      if(!/^(?:https?:|mailto:|#)/i.test(decodeHeadingText(url).replace(/[\u0000-\u0020]/g,'')))throw Object.assign(new Error('colophon 链接仅支持 HTTP、HTTPS、邮件或文内锚点'),{status:400});
      return attribute;
    });
  };
  const colophonParts = [content.colophon?.left === undefined ? colophonLeftDefault : cellHtml(content.colophon.left),
    content.colophon?.center === undefined ? esc(version) : cellHtml(content.colophon.center), content.colophon?.right === undefined ? esc(stamp) : cellHtml(content.colophon.right)];
  const colophonHtml = profile.gbDoc || eff.colophonEnabled === false || !colophonParts.some(Boolean) ? '' :
    `<div class="colophon">${colophonParts.map(part => `<span>${part}</span>`).join('')}</div>`;

  // 用函数形式替换：既支持多处占位符，也避免用户文本里的 $& 被当作替换模式
  const fill = (tpl, map) => Object.entries(map).reduce(
    (s, [k, v]) => s.split(k).join(v), tpl);

  const printableWidth = ((eff.landscape ? 297 : 210) - effMarginLeft - effMarginRight) * 96/25.4;
  const printableHeight = ((eff.landscape ? 210 : 297) - effMarginTop - effMarginBottom) * 96/25.4;
  const mermaidBlocks = [...html.matchAll(/<pre class="mermaid">([\s\S]*?)<\/pre>/g)];
  const hasMermaid = mermaidBlocks.length > 0;
  // Only blocks with a configuration header or directive could request ELK.
  // This is an asset-discovery hint; the browser's Mermaid parser decides the engine.
  const mayUseElk = mermaidBlocks.some(([, source]) => mermaidMayRequestElk(decodeHeadingText(source)));
  const mermaidUrl = pathToFileURL(path.join(ROOT, 'vendor', 'mermaid', 'mermaid.min.js')).href;
  const elkUrl = pathToFileURL(path.join(ROOT, 'vendor', 'mermaid-elk', 'mermaid-elk.min.js')).href;
  const mermaidScript = hasMermaid ? [
    '<script src="' + mermaidUrl + '"></script>',
    ...(mayUseElk ? ['<script src="' + elkUrl + '"></script>'] : []),
    '<script>',
    // Use the document theme as the site config. Per-diagram settings remain local.
    fontPlan.checks.length
      ? 'var cs = getComputedStyle(document.querySelector("main") || document.body);'
      : 'var cs = getComputedStyle(document.documentElement);',
    'var v = function (n) { return (cs.getPropertyValue(n) || "").trim(); };',
    '(' + renderMermaidDiagrams.toString() + ')({',
    '  startOnLoad: false,',
    '  theme: "base",',
    '  deterministicIds: true,',
    '  deterministicIDSeed: "md2pdf",',
    '  themeVariables: {',
    '    fontFamily: v("--font-body") || "sans-serif",',
    '    fontSize: "' + (profile.jjfDoc ? 12 : 15) + 'px",',
    '    primaryColor: v("--tint"),',
    '    primaryBorderColor: v("--accent"),',
    '    primaryTextColor: v("--ink"),',
    '    lineColor: v("--accent"),',
    '    textColor: v("--ink"),',
    '    clusterBkg: v("--tint"),',
    '    clusterBorder: v("--rule"),',
    '    edgeLabelBackground: v("--paper")',
    '  }',
    '}, ' + printableWidth + ', ' + printableHeight + ', ' + !profile.gbDoc + ', ' + normalizeMermaidSource.toString() + ');',
    '</script>',
  ].join('\n') : '';

  const hasDot = html.includes('<pre class="dot">');
  const dotUrl = pathToFileURL(path.join(ROOT, 'vendor', 'graphviz', 'graphviz-worker.min.js')).href;
  let dotScript = '';
  if (hasDot) {
    const { renderDotDiagrams, sanitizeDotSvg, validateDotSource } = await import('./dot-diagrams.mjs');
    throwIfAborted();
    dotScript = [
      '<script src="' + dotUrl + '"></script>',
      '<script>',
      '(' + renderDotDiagrams.toString() + ')(' + printableWidth + ', ' + printableHeight + ', ' + !profile.gbDoc + ',',
      validateDotSource.toString() + ',',
      sanitizeDotSvg.toString() + ');',
      '</script>',
    ].join('\n');
  }
  const diagramScript = hasMermaid || hasDot ? [
    '<script>window.__md2pdfFitMermaid = ' + fitMermaidDiagrams.toString() + ';</script>',
    mermaidScript, dotScript,
  ].join('\n') : '';

  const mathUrl = pathToFileURL(path.join(ROOT, 'vendor', 'mathjax', 'tex-svg.js')).href;
  const mathScript = hasMath ? [
    '<script>',
    'window.__md2pdfMathReady = false;',
    'window.MathJax = {',
    '  tex: { inlineMath: [["$", "$"]], tags: "all" },',
    '  svg: { fontCache: "none" },',
    '  startup: {',
    '    ready: function () {',
    '      MathJax.startup.defaultReady();',
    ...(profile.gbDoc ? [`      MathJax.startup.input[0].parseOptions.tags.formatTag = function (n) { return ${profile.jjfDoc ? '"(" + n + ")"' : '"（" + n + "）"'}; };`] : []),
    '      MathJax.startup.promise.then(function () { window.__md2pdfMathReady = true; });',
    '    }',
    '  }',
    '};',
    '</script>',
    '<script src="' + mathUrl + '" id="MathJax-script"></script>',
  ].join('\n') : '';

  // Paged.js：GB、目录、章分页及表格 PDF 共用分页引擎（@page / target-counter，
  // 见 docs/gb-template.md）。--paged-html 时脚本改注入 paged-html 产物（见下方 pagedOut），
  // 两份 HTML 必须分离 —— 否则非 gb 的 PDF 会被 Paged.js 二次分页。
  // 时序：必须等 MathJax / Mermaid 渲染完成再分页，否则按错误尺寸切页。
  const pagedUrl = pathToFileURL(path.join(ROOT, 'vendor', 'pagedjs', 'paged.polyfill.min.js')).href;
  const pagedScriptsBlock = () => [
    '<script>window.PagedConfig = { auto: false };</script>',
    '<script src="' + pagedUrl + '"></script>',
    '<script>',
    'window.__md2pdfPagedReady = false;',
    installPagedLayout.toString(),
    profile.gbDoc ? '' : stampPagedLists.toString(),
    profile.gbDoc ? [prepareGbLayout, finalizeGbLayout, ...(profile.jjfDoc ? [prepareJjfLayout, finalizeJjfLayout] : []), prepareGbBodyLayout, finalizeGbBodyLayout, finalizeGbTableRules, finalizeGbIndexLayout, finalizeGbEquations, prepareGbBodyAudit, finalizeGbBodyAudit].map(fn=>profile.jjfDoc ? fn.toString().replaceAll('国家标准', '国家计量校准规范') : fn.toString()).join('\n') : finalizePagedCounters.toString(),
    '(function () {',
    '  function finishPaged() { window.__md2pdfPagedReady = true; window.dispatchEvent(new Event("md2pdf-pagination-settled")); }',
    '  function depsReady() {',
    '    return window.__md2pdfMathReady !== false && window.__md2pdfMermaidReady !== false && window.__md2pdfDotReady !== false' + (profile.jjfDoc ? ' && window.__md2pdfFontsReady !== false' : '') + ';',
    '  }',
    '  function run() {',
    '    if (!depsReady()) { setTimeout(run, 50); return; }',
    '    try {',
    (profile.gbDoc ? (profile.jjfDoc ? '      prepareJjfLayout(); prepareGbBodyLayout(' : '      prepareGbLayout(); prepareGbBodyLayout(') + JSON.stringify(stdno).replace(/</g, '\\u003c') + (profile.jjfDoc ? ', true' : '') + '); prepareGbBodyAudit(' + effMarginBottom + (profile.jjfDoc ? ', 1' : '') + ');\n' : '') + '      installPagedLayout(' + (profile.gbDoc ? '(' + (297-effMarginBottom)*96/25.4 + ' - window.__gbContentTop)' : printableHeight) + ', ' + JSON.stringify(chapterStart) + ', ' + (!profile.gbDoc && !useToc) + ', ' + printableWidth + ', ' + profile.gbDoc + ');',
    profile.gbDoc ? '' : '      stampPagedLists();',
    '      window.PagedPolyfill.preview()',
    '        .then(function () { ' + (profile.gbDoc ? (profile.jjfDoc ? 'finalizeGbBodyAudit(); finalizeJjfLayout(' : 'finalizeGbLayout(') + JSON.stringify(stdno).replace(/</g, '\\u003c') + '); ' + (profile.jjfDoc ? '' : 'finalizeGbBodyLayout(); ') + (profile.jjfDoc ? 'finalizeGbTableRules(true); ' : 'finalizeGbTableRules(); ') + 'finalizeGbIndexLayout(); ' + (profile.jjfDoc ? '' : 'finalizeGbEquations(' + JSON.stringify(equationGlyphs) + '); ') + (profile.jjfDoc ? '' : 'finalizeGbBodyAudit(); ') : 'finalizePagedCounters(' + (eff.footer !== false && eff.footerCenter === undefined) + '); ') + 'finishPaged(); })',
    '        .catch(function (error) { window.__md2pdfPagedError = String(error.stack || error); finishPaged(); });',
    '    } catch (e) { window.__md2pdfPagedError = String(e.stack || e); finishPaged(); }',
    '  }',
    fontChecks.length ? '  function start() { window.__md2pdfFontCheck.then(run).catch(function (error) { if (window.__md2pdfAllowFontFallback && window.__md2pdfFontError) { document.fonts.ready.then(run); return; } window.__md2pdfPagedError = String(error); finishPaged(); }); }' : '  function start() { document.fonts.ready.then(run); }',
    '  if (document.readyState === "complete") start(); else window.addEventListener("load", start);',
    '})();',
    '</script>',
  ].join('\n');
  const pagedScript = profile.gbDoc ? pagedScriptsBlock() : '';

  // GB 结构化元数据透传：封面渲染键以外的 frontmatter 以 <meta name="gb:键"> 进 <head>，
  // 使 gb 文档的结构化信息可被其他项目直接消费（--html-only / keep-html 同样包含）。
  const GB_COVER_KEYS = new Set(['标准号', 'standard', 'title', '中文名称', '标准名称', '英文名称', 'title_en',
    '国际标准分类号', 'ICS', 'ics', '中国标准分类号', 'CCS', 'ccs',
    '发布日期', 'date', '实施日期', '全部代替标准', '代替标准',
    '采标国际标准', '采标英文名称', '采标中文名称', '采标程度',
    '发布单位', '发布机构', '发布机构2', '文件类别', 'category', 'author']);
  const gbMeta = profile.gbDoc
    ? Object.entries(fm)
        .filter(([k, v]) => fmStr(v).trim() && !GB_COVER_KEYS.has(k))
        .map(([k, v]) => '<meta name="gb:' + esc(k) + '" content="' + esc(fmStr(v)) + '">')
        .join('\n')
    : '';
  // 预览的页码修正也必须尊重自定义/隐藏的中间页脚。
  const headMeta = gbMeta + (profile.gbDoc && !profile.jjfDoc ? '\n<meta name="md2pdf-gb-cover-glyphs" content="local-test-candidate-unverified">\n<meta name="md2pdf-gb-cover-latin" content="FZXBSK-GBK-outline-compared-approximation">' : '') + '\n<meta name="md2pdf-page-count" content="' +
    (!profile.gbDoc && eff.footer !== false && eff.footerCenter === undefined ? 'auto' : 'off') + '">';

  let shell = await readFile(path.join(ASSETS, 'shell.html'), 'utf8');
  throwIfAborted();
  if (profile.gbDoc && (!coverHtml || profile.jjfDoc)) {
    // Paged.js still assigns a page to the hidden masthead before named main.
    shell = shell.replace(/<header class="masthead[^"]*">[\s\S]*?<\/header>/, '');
  }
  if ((chapterStart !== 'continuous' || html.includes('class="md2pdf-pagebreak"')) && !title && !kicker && !lead && !authorsHtml) {
    shell = shell.replace(/<header class="masthead[^"]*">[\s\S]*?<\/header>/, '');
  }
  if (profile.gbDoc && !profile.jjfDoc && coverHtml && stdno) shell = shell.replace('</main>', '</main><section class="gb-back-cover"><div class="gb-back-standard">' + esc(stdno) + '</div></section>');
  const out = fill(shell, {
    '{{TITLE}}': esc(title),
    '{{MASTHEAD_CLASS}}': h1 && !title ? ' title-omitted' : '',
    '{{CSS}}': finalCss,
    '{{KICKER}}': esc(kicker),
    '{{LEAD}}': lead,
    '{{META}}': eff.meta !== false ? buildMeta(fm, profile.skillMeta) : '',
    '{{TOC}}': toc,
    '{{BODY}}': html,
    '{{COLOPHON}}': colophonHtml,
    '{{COVER}}': coverHtml,
    '{{AUTHORS}}': authorsHtml,
    '{{MATHJAX}}': fontScript + mathScript,
    '{{MERMAID}}': diagramScript,
    '{{PAGEDJS}}': pagedScript,
    '{{HEAD_META}}': headMeta,
  });

  // 分页 HTML（--paged-html）：浏览器打开与 PDF 同款分页/页码。
  // gb 的 out 已含 Paged.js 与分侧页码规则；其他类型在此注入页码/页脚 margin box 与观感样式。
  // 目录、章分页和表格 PDF 同样使用分页产物，确保页码与表头和预览一致。
  const usePaged = !!profile.gbDoc || !!toc || chapterStart !== 'continuous' || html.includes('class="md2pdf-pagebreak"') || /<table[\s>]/.test(html);
  let pagedOut = null;
  if (options.pagedHtml || usePaged) {
    const footFont = 'font: 8pt/1 -apple-system, "PingFang SC", sans-serif; color: #8a8578; letter-spacing: .5px;';
    // 页脚三栏：footer=false 关整栏；center 未指定=当前页/总页数，显式字符串替换，空串清空；左右独立。
    const showFooter = eff.footer !== false;
    const centerCustom = eff.footerCenter !== undefined;
    const centerCss = !showFooter ? ''
      : centerCustom
        ? (eff.footerCenter === '' ? '' : '  @bottom-center { content: ' + JSON.stringify(eff.footerCenter) + '; ' + footFont + ' }')
        : '  @bottom-center { content: counter(page) " / " counter(pages); ' + footFont + ' }';
    const pageBoxes = profile.gbDoc ? '' : [
      '@page {',
      ...['Left', 'Center', 'Right'].map(side => eff.header !== false && eff['header' + side] ? '  @top-' + side.toLowerCase() + ' { content: ' + cssString(eff['header' + side]) + '; ' + footFont + ' }' : ''),
      centerCss,
      showFooter && eff.footerLeft ? '  @bottom-left { content: ' + JSON.stringify(eff.footerLeft) + '; ' + footFont + ' }' : '',
      showFooter && eff.footerRight ? '  @bottom-right { content: ' + JSON.stringify(eff.footerRight) + '; ' + footFont + ' }' : '',
      '}',
    ].filter(Boolean).join('\n');
    const screenCss = [
      '@media screen {',
      '  body { background: #f0f0f0; padding: 8mm 0; }',
      '  .pagedjs_pages { display: flex; flex-direction: column; align-items: center; gap: 8mm; }',
      '  .pagedjs_page { background: var(--paper); box-shadow: 0 2px 8px rgba(0, 0, 0, .15); }',
      '}',
    ].join('\n');
    const inject = [pageBoxes, screenCss].filter(Boolean).join('\n');
    const scripts = profile.gbDoc ? '' : pagedScriptsBlock();
    pagedOut = out
      .replace('</style>', inject + '\n</style>')
      .replace('</body>', scripts + '\n</body>');
  }


  // Chrome 打印路径的页脚：与 Paged 路径保持同一套 center 语义。
  let footerCenterHtml;
  if (eff.footer === false) footerCenterHtml = '';
  else if (eff.footerCenter !== undefined) footerCenterHtml = esc(eff.footerCenter);
  else footerCenterHtml = '<span class="pageNumber"></span> / <span class="totalPages"></span>';
  const footerTemplate = `<div style="width:100%;font-size:8px;color:#8a8578;font-family:-apple-system,'PingFang SC',sans-serif;letter-spacing:.5px;display:flex;justify-content:space-between;padding:0 12mm;">
      <span style="flex:1;text-align:left;">${esc(eff.footerLeft || '')}</span>
      <span style="flex:1;text-align:center;">${footerCenterHtml}</span>
      <span style="flex:1;text-align:right;">${esc(eff.footerRight || '')}</span>
    </div>`;

  // Paged 路径使用 margin box，关闭 Chrome 原生页眉页脚以免出现两套页码。
  const showHeader = !profile.gbDoc && eff.header !== false && ['Left', 'Center', 'Right'].some(side => eff['header' + side]);
  const headerTemplate = showHeader ? `<div style="width:100%;font-size:8px;color:#8a8578;display:flex;padding:0 12mm;">${['Left', 'Center', 'Right'].map(side => `<span style="flex:1;min-width:0;overflow-wrap:anywhere;text-align:${side.toLowerCase()};">${esc(eff['header' + side] || '')}</span>`).join('')}</div>` : '<span></span>';

  const assetHtml = value => context.assetBase ? value.replaceAll(pathToFileURL(ROOT + path.sep).href, context.assetBase.replace(/\/$/, '') + '/') : value;
  for (const code of invalidEmbeddedSvg) warnings.push(imageFailureText(code));
  return { title, warnings, layoutDiagnostics, localImageFailures, html: assetHtml(usePaged && !profile.gbDoc ? pagedOut : out), pagedHtml: pagedOut && assetHtml(pagedOut), type: profile.name,
    formatSourceIds,
    referenceTargets: Object.fromEntries([...floats.refs].map(([key, value]) => [key, value.id])),
    referenceKeys: orderedFootnotes.map(footnote => footnote.id),
    printOptions: { ...(profile.gbDoc && !profile.jjfDoc ? {requireGbFonts:true} : {}), ...(fontChecks.length ? {requireFonts:true,waitFonts:true} : {}), footer: usePaged ? false : eff.footer !== false, footerTemplate, header: usePaged ? false : !!showHeader, headerTemplate,
      landscape: eff.landscape, outline: eff.outline !== false, waitMath: hasMath, waitMermaid: hasMermaid, waitDot:hasDot, waitPaged: usePaged,
      ...(profile.jjfDoc ? { verifyPaged: true } : {}) } };
}
