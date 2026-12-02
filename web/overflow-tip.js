(() => {
  window.mdOverflowTip = (trigger, {target = trigger, text = () => trigger.textContent, shortened} = {}) => {
    function refresh() {
      const clipped = target.scrollWidth > target.clientWidth || target.scrollHeight > target.clientHeight;
      const label = (clipped || shortened?.()) && text();
      if (label) trigger.title = label;
      else clear();
    }
    function clear() {
      trigger.removeAttribute('title');
    }
    trigger.addEventListener('pointerenter', refresh);
    trigger.addEventListener('focus', refresh);
    trigger.addEventListener('pointerleave', clear);
    trigger.addEventListener('blur', clear);
  };
})();
