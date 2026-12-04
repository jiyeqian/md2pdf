(() => {
  const overflow = new WeakMap();
  const windows = new WeakMap();
  const authored = new WeakMap();
  const triggerSelector = 'button, a, summary, [data-md-tip]';

  function attach(doc) {
    if (windows.has(doc)) return;
    const win = doc.defaultView;
    const handlers = new win.AbortController();
    const options = { capture: true, signal: handlers.signal };
    let active, pointer, focused, timer, sequence = 0;

    function hide() {
      win.clearTimeout(timer);
      if (!active) return;
      const { trigger, tip, described } = active;
      if (described) {
        const others = (trigger.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id);
        if (others.length) trigger.setAttribute('aria-describedby', others.join(' '));
        else trigger.removeAttribute('aria-describedby');
      }
      tip?.remove();
      active = null;
    }

    function locate(node) {
      for (let el = node; el?.matches; el = el.parentElement) {
        if (overflow.has(el) || (el.matches(triggerSelector) && (el.hasAttribute('title') || authored.has(el)))) return el;
      }
      return null;
    }

    function render(trigger, immediate) {
      if (!trigger || trigger === active?.trigger) return;
      hide();
      const config = overflow.get(trigger);
      if (trigger.hasAttribute('title')) {
        authored.set(trigger, trigger.getAttribute('title'));
        trigger.removeAttribute('title');
      }
      const title = authored.get(trigger);
      const label = config
        ? (config.target.scrollWidth > config.target.clientWidth || config.target.scrollHeight > config.target.clientHeight || config.shortened?.()) && config.text()
        : title;
      active = { trigger };
      if (!label || trigger.matches(':disabled, [aria-expanded="true"]')) return;
      const show = () => {
        if (active?.trigger !== trigger || !trigger.isConnected || trigger.matches('[aria-expanded="true"]')) return;
        const tip = doc.createElement('div');
        tip.className = 'md-ui-tip';
        tip.setAttribute('role', 'tooltip');
        const text = config ? label : trigger.getAttribute('title') ?? label;
        if (!text) return;
        if (trigger.hasAttribute('title')) {
          authored.set(trigger, trigger.getAttribute('title'));
          trigger.removeAttribute('title');
        }
        const shortcut = text.match(/^(.+?)（((?:⌘|⌥|⇧|Ctrl\+|Alt\+|Shift\+|Esc(?= |）)).*)）$/);
        if (shortcut) {
          const name = doc.createElement('span');
          name.textContent = shortcut[1];
          const key = doc.createElement('kbd');
          key.textContent = shortcut[2];
          tip.append(name, key);
        } else tip.textContent = text;
        (trigger.closest('dialog[open]') || doc.body).append(tip);
        active.tip = tip;
        if (shortcut || (trigger.hasAttribute('aria-label') && trigger.getAttribute('aria-label') !== text)) {
          tip.id = 'md-ui-tip-' + ++sequence;
          const previous = trigger.getAttribute('aria-describedby');
          trigger.setAttribute('aria-describedby', previous ? previous + ' ' + tip.id : tip.id);
          active.described = true;
        }
        const rect = trigger.getBoundingClientRect();
        const box = tip.getBoundingClientRect();
        const viewport = win.visualViewport;
        const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
        const right = left + (viewport?.width || win.innerWidth), bottom = top + (viewport?.height || win.innerHeight);
        tip.style.left = Math.max(left + 6, Math.min(rect.left, right - box.width - 6)) + 'px';
        tip.style.top = (rect.bottom + box.height + 10 <= bottom ? rect.bottom + 4 : Math.max(top + 6, rect.top - box.height - 4)) + 'px';
      };
      if (immediate) show(); else timer = win.setTimeout(show, 300);
    }

    doc.addEventListener('pointerover', event => {
      if (event.pointerType !== 'mouse') return;
      const trigger = locate(event.target);
      if (trigger === pointer) return;
      pointer = trigger;
      if (trigger) render(trigger, false);
    }, options);
    doc.addEventListener('pointerout', event => {
      if (event.pointerType !== 'mouse' || !pointer?.contains(event.target) || pointer.contains(event.relatedTarget)) return;
      if (active?.trigger === pointer && pointer !== focused) hide();
      pointer = null;
    }, options);
    doc.addEventListener('focusin', event => {
      if (!event.target.matches?.(':focus-visible')) return;
      focused = locate(event.target);
      if (focused) render(focused, true);
    }, options);
    doc.addEventListener('focusout', () => {
      if (focused && active?.trigger === focused && focused !== pointer) hide();
      focused = null;
    }, options);
    doc.addEventListener('pointerdown', hide, options);
    doc.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, options);
    doc.addEventListener('scroll', hide, options);
    win.addEventListener('resize', hide, options);
    win.addEventListener('blur', hide, options);
    windows.set(doc, { hide, close() { hide(); handlers.abort(); } });
  }

  window.mdOverflowTip = (trigger, { target = trigger, text = () => trigger.textContent, shortened } = {}) => {
    overflow.set(trigger, { target, text, shortened });
  };
  window.mdTips = {
    attach,
    hide: doc => windows.get(doc)?.hide(),
    detach(doc) { windows.get(doc)?.close(); windows.delete(doc); }
  };
  attach(document);
})();
