(() => {
  const paths = {
    create: 'M5 3h9l5 5v13H5zM14 3v6h5M8.5 14.5h7m-3.5-3.5v7',
    save: 'M4 4h13l3 3v13H4zm4 0v6h8V4M8 20v-6h8v6',
    refresh: 'M19 9a7 7 0 1 0 0 6m0-11v5h-5',
    disconnect: 'M12 3v8m-4.5-5.5a7 7 0 1 0 9 0',
    close: 'M6 6l12 12M18 6 6 18',
    home: 'M3 11l9-8 9 8M5 9.2V21h5v-6h4v6h5V9.2',
    search: 'M5 10a5 5 0 1 0 10 0 5 5 0 1 0-10 0m8.5 3.5 5 5',
    trash: 'M4 7h16m-12 0V4h8v3m2 0-1 13H7L6 7m4 3v7m4-7v7'
  };
  function icon(doc, name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'md-ui-icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = doc.createElementNS(ns, 'path');
    if (name === 'lines' || name === 'sidebar') {
      const frame = doc.createElementNS(ns, 'rect');
      for (const [key, value] of Object.entries({ x: 3, y: 4, width: 18, height: 16, rx: 2 })) frame.setAttribute(key, value);
      svg.append(frame);
      path.setAttribute('d', 'M9 4v16M5.5 8h1M5.5 12h1M5.5 16h1M12 8h6M12 12h6M12 16h6');
      if (name === 'sidebar') path.setAttribute('transform', 'translate(24 0) scale(-1 1)');
    } else path.setAttribute('d', paths[name]);
    svg.append(path);
    return svg;
  }
  function actionChoice(doc, label, shortcut) {
    const button = doc.createElement('button');
    button.type = 'button';
    const name = doc.createElement('span');
    name.className = 'md-action-label';
    name.textContent = label;
    button.append(name);
    if (shortcut) {
      const key = doc.createElement('kbd');
      key.className = 'md-action-shortcut';
      key.textContent = shortcut;
      button.append(key);
    }
    return button;
  }
  window.mdUi = { icon, actionChoice };
})();
