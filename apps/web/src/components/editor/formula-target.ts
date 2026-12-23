import type { Node, Slice } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';

export type FormulaMode = 'inlineMath' | 'blockMath';
export type FormulaTarget = { from: number; to: number; type?: FormulaMode; originalLatex?: string; originalSlice?: Slice; deleted?: boolean };

/** Follow document changes without retargeting an edit to a surviving adjacent atom. */
export function mapFormulaTarget(target: FormulaTarget, transaction: Transaction): FormulaTarget {
  if (!transaction.docChanged) return target;
  if (target.type) {
    const mapped = transaction.mapping.mapResult(target.from, 1);
    return { ...target, from: mapped.pos, to: mapped.pos + 1, deleted: target.deleted || mapped.deleted };
  }
  const from = transaction.mapping.map(target.from, 1);
  const to = target.from === target.to ? from : Math.max(from, transaction.mapping.map(target.to, -1));
  return { ...target, from, to };
}

export function formulaTargetConflict(target: FormulaTarget, document: Node): 'deleted' | 'changed' | null {
  if (!target.type) return target.originalSlice && !document.slice(target.from, target.to).eq(target.originalSlice) ? 'changed' : null;
  const node = document.nodeAt(target.from);
  if (target.deleted || node?.type.name !== target.type) return 'deleted';
  return node.attrs.latex === target.originalLatex ? null : 'changed';
}
