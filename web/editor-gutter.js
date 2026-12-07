(function (global) {
  'use strict';
  const storageKey = 'md2pdf.editor.gutters';
  function resolveVisible(saved) { return saved === 'shown'; }
  global.mdEditorGutterHelpers = { resolveVisible };
  const doc = global.document;
  if (!doc) return;
  const panel = doc.querySelector('.editor-panel');
  const footer = panel && panel.querySelector('.editor-footer');
  if (!footer) return;
  let visible = false;
  try { visible = resolveVisible(global.localStorage.getItem(storageKey)); } catch (_) { /* Storage may be unavailable in private contexts. */ }
  const button = doc.createElement('button');
  button.id = 'editor-gutter-toggle';
  button.className = 'editor-gutter-toggle';
  button.type = 'button';
  button.append(global.mdUi.icon(doc, 'lines'));
  footer.prepend(button);
  function apply() {
    panel.classList.toggle('editor-gutters-hidden', !visible);
    button.setAttribute('aria-pressed', String(visible));
    const label = visible ? '隐藏行号' : '显示行号';
    button.setAttribute('aria-label', label);
    button.title = label;
    if (global.mdEditor && global.mdEditor.requestMeasure) global.mdEditor.requestMeasure();
  }
  button.addEventListener('click', function () {
    visible = !visible;
    try { global.localStorage.setItem(storageKey, visible ? 'shown' : 'hidden'); } catch (_) { /* Keep the current session choice even without storage. */ }
    apply();
  });
  doc.addEventListener('md-editor-ready', apply);
  apply();
})(typeof globalThis !== 'undefined' ? globalThis : this);
