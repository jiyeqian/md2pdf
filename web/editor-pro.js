import { appFetch } from './runtime-request.mjs';
// md2pdf web editor — 专业助手（ES module）
//
// 归属：本模块只提供「专业写作辅助」：编辑面板右侧的停靠侧栏（大纲 / 引用与
// 章节检查 / 状态）以及 window.mdEditorTools.insert(name) 插入工具。
// 依赖：纯分析模块 editor-analysis.mjs、编辑器内核 window.mdEditor。不修改二者。
//
// 约定（内核 editor-core.js）：
//   window.mdEditor {getValue,setValue,focus,getSelection,replaceSelection,
//                    replaceRange,setSelection,goToLine,getCursorLine,runCommand,setCompletions}
//   document 事件 md-editor-ready、md-editor-change(detail.value)、md-document-type(detail.type)
//
// 重要：所有编辑动作只用可撤销的 replaceRange / replaceSelection，绝不调用 setValue
//       （setValue 会重建编辑器状态、清空撤销历史）。

import { installQuickActions, protectedRanges } from './editor-quick-actions.mjs';
import { Lexer } from '../vendor/marked.esm.js';
import { scanFootnotes } from './editor-doi-helpers.mjs';

import {
  analyzeMarkdown,
  renderSnippet,
  provideCompletions,
  numberedReferenceIds,
} from './editor-analysis.mjs';

const MAX_OUTLINE = 150;        // 大纲最多渲染条目
const MAX_DIAGNOSTICS = 50;     // 诊断最多渲染条目
const ANALYZE_DEBOUNCE = 200;   // 输入后分析节流（ms）


const TYPE_LABELS = {
  auto: '自动识别', general: '通用文档', skill: '技能文档',
  paper: '学术论文', gb: '国家标准', jjf: '国家计量校准规范', '': '自动识别',
};

// 片段：插入时的可选默认占位值与插入后要选中的占位正文。
const MERMAID_CAPTION = 'Mermaid 图表';
const BLOCK_VALUES = {
  table: { title: '表格标题' },
  figure: { title: MERMAID_CAPTION },
  'gb-scope': { subject: '本文件规定的对象' },
  'gb-terms': { title: '术语', definition: '术语定义' },
  'gb-appendix': { letter: 'A', title: '附录标题', content: '附录内容' },
  skill: { title: '命令名' },
};
const BLOCK_SELECT = {
  table: '表格标题', figure: MERMAID_CAPTION, 'gb-scope': '本文件规定的对象',
  'gb-terms': '术语', 'gb-appendix': '附录标题', skill: '命令名', formula: null,
};

const HEADING_MARK = /^(#{1,6})[ \t]+/;
// 标题层级（H1/H2/H3）与列表标记：由两级工具条的「基础格式」面板与快捷键使用。
const HEADING_PREFIX = { heading: '## ', h1: '# ', h2: '## ', h3: '### ' };
const LIST_MARK = { 'ul-star': '* ', 'ul-dash': '- ', 'ol': '1. ', 'task-list': '- [ ] ' };
const ANY_LIST_MARK = /^(?:[ \t]*(?:[*+-]|\d+[.)])[ \t]+)/;

let api = null;
let initialized = false;
let latestAnalysis = null;
let latestAnalysisSource = null;
let authorDiagnostics = [];
let authorDiagnosticSource = null;
function activeAuthorDiagnostics() {
  return authorDiagnosticSource === getApi()?.getValue() ? authorDiagnostics : [];
}
let currentType = '';
let renderTimer = null;
let panel = null;
let refs = null;

// ------------------------------------------------------------------ 基础工具

function getApi() {
  if (api && api.__mounted) return api;
  const candidate = typeof window !== 'undefined' ? window.mdEditor : null;
  if (candidate && candidate.__mounted) api = candidate;
  return api;
}

function analysisTemplate(value) { return formTypeValue() || window.mdEffectiveTemplateType || inferType(value, ''); }

