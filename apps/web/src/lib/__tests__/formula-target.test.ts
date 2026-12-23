import { describe, expect, it } from 'vitest';
import { EditorState } from '@tiptap/pm/state';
import { documentSchema } from '@amate/editor';
import { formulaTargetConflict, mapFormulaTarget, type FormulaMode, type FormulaTarget } from '../../components/editor/formula-target';

function identicalFormulas(type: FormulaMode) {
  const formula = () => documentSchema.nodes[type]!.create({ latex: 'x' });
  const doc = documentSchema.nodes.doc!.create(null, type === 'inlineMath'
    ? documentSchema.nodes.paragraph!.create(null, [formula(), formula()])
    : [formula(), formula()]);
  const from = type === 'inlineMath' ? 1 : 0;
  const target: FormulaTarget = { from, to: from + 1, type, originalLatex: 'x' };
  return { state: EditorState.create({ schema: documentSchema, doc }), target };
}

describe('formula edit targets during collaborative changes', () => {
  it.each(['inlineMath', 'blockMath'] as const)('does not retarget a deleted %s to an identical adjacent formula', type => {
    const { state, target } = identicalFormulas(type);
    const deletion = state.tr.delete(target.from, target.to);
    const mapped = mapFormulaTarget(target, deletion);
    // The next formula now occupies the old position with the same type and LaTeX.
    expect(deletion.doc.nodeAt(mapped.from)?.type.name).toBe(type);
    expect(deletion.doc.nodeAt(mapped.from)?.attrs.latex).toBe('x');
    expect(formulaTargetConflict(mapped, deletion.doc)).toBe('deleted');
    // A later transaction must not make the deleted target eligible for saving again.
    const later = EditorState.create({ schema: documentSchema, doc: deletion.doc }).tr.setNodeMarkup(mapped.from, undefined, { latex: 'x' });
    expect(formulaTargetConflict(mapFormulaTarget(mapped, later), later.doc)).toBe('deleted');
  });

  it.each(['inlineMath', 'blockMath'] as const)('preserves the targeted %s when the formula immediately before it is deleted', type => {
    const { state, target } = identicalFormulas(type);
    const second = { ...target, from: target.from + 1, to: target.to + 1 };
    const deletion = state.tr.delete(target.from, target.to);
    expect(formulaTargetConflict(mapFormulaTarget(second, deletion), deletion.doc)).toBeNull();
  });

  it('keeps the original formula editable when unrelated text moves its position', () => {
    const { state, target } = identicalFormulas('inlineMath');
    const insertion = state.tr.insertText('Prefijo ', 1);
    const mapped = mapFormulaTarget(target, insertion);
    expect(mapped.from).toBeGreaterThan(target.from);
    expect(formulaTargetConflict(mapped, insertion.doc)).toBeNull();
  });

  it('detects a collaborator changing the targeted formula before it is saved', () => {
    const { state, target } = identicalFormulas('inlineMath');
    const update = state.tr.setNodeAttribute(target.from, 'latex', 'y');
    expect(formulaTargetConflict(mapFormulaTarget(target, update), update.doc)).toBe('changed');
  });

  it('protects unseen remote text inserted into the selection a new formula would replace', () => {
    const doc = documentSchema.nodes.doc!.create(null, documentSchema.nodes.paragraph!.create(null, documentSchema.text('Antes objetivo después')));
    const state = EditorState.create({ schema: documentSchema, doc });
    const from = 1 + 'Antes '.length;
    const to = from + 'objetivo'.length;
    const target: FormulaTarget = { from, to, originalSlice: doc.slice(from, to) };
    expect(formulaTargetConflict(target, doc)).toBeNull();
    const insertion = state.tr.insertText(' remoto ', from + 3);
    const mapped = mapFormulaTarget(target, insertion);
    expect(insertion.doc.textBetween(mapped.from, mapped.to)).toContain(' remoto ');
    expect(formulaTargetConflict(mapped, insertion.doc)).toBe('changed');
  });
});
