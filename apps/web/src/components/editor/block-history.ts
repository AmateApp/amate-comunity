import type { Editor } from '@tiptap/react';
import { yUndoPluginKey } from '@tiptap/y-tiptap';

/** Keep a block action separate from typing and adjacent actions in Yjs undo. */
export function changeBlock(editor: Editor, action: () => boolean): boolean {
  const undoManager = yUndoPluginKey.getState(editor.state)?.undoManager;
  undoManager?.stopCapturing();
  try { return action(); }
  finally { undoManager?.stopCapturing(); }
}