function analyzeValue(value) {
  try {
    const text = value == null ? '' : String(value);
    return analyzeMarkdown(text, { templateType: analysisTemplate(text) });
  }
  catch (err) { return null; }
}

let latestAnalysisTemplate = '';
function analyzeAndCache(value) {
  const source = value == null ? '' : String(value);
  const template = analysisTemplate(source);
  if (source !== latestAnalysisSource || template !== latestAnalysisTemplate) {
    latestAnalysisTemplate = template;
    latestAnalysis = analyzeValue(source);
    latestAnalysisSource = source;
  }
  return latestAnalysis;
}

function coreHelpers() {
  return (typeof window !== 'undefined' && window.mdEditorCoreHelpers) || null;
}

function frontmatterOf(text) {
  const m = /^(?:---|\+\+\+)\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(text || '');
  return m ? m[1] : null;
}

// 显式表单值优先；缺失时退回到内容标记（仅作建议，不代表任何符合性结论）。
function inferType(value, explicit) {
  if (explicit) return explicit;
  const text = value || '';
  const fm = frontmatterOf(text);
  if (fm && /^\s*(?:标准号|standard)\s*:\s*['\"]?JJF\s*(?:\d+(?:\.\d+)?|×+)(?:\s*[—–-]\s*(?:\d{4}|×+))?['\"]?\s*$/im.test(fm)) return 'jjf';
  if (fm && /^\s*name\s*:/m.test(fm)) return 'skill';
  if (/GB\/T\s|标准号|^#\s*前言/m.test(text)) return 'gb';
  if (/(?:^|\n)#\s/m.test(text) && /摘要|关键词|Abstract|参考文献/.test(text)) return 'paper';
  return 'general';
}

function formTypeValue() {
  if (typeof document === 'undefined') return '';
  const field = document.querySelector('#options select[name="type"]');
  return field && typeof field.value === 'string' ? field.value : '';
}

// 当前文档中已占用的 ID（定义 + 脚注），供插入时去重。
function collectTaken() {
  const editor = getApi();
  if (!editor) return new Set();
  const analysis = analyzeAndCache(editor.getValue());
  const taken = new Set();
  if (analysis) {
    for (const target of analysis.targets) taken.add(target.id);
    for (const note of analysis.footnotes) taken.add(note.id);
  }
  return taken;
}

function selectRange(from, to) {
  const editor = getApi();
  if (!editor) return;
  editor.setSelection(from, to);
  editor.focus();
}

// ---------------------------------------------------------------- 编辑动作
// 全部走 replaceRange / replaceSelection，保证单步可撤销。

function wrapSelection(sel, open, close, placeholder) {
  const editor = getApi();
  if (sel.text) {
    editor.replaceRange(sel.from, sel.to, open + sel.text + close);
    selectRange(sel.from + open.length, sel.from + open.length + sel.text.length);
  } else {
    editor.replaceRange(sel.from, sel.from, open + placeholder + close);
    selectRange(sel.from + open.length, sel.from + open.length + placeholder.length);
  }
}

function insertLink(sel) {
  const editor = getApi();
  const url = 'https://';
  if (sel.text) {
    editor.replaceRange(sel.from, sel.to, '[' + sel.text + '](' + url + ')');
    const start = sel.from + 1 + sel.text.length + 2;
    selectRange(start, start + url.length);
  } else {
    const rendered = renderSnippet('link', { title: '链接文字' });
    editor.replaceRange(sel.from, sel.from, rendered.text);
    selectRange(sel.from + 1, sel.from + 1 + '链接文字'.length);
  }
}

// 标题 / 引用块：按行变换（不依赖 renderSnippet，避免把记号塞进段落中间）。
function transformLines(sel, kind) {
  const editor = getApi();
  const H = coreHelpers();
  if (!H) return;
  const value = editor.getValue();
  const startLine = H.offsetToLine(value, sel.from);
  let endLine = H.offsetToLine(value, sel.to);
  if (sel.to > sel.from && sel.to === H.lineToOffset(value, endLine)) endLine -= 1;
  if (endLine < startLine) endLine = startLine;

  const lines = value.split('\n');
  const block = lines.slice(startLine - 1, endLine);
  const headingPrefix = HEADING_PREFIX[kind] || null;
  const listMark = LIST_MARK[kind] || null;
  const quoting = kind === 'quote'
    && block.some(function (line) { return /^\s*>\s?/.test(line); });

  const transformed = block.map(function (line) {
    if (headingPrefix) {
      return HEADING_MARK.test(line)
        ? headingPrefix + line.replace(HEADING_MARK, '')
        : headingPrefix + line;
    }
    if (listMark) {
      if (!line.trim()) return block.length === 1 ? listMark : line;
      let content = line.replace(ANY_LIST_MARK, '');
      if (kind === 'task-list') content = content.replace(/^\[[ xX]\][ \t]+/, '');
      return listMark + content;
    }
    return quoting ? line.replace(/^\s*>\s?/, '') : '> ' + line;
  });

  const from = H.lineToOffset(value, startLine);
  const lastStart = H.lineToOffset(value, endLine);
  const to = lastStart + (lines[endLine - 1] == null ? 0 : lines[endLine - 1].length);

  editor.replaceRange(from, to, transformed.join('\n'));
  if (sel.to > sel.from) {
    selectRange(from, from + transformed.join('\n').length);
  } else {
    const marker = headingPrefix ? headingPrefix.length : listMark ? listMark.length : 2; // 标题 / 列表前缀 / '> '
    selectRange(from + marker, from + marker);
  }
}

// 引用入口只插入语法骨架；候选来自文档中已有目标。
function insertReference(mode) {
  const editor = getApi();
  const sel = editor.getSelection();
  const open = mode === 'noteref' ? '[^' : mode === 'eqref' ? '\\eqref{' : '\\ref{';
  const close = mode === 'noteref' ? ']' : '}';
  let candidates = false;
  try {
    const result = provideCompletions({ text: open, pos: open.length }, analyzeAndCache(editor.getValue()));
    candidates = !!(result && Array.isArray(result.options) && result.options.length);
  } catch (err) { /* 分析失败时仍保留可编辑的空引用。 */ }
  editor.replaceRange(sel.from, sel.to, open + close);
  const at = sel.from + open.length;
  selectRange(at, at);
  if (candidates) {
    window.mdStatus?.set('editor', 'reference', '');
    editor.startCompletion?.();
  }
  if (!candidates) {
    const text = mode === 'noteref'
      ? '请先插入参考文献，再选择文献引用。'
      : mode === 'eqref' ? '请先为公式添加标签，再选择公式引用。' : '请先为图表添加标签，再选择图表引用。';
    window.mdStatus?.set('editor', 'reference', text, {level:'warning'});
  }
}

function insertBlock(name, sel) {
  const editor = getApi();
  const options = { taken: collectTaken() };
  const numberedBlock = ['figure', 'formula', 'table'].includes(name);
  const displayBlock = numberedBlock ? window.mdEditorImageHelpers : null;
  const source = numberedBlock ? editor.getValue() : '';
  const reserved = numberedReferenceIds(source);
  for (const id of reserved) options.taken.add(id);
  if (displayBlock && name === 'figure') options.idBase = displayBlock.nextFigureId(source, reserved);
  const rendered = renderSnippet(name, BLOCK_VALUES[name] || {}, options);
  const leading = displayBlock ? displayBlock.gapBefore(source, sel.from) : '';
  const insertion = displayBlock
    ? leading + rendered.text.trimEnd() + displayBlock.gapAfter(source, sel.to)
    : rendered.text;
  editor.replaceRange(sel.from, sel.to, insertion);
  const body = BLOCK_SELECT[name];
  if (body) {
    const at = insertion.indexOf(body);
    if (at >= 0) selectRange(sel.from + at, sel.from + at + body.length);
    else selectRange(sel.from, sel.from);
  } else {
    const start = sel.from + leading.length;
    selectRange(start, start);
  }
}

function insertCodeBlock(sel) {
  const editor = getApi();
  const body = sel.text || '代码内容';
  const longest = (body.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length), 2);
  const fence = '`'.repeat(longest + 1);
  const before = editor.getValue().slice(0, sel.from);
  const prefix = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
  const opening = prefix + fence + 'text\n';
  editor.replaceRange(sel.from, sel.to, opening + body + '\n' + fence + '\n\n');
  selectRange(sel.from + opening.length, sel.from + opening.length + body.length);
}

// 脚注 / 参考文献：光标处插入引用，文末追加定义，不覆盖既有文本。
function insertDefinition(name, sel, bodyText) {
  const editor = getApi();
  const before = editor.getValue();
  const rendered = renderSnippet(name, name === 'footnote' ? { note: bodyText } : {}, { taken: scanFootnotes(before).taken });
  const parts = rendered.text.split('\n\n');
  const reference = parts[0].replace(/\s+$/, '') + ' ';
  const definition = parts.slice(1).join('\n\n').replace(/\n?$/, '\n');

  const atRef = sel.to;
  const after = before.slice(0, atRef) + reference + before.slice(atRef);
  const prefix = after.endsWith('\n\n') ? '' : after.endsWith('\n') ? '\n' : '\n\n';
  const at = after.length;
  // Both insertions share one transaction, including when the cursor is mid-document.
  if (atRef === before.length) editor.replaceRange(atRef, atRef, reference + prefix + definition);
  else editor.replaceRanges([
    { from: atRef, to: atRef, insert: reference },
    { from: before.length, to: before.length, insert: prefix + definition },
  ]);

  const defStart = at + prefix.length;
  const bodyAt = definition.indexOf(bodyText);
  if (bodyAt >= 0) selectRange(defStart + bodyAt, defStart + bodyAt + bodyText.length);
  else selectRange(atRef + reference.length, atRef + reference.length);
}

// 技能片段：只插入正文章节骨架，绝不把 frontmatter 塞进文档中间或重复插入。
function insertSkill(sel) {
  const editor = getApi();
  const value = editor.getValue();
  const rendered = renderSnippet('skill', BLOCK_VALUES.skill, {});
  let text = rendered.text;

  const hasFrontmatter = frontmatterOf(value) !== null;
  const atStart = sel.from === 0 && sel.to === 0;
  if (!hasFrontmatter && atStart) {
    text = '---\nname: 技能名称\ndescription: 一句话说明技能用途\n---\n\n' + text;
  } else if (!hasFrontmatter) {
    if (window.console && window.console.info) {
      window.console.info('[md2pdf] 技能片段未插入 frontmatter：YAML 头只能位于文件首行，当前光标不在文档开头。请在首行手动补上 --- name/description ---。');
    }
  }

  editor.replaceRange(sel.from, sel.to, text);
  const at = text.indexOf('命令名');
  if (at >= 0) selectRange(sel.from + at, sel.from + at + '命令名'.length);
  else selectRange(sel.from, sel.from);
}

function shiftHeadingLevels(sel, delta) {
  const editor = getApi();
  const H = coreHelpers();
  if (!H) return;
  const value = editor.getValue();
  const analysis = analyzeAndCache(value);
  if (!analysis) return;
  const startLine = sel.from === sel.to ? 1 : H.offsetToLine(value, sel.from);
  let endLine = sel.from === sel.to ? H.offsetToLine(value, value.length) : H.offsetToLine(value, sel.to);
  if (sel.to > sel.from && sel.to === H.lineToOffset(value, endLine)) endLine--;
  const changes = [];
  for (const heading of analysis.headings) {
    if (heading.line < startLine || heading.line > endLine) continue;
    const level = Math.max(1, Math.min(6, heading.level + delta));
    if (level === heading.level) continue;
    const indent = /^ {0,3}/.exec(value.slice(heading.offset))[0].length;
    const from = heading.offset + indent;
    changes.push({ from, to: from + heading.level, insert: '#'.repeat(level) });
  }
  // The outline analyzer tracks ATX headings. Marked identifies Setext headings
  // while masking metadata, fenced code and display math keeps their contents intact.
  const chars = value.split('');
  for (const [from, to] of protectedRanges(value)) {
    for (let i = from; i < to; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
  }
  let tokenOffset = 0;
  for (const token of Lexer.lex(chars.join(''), { gfm: true })) {
    const from = tokenOffset;
    tokenOffset += token.raw.length;
    if (token.type !== 'heading' || /^ {0,3}#/.test(token.raw)) continue;
    const headingStart = H.offsetToLine(value, from);
    const headingEnd = H.offsetToLine(value, from + token.raw.trimEnd().length);
    if (headingEnd < startLine || headingStart > endLine) continue;
    const level = Math.max(1, Math.min(6, token.depth + delta));
    if (level === token.depth) continue;
    const source = value.slice(from, tokenOffset);
    const match = /^([\s\S]*?)\r?\n {0,3}(?:=+|-+)[ \t]*(\r?\n)?$/.exec(source);
    if (!match) continue;
    const text = level <= 2
      ? match[1] + (source.includes('\r\n') ? '\r\n' : '\n') + (level === 1 ? '===' : '---')
      : '#'.repeat(level) + ' ' + match[1].replace(/\r?\n/g, ' ');
    changes.push({ from, to: tokenOffset, insert: text + (match[2] || '') });
  }
  changes.sort((a, b) => a.from - b.from);
  if (!changes.length) return;
  const mapPosition = position => {
    let offset = 0;
    for (const change of changes) {
      if (position <= change.from) break;
      if (position < change.to) return change.from + offset + Math.min(position - change.from, change.insert.length);
      offset += change.insert.length - (change.to - change.from);
    }
    return position + offset;
  };
  // One transaction preserves undo and adjusts only heading prefixes.
  editor.replaceRanges(changes);
  selectRange(mapPosition(sel.from), mapPosition(sel.to));
}

function insertLinebreak(sel) {
  const editor = getApi();
  const at = sel.to;
  const reuseNewline = editor.getValue()[at] === '\n';
  const insertion = reuseNewline ? '  ' : '  \n';
  editor.replaceRange(at, at, insertion);
  const cursor = at + insertion.length + Number(reuseNewline);
  selectRange(cursor, cursor);
}

function insertPagebreak(sel) {
  const editor = getApi();
  const text = editor.getValue();
  const at = sel.to;
  const prefix = at > 0 && text[at - 1] !== '\n' ? '\n' : '';
  const reuseNewline = text[at] === '\n';
  const insertion = prefix + '<!-- pagebreak -->' + (reuseNewline ? '' : '\n');
  // Insert after the selection, preserving its text, in one undo transaction.
  editor.replaceRange(at, at, insertion);
  const cursor = at + insertion.length + (reuseNewline ? 1 : 0);
  selectRange(cursor, cursor);
}

function insert(name, range) {
  const editor = getApi();
  if (!editor || typeof name !== 'string') return false;
  if (name === 'image') return window.mdEditorImages?.openPicker() ?? false;
  if (name === 'image-link') return window.mdEditorImages?.insertLink(range, numberedReferenceIds(editor.getValue())) ?? false;
  const sel = editor.getSelection();
  try {
    switch (name) {
      case 'bold': wrapSelection(sel, '**', '**', '加粗文字'); break;
      case 'italic': wrapSelection(sel, '*', '*', '斜体文字'); break;
      case 'strikethrough': wrapSelection(sel, '~~', '~~', '删除线文字'); break;
      case 'code': wrapSelection(sel, '\u0060', '\u0060', 'code'); break;
      case 'link': insertLink(sel); break;
      case 'inline-math': wrapSelection(sel, '$', '$', '公式'); break;
      case 'heading': transformLines(sel, 'heading'); break;
      case 'h1': transformLines(sel, 'h1'); break;
      case 'h2': transformLines(sel, 'h2'); break;
      case 'h3': transformLines(sel, 'h3'); break;
      case 'ul-star': transformLines(sel, 'ul-star'); break;
      case 'ul-dash': transformLines(sel, 'ul-dash'); break;
      case 'ol': transformLines(sel, 'ol'); break;
      case 'task-list': transformLines(sel, 'task-list'); break;
      case 'linebreak': insertLinebreak(sel); break;
      case 'pagebreak': insertPagebreak(sel); break;
      case 'heading-up': shiftHeadingLevels(sel, -1); break;
      case 'heading-down': shiftHeadingLevels(sel, 1); break;
      case 'ref': insertReference('ref'); break;
      case 'eqref': insertReference('eqref'); break;
      case 'noteref': insertReference('noteref'); break;
      case 'quote': transformLines(sel, 'quote'); break;
      case 'footnote': insertDefinition('footnote', sel, '注释内容'); break;
      case 'bibliography': insertDefinition('bibliography', sel, '文献标题'); break;
      case 'skill': insertSkill(sel); break;
      case 'codeblock': insertCodeBlock(sel); break;
      default: insertBlock(name, sel); break;
    }
  } catch (err) {
    if (window.console && window.console.warn) window.console.warn('[md2pdf] 插入失败：', name, err);
    window.mdStatus?.operation('toolbar-insert', {slot:'editor'});
    return false;
  }
  window.mdStatus?.set('editor', 'toolbar-insert', '');
  scheduleAnalysis();
  return true;
}

// ------------------------------------------------------------------- 面板 UI

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function buildPanel() {
  const editorPanel = document.querySelector('.editor-panel');
  if (!editorPanel) return false;

  const details = el('div', 'md-pro-panel');
  const body = el('div', 'md-pro-body');
  const meta = el('span', 'md-pro-summary-meta', '');
  const status = el('p', 'md-pro-status', '');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const typeLine = el('p', 'md-pro-type', '');

  const outlineSection = el('section', 'md-pro-section');
  outlineSection.setAttribute('aria-label', '文档大纲');
  const outlineList = el('div', 'md-pro-outline');
  outlineSection.append(outlineList);

  const diagSection = el('details', 'md-pro-section');
  const diagHead = el('summary', 'md-pro-section-head');
  diagHead.append(el('h3', null, '引用、章节与作者单位检查'), el('span', 'md-pro-count', ''));
  const diagList = el('div', 'md-pro-diags');
  diagSection.append(diagHead, diagList);

  const typeSection = el('details', 'md-pro-section');
  const typeHead = el('summary', 'md-pro-section-head');
  typeHead.append(el('h3', null, '文档类型'));
  typeSection.append(typeHead, typeLine, meta);
  diagSection.append(status);
  body.append(diagSection, typeSection);
  details.append(body);

  // 点击按钮时不让面板抢走编辑器选区。
  details.addEventListener('mousedown', function (event) {
    if (event.target && event.target.closest('button')) event.preventDefault();
  });

  const sidebar = window.mdPanelSidebars.create({panel: editorPanel, title: '编辑侧栏', id: 'editor-assistant', width: 280});
  sidebar.addView({key: 'outline', label: '文档大纲', icon: window.mdPanelSidebars.icons.outline, content: outlineSection});
  sidebar.addView({key: 'assistant', label: '专业助手', icon: window.mdPanelSidebars.icons.assistant, content: details});
  window.mdEditorSidebar = sidebar;
  document.dispatchEvent(new CustomEvent('md-editor-sidebar-ready'));

  panel = details;
  refs = {
    meta: meta,
    status: status,
    typeLine: typeLine,
    outlineList: outlineList,
    diagCount: diagHead.querySelector('.md-pro-count'),
    diagList: diagList,
  };
  return true;
}

function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

const collapsedEditorOutline = new Set();

function renderOutline(analysis) {
  const list = refs.outlineList;
  clear(list);
  const headings = analysis ? analysis.headings : [];
  const shown = headings.slice(0, MAX_OUTLINE);
  if (!shown.length) {
    list.append(el('p', 'md-pro-empty', '暂无标题。用“## 标题”或工具栏“标题”按钮添加章节。'));
  } else {
    const stack = [{ level: 0, container: list, key: '' }];
    const occurrences = new Map();
    for (const heading of shown) {
      const level = Math.min(Math.max(heading.level, 1), 6);
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      const parent = stack[stack.length - 1];
      const baseKey = JSON.stringify([parent.key, level, heading.text]);
      const occurrence = occurrences.get(baseKey) || 0; occurrences.set(baseKey, occurrence + 1);
      const key = JSON.stringify([baseKey, occurrence]);
      const row = el('div', 'md-pro-outline-row');
      const label = el('div', 'md-pro-outline-label');
      const disclosure = el('button', 'md-pro-outline-disclosure');
      disclosure.type = 'button'; disclosure.style.visibility = 'hidden';
      disclosure.setAttribute('aria-label', '折叠或展开：' + heading.text);
      const button = el('button', 'md-pro-outline-item');
      button.type = 'button';
      button.title = '跳到第 ' + heading.line + ' 行';
      button.textContent = 'H' + heading.level + '  ' + (heading.text || '(无标题)');
      button.addEventListener('click', function () {
        const editor = getApi();
        if (editor) document.dispatchEvent(new CustomEvent('md-editor-outline', { detail: { line: heading.line } }));
      });
      const children = el('div', 'md-pro-outline-children');
      function updateExpanded() {
        const expanded = !collapsedEditorOutline.has(key);
        children.hidden = !expanded; disclosure.setAttribute('aria-expanded', String(expanded));
        disclosure.textContent = expanded ? '⌄' : '›';
      }
      disclosure.addEventListener('click', () => {
        if (collapsedEditorOutline.has(key)) collapsedEditorOutline.delete(key); else collapsedEditorOutline.add(key);
        updateExpanded();
      });
      updateExpanded(); label.append(disclosure, button); row.append(label, children); parent.container.append(row);
      if (parent.disclosure) parent.disclosure.style.visibility = '';
      stack.push({ level, container: children, key, disclosure });
    }
  }

}

function renderDiagnostics(analysis) {
  const list = refs.diagList;
  clear(list);
  const diagnostics = (analysis ? analysis.diagnostics : []).concat(activeAuthorDiagnostics());
  const shown = diagnostics.slice(0, MAX_DIAGNOSTICS);
  if (!shown.length) {
    list.append(el('p', 'md-pro-empty', '未发现引用、章节号或作者单位问题。'));
  } else {
    for (const diag of shown) {
      const severity = diag.severity === 'warning' ? 'warning' : 'info';
      const row = el('div', 'md-pro-diag md-pro-diag-' + severity);
      const line = Number.isFinite(diag.line) && diag.line > 0 ? diag.line : null;
      if (line) {
        const button = el('button', 'md-pro-diag-link');
        button.type = 'button';
        button.title = '跳到第 ' + line + ' 行';
        button.textContent = diag.message;
        button.addEventListener('click', function () {
          const editor = getApi();
          if (editor) { editor.goToLine(line); editor.focus(); }
        });
        row.append(button);
        row.append(el('span', 'md-pro-diag-line', '第 ' + line + ' 行'));
      } else {
        row.append(el('span', 'md-pro-diag-text', diag.message));
      }
      list.append(row);
    }
  }
  refs.diagCount.textContent = diagnostics.length + ' 条'
    + (diagnostics.length > MAX_DIAGNOSTICS ? '（显示前 ' + MAX_DIAGNOSTICS + '）' : '');
}

function render() {
  if (!panel || !refs) return;
  const analysis = latestAnalysis;
  const counts = analysis ? analysis.counts : { headings: 0, targets: 0, occurrences: 0, diagnostics: 0, truncated: false };
  refs.typeLine.textContent = '文档类型：' + (TYPE_LABELS[currentType] || currentType || '自动识别');
  refs.status.textContent = '标题 ' + counts.headings + ' · 引用目标 ' + counts.targets
    + ' · 引用出现 ' + counts.occurrences + ' · 检查项 ' + (counts.diagnostics + activeAuthorDiagnostics().length)
    + (counts.truncated ? '（诊断已截断）' : '');
  refs.meta.textContent = (TYPE_LABELS[currentType] || currentType || '自动识别') + ' · ' + (counts.diagnostics + activeAuthorDiagnostics().length) + ' 项检查';
  renderOutline(analysis);
  renderDiagnostics(analysis);
}

function scheduleAnalysis() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(function () {
    const editor = getApi();
    if (!editor) return;
    const source = editor.getValue();
    analyzeAndCache(source);
    if (!currentType) currentType = inferType(editor.getValue(), formTypeValue());
    render();
  }, ANALYZE_DEBOUNCE);
}

// --------------------------------------------------------------------- 初始化

function init() {
  if (initialized) return;
  const editor = getApi();
  if (!editor) return;
  initialized = true;

  if (!buildPanel()) return;

  installQuickActions(editor);
  const value = editor.getValue();
  analyzeAndCache(value);
  currentType = inferType(value, formTypeValue());

  let frontmatterValues = {}, frontmatterCatalogFailed = false;
  appFetch('/api/frontmatter-values').then(response => {
    if (!response.ok) throw new Error('无法获取候选值');
    return response.json();
  }).then(values => { frontmatterValues = values; }).catch(() => { frontmatterCatalogFailed = true; });

  editor.setCompletionLimit?.(/^(?:gb|jjf)$/.test(formTypeValue() || window.mdEffectiveTemplateType || '') ? 10 : 5);

  // 补全使用「当前文本」实时分析，避免节流导致候选过期。
  if (typeof editor.setCompletions === 'function') {
    editor.setCompletions(function (context) {
      const analysis = analyzeAndCache(context.text);
      return provideCompletions(Object.assign({}, context, { frontmatterValues, frontmatterCatalogFailed, templateType: formTypeValue() || window.mdEffectiveTemplateType || '' }), analysis);
    });
  }

  document.addEventListener('md-editor-change', function (event) {
    const next = event && event.detail ? event.detail.value : null;
    authorDiagnostics = [];
    authorDiagnosticSource = null;
    scheduleAnalysis();
    if (typeof next === 'string') analyzeAndCache(next); // 立即分析供快捷操作复用
  });
  document.addEventListener('md-document-type', function (event) {
    const type = event && event.detail ? event.detail.type : '';
    if (typeof type === 'string') { currentType = type; editor.setCompletionLimit?.(/^(?:gb|jjf)$/.test(type) ? 10 : 5); render(); }
  });
  document.addEventListener('md-document-diagnostics', function (event) {
    if (event.detail?.source !== editor.getValue()) return;
    authorDiagnostics = event.detail.authorDiagnostics || [];
    authorDiagnosticSource = event.detail.source;
    render();
  });

  render();
  scheduleAnalysis();
}

if (typeof window !== 'undefined') {
  // 工具条接口：尽早暴露，实际动作在编辑器就绪后生效。
  window.mdEditorTools = window.mdEditorTools || {};
  window.mdEditorTools.insert = insert;
}

if (typeof document !== 'undefined') {
  document.addEventListener('md-editor-ready', init);
  // 内核可能已就绪（脚本加载顺序不同）：立即尝试。
  if (getApi()) init();
}
