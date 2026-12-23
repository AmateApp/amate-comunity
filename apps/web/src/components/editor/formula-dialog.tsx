"use client";


import { useT } from "@/i18n/client";
import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { Editor } from '@tiptap/react';
import type { Node } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { isValidLatex, MAX_LATEX_BYTES } from '@amate/editor';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { changeBlock } from './block-history';
import { formulaTargetConflict, mapFormulaTarget, type FormulaMode, type FormulaTarget } from './formula-target';

const examples = [
  { label: 'Energía', latex: 'E = mc^2' },
  { label: 'Fracción', latex: '\\frac{a}{b}' },
  { label: 'Integral', latex: '\\int_{0}^{1} x^2\\,dx = \\frac{1}{3}' },
];

export type FormulaDialogHandle = { openFormula: () => void; editFormula: (node: Node, position: number) => void };

/** Dialog state stays outside the collaborative editor so typing never reconfigures its view. */
export function FormulaDialog({ editor, ref }: { editor: Editor; ref: Ref<FormulaDialogHandle> }) {
  const formulas = useFormulaDialog(editor);
  useImperativeHandle(ref, () => ({ openFormula: formulas.openFormula, editFormula: formulas.editFormula }), [formulas.openFormula, formulas.editFormula]);
  return formulas.ui;
}

function useFormulaDialog(editor: Editor) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<FormulaMode>('inlineMath');
  const [editing, setEditing] = useState(false);
  const [latex, setLatex] = useState('');
  const [error, setError] = useState('');
  const target = useRef<FormulaTarget | null>(null);
  const id = useId();

  useEffect(() => {
    if (!editor) return;
    const mapTarget = ({ transaction }: { transaction: Transaction }) => {
      const current = target.current;
      if (!current || !transaction.docChanged) return;
      target.current = mapFormulaTarget(current, transaction);
    };
    editor.on('transaction', mapTarget);
    return () => { editor.off('transaction', mapTarget); };
  }, [editor]);

  const openFormula = useCallback(() => {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    const { from, to } = editor.state.selection;
    target.current = { from, to, originalSlice: from < to ? editor.state.doc.slice(from, to) : undefined };
    setMode('inlineMath'); setEditing(false); setLatex(''); setError(''); setOpen(true);
  }, [editor]);

  const editFormula = useCallback((node: Node, position: number) => {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    const type = node.type.name;
    if (type !== 'inlineMath' && type !== 'blockMath') return;
    target.current = { from: position, to: position + node.nodeSize, type, originalLatex: String(node.attrs.latex) };
    editor.commands.setNodeSelection(position);
    setMode(type); setEditing(true); setLatex(String(node.attrs.latex)); setError(''); setOpen(true);
  }, [editor]);

  const close = useCallback(() => { setOpen(false); target.current = null; }, []);

  const save = () => {
    if (!editor || editor.isDestroyed || !editor.isEditable || !target.current) return;
    const value = latex.trim();
    if (!value) { setError(t("Escribe una fórmula antes de guardarla.")); return; }
    if (new TextEncoder().encode(value).length > MAX_LATEX_BYTES) { setError(t("La fórmula supera el límite de 8 KB.")); return; }
    if (mode === 'inlineMath' && /[\r\n]/.test(value)) { setError(t("Usa una sola línea o elige una fórmula en bloque.")); return; }
    if (!isValidLatex(value, mode)) { setError(t("Revisa el código LaTeX: omite los delimitadores $, usa \\$ para mostrar un dólar y evita una barra invertida suelta al final.")); return; }
    const current = target.current;
    const conflict = formulaTargetConflict(current, editor.state.doc);
    if (conflict === 'deleted') {
      setError(t("La fórmula original cambió o fue eliminada por otra persona. Cierra el diálogo y vuelve a abrirla para continuar."));
      return;
    }
    if (conflict === 'changed') {
      setError(current.type
        ? t("Otra persona cambió esta fórmula. Cierra el diálogo y vuelve a abrirla para editar la versión actual.")
        : t("El texto seleccionado cambió mientras escribías la fórmula. Cierra el diálogo y vuelve a seleccionarlo para continuar."));
      return;
    }
    let saved = false;
    try {
      saved = changeBlock(editor, () => current.type === 'inlineMath'
        ? editor.commands.updateInlineMath({ latex: value, pos: current.from })
        : current.type === 'blockMath'
          ? editor.commands.updateBlockMath({ latex: value, pos: current.from })
          : editor.commands.insertContentAt({ from: current.from, to: current.to }, { type: mode, attrs: { latex: value } }));
    } catch { /* A remote edit may have changed the insertion context. */ }
    if (saved) close();
    else setError(t("No se puede insertar la fórmula aquí. Selecciona otro lugar del documento e inténtalo de nuevo."));
  };

  const ui = <Dialog open={open} onOpenChange={value => { if (!value) close(); }} title={editing ? t("Editar fórmula") : t("Insertar fórmula")} description={t("Escribe una expresión científica con LaTeX.")} className="formula-dialog" onCloseAutoFocus={event => { event.preventDefault(); if (editor && !editor.isDestroyed) editor.commands.focus(); }}>
    <form onSubmit={event => { event.preventDefault(); save(); }}>
      {!editing ? <fieldset className="formula-modes">
        <legend className="field-label">{t("Presentación")}</legend>
        <label><input type="radio" name={`${id}-mode`} value="inlineMath" checked={mode === 'inlineMath'} onChange={() => { setMode('inlineMath'); setError(''); }} /><span>{t("En línea")}<small>{t("Dentro de un párrafo")}</small></span></label>
        <label><input type="radio" name={`${id}-mode`} value="blockMath" checked={mode === 'blockMath'} onChange={() => { setMode('blockMath'); setError(''); }} /><span>{t("En bloque")}<small>{t("En una línea independiente")}</small></span></label>
      </fieldset> : <p className="formula-help">{mode === 'inlineMath' ? t("Fórmula en línea") : t("Fórmula en bloque")}</p>}
      <label className="field-label" htmlFor={`${id}-latex`}>{t("Fórmula en LaTeX")}</label>
      <textarea id={`${id}-latex`} className="input formula-input" value={latex} onChange={event => { setLatex(event.target.value); setError(''); }} rows={4} maxLength={MAX_LATEX_BYTES} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="E = mc^2" aria-describedby={`${id}-help`} aria-invalid={!!error} required />
      <p id={`${id}-help`} className="formula-help">{t("Escribe solo la fórmula, sin los delimitadores $. También puedes escribir $fórmula$ o $$fórmula$$ directamente en el documento.")}</p>
      <div className="formula-examples" aria-label={t("Ejemplos de fórmulas")}><span>{t("Ejemplos:")}</span>{examples.map(example => <button key={t(example.label)} type="button" onClick={() => { setLatex(example.latex); setError(''); }}>{t(example.label)}</button>)}</div>
      {error && <p className="formula-error" role="alert">{t(error)}</p>}
      <div className="dialog-actions"><Button type="button" variant="ghost" onClick={close}>{t("Cancelar")}</Button><Button type="submit" disabled={!latex.trim()}>{editing ? t("Guardar fórmula") : t("Insertar fórmula")}</Button></div>
    </form>
  </Dialog>;

  return { openFormula, editFormula, ui };
}
