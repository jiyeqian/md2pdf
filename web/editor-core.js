// md2pdf web editor — core (CodeMirror 6).
//
// Load order (all `defer`): editor-vendor.js -> editor-core.js -> editor-pro.js
// -> editor-workspace.js -> app.js.
//
// Contract:
// * The legacy textarea `#markdown` stays the canonical value holder. It is only
//   hidden after the enhanced editor initializes successfully; otherwise it is
//   left untouched as a plain fallback.
// * Programmatic writes to `textarea.value` are mirrored into CodeMirror through
//   an instance-level property override that calls the native descriptor, so no
//   recursion occurs.
// * Typed CodeMirror changes write back to the textarea via the native setter and
//   dispatch a bubbling `input` event, so app.js keeps working unchanged.
// * Document CustomEvents: `md-editor-ready` (once, no detail),
//   `md-editor-change` ({value}), `md-editor-cursor` ({line}),
//   `md-editor-reset` ({value}, fired when a programmatic load replaces the doc),
//   `md-editor-transaction` ({changes} ChangeSet of the last edit).
// * Public API: window.mdEditor (see API below). No eval, no unsafe HTML.
//
// The file is a classic script (no import/export) and a valid ES module so the
// pure helpers below can be unit-tested under Node via dynamic import.

(function (global) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Pure helpers (exposed for tests; no DOM access).
  // ---------------------------------------------------------------------------

  function clamp(value, min, max) {
    if (typeof value !== 'number' || Number.isNaN(value)) return min;
    return Math.min(Math.max(Math.trunc(value), min), max);
  }

  // Clamp an arbitrary (from, to) pair into [0, length] and order it.
  function normalizeRange(length, from, to) {
    const max = Math.max(0, Number(length) || 0);
    let a = clamp(Number(from), 0, max);
    let b = to === undefined || to === null ? a : clamp(Number(to), 0, max);
    if (a > b) { const t = a; a = b; b = t; }
    return { from: a, to: b };
  }

  // 1-based line number containing `offset`; counts \n. Offset clamped to text.
  function offsetToLine(text, offset) {
    const source = typeof text === 'string' ? text : '';
    const at = clamp(Number(offset), 0, source.length);
    let line = 1;
    for (let i = 0; i < at; i++) if (source.charCodeAt(i) === 10) line++;
    return line;
  }

  // Character offset of the start of 1-based `line` (clamped to line count).
  function lineToOffset(text, line) {
    const source = typeof text === 'string' ? text : '';
    const total = source.length ? source.split('\n').length : 1;
    const target = clamp(Number(line), 1, total);
    if (target <= 1) return 0;
    let seen = 1;
    for (let i = 0; i < source.length; i++) {
      if (source.charCodeAt(i) === 10) {
        seen++;
        if (seen === target) return i + 1;
      }
    }
    return source.length;
  }

  function lineCount(text) {
    const source = typeof text === 'string' ? text : '';
    if (!source.length) return 1;
    let count = 1;
    for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) count++;
    return count;
  }

  // Consume md2pdf math and footnotes before Markdown's shortcut-link parser.
  // Styling links differently cannot repair a syntax tree that spans prose.
  function academicMarkdownExtension() {
    return {
      defineNodes: ['MdMath', 'MdFootnote', 'MdFootnoteDefinition'],
      parseBlock: [{
        name: 'MdMathBlock', before: 'FencedCode',
        parse(cx, line) {
          if (line.indent - line.baseIndent >= 4 || !/^\$\$\s*$/.test(line.text.slice(line.pos))) return false;
          const start = cx.lineStart + line.pos;
          cx.nextLine();
          while (true) {
            const closed = /^\s*\$\$\s*$/.test(line.text.slice(line.basePos));
            const more = cx.nextLine();
            if (closed || !more) break;
          }
          cx.addElement(cx.elt('MdMath', start, cx.prevLineEnd()));
          return true;
        }
      }, {
        name: 'MdFootnoteDefinition', before: 'LinkReference',
        parse(cx, line) {
          if (line.indent - line.baseIndent >= 4) return false;
          const text = line.text.slice(line.pos);
          const match = /^\[\^[^\]\s]+\]:[ \t]*/.exec(text);
          if (!match) return false;
          const start = cx.lineStart + line.pos;
          const end = cx.lineStart + line.text.length;
          const children = cx.parser.parseInline(text.slice(match[0].length), start + match[0].length);
          cx.addElement(cx.elt('MdFootnoteDefinition', start, end, children));
          cx.nextLine();
          return true;
        }
      }],
      parseInline: [{
        name: 'MdMathInline', before: 'Escape',
        parse(cx, next, pos) {
          if (next !== 36) return -1;
          const size = cx.char(pos + 1) === 36 ? 2 : 1;
          for (let end = pos + size; end < cx.end; end++) {
            if (cx.char(end) === 92) { end++; continue; }
            if (size === 1 && cx.char(end) === 10) return -1;
            if (cx.char(end) !== 36 || (size === 2 && cx.char(end + 1) !== 36)) continue;
            if (end === pos + size) return -1;
            return cx.addElement(cx.elt('MdMath', pos, end + size));
          }
          return -1;
        }
      }, {
        name: 'MdFootnote', before: 'Link',
        parse(cx, next, pos) {
          if (next !== 91 || cx.char(pos + 1) !== 94) return -1;
          const match = /^\[\^[^\]\s]+\]/.exec(cx.slice(pos, cx.end));
          return match ? cx.addElement(cx.elt('MdFootnote', pos, pos + match[0].length)) : -1;
        }
      }]
    };
  }

  function frontmatterRange(text) {
    const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
    if (!opening) return null;
    const closing = /^---[ \t]*\r?$/gm;
    closing.lastIndex = opening[0].length;
    const match = closing.exec(text);
    return match ? { from: 0, bodyFrom: opening[0].length, bodyTo: match.index,
      to: match.index + match[0].length } : null;
  }

  // Only a complete entry with indented continuation lines owns a footnote block.
  // Incomplete entries fall back to ordinary footnotes rather than swallowing prose.
  function bibtexFootnoteRange(text, start = 0) {
    const firstEnd = text.indexOf('\n', start);
    const headerEnd = firstEnd < 0 ? text.length : firstEnd;
    const header = /^\[\^[^\]\s]+\]:[ \t]*@[a-z]+\s*\{[^,\s{}]+\s*,/i.exec(text.slice(start, headerEnd));
    if (!header) return null;
    let depth = 1, quoted = false, escaped = false;
    for (let pos = start + header[0].length; pos < text.length; pos++) {
      const char = text[pos];
      if (char === '\n') {
        const nextEnd = text.indexOf('\n', pos + 1);
        const next = text.slice(pos + 1, nextEnd < 0 ? text.length : nextEnd);
        if (next.trim() && !/^[ \t]+\S|^\s*}\s*$/.test(next)) return null;
      }
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === '"' && depth === 1) { quoted = !quoted; continue; }
      if (quoted) continue;
      if (char === '{') depth++;
      if (char === '}' && --depth === 0) {
        const newline = text.indexOf('\n', pos);
        const end = newline < 0 ? text.length : newline;
        return /^\s*$/.test(text.slice(pos + 1, end)) ? { from: start, to: end } : null;
      }
    }
    return null;
  }

  function structuredMarkdownExtension(V) {
    const yamlParser = V.yamlLanguage.parser.configure({ props: [V.foldNodeProp.add({
      'BlockMapping BlockSequence BlockLiteral FlowMapping FlowSequence': () => null
    })] });
    return {
      defineNodes: ['MdFrontmatter', 'MdFrontmatterBody', 'MdBibtexFootnote', 'MdBibliographyGroup'],
      parseBlock: [{
        name: 'MdFrontmatter', before: 'HorizontalRule',
        parse(cx) {
          if (cx.lineStart !== 0 || cx.parentType().name !== 'Document') return false;
          const range = frontmatterRange(cx.input.read(0, cx.input.length));
          if (!range) return false;
          while (cx.lineStart <= range.to && cx.nextLine()) { /* consume closing delimiter */ }
          cx.addElement(cx.elt('MdFrontmatter', range.from, range.to, [
            cx.elt('MdFrontmatterBody', range.bodyFrom, range.bodyTo)
          ]));
          return true;
        }
      }, {
        name: 'MdBibliography', before: 'LinkReference',
        parse(cx, line) {
          if (cx.parentType().name !== 'Document' || line.indent >= 4 || !/^\[\^/.test(line.text)) return false;
          const text = cx.input.read(cx.lineStart, cx.input.length);
          const first = bibtexFootnoteRange(text);
          if (!first) return false;
          const start = cx.lineStart, entries = [first];
          let end = first.to;
          while (end < text.length) {
            const gap = /^\r?\n(?:[ \t]*\r?\n)*/.exec(text.slice(end));
            if (!gap) break;
            const next = bibtexFootnoteRange(text, end + gap[0].length);
            if (!next) break;
            entries.push(next); end = next.to;
          }
          const children = entries.map(range => cx.elt('MdBibtexFootnote', start + range.from, start + range.to));
          while (cx.lineStart <= start + end && cx.nextLine()) { /* own all continuation lines */ }
          cx.addElement(entries.length > 1 ? cx.elt('MdBibliographyGroup', start, start + end, children) : children[0]);
          return true;
        }
      }],
      wrap: V.parseMixed(node => node.name === 'MdFrontmatterBody' ? { parser: yamlParser } : null)
    };
  }

  function structuredFolding(V) {
    const fold = (node, state) => ({ from: state.doc.lineAt(node.from).to, to: node.to });
    const props = V.foldNodeProp.add({ MdFrontmatter: fold, MdBibtexFootnote: fold });
    // Fold values at their keys, not the entire YAML mapping at its first field.
    // Include closing delimiters so flow values also collapse to one row.
    const service = V.foldService.of((state, start, end) => {
      return structuredIndex(V, state).fields.get(start) || null;
    });
    return { props, service };
  }

  const structureCache = new WeakMap();
  function structuredIndex(V, state) {
    const tree = V.syntaxTree(state), cached = structureCache.get(state);
    if (cached && cached.tree === tree) return cached;
    const groups = [], fields = new Map();
    const first = tree.topNode.firstChild;
    const fm = first && first.name === 'MdFrontmatter' ? first : null;
    tree.iterate({ enter(node) {
      if (fm && node.name === 'Pair' && node.from < fm.to) {
        const key = node.node.firstChild;
        const value = key && key.nextSibling && key.nextSibling.nextSibling;
        if (!key || key.name !== 'Key' || !value) return;
        const line = state.doc.lineAt(key.from);
        if (value.to <= line.to) return;
        const to = state.doc.lineAt(value.to - 1).to;
        if (to > line.to) fields.set(line.from, { from: line.to, to });
      }
    } });
    // Combine adjacent top-level references without changing ordinary footnote
    // parsing or consuming the prose that follows the reference area.
    let references = [];
    const flushReferences = () => {
      if (references.length > 1 && references.some(node => node.name === 'MdBibtexFootnote')) {
        const first = references[0], last = references[references.length - 1];
        groups.push({ from: first.from, to: last.to, start: first.from,
          count: references.length, firstTo: first.to });
      }
      references = [];
    };
    for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
      const members = [];
      if (node.name === 'MdBibliographyGroup') {
        for (let child = node.firstChild; child; child = child.nextSibling) members.push(child);
      } else if (node.name === 'MdBibtexFootnote' || node.name === 'MdFootnoteDefinition') members.push(node);
      if (!members.length) { flushReferences(); continue; }
      const previous = references[references.length - 1];
      if (previous && !/^\s*$/.test(state.doc.sliceString(previous.to, members[0].from))) flushReferences();
      references.push(...members);
    }
    flushReferences();
    const result = { tree, groups, fields };
    structureCache.set(state, result);
    return result;
  }

  function bibliographyGroups(V, state) {
    return structuredIndex(V, state).groups;
  }

  function foldButton(view, text, label, action) {
    const button = view.dom.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', event => { event.preventDefault(); action(event); });
    // CodeMirror owns Enter/Space inside its content; activate the widget before
    // those keys reach editor commands, including when focus is on a fold button.
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation(); button.click();
      }
    });
    return button;
  }

  function isFolded(V, state, range) {
    let folded = false;
    V.foldedRanges(state).between(range.from, range.from, (from, to) => {
      if (from === range.from && to === range.to) folded = true;
    });
    return folded;
  }

  function compactFoldGutter(V) {
    const menuPlugin = V.ViewPlugin.fromClass(class {
      constructor(view) {
        this.view = view;
        this.menu = this.anchor = null;
        this.outside = event => {
          if (this.menu && !this.menu.contains(event.target) && !this.anchor.contains(event.target)) this.close();
        };
        this.scroll = () => this.close();
        this.removeOutside = global.mdWorkspaceHosts ? global.mdWorkspaceHosts.on('pointerdown', this.outside, true) : null;
        if (!this.removeOutside) view.dom.ownerDocument.addEventListener('pointerdown', this.outside, true);
        view.scrollDOM.addEventListener('scroll', this.scroll);
      }
      close(focus = false) {
        const anchor = this.anchor, menu = this.menu;
        this.menu = this.anchor = null;
        if (menu) menu.remove();
        if (anchor) anchor.setAttribute('aria-expanded', 'false');
        if (focus && anchor && anchor.isConnected) anchor.focus();
      }
      open(anchor, individual, group) {
        if (this.anchor === anchor) { this.close(true); return; }
        this.close();
        const view = this.view, doc = view.dom.ownerDocument;
        const menu = doc.createElement('div');
        menu.className = 'md-fold-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', '参考文献折叠选项');
        this.menu = menu; this.anchor = anchor;
        anchor.setAttribute('aria-haspopup', 'menu');
        anchor.setAttribute('aria-expanded', 'true');
        for (const [range, text, label, className] of [
          [individual, '⌄', '当前文献', 'md-fold-entry'],
          [group, '≡', '参考文献组（' + group.count + ' 条）', 'md-fold-group']
        ]) {
          const folded = isFolded(V, view.state, range);
          const button = foldButton(view, folded ? '›' : text, (folded ? '展开' : '折叠') + label, event => {
            event.stopPropagation(); this.close();
            view.dispatch({ effects: (folded ? V.unfoldEffect : V.foldEffect).of(range) });
            view.focus();
          });
          button.className = className;
          button.setAttribute('role', 'menuitem');
          menu.appendChild(button);
        }
        menu.addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(true); }
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault(); event.stopPropagation();
            const buttons = [...menu.children], index = buttons.indexOf(doc.activeElement);
            buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus();
          }
        });
        menu.addEventListener('focusout', event => {
          if (!menu.contains(event.relatedTarget) && event.relatedTarget !== anchor) this.close();
        });
        const rect = anchor.getBoundingClientRect(), host = view.dom.getBoundingClientRect();
        menu.style.left = (rect.right - host.left + 2) + 'px';
        menu.style.top = (rect.top - host.top + rect.height / 2) + 'px';
        view.dom.appendChild(menu);
        menu.firstChild.focus();
      }
      update(update) {
        if (update.docChanged || update.viewportChanged ||
            update.transactions.some(tr => tr.effects.length > 0)) this.close();
      }
      destroy() {
        this.close();
        if (this.removeOutside) this.removeOutside();
        else this.view.dom.ownerDocument.removeEventListener('pointerdown', this.outside, true);
        this.view.scrollDOM.removeEventListener('scroll', this.scroll);
      }
    });
    return [menuPlugin, V.foldService.of((state, start, end) => {
      const group = bibliographyGroups(V, state).find(range => range.start === start);
      return group && group.firstTo <= end ? group : null;
    }), V.foldGutter({
      markerDOM(open) {
        const button = global.document.createElement('button');
        button.type = 'button';
        button.className = 'md-fold-trigger';
        const svg = global.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 12 12');
        svg.setAttribute('width', '8'); svg.setAttribute('height', '8');
        svg.setAttribute('aria-hidden', 'true');
        const path = global.document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', open ? 'M3 4.5 6 7.5 9 4.5' : 'M4.5 3 7.5 6 4.5 9');
        path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '1.5'); path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round'); svg.appendChild(path); button.appendChild(svg);
        button.title = open ? '折叠' : '展开';
        button.setAttribute('aria-label', button.title);
        button.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault(); event.stopPropagation(); button.click();
          }
        });
        return button;
      },
      domEventHandlers: { click(view, line, event) {
        const group = bibliographyGroups(V, view.state).find(range => range.start === line.from);
        if (!group || isFolded(V, view.state, group)) return false;
        const firstEnd = view.state.doc.lineAt(line.from).to;
        // 普通脚注常只有一个逻辑行（显示时仍可能换行）：折叠正文，保留标识。
        const firstLine = view.state.doc.lineAt(line.from);
        const prefix = /^\[\^[^\]]+\]:[ \t]*/.exec(firstLine.text);
        const bodyFrom = line.from + (prefix ? prefix[0].length : 0);
        const individualFrom = group.firstTo <= firstEnd
          ? (bodyFrom < group.firstTo ? bodyFrom : line.from) : firstEnd;
        const anchor = event.target.closest('.cm-gutterElement').querySelector('.md-fold-trigger');
        if (!anchor) return false;
        view.plugin(menuPlugin).open(anchor, { from: individualFrom, to: group.firstTo }, group);
        event.preventDefault();
        return true;
      } }
    })];
  }

  function continueFrontmatterList(V, view) {
    const state = view.state, range = state.selection.main;
    if (state.selection.ranges.length !== 1 || !range.empty) return false;
    const fm = frontmatterRange(state.doc.toString());
    if (!fm || range.head < fm.bodyFrom || range.head >= fm.bodyTo) return false;
    const line = state.doc.lineAt(range.head), match = /^([ \t]*)-(?:[ \t]+|$)/.exec(line.text);
    if (!match || range.head < line.from + match[0].length) return false;
    // A dash inside a YAML text block or quoted value is text, not a sequence item.
    for (let node = V.syntaxTree(state).resolveInner(range.head, -1); node; node = node.parent) {
      if (node.name === 'BlockLiteral' || node.name === 'QuotedLiteral') return false;
    }
    if (!line.text.slice(match[0].length).trim()) {
      const from = line.from + match[1].length;
      view.dispatch({ changes: { from, to: line.to, insert: '' }, selection: { anchor: from }, userEvent: 'input' });
    } else {
      const insert = '\n' + match[1] + '- ';
      view.dispatch({ changes: { from: range.head, insert }, selection: { anchor: range.head + insert.length }, userEvent: 'input' });
    }
    return true;
  }

  const helpers = { clamp, normalizeRange, offsetToLine, lineToOffset, lineCount, academicMarkdownExtension,
    frontmatterRange, bibtexFootnoteRange, structuredMarkdownExtension, structuredFolding, bibliographyGroups, compactFoldGutter, continueFrontmatterList };
  global.mdEditorCoreHelpers = helpers;

  // ---------------------------------------------------------------------------
  // Browser-only initialization.
  // ---------------------------------------------------------------------------

  if (!global.document || typeof global.document.querySelector !== 'function') return;

  function boot() {
    const textarea = global.document.querySelector('#markdown');
    const V = global.MDEditorVendor;
    if (!textarea || !V || !V.EditorView) return; // keep the plain textarea fallback

    // Only one instance per page.
    if (global.mdEditor && global.mdEditor.__mounted) return;

    const doc = global.document;
    const host = doc.createElement('div');
    const toolbar = doc.createElement('div');
    const editorHost = doc.createElement('div');
    host.className = 'md-editor';
    toolbar.className = 'md-editor-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '编辑器工具栏');
    editorHost.className = 'md-editor-host';

    const completionCompartment = new V.Compartment();
    // External extensions (e.g. the image module's base64 folding) are installed
    // through a dedicated compartment so adding one never rebuilds the document
    // state (which would clear undo history). Kept as a flat array for re-init.
    const externalCompartment = new V.Compartment();
    let externalExtensions = [];
    let completionProvider = null;
    let completionLimit = 5;
    const syncHighlightEffect = V.StateEffect.define();
    const syncHighlight = V.ViewPlugin.fromClass(class {
      constructor() { this.decorations = V.Decoration.none; }
      update(update) {
        if (update.docChanged || update.selectionSet) this.decorations = V.Decoration.none;
        for (const effect of update.transactions.flatMap(transaction => transaction.effects)) {
          if (effect.is(syncHighlightEffect)) {
            const range = effect.value;
            this.decorations = range && range.to > range.from
              ? V.Decoration.set([V.Decoration.mark({ class: 'md-sync-highlight' }).range(range.from, range.to)])
              : V.Decoration.none;
          }
        }
      }
    }, { decorations: plugin => plugin.decorations });
    const treeLines = V.ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = this.build(view); }
      update(update) {
        if (update.docChanged || update.viewportChanged || V.syntaxTree(update.startState) !== V.syntaxTree(update.state)) {
          this.decorations = this.build(update.view);
        }
      }
      build(view) {
        const lines = [];
        for (const range of view.visibleRanges) {
          for (let pos = range.from; pos <= range.to;) {
            const line = view.state.doc.lineAt(pos);
            if (/[│├└┌┐┬┴┼─]/.test(line.text)) {
              let node = V.syntaxTree(view.state).resolveInner(line.from, 1);
              while (node && node.name !== 'FencedCode') node = node.parent;
              if (node && /^ {0,3}(?:`{3,}|~{3,})text(?:\s|$)/i.test(view.state.doc.lineAt(node.from).text)) {
                lines.push(V.Decoration.line({ class: 'md-tree-line' }).range(line.from));
              }
            }
            if (line.to >= range.to || line.to === view.state.doc.length) break;
            pos = line.to + 1;
          }
        }
        return V.Decoration.set(lines, true);
      }
    }, { decorations: value => value.decorations });
    let view = null;
    let ready = false;
    let editorScrollIntentUntil = 0;
    let editorRevealRevision = 0;
    let lastCursorLine = -1;
    let lastCursorPosition = -1;
    let lastSelectionFrom = -1;
    let lastSelectionTo = -1;

    // ---- completion bridge (setCompletions API) ----
    function completionSource(context) {
      if (!completionProvider) return null;
      const text = context.state.doc.toString();
      let result;
      try { result = completionProvider({ text, pos: context.pos }); }
      catch { return null; }
      if (!result || typeof result !== 'object' || !Array.isArray(result.options)) return null;
      const options = result.options
        .filter(option => option && typeof option.label === 'string')
        .map(option => {
          const mapped = { label: option.label };
          if (option.type !== undefined) mapped.type = option.type;
          if (option.detail !== undefined) mapped.detail = option.detail;
          if (typeof option.guide === 'string') {
            // This completion only explains the failed catalog request; it never edits Markdown.
            mapped.apply = () => {};
            mapped.info = () => {
              const doc = view.dom.ownerDocument;
              const node = doc.createElement('div');
              const link = doc.createElement('button');
              link.type = 'button';
              link.className = 'md-operation-result';
              link.textContent = '查看处理办法';
              link.setAttribute('aria-expanded','false');
              const detail = doc.createElement('span');
              detail.className = 'md-operation-guidance';
              detail.textContent = option.guide;
              detail.hidden = true;
              link.addEventListener('click', () => {
                detail.hidden = !detail.hidden;
                link.setAttribute('aria-expanded',String(!detail.hidden));
              });
              node.append(link,detail);
              return node;
            };
          } else if (typeof option.apply === 'string') {
            mapped.apply = Number.isFinite(option.selectionOffset) || option.startCompletion
              ? function (target, completion, from, to) {
                const caret = from + (Number.isFinite(option.selectionOffset) ? option.selectionOffset : option.apply.length);
                target.dispatch({ changes: { from, to, insert: option.apply }, selection: { anchor: caret }, userEvent: 'input.complete' });
                if (option.startCompletion) setTimeout(function () { V.startCompletion(target); }, 0);
              } : option.apply;
          }
          return mapped;
        });
      if (!options.length) return null;
      const from = Number.isFinite(result.from) ? clamp(result.from, 0, text.length) : context.pos;
      const to = Number.isFinite(result.to) ? clamp(result.to, from, text.length) : context.pos;
      // The provider filters IDs; the replacement range may include a closing delimiter.
      return { from, to, options, filter: false };
    }

    // ---- default Markdown language (with fenced code highlighting) ----
    const sqlLanguage = V.sql().language;
    const codeLanguageNames = {
      md: V.markdownLanguage, markdown: V.markdownLanguage,
      js: V.javascriptLanguage, javascript: V.javascriptLanguage, node: V.javascriptLanguage, mjs: V.javascriptLanguage, cjs: V.javascriptLanguage,
      jsx: V.jsxLanguage, ts: V.typescriptLanguage, typescript: V.typescriptLanguage, tsx: V.tsxLanguage,
      html: V.htmlLanguage, htm: V.htmlLanguage, xml: V.xmlLanguage, svg: V.xmlLanguage,
      css: V.cssLanguage, json: V.jsonLanguage, jsonc: V.jsonLanguage,
      py: V.pythonLanguage, python: V.pythonLanguage,
      java: V.javaLanguage, cpp: V.cppLanguage, 'c++': V.cppLanguage, c: V.cppLanguage, h: V.cppLanguage, hpp: V.cppLanguage,
      rust: V.rustLanguage, rs: V.rustLanguage, php: V.phpLanguage,
      sql: sqlLanguage, yaml: V.yamlLanguage, yml: V.yamlLanguage,
    };
    function codeLanguageFor(info) {
      const name = String(info || '').toLowerCase();
      return codeLanguageNames[name] || null;
    }

    const folding = structuredFolding(V);
    const markdownSupport = V.markdown({ base: V.markdownLanguage, codeLanguages: codeLanguageFor,
      extensions: [structuredMarkdownExtension(V), academicMarkdownExtension(), { props: [folding.props] }] });

    const highlightStyle = V.HighlightStyle.define([
      { tag: V.tags.heading, color: '#233e60', fontWeight: '700' },
      { tag: V.tags.strong, fontWeight: '700' },
      { tag: V.tags.emphasis, fontStyle: 'italic' },
      { tag: V.tags.strikethrough, textDecoration: 'line-through' },
      { tag: V.tags.link, color: '#42648b', textDecoration: 'none' },
      { tag: V.tags.url, color: '#8290a2' },
      { tag: V.tags.monospace, color: '#9a3b5c' },
      { tag: V.tags.keyword, color: '#8a4baf' },
      { tag: V.tags.string, color: '#2f7a4f' },
      { tag: V.tags.comment, color: '#8290a2', fontStyle: 'italic' },
      { tag: V.tags.number, color: '#b1650a' },
      { tag: V.tags.bool, color: '#b1650a' },
      { tag: V.tags.typeName, color: '#1f6f8b' },
      { tag: V.tags.propertyName, color: '#233e60', fontWeight: '600' },
      { tag: V.tags.quote, color: '#63798f', fontStyle: 'italic' },
      { tag: V.tags.list, color: '#42648b' },
    ]);

    const theme = V.EditorView.theme({
      '&': { height: '100%', fontSize: '13px', backgroundColor: '#fff', color: '#35445a' },
      '.cm-scroller': { fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Consolas,"PingFang SC","Microsoft YaHei",monospace', lineHeight: '1.8', overflow: 'auto' },
      '.cm-line.md-tree-line': { lineHeight: '1.25', fontFamily: 'Menlo,Consolas,monospace' },
      '.cm-content': { padding: '18px 20px', caretColor: '#233e60' },
      '.cm-gutters': { backgroundColor: '#f7f8fa', color: '#9aa6b6', border: 'none', borderRight: '1px solid #edf0f4' },
      // drawSelection paints beneath text; an opaque active-line background hides it.
      '.cm-activeLine': { backgroundColor: 'rgba(244, 247, 251, 0.4)' },
      '.cm-activeLineGutter': { backgroundColor: '#eef2f8', color: '#42648b' },
      '.md-sync-highlight': { backgroundColor: '#cfe0f4', borderRadius: '2px' },
      '.cm-selectionBackground': { backgroundColor: '#cfe0f4' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#233e60' },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: '#bcd6f2' },
      '.cm-foldPlaceholder': { backgroundColor: '#eef2f8', border: '1px solid #dbe4f0', color: '#42648b', padding: '0 6px', borderRadius: '4px' },
      // CodeMirror sizes line numbers by the document's longest line number.
      '.cm-lineNumbers .cm-gutterElement': { padding: '0 2px 0 3px', minWidth: '0', fontVariantNumeric: 'tabular-nums' },
      '.cm-foldGutter': { width: '0', overflow: 'visible' },
      '.cm-foldGutter .cm-gutterElement': { position: 'relative' },
      '.md-fold-trigger, .md-fold-menu button': { border: 'none', background: 'transparent', color: '#42648b', cursor: 'pointer',
        padding: '0 1px', margin: '0', font: 'inherit', lineHeight: 'inherit' },
      // Place the folding target in the content's existing 20px start padding.
      '.md-fold-trigger': {
        position: 'absolute', insetInlineStart: '2px', insetBlockStart: '0',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: '16px', height: '1.8em', padding: '0', borderRadius: '3px'
      },
      '.md-fold-trigger:hover, .md-fold-trigger:focus-visible': { backgroundColor: '#eef2f8' },
      '.md-fold-menu': { position: 'absolute', zIndex: '210', display: 'flex', gap: 'var(--md-menu-icon-gap)',
        padding: 'var(--md-menu-icon-inset)', transform: 'translateY(-50%)', animation: 'md-fold-slide 90ms ease-out' },
      '.md-fold-menu button': { width: 'var(--md-menu-row-height)', height: 'var(--md-menu-row-height)',
        lineHeight: 'var(--md-menu-row-height)', borderRadius: 'var(--md-menu-row-radius)' },
      '.md-fold-menu button:hover': { backgroundColor: 'var(--md-menu-hover)' },
      '.md-fold-menu button:focus-visible': { outline: '2px solid var(--md-menu-focus)', outlineOffset: '-2px' },
      '@keyframes md-fold-slide': { from: { opacity: '0', transform: 'translate(-3px, -50%)' },
        to: { opacity: '1', transform: 'translate(0, -50%)' } },
      '@media (prefers-reduced-motion: reduce)': { '.md-fold-menu': { animation: 'none' } },
    }, { dark: false });

    // ---- textarea bridge ----
    const nativeValue = Object.getOwnPropertyDescriptor(global.HTMLTextAreaElement.prototype, 'value');

    let lastTextNode, lastTextValue;
    function documentText(state = view.state) {
      if (state.doc !== lastTextNode) {
        lastTextNode = state.doc;
        lastTextValue = state.doc.toString();
      }
      return lastTextValue;
    }

    function writeTextarea(value) {
      if (nativeValue && nativeValue.set && textarea.value !== value) nativeValue.set.call(textarea, value);
    }

    function emitInput(transaction) {
      const fast = ['input.paste', 'input.drop', 'input.image'].some(kind => transaction?.isUserEvent(kind));
      textarea.dispatchEvent(fast
        ? new CustomEvent('input', { bubbles: true, detail: { previewIntent: 'fast' } })
        : new Event('input', { bubbles: true }));
    }

    // Chromium's EditContext emits the IME lifecycle on the context, not
    // on the editable element. Relay both boundaries to the textarea bridge.
    let editContext;
    let contextComposing = false;
    function relayComposition(event) {
      contextComposing = event.type === 'compositionstart';
      textarea.dispatchEvent(new CompositionEvent(event.type, { bubbles: true, data: event.data ?? '' }));
    }
    function bindEditContext() {
      const next = view.contentDOM.editContext;
      if (next === editContext) return;
      for (const type of ['compositionstart', 'compositionend']) {
        editContext?.removeEventListener(type, relayComposition);
        next?.addEventListener(type, relayComposition);
      }
      editContext = next;
      if (contextComposing) relayComposition({type: 'compositionend'});
    }

    function emitChange(value) {
      doc.dispatchEvent(new CustomEvent('md-editor-change', { detail: { value } }));
    }

    function emitCursor(line) {
      const position = view ? view.state.selection.main.head : 0;
      const range = view.state.selection.main;
      if (line === lastCursorLine && position === lastCursorPosition && range.from === lastSelectionFrom && range.to === lastSelectionTo) return;
      lastCursorLine = line;
      lastCursorPosition = position;
      lastSelectionFrom = range.from;
      lastSelectionTo = range.to;
      doc.dispatchEvent(new CustomEvent('md-editor-cursor', { detail: { line, position, from: range.from, to: range.to } }));
    }

    // Full extension list for a fresh state: the fixed set plus the current
    // external extensions (kept so a reset/restore does not silently uninstall them).
    function fullExtensions() {
      return extensions.concat([externalCompartment.of(externalExtensions)]);
    }

    // Replace the whole document. `resetHistory` builds a fresh state (clears
    // undo history) for programmatic load/restore; used by setValue and by
    // external textarea writes.
    function setDocument(text, resetHistory, notifyInput = true) {
      const next = typeof text === 'string' ? text : String(text == null ? '' : text);
      if (!view) return;
      if (resetHistory) {
        const state = V.EditorState.create({ doc: next, extensions: fullExtensions() });
        view.setState(state);
        bindEditContext();
        writeTextarea(next);
        emitChange(next);
        emitCursor(1);
        // A programmatic document replacement (setValue / loading another example)
        // invalidates any pending offset a consumer may hold: announce it so the
        // image module can abort an async insertion instead of writing into the
        // wrong document.
        doc.dispatchEvent(new CustomEvent('md-editor-reset', { detail: { value: next } }));
        if (notifyInput) emitInput();
      } else {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
      }
    }

    // ---- update listener ----
    const updateListener = V.EditorView.updateListener.of(function (update) {
      if (update.docChanged || update.selectionSet) editorScrollIntentUntil = 0;
      if (update.docChanged) {
        const value = documentText(update.state);
        writeTextarea(value);
        emitChange(value);
        let edit;
        for (const transaction of update.transactions) if (transaction.docChanged) edit = transaction;
        emitInput(edit);
        // Mapped transaction event: consumers holding a pending offset (e.g. the
        // image module reading files asynchronously) can remap it across edits
        // via detail.changes.mapPos(pos, assoc).
        doc.dispatchEvent(new CustomEvent('md-editor-transaction', {
          detail: { changes: update.changes },
        }));
      }
      if (update.selectionSet) doc.dispatchEvent(new CustomEvent('md-editor-selection'));
      emitCursor(update.state.doc.lineAt(update.state.selection.main.head).number);
    });

    const keymap = V.keymap.of([
      ...V.closeBracketsKeymap,
      { key: 'Enter', run: view => { const continued = continueFrontmatterList(V, view); if (continued) setTimeout(() => V.startCompletion(view), 0); return continued; } },
      ...V.defaultKeymap,
      ...V.searchKeymap,
      ...V.historyKeymap,
      ...V.foldKeymap,
      ...V.completionKeymap,
      V.indentWithTab,
    ]);

    let extensions = [
      V.EditorState.phrases.of({
        'Find': '查找内容', 'Replace': '替换为', 'next': '下一处', 'previous': '上一处',
        'all': '选择全部', 'match case': '区分大小写', 'regexp': '正则表达式',
        'by word': '完整词', 'replace': '替换当前', 'replace all': '全部替换',
        'close': '关闭查找', 'No matches found': '未找到匹配内容',
        'Fold line': '折叠行', 'Unfold line': '展开行', 'folded code': '已折叠内容',
        'Completions': '补全建议',
      }),
      V.lineNumbers(),
      compactFoldGutter(V),
      folding.service,
      V.codeFolding({
        preparePlaceholder(state, range) {
          const group = bibliographyGroups(V, state).find(item => item.from === range.from && item.to === range.to);
          if (group) return '参考文献 · ' + group.count + ' 条 …';
          const fm = frontmatterRange(state.doc.toString());
          return fm && range.from === state.doc.line(1).to && range.to === fm.to
            ? 'frontmatter · ' + state.doc.lineAt(fm.to).number + ' 行 …' : '…';
        },
        placeholderDOM(view, onclick, label) {
          const button = foldButton(view, label, '展开' + (label === '…' ? '已折叠内容' : label), onclick);
          button.className = 'cm-foldPlaceholder';
          return button;
        }
      }),
      V.highlightActiveLineGutter(),
      V.highlightActiveLine(),
      V.highlightSpecialChars(),
      V.history(),
      V.drawSelection(),
      syncHighlight,
      treeLines,
      V.dropCursor(),
      V.rectangularSelection(),
      V.crosshairCursor(),
      V.indentOnInput(),
      V.bracketMatching(),
      V.closeBrackets(),
      V.highlightSelectionMatches(),
      completionCompartment.of(V.autocompletion({ override: [completionSource], activateOnTyping: true, icons: false, maxRenderedOptions: completionLimit })),
      markdownSupport,
      V.syntaxHighlighting(V.defaultHighlightStyle, { fallback: true }),
      V.syntaxHighlighting(highlightStyle),
      V.EditorView.lineWrapping,
      V.EditorView.contentAttributes.of({
        'aria-label': 'Markdown 正文编辑器',
        'aria-multiline': 'true',
        'spellcheck': 'false',
        'autocapitalize': 'off',
      }),
      theme,
      updateListener,
      keymap,
    ];

    // ---- public API ----
    const commands = {
      indentMore: function () { return V.indentWithTab.run(view); },
      indentLess: function () { return V.indentWithTab.shift(view); },
      undo: function () { return V.undo(view); },
      redo: function () { return V.redo(view); },
      find: function () { return V.openSearchPanel(view); },
      toggleSearch: function () { return view.dom.querySelector('.cm-search') ? V.closeSearchPanel(view) : V.openSearchPanel(view); },
      replace: function () { return V.openSearchPanel(view); },
      fold: function () { return V.foldCode(view); },
      unfold: function () { return V.unfoldCode(view); },
      // 折叠 / 展开共用同一命令：优先展开当前位置（若已折叠），否则折叠。
      // foldCode / unfoldCode 只作用于当前选区/光标所在范围，嵌套折叠亦只影响该处。
      toggleFold: function () { return V.unfoldCode(view) || V.foldCode(view); },
    };

    function runCommand(name) {
      const command = commands[name];
      if (!command) return false;
      try { return command() !== false; } catch { return false; }
    }

    const api = {
      __mounted: true,
      requestMeasure: function () { view.requestMeasure(); },
      endComposition: function () {
        // End the platform's composition before setState changes documents.
        // EditContext is retained by CodeMirror across setState calls.
        if (contextComposing || view.composing) view.contentDOM.blur();
      },
      getDocumentRoot: function () { return view.dom.ownerDocument; },
      setDocumentRoot: function (nextDocument) {
        view.setRoot(nextDocument);
        bindEditContext();
        view.requestMeasure();
      },
      coordsAtPos: function (pos) { return view.coordsAtPos(pos); },
      getCursorPosition: function () { return view.state.selection.main.head; },
      getScrollAnchor: function () {
        const rect = view.scrollDOM.getBoundingClientRect();
        const ratio = .3;
        const y = rect.top + view.scrollDOM.clientHeight * ratio;
        const pos = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 4, y }, false);
        return { from: pos == null ? view.lineBlockAtHeight(view.scrollDOM.scrollTop).from : pos, ratio };
      },
      revealPosition: function (position, ratio, activate) {
        editorScrollIntentUntil = 0;
        const from = clamp(Number(position), 0, view.state.doc.length);
        if (!Number.isFinite(from)) return;
        const effects = [];
        V.foldedRanges(view.state).between(from, from, (start, end) => {
          if (start < from && end > from) effects.push(V.unfoldEffect.of({ from: start, to: end }));
        });
        // Let CodeMirror render the exact offset first, including offscreen wrapped lines.
        effects.push(V.EditorView.scrollIntoView(from, { y: 'center' }));
        view.dispatch({ effects, ...(activate ? { selection: { anchor: from } } : {}) });
        const fraction = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : .3));
        const revision = ++editorRevealRevision;
        (view.dom?.ownerDocument.defaultView || globalThis).requestAnimationFrame(function () {
          if (revision !== editorRevealRevision) return;
          view.requestMeasure({
            read: function () {
              const rect = view.scrollDOM.getBoundingClientRect();
              const coords = view.coordsAtPos(from);
              return coords ? coords.top - rect.top + view.scrollDOM.scrollTop : null;
            },
            write: function (top) {
              if (revision === editorRevealRevision && top !== null) view.scrollDOM.scrollTop = top - view.scrollDOM.clientHeight * fraction;
            }
          });
        });
        if (activate) view.focus();
      },
      highlightRange: function (from, to) {
        from = clamp(from, 0, view.state.doc.length);
        to = clamp(to, from, view.state.doc.length);
        view.dispatch({ effects: syncHighlightEffect.of({ from, to }), ...(to > from ? { selection: { anchor: view.state.selection.main.head } } : {}) });
      },
      goToPosition: function (from, ratio) { api.revealPosition(from, ratio, true); },
      applyEdit: function (from, to, text, anchor, head, userEvent = 'input.format') {
        view.dispatch({ changes: { from, to, insert: text }, selection: { anchor, head: head === undefined ? anchor : head }, userEvent });
      },
      getValue: function () { return documentText(); },
      getLength: function () { return view.state.doc.length; },
      captureViewport: function () {
        const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
        return { from: block.from, offset: view.scrollDOM.scrollTop - block.top };
      },
      restoreViewport: function (anchor) {
        if (!anchor || !Number.isFinite(anchor.from)) return;
        view.requestMeasure({ read: () => view.lineBlockAt(Math.min(anchor.from, view.state.doc.length)).top,
          write: top => { view.scrollDOM.scrollTop = top + anchor.offset; } });
      },
      setValue: function (text) { setDocument(text, true); },
      focus: function () { view.focus(); },
      getSelection: function () {
        const range = view.state.selection.main;
        return { from: range.from, to: range.to, text: view.state.sliceDoc(range.from, range.to) };
      },
      replaceSelection: function (text) {
        const range = view.state.selection.main;
        view.dispatch({ changes: { from: range.from, to: range.to, insert: String(text == null ? '' : text) } });
      },
      replaceRange: function (from, to, text, selection, userEvent) {
        const range = normalizeRange(view.state.doc.length, from, to);
        const insert = String(text == null ? '' : text);
        const transaction = { changes: { from: range.from, to: range.to, insert: insert }, userEvent };
        if (selection !== undefined) {
          transaction.selection = { anchor: clamp(Number(selection), 0, view.state.doc.length - (range.to - range.from) + insert.length) };
          transaction.scrollIntoView = true;
        }
        view.dispatch(transaction);
      },
      replaceRanges: function (changes) {
        view.dispatch({ changes: changes.map(function (change) {
          const range = normalizeRange(view.state.doc.length, change.from, change.to);
          return { from: range.from, to: range.to, insert: String(change.insert) };
        }) });
      },
      setSelection: function (from, to) {
        const range = normalizeRange(view.state.doc.length, from, to === undefined ? from : to);
        view.dispatch({ selection: { anchor: range.from, head: range.to }, scrollIntoView: true });
      },
      goToLine: function (line) {
        const target = clamp(Number(line), 1, view.state.doc.lines);
        const info = view.state.doc.line(target);
        view.dispatch({ selection: { anchor: info.from }, scrollIntoView: true });
      },
      getCursorLine: function () { return view.state.doc.lineAt(view.state.selection.main.head).number; },
      runCommand: runCommand,
      // Install a CodeMirror extension at runtime without rebuilding the state
      // (undo history is preserved). Used by the image module for base64 folding
      // and paste/drop handling. Returns false for a falsy input.
      addExtension: function (extension) {
        if (!extension) return false;
        externalExtensions = externalExtensions.concat([extension]);
        view.dispatch({ effects: externalCompartment.reconfigure(externalExtensions) });
        return true;
      },
      startCompletion: function () {
        return V.startCompletion(view);
      },
      setCompletionLimit: function (limit) {
        const next = limit === 10 ? 10 : 5;
        if (next === completionLimit) return;
        completionLimit = next;
        view.dispatch({ effects: completionCompartment.reconfigure(V.autocompletion({ override: completionProvider ? [completionSource] : [], activateOnTyping: true, icons: false, maxRenderedOptions: completionLimit })) });
      },
      setCompletions: function (provider) {
        completionProvider = typeof provider === 'function' ? provider : null;
        view.dispatch({ effects: completionCompartment.reconfigure(V.autocompletion({ override: completionProvider ? [completionSource] : [], activateOnTyping: true, icons: false, maxRenderedOptions: completionLimit })) });
      },
    };

    // ---- toolbar (accessible Chinese labels) ----
    const toolbarButtons = [
      { label: '撤销', command: 'undo' },
      { label: '重做', command: 'redo' },
      { label: '查找与替换', command: 'find' },
      { label: '折叠', command: 'fold' },
      { label: '展开', command: 'unfold' },
    ];
    for (const item of toolbarButtons) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'md-editor-button';
      button.textContent = item.label;
      button.setAttribute('aria-label', item.label);
      button.addEventListener('click', function () { runCommand(item.command); if (item.command !== 'find' && item.command !== 'replace') view.focus(); });
      toolbar.append(button);
    }

    // ---- mount ----
    try {
      view = new V.EditorView({
        state: V.EditorState.create({ doc: textarea.value, extensions: fullExtensions() }),
        parent: editorHost,
      });
    } catch (error) {
      // Leave the textarea as the fallback; do not hide it.
      if (global.console && global.console.warn) global.console.warn('[md2pdf] 编辑器初始化失败，已回退到纯文本编辑区：', error);
      global.mdStatus?.operation('editor-fallback', {slot:'editor'});
      return;
    }

    bindEditContext();
    let scrollFrame = 0;
    function claimScroll() { editorScrollIntentUntil = Date.now() + 1400; }
    view.scrollDOM.addEventListener('wheel', claimScroll, { passive: true });
    view.scrollDOM.addEventListener('touchmove', claimScroll, { passive: true });
    view.scrollDOM.addEventListener('pointerdown', function (event) {
      const rect = view.scrollDOM.getBoundingClientRect();
      if (event.clientX >= rect.left + view.scrollDOM.clientWidth) claimScroll();
    }, { passive: true });
    view.scrollDOM.addEventListener('scroll', function () {
      if (scrollFrame) return;
      scrollFrame = (view.dom.ownerDocument.defaultView || global).requestAnimationFrame(function () {
        scrollFrame = 0;
        const user = Date.now() < editorScrollIntentUntil;
        if (user) claimScroll();
        doc.dispatchEvent(new CustomEvent('md-editor-scroll', { detail: { ...api.getScrollAnchor(), user } }));
      });
    }, { passive: true });

    // 外壳负责可用高度；内核在宿主尺寸变化后更新光标、滚动和搜索栏度量。
    if (global.ResizeObserver) new global.ResizeObserver(function () { view.requestMeasure(); }).observe(editorHost);

    host.append(toolbar, editorHost);
    // Search fields otherwise commit on keyup/change, missing paste and IME input updates.
    editorHost.addEventListener('input', function (event) {
      if (event.target.matches('.cm-search input.cm-textfield')) event.target.dispatchEvent(new Event('change'));
    });
    textarea.parentNode.insertBefore(host, textarea.nextSibling);

    // Install the value bridge before hiding, so any later writes are captured.
    if (nativeValue && nativeValue.get && nativeValue.set) {
      Object.defineProperty(textarea, 'value', {
        configurable: true,
        enumerable: true,
        get: function () { return nativeValue.get.call(this); },
        set: function (next) {
          const text = typeof next === 'string' ? next : String(next == null ? '' : next);
          nativeValue.set.call(this, text);
          // Native textarea.value assignments are silent; boot's revision guards depend on that.
          if (view && view.state.doc.toString() !== text) setDocument(text, true, false);
        },
      });
    }

    textarea.classList.add('md-editor-source');
    textarea.hidden = true;

    global.mdEditor = api;
    ready = true;

    // Announce readiness after the remaining deferred scripts (pro/workspace/app)
    // have executed and attached their listeners.
    setTimeout(function () {
      if (ready) doc.dispatchEvent(new CustomEvent('md-editor-ready'));
    }, 0);
  }

  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
