import { elements } from './gb-content.mjs';

// Published GB samples advance commas/semicolons by about half a character.
// Keep the author's punctuation and CJK glyph widths; only reclaim its trailing space.
export function calibrateGbProse(html) {
  const edits = [];
  for (const p of elements(html)) {
    if (p.tag !== 'p' || !p.closeStart || p.parent?.tag !== 'section') continue;
    const heading = p.parent.children.find(n => n.tag === 'h2');
    const role = heading && /data-gb-role="([^"]+)"/.exec(heading.token)?.[1];
    if (role && role !== 'appendix') continue;
    const inner = html.slice(p.openEnd, p.closeStart);
    const protectedRanges = elements(inner).filter(n =>
      ['code','pre','sup','sub','math','script','style','textarea'].includes(n.tag) || /class="[^"]*\b(?:gb-footnote|gb-prose-punctuation)\b/.test(n.token)
    ).filter(n => n.end).map(n => [n.start,n.end]);
    const protectedTokens = /<!--[\s\S]*?-->|<\/?[A-Za-z][\w:-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>|\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\\])*\$|[，；]/g;
    const content = inner.replace(protectedTokens,(token,offset) => {
      if (token !== '，' && token !== '；') return token;
      if (protectedRanges.some(([start,end]) => start <= offset && offset < end)) return token;
      return '<span class="gb-prose-punctuation">' + token + '</span>';
    });
    if (content !== inner) edits.push({start:p.openEnd,end:p.closeStart,text:content});
  }
  for (const e of edits.reverse()) html = html.slice(0,e.start) + e.text + html.slice(e.end);
  return html;
}

// A Markdown hard break continues the same paragraph. Published JJF lists
// start each normative entry on a new indented line, with normal text wrapping.
export function formatJjfReferences(html) {
  const edits = [];
  for (const section of elements(html)) {
    if (section.tag !== 'section') continue;
    let references = false;
    for (const node of section.children) {
      const heading = /^h[2-6]$/.test(node.tag) ? node
        : node.children.find(child => child.tag === 'h2' && /\bbody-start\b/.test(child.token));
      if (heading) {
        const title = html.slice(heading.openEnd, heading.closeStart).replace(/<[^>]+>/g, '').trim();
        references = /^(?:[A-Z0-9][A-Z0-9.]*\s+)?引用文件$/.test(title);
      }
      if (!references || node.tag !== 'p') continue;
      for (const br of node.children.filter(child => child.tag === 'br')) {
        const content = html.slice(br.end, node.closeStart);
        if (/^\s*[A-Z]{2,12}(?:\/[A-Z]{1,12}){0,2}[ \u3000]*[A-Z]?\d/.test(content)) {
          edits.push({ start: br.start, end: br.end });
        }
      }
    }
  }
  for (const { start, end } of edits.reverse()) html = html.slice(0, start) + '</p>\n<p>' + html.slice(end).trimStart();
  return html;
}
