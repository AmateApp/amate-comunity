import type { Editor } from '@tiptap/react';

// DOM rectangles are measured from the origin at scrollY. On iOS the keyboard can pan
// both pageTop and scrollY, even while visualViewport.offsetTop is nonzero.
export function visibleEditorViewport() {
  const viewport = window.visualViewport;
  return { top: viewport ? viewport.pageTop - window.scrollY : 0, height: viewport?.height ?? window.innerHeight };
}

export function centerTappedCaret(editor: Editor, block: HTMLElement) {
  const events = new AbortController();
  const options = { signal: events.signal, passive: true };
  let pending: ReturnType<typeof setTimeout>;
  function center() {
    const selection = window.getSelection();
    if (editor.isDestroyed || !editor.view.hasFocus() || !selection?.isCollapsed || !block.contains(selection.focusNode)) return;
    const caret = editor.view.coordsAtPos(editor.state.selection.head);
    const viewport = visibleEditorViewport();
    const delta = (caret.top + caret.bottom) / 2 - (viewport.top + viewport.height / 2);
    if (Math.abs(delta) > 2) window.scrollBy({ top: delta, behavior: 'instant' });
  }
  function schedule() {
    // Measure after the toolbar reflows and the keyboard's pan and resize events settle.
    clearTimeout(pending);
    pending = setTimeout(center, 80);
  }
  function stop() {
    events.abort();
    layout.disconnect();
    clearTimeout(pending);
    clearTimeout(settle);
  }
  const layout = new ResizeObserver(schedule);
  layout.observe(editor.view.dom.closest('.document-editor') ?? block);
  const settle = setTimeout(stop, 1100);
  window.visualViewport?.addEventListener('resize', schedule, options);
  window.visualViewport?.addEventListener('scroll', schedule, options);
  window.addEventListener('resize', schedule, options);
  window.addEventListener('scroll', schedule, options);
  for (const event of ['pointerdown', 'beforeinput', 'keydown']) {
    window.addEventListener(event, stop, { ...options, capture: true });
  }
  schedule();
  return stop;
}
