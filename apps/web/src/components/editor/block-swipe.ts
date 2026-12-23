import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { visibleEditorViewport } from './mobile-viewport';

const holdTime = 350;
const moveTolerance = 8;
const deleteDistance = 112;
const settleTime = 160;
const minimumHeight = 44;

// Animate the live block without changing the contenteditable DOM observed by ProseMirror.
function animateSlide(block: HTMLElement, panel: HTMLElement, from: number, to: number, duration: number, easing: string) {
  const timing = { duration, easing, fill: 'both' as const };
  const frames = [from, to].map(x => ({ translate: `${-x}px`, clipPath: `inset(0 0 0 ${x}px)` }));
  return [block.animate(frames, timing), panel.animate({ width: [`${from}px`, `${to}px`] }, timing)];
}

type Slide = { panel: HTMLElement; width: number; animations: Animation[] };

type Swipe = {
  identifier: number;
  x: number;
  y: number;
  started: number;
  pos: number;
  block: HTMLElement;
  fingerY: number;
  node: ProseMirrorNode;
  slide?: Slide;
  released?: boolean;
};
// The block margin also gives thin nodes (notably horizontal rules) a touch target.
function touchedBlock(content: HTMLElement, target: Element, touch: Touch) {
  let block: Element | null = target;
  while (block && block !== content && block.parentElement !== content) block = block.parentElement;
  if (block && block !== content) return block;
  const bounds = content.getBoundingClientRect();
  if (touch.clientX > bounds.right || touch.clientY < bounds.top || touch.clientY > bounds.bottom) return null;
  let nearest: Element | null = null;
  let gap = minimumHeight / 2;
  for (const child of content.children) {
    const rect = child.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const distance = Math.max(0, rect.top - touch.clientY, touch.clientY - rect.bottom);
    if (distance <= gap) { nearest = child; gap = distance; }
    if (!gap || rect.top > touch.clientY + gap) break;
  }
  return nearest;
}

