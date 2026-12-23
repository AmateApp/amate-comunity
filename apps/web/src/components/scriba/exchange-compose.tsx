'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { exchangeApi } from '@/lib/scriba/exchanges/client';
import { intendedRecipients } from '@/lib/scriba/exchanges/intent';
import type { Change, ExchangeKind, Member, Thread } from '@/lib/scriba/exchanges/protocol';
import type { DocumentSummary } from '../workspace/types';
import { submitTurn } from './local-inference';

type Source = { title: string; kind: string; revision: number; parentId: string | null;
  sections: { id: string; title: string; markdown: string; hash: string }[] };
export type ComposeSeed = { peers?: string[]; kind: ExchangeKind; text: string; documentId?: string; thread?: Thread; prior?: Change; feedback?: string };
export type Composed = { kind: ExchangeKind; peers: string[]; text: string; documentId: string | null; change?: Change };
export function ExchangeCompose({ seed, members, documents, url, sending, onSubmit, onCancel }: {
  seed: ComposeSeed; members: Member[]; documents: DocumentSummary[]; url: string; sending: boolean;
  onSubmit: (data: Composed) => Promise<void>; onCancel: () => void;
}) {
  const t = useT();
  const [kind, setKind] = useState(seed.kind), [text, setText] = useState(seed.text);
  const [recipients, setRecipients] = useState(() => {
    const ids = seed.thread ? [seed.thread.peer.id] : seed.peers ?? intendedRecipients(seed.text, members);
    return seed.kind === 'proposal' && ids.length > 1 ? [] : ids;
  });
  const [multiple, setMultiple] = useState(recipients.length > 1 && recipients.length !== members.length);
  const [node, setNode] = useState(seed.documentId ?? ''), [source, setSource] = useState<Source>();
  const [mode, setMode] = useState<Change['type']>(seed.prior?.type ?? 'section'), [sectionId, setSectionId] = useState('');
  const [replacement, setReplacement] = useState(''), [dest, setDest] = useState('');
  const [drafting, setDrafting] = useState(false), [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const docs = documents.filter(d => !d.scribaMemoryEntry && (kind !== 'proposal' || d.role === 'admin' || d.role === 'editor'));
  useEffect(() => {
    let alive = true;
    setSource(undefined); setError('');
    if (node && kind === 'proposal') void exchangeApi<Source>(url, '?source=' + node).then(s => {
      if (!alive) return;
      setSource(s);
      const prior = seed.documentId === node ? seed.prior : undefined;
      const section = s.sections.find(x => prior?.type === 'section' && x.id === prior.sectionId) ?? s.sections[0];
      const selected = prior?.type ?? (s.kind === 'folder' ? 'rename' : 'section');
      setMode(selected); setSectionId(section?.id ?? ''); setDest(prior?.type === 'move' ? prior.parentId ?? '' : s.parentId ?? '');
      setReplacement(selected === 'rename' ? (prior?.type === 'rename' ? prior.title : s.title) : prior?.type === 'section' ? prior.markdown : section?.markdown ?? '');
    }).catch(e => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [node, url, kind, seed.prior, seed.documentId]);
  const section = source?.sections.find(s => s.id === sectionId);
  const patch: Change | undefined = kind !== 'proposal' || !source ? undefined :
    mode === 'section' && section ? { type: 'section', sectionId, expectedHash: section.hash, before: section.markdown, markdown: replacement } :
    mode === 'rename' ? { type: 'rename', before: source.title, expectedRevision: source.revision, title: replacement } :
    mode === 'move' ? { type: 'move', before: source.parentId, expectedRevision: source.revision, parentId: dest || null } : undefined;
  const changed = patch && (patch.type === 'section' ? patch.markdown !== patch.before : patch.type === 'rename' ? patch.title.trim() && patch.title !== patch.before : patch.parentId !== patch.before);
  const ready = recipients.length && text.trim() && (kind !== 'proposal' || (changed && recipients.length === 1));
  async function draft() {
    if (!section) return;
    const controller = new AbortController(); active.current = controller; setDrafting(true); setError('');
    try {
      const answer = await submitTurn<{ answer: string }>(url.replace(/\/exchanges$/, ''), {
        requestId: crypto.randomUUID(), question: text.trim(), documentId: node,
        reviewDraft: { sectionId: section.id, expectedHash: section.hash, feedback: seed.feedback,
          previousMarkdown: replacement !== section.markdown ? replacement : undefined },
      }, controller.signal, () => {});
      if (!controller.signal.aborted) setReplacement(answer.answer);
    } catch (e) { if (!controller.signal.aborted) setError((e as Error).message); }
    finally { if (!controller.signal.aborted) setDrafting(false); }
  }
  return <form className="exchange-form" onSubmit={async e => {
    e.preventDefault(); if (!ready || sending || drafting) return;
    try { await onSubmit({ kind, peers: recipients, text: text.trim(), documentId: node || null, change: patch }); }
    catch (e) { setError((e as Error).message); }
  }}>
    <fieldset disabled={sending || drafting}>
    {!seed.thread && <><label>{t('Tipo de mensaje')}<select className="input" value={kind} onChange={e => { const k = e.target.value as ExchangeKind; setKind(k); if (k === 'proposal') { setRecipients(r => r.slice(0, 1)); setMultiple(false); } }}>
      <option value="message">{t('Mensaje')}</option><option value="request">{t('Encargo')}</option><option value="proposal">{t('Propuesta de cambio')}</option>
    </select></label>
    <label>{t('Destinatario')}<select className="input" value={multiple ? 'subset' : recipients.length > 1 ? '*' : recipients[0] ?? ''} onChange={e => {
      const value = e.target.value; setMultiple(value === 'subset');
      if (value !== 'subset') setRecipients(value === '*' ? members.map(m => m.id) : [value]);
    }}>
      <option value="" disabled>{t('Elige a una persona')}</option>{kind !== 'proposal' && members.length > 1 && <option value="*">{t('Todo el espacio')}</option>}
      {kind !== 'proposal' && members.length > 1 && <option value="subset">{t('Elegir varias personas')}</option>}
      {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    {multiple && <fieldset className="exchange-recipients"><legend className="sr-only">{t('Elegir varias personas')}</legend>{members.map(m =>
      <label key={m.id}><input type="checkbox" checked={recipients.includes(m.id)} onChange={e => { const checked = e.target.checked; setRecipients(v => checked ? [...v, m.id] : v.filter(id => id !== m.id)); }}/>{m.name}</label>)}</fieldset>}</>}
    {!seed.thread && <label>{t('Página o carpeta')}<select className="input" value={node} onChange={e => setNode(e.target.value)}>
      <option value="">{t(kind === 'proposal' ? 'Elige un elemento' : 'Sin documento')}</option>{docs.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}</select></label>}
    {seed.feedback && <p className="exchange-prompt">{t('Comentario de {{peer}}', { peer: seed.thread?.peer.name ?? '' })}<br/>{seed.feedback}</p>}
    <label>{t(kind === 'proposal' ? 'Resumen del cambio' : 'Mensaje para enviar')}<textarea className="input" required maxLength={4000} value={text} onChange={e => setText(e.target.value)} /></label>
    {kind === 'proposal' && source && <>
      <label>{t('Cambio solicitado')}<select className="input" value={mode} onChange={e => { const m = e.target.value as Change['type']; setMode(m); setReplacement(m === 'rename' ? source.title : section?.markdown ?? ''); }}>
        {source.kind === 'page' && <option value="section">{t('Editar sección')}</option>}<option value="rename">{t('Renombrar')}</option><option value="move">{t('Mover')}</option></select></label>
      {mode === 'section' && <label>{t('Sección')}<select className="input" value={sectionId} onChange={e => { setSectionId(e.target.value); setReplacement(source.sections.find(s => s.id === e.target.value)?.markdown ?? ''); }}>
        {source.sections.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
      {mode === 'move' ? <label>{t('Destino')}<select className="input" value={dest} onChange={e => setDest(e.target.value)}><option value="">{t('Raíz del espacio')}</option>
        {docs.filter(d => d.id !== node).map(d => <option key={d.id} value={d.id}>{d.title}</option>)}</select></label> :
        <><details><summary>{t('Antes')}</summary><pre>{mode === 'rename' ? source.title : section?.markdown}</pre></details>
        <label>{t('Después')}<textarea aria-label={t('Después')} className="input" rows={mode === 'section' ? 5 : 1} maxLength={mode === 'section' ? 100000 : 200} value={replacement} onChange={e => setReplacement(e.target.value)} /></label></>}
      {section && mode === 'section' && <><small>{t(seed.feedback || replacement !== section.markdown ? 'Tu modelo recibirá el resumen, la sección y el borrador con los comentarios que aparecen aquí.' : 'Tu modelo recibirá el resumen y esta sección al preparar el borrador.')}</small><button type="button" className="button ghost" disabled={!text.trim()} onClick={() => void draft()}>{t(drafting ? 'Preparando el borrador…' : 'Preparar borrador con mi Ambar')}</button></>}
    </>}
    </fieldset>
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    <div className="exchange-actions"><button type="button" className="button ghost" onClick={onCancel}>{t('Volver')}</button>
    <button type="submit" className="button" disabled={!ready || drafting || sending}>{t(seed.thread?.kind === 'request' ? 'Aplicar mi mejora' : kind === 'proposal' ? 'Enviar propuesta' : 'Enviar mensaje')}</button></div>
  </form>;
}
