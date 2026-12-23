import type { Command } from '@tiptap/pm/state';
import { NodeSelection } from '@tiptap/pm/state';

/** Move one whole top-level block in a single, undoable collaboration transaction. */
export function moveBlock(from: number, destination: number): Command {
  return (state, dispatch) => {
    if (!Number.isInteger(from) || !Number.isInteger(destination) || from < 0 || destination < 0 || from >= state.doc.content.size || destination > state.doc.content.size) return false;
    if (state.doc.resolve(from).depth !== 0 || state.doc.resolve(destination).depth !== 0) return false;
    const node = state.doc.nodeAt(from);
    if (!node || destination >= from && destination <= from + node.nodeSize) return false;
    if (dispatch) {
      const transaction = state.tr.delete(from, from + node.nodeSize);
      const target = transaction.mapping.map(destination);
      transaction.insert(target, node).setSelection(NodeSelection.create(transaction.doc, target));
      dispatch(transaction.setMeta('uiEvent', 'drop').scrollIntoView());
    }
    return true;
  };
}

export function adjacentBlockPosition(doc: import('@tiptap/pm/model').Node, from: number, direction: -1 | 1): number | null {
  let result: number | null = null;
  doc.forEach((node, offset) => {
    if (direction === -1 && offset < from) result = offset;
    if (direction === 1 && offset === from && offset + node.nodeSize < doc.content.size) {
      const next = doc.nodeAt(offset + node.nodeSize);
      if (next) result = offset + node.nodeSize + next.nodeSize;
    }
  });
  return result;
}
