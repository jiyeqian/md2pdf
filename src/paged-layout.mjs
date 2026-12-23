// Serialized into both PDF and preview documents; no Node dependencies.
export function fitMermaidDiagrams(contentWidth, contentHeight) {
  if (!(Number.isFinite(contentWidth) && contentWidth > 0 && Number.isFinite(contentHeight) && contentHeight > 0)) return;
  const edges = (element, sides) => {
    const style = getComputedStyle(element);
    return sides.reduce((sum, side) => sum + ['margin','padding','border'].reduce((value,kind) =>
      value + (parseFloat(style[kind + side + (kind === 'border' ? 'Width' : '')]) || 0), 0), 0);
  };
  for (const pre of document.querySelectorAll('main pre.mermaid, main pre.dot')) {
    const svg = pre.querySelector(':scope > svg');
    const box = svg?.viewBox?.baseVal;
    if (!(box && Number.isFinite(box.width) && box.width > 0 && Number.isFinite(box.height) && box.height > 0)) continue;
    const figure = pre.parentElement?.matches('figure.fig') ? pre.parentElement : null;
    const caption = figure?.querySelector(':scope > figcaption');
    const horizontal = ['Left','Right'], vertical = ['Top','Bottom'];
    const extras = sides => edges(pre,sides) + (figure ? edges(figure,sides) : 0);
    const captionHeight = caption ? caption.getBoundingClientRect().height
      + (parseFloat(getComputedStyle(caption).marginTop) || 0) + (parseFloat(getComputedStyle(caption).marginBottom) || 0) : 0;
    // Reserve room for Paged.js rounding and for the whole unbreakable chart + caption.
    const width = Math.max(1, contentWidth - extras(horizontal) - 2);
    const height = Math.max(1, contentHeight - extras(vertical) - captionHeight - 8);
    const dot = pre.classList.contains('dot');
    const units = dot ? 96 / 72 : 1; // Graphviz root SVG dimensions are points.
    const scale = Math.min(1, width / (box.width * units), height / (box.height * units));
    if (scale >= 1) continue;
    svg.style.setProperty('width', Math.floor(box.width * units * scale * 100) / 100 + 'px', 'important');
    svg.style.setProperty('height', 'auto', 'important');
    svg.style.setProperty('max-width', '100%', 'important');
    svg.style.setProperty('display', 'block');
    svg.style.setProperty('margin-left', 'auto');
    svg.style.setProperty('margin-right', 'auto');
    svg.setAttribute(dot ? 'data-md2pdf-dot-fitted' : 'data-md2pdf-mermaid-fitted', '');
  }
}

export function installPagedLayout(contentHeight, chapterStart, relaxFirstChapter, contentWidth, gb = false) {
  const width = document.body.style.getPropertyValue('width');
  const priority = document.body.style.getPropertyPriority('width');
  // Measure in the printable width, rather than the editor iframe width.
  document.body.style.setProperty('width', contentWidth + 'px', 'important');
  window.__md2pdfFitMermaid?.(contentWidth, contentHeight);
  const main = document.querySelector('main');
  const first = main?.querySelector(':scope > section:has(> h2[data-chapter])');
  if (first && !first.querySelector(':scope > ol.references') && relaxFirstChapter && chapterStart !== 'continuous') {
    const heading = first.querySelector('h2[data-chapter]');
    const line = parseFloat(getComputedStyle(heading).lineHeight) || 24;
    const next = heading.nextElementSibling;
    const needed = next?.tagName === 'TABLE'
      ? (next.tHead?.getBoundingClientRect().height || 0) + (next.tBodies[0]?.rows[0]?.getBoundingClientRect().height || line * 2)
      : line * 2;
    const fitsFirstPage = heading.getBoundingClientRect().bottom - document.body.getBoundingClientRect().top + needed <= contentHeight;
    if (chapterStart === 'page' || fitsFirstPage) first.setAttribute('data-first-chapter', '');
  }
  for (const marker of main?.querySelectorAll('.md2pdf-pagebreak') || []) {
    let current = marker, next = current.nextElementSibling;
    while (!next && current.parentElement !== main) {
      current = current.parentElement;
      next = current?.nextElementSibling;
      if (!current) break;
    }
    while (next?.classList.contains('md2pdf-pagebreak')) next = next.nextElementSibling;
    if (next && main.contains(next)) {
      next.classList.add('md2pdf-forced-pagebreak');
      // Keep odd-page chapter alignment when an explicit break meets a chapter.
      if (next.matches('section:has(> h2[data-chapter])')) next.removeAttribute('data-first-chapter');
    }
    marker.remove();
  }
  // A split table is reconstructed from ancestors without its earlier thead.
  // Insert the header while laying out each continuation, so it reserves space.
  class TableHeaders extends Paged.Handler {
    afterPageLayout(rendered, page, token, chunker) {
      if(!gb||!token?.node)return;
      for(const table of rendered.querySelectorAll('table')) {
        if(!table.caption||table.querySelector('tbody tr, tfoot tr'))continue;
        const original=[...chunker.source.querySelectorAll('table')].find(t=>t.dataset.ref===table.dataset.ref);
        if(!original?.querySelector('tbody tr'))continue;
        // A growing page-footnote area can eject the header after the caption.
        // Restart at the table on the next page, rather than leaving a title alone.
        token.node=original;token.offset=0;
        table.remove();
      }
    }
    renderNode(node, source) {
      const element = node.nodeType === 1 ? node : node.parentElement;
      if (!element) return;
      const table = element.closest('table');
      const sourceElement = source.nodeType === 1 ? source : source.parentElement;
      // A new table/caption is still waiting for its original header. Only
      // tbody/tfoot continuations need a copy before their first data row.
      if (!sourceElement?.closest('tbody, tfoot')) return;
      const original = sourceElement.closest('table');
      if (!table || !original || !original.tHead || element.closest('thead')) return;
      if(gb&&!table.querySelector(':scope > colgroup')){
        const columns=original.querySelector(':scope > colgroup');
        if(columns)table.insertBefore(columns.cloneNode(true),table.firstChild);
      }
      if(!table.tHead) {
        const header = original.tHead.cloneNode(true);
        header.setAttribute('data-repeated-header', '');
        header.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
        table.insertBefore(header, table.firstChild);
      }
      if (gb && original.caption && !table.caption) {
        const caption = original.caption.cloneNode(true);
        caption.removeAttribute('id');
        caption.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
        const continued = document.createElement('span');
        continued.className = 'gb-continuation';
        continued.textContent = '（续）';
        caption.insertBefore(continued, caption.querySelector('.gb-table-top'));
        table.insertBefore(caption, table.firstChild);
      }
    }
  }
  Paged.registerHandlers(TableHeaders);
  for (const table of document.querySelectorAll('main table')) {
    const headerHeight = table.tHead?.getBoundingClientRect().height || 0;
    for (const row of table.querySelectorAll('tbody > tr')) {
      if (row.getBoundingClientRect().height > contentHeight - headerHeight) {
        row.style.setProperty('break-inside', 'auto', 'important');
      }
    }
  }
  if (width) document.body.style.setProperty('width', width, priority);
  else document.body.style.removeProperty('width');
}