export function useBlockSwipe(
  editor: Editor,
  surface: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  removeBlock: (pos: number) => boolean,
) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<'reveal' | 'armed' | null>(null);

  useEffect(() => {
    const root = surface.current;
    if (!enabled || !root) return;
    let swipe: Swipe | null = null;
    const layout = new ResizeObserver(positionPanel);

    function reset() {
      layout.disconnect();
      swipe?.slide?.animations.forEach(animation => animation.cancel());
      swipe = null;
      setPreview(null);
    }
    function start(event: TouchEvent) {
      if (swipe?.released) return;
      reset();
      if (event.touches.length !== 1 || editor.isDestroyed || !editor.isEditable ||
          !window.matchMedia('(pointer: coarse)').matches || !(event.target instanceof Element)) return;
      const content = editor.view.dom;
      const touch = event.touches[0];
      const block = touchedBlock(content, event.target, touch);
      if (!(block instanceof HTMLElement)) return;
      const index = Array.from(content.childNodes).indexOf(block);
      const pos = editor.view.posAtDOM(content, index);
      const node = editor.state.doc.nodeAt(pos);
      const dom = editor.view.nodeDOM(pos);
      if (!node || !dom || !block.contains(dom)) return;
      swipe = { identifier: touch.identifier, x: touch.clientX, y: touch.clientY, started: event.timeStamp, pos, node, block, fingerY: 0 };
    }
    function positionPanel() {
      const slide = swipe?.slide;
      if (!root || !swipe || !slide || swipe.released) return;
      const bounds = swipe.block.getBoundingClientRect();
      if (Math.abs(bounds.width - slide.width) > 1) return reset();
      const fullHeight = Math.max(minimumHeight, bounds.height);
      const blockTop = bounds.top - (fullHeight - bounds.height) / 2;
      const viewport = visibleEditorViewport();
      const viewBottom = viewport.top + viewport.height;
      const visibleTop = Math.max(blockTop, viewport.top);
      const visibleHeight = Math.min(blockTop + fullHeight, viewBottom) - visibleTop;
      if (visibleHeight <= 0) { slide.panel.style.height = '0px'; return; }
      // Reserve room for the icon and text when only the edge of the block is visible.
      const height = Math.min(viewport.height, Math.max(minimumHeight, visibleHeight));
      const top = Math.min(visibleTop, viewBottom - height);
      const labelY = fullHeight === height ? height / 2 : viewport.top + swipe.fingerY - top;
      const inset = Math.min(20, height / 2);
      slide.panel.style.top = (top - root.getBoundingClientRect().top) + 'px';
      slide.panel.style.height = height + 'px';
      slide.panel.style.setProperty('--swipe-label-y', Math.max(inset, Math.min(height - inset, labelY)) + 'px');
    }
    function show(current: Swipe) {
      const block = current.block;
      const panel = panelRef.current;
      if (!root || !panel || !block.contains(editor.view.nodeDOM(current.pos))) return;
      const bounds = block.getBoundingClientRect();
      if (bounds.width < 1 || bounds.height < 1) return;
      const right = Math.min(bounds.right, editor.view.dom.getBoundingClientRect().right);
      panel.style.right = (root.getBoundingClientRect().right - right) + 'px';
      const animations = animateSlide(block, panel, 0, bounds.width, bounds.width, 'linear');
      animations.forEach(animation => animation.pause());
      current.slide = { panel, width: bounds.width, animations };
      layout.observe(block);
      layout.observe(root);
    }
    function move(event: TouchEvent) {
      if (!swipe || swipe.released) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.identifier !== swipe.identifier) return reset();
      const distance = swipe.x - touch.clientX;
      const vertical = Math.abs(swipe.y - touch.clientY);
      if (!swipe.slide) {
        if (Math.max(Math.abs(distance), vertical) < moveTolerance) return;
        if (event.timeStamp - swipe.started < holdTime || distance <= vertical) return reset();
        show(swipe);
      }
      const slide = swipe.slide;
      if (!slide) return reset();
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      swipe.fingerY = touch.clientY - visibleEditorViewport().top;
      positionPanel();
      const offset = distance > vertical ? Math.min(distance, slide.width) : 0;
      slide.animations.forEach(animation => { animation.currentTime = offset; });
      const armed = distance >= deleteDistance && distance > vertical;
      setPreview(armed ? 'armed' : 'reveal');
    }
    function end(event: TouchEvent) {
      const current = swipe;
      if (current?.released) return;
      if (!current?.slide || event.touches.length) return reset();
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      const touch = Array.from(event.changedTouches).find(item => item.identifier === current.identifier);
      if (!touch) return reset();
      const distance = current.x - touch.clientX;
      const commit = distance >= deleteDistance && distance > Math.abs(current.y - touch.clientY);
      const finish = () => {
        if (swipe !== current) return;
        reset();
        if (commit && !editor.isDestroyed && editor.isEditable && editor.state.doc.nodeAt(current.pos)?.eq(current.node)) {
          removeBlock(current.pos);
        }
      };
      const slide = current.slide;
      const from = Number(slide.animations[0].currentTime);
      const to = commit ? slide.width : 0;
      if (from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
      current.released = true;
      slide.animations.forEach(animation => animation.cancel());
      slide.animations = animateSlide(current.block, slide.panel, from, to, settleTime, 'ease-out');
      void slide.animations[0].finished.then(finish, () => {});
    }
    function update({ transaction }: { transaction: Transaction }) {
      if (!swipe || !transaction.docChanged) return;
      const mapped = transaction.mapping.mapResult(swipe.pos, 1);
      if (mapped.deleted || !transaction.doc.nodeAt(mapped.pos)?.eq(swipe.node)) return reset();
      swipe.pos = mapped.pos;
      if (!swipe.block.contains(editor.view.nodeDOM(mapped.pos))) return reset();
      positionPanel();
    }
    function contextMenu(event: Event) {
      if (swipe && event.timeStamp - swipe.started >= holdTime) event.preventDefault();
    }

    root.addEventListener('touchstart', start, { passive: true, capture: true });
    root.addEventListener('touchmove', move, { passive: false, capture: true });
    root.addEventListener('touchend', end, { passive: false, capture: true });
    root.addEventListener('touchcancel', reset, true);
    root.addEventListener('contextmenu', contextMenu, true);
    window.addEventListener('scroll', positionPanel, { passive: true });
    window.addEventListener('resize', positionPanel);
    window.visualViewport?.addEventListener('scroll', positionPanel);
    window.visualViewport?.addEventListener('resize', positionPanel);
    editor.on('transaction', update);
    return () => {
      root.removeEventListener('touchstart', start, true);
      root.removeEventListener('touchmove', move, true);
      root.removeEventListener('touchend', end, true);
      root.removeEventListener('touchcancel', reset, true);
      root.removeEventListener('contextmenu', contextMenu, true);
      window.removeEventListener('scroll', positionPanel);
      window.removeEventListener('resize', positionPanel);
      window.visualViewport?.removeEventListener('scroll', positionPanel);
      window.visualViewport?.removeEventListener('resize', positionPanel);
      editor.off('transaction', update);
      reset();
    };
  }, [editor, surface, enabled, removeBlock]);

  return { panelRef, preview: enabled ? preview : null };
}
