"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { centerTappedCaret } from "./mobile-viewport";

// These controls own their focus. Expanding the text toolbar between pointerdown and
// click can move the button away from the pointer, including after a portal closes.
const blockControls = '.voice-note, .page-database, .database-dialog, .code-block-heading, .code-picker';
const EditingContext = createContext(false);
export const useEditorEditing = () => useContext(EditingContext);

/** Keep focus-driven UI state outside the component that configures ProseMirror. */
export function EditingSurface({ editor, canEdit, children }: { editor: Editor | null; canEdit: boolean; children: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerSelecting = useRef(false);
  const focusedElement = useRef<EventTarget | null>(null);
  const tap = useRef<{ block: HTMLElement; x: number; y: number; started: number } | null>(null);
  const stopCentering = useRef<(() => void) | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const active = canEdit && editing;
  const cancelBlur = () => clearTimeout(blurTimer.current);

  useEffect(() => {
    const release = (event: PointerEvent) => {
      if (!pointerSelecting.current) return;
      clearTimeout(activationTimer.current);
      const point = tap.current;
      tap.current = null;
      const tapped = point && event.timeStamp - point.started < 350 && Math.hypot(event.clientX - point.x, event.clientY - point.y) <= 8;
      // Let click/tap and double-click word selection finish before expanding.
      // Listen on window so a drag selection can also end outside the editor.
      activationTimer.current = setTimeout(() => {
        activationTimer.current = undefined;
        pointerSelecting.current = false;
        if (canEdit && editor && !editor.isDestroyed) {
          const focused = Boolean(surface.current?.contains(document.activeElement) || focusedElement.current === document.activeElement);
          setEditing(focused);
          if (focused && tapped && editor.view.hasFocus()) stopCentering.current = centerTappedCaret(editor, point.block);
        }
      }, 250);
    };
    const cancel = () => {
      tap.current = null;
      pointerSelecting.current = false;
      clearTimeout(activationTimer.current);
      if (!surface.current?.contains(document.activeElement) && focusedElement.current !== document.activeElement) setEditing(false);
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', cancel, true);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', cancel, true);
      clearTimeout(blurTimer.current);
      clearTimeout(activationTimer.current);
      stopCentering.current?.();
      tap.current = null;
      pointerSelecting.current = false;
    };
  }, [editor, canEdit]);

  return <EditingContext.Provider value={active}>
    <div ref={surface} data-reading-extent="" className={`document-editor ${canEdit ? "" : "document-editor-readonly"} ${active ? "document-editor-editing" : ""}`}
      onPointerDownCapture={event => {
        tap.current = null;
        if (event.target instanceof Element && event.target.closest('.amate-application, ' + blockControls)) {
          if (event.target.closest('.amate-application')) { setEditing(false); stopCentering.current?.(); }
          clearTimeout(activationTimer.current);
          pointerSelecting.current = false;
          return;
        }
        if (event.button === 0 && canEdit && editor && !editor.isDestroyed && (editing || editor.view.dom.contains(event.target as Node))) {
          clearTimeout(activationTimer.current);
          pointerSelecting.current = true;
          const target = event.target;
          if (event.isPrimary && event.pointerType === 'touch' && (!editing || !editor.view.hasFocus()) &&
              target instanceof HTMLElement && target.isContentEditable && editor.view.dom.contains(target) &&
              !target.closest('a[href], button, input, select, textarea, summary')) {
            const block = target.closest<HTMLElement>('p, h1, h2, h3, h4, h5, h6, pre, li, td, th') ?? target;
            tap.current = { block, x: event.clientX, y: event.clientY, started: event.timeStamp };
          }
        }
      }}
      onFocusCapture={event => {
        cancelBlur();
        focusedElement.current = event.target;
        if (event.target.closest('.amate-application')) { setEditing(false); return; }
        if (canEdit && !pointerSelecting.current && editor && !editor.isDestroyed && editor.view.dom.contains(event.target) &&
          !event.target.closest(blockControls)) setEditing(true);
      }}
      onBlurCapture={() => {
        cancelBlur();
        // Safari can blur the text without focusing the clicked toolbar button.
        // Keep the controls in place until its action or dialog takes focus.
        if (pointerSelecting.current) return;
        // Focus events bubble through React portals too. A toolbar button, menu,
        // or owned dialog cancels this before an outside blur switches to reading.
        blurTimer.current = setTimeout(() => {
          if (!surface.current?.contains(document.activeElement) && focusedElement.current !== document.activeElement) {
            focusedElement.current = null;
            setEditing(false);
          }
        }, 0);
      }}>
      {children}
    </div>
  </EditingContext.Provider>;
}
