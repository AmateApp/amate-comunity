import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppWindow, ArrowUpRight, CircleAlert, FileText, Folder } from 'lucide-react';
import { hasRole } from '@amate/db/roles';
import { recordPath } from '@amate/editor';
import { useT } from '@/i18n/client';
import { deliveryChecks, type PublicScribaStep, type ScribaTurn } from '@/lib/scriba/activity';
import { FormatInkHighlighterIcon } from '@/components/highlights/format-ink-highlighter-icon';
import { request, type DocumentSummary } from '@/components/workspace/types';
import { NavigationBadge } from '@/components/workspace/navigation-badge';
import { Dialog } from '@/components/ui/dialog';
import { useApplicationPreview } from '../editor/applications/preview-context';
import type { DocumentIndex } from './activity';

const states = { verified: 'Verificado', pending: 'Pendiente', manual: 'Manual', blocked: 'Bloqueado' };
type Review = { title?: string; canUndo: boolean; conflict: boolean; undone: boolean; count?: number; changes: { name: string; before: string; current: string }[] };
const pagePath = (doc: DocumentSummary) => '/app?' + new URLSearchParams({ workspace: doc.workspaceId, document: doc.id });

function ResultCard({ step, doc, requestId }: { step: PublicScribaStep; doc: DocumentSummary; requestId: string }) {
  const t = useT(), router = useRouter(), preview = useApplicationPreview();
  const [review, setReview] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { application, change } = step;
  if (application && !hasRole(doc.role, 'editor')) return null;
  const Icon = step.highlight ? FormatInkHighlighterIcon : application ? AppWindow : doc.kind === 'folder' ? Folder : FileText;
  const title = application?.title || (change?.blockId || step.tool.endsWith('_task') ? change?.title : '') || doc.title;
  const linkLabel = t(doc.kind === 'folder' ? 'Abrir la carpeta {{title}}' : 'Abrir la página {{title}}', { title: doc.title });
  const action = step.highlight ? step.highlight.label : application ? 'Abrir aplicación' : change ? change.undone ? 'Cambio deshecho' : 'Ver cambios' : doc.kind === 'folder' ? 'Abrir carpeta' : 'Abrir documento';
  const session = preview?.session;
  const currentDraft = application && session?.target.applicationId === application.applicationId && session.target.draftId === application.draftId;
  const body = <><Icon size={21} aria-hidden="true"/><span><strong>{title}</strong><small>{t(action)}{currentDraft && session.phase === 'ready' && <> · {t('Lista para probar.')}</>}</small></span><ArrowUpRight size={19} aria-hidden="true"/></>;
  const target = { documentId: doc.id, blockId: change?.blockId ?? '' };
  const href = change?.blockId ? recordPath(doc.workspaceId, target) : pagePath(doc);
  const previewFailed = currentDraft && (session.phase === 'failed' || session.phase === 'unavailable');
  return <div>
    {application || change ? <button ref={button} type="button" data-open-draft={application ? true : undefined} className="scriba-result" onClick={() => {
      if (!application) { setReview(true); return; }
      preview?.follow({ ...application, token: crypto.randomUUID(), focus: true }, true);
      if (new URLSearchParams(window.location.search).get('document') !== doc.id) router.push(pagePath(doc));
    }}>{body}</button> : <Link className="scriba-result" prefetch={false} href={href}>{body}</Link>}
    {previewFailed && <p className="scriba-incomplete" role="status">{t(session.phase === 'failed' ? 'Error en la vista previa' : 'Vista previa no disponible')}</p>}
    {review && <ChangeDialog workspace={doc.workspaceId} step={step.id} requestId={requestId} name={title} close={() => setReview(false)} restoreFocus={() => button.current?.focus()}>
      <Link href={href} className="text-link">{linkLabel} <NavigationBadge label={doc.navigationLabel}/></Link>
      {!!change?.parts?.length && <details><summary>{t('Ver elementos')}</summary><ul>{change.parts.map((part, i) => <li key={i}>
        <Link href={recordPath(doc.workspaceId, target, part.kind === 'view' ? part.id : undefined, part.kind === 'row' ? part.id : undefined) +
          (part.kind === 'property' || part.kind === 'template' ? '&' + part.kind + '=' + encodeURIComponent(part.id) : '')}>{part.name}</Link>
      </li>)}</ul></details>}
    </ChangeDialog>}
  </div>;
}

export function Deliverables({ turn, documents, details = false }: { turn: ScribaTurn; documents: DocumentIndex; details?: boolean }) {
  const t = useT();
  const results = turn.steps.flatMap(step => {
    const id = step.highlight?.documentId ?? step.change?.documentId ?? step.createdDocumentId;
    const doc = id && documents.get(id);
    return step.state === 'done' && doc ? [{ step, doc }] : [];
  });
  const plans = turn.steps.flatMap(s => s.plan ? [s.plan] : []);
  const checks = deliveryChecks(turn.steps.filter(s => !s.target || documents.has(s.target.documentId)));
  // Automatic verification of a saved object already has its receipt card.
  const labels = new Set([...plans.flatMap(p => p.items), ...checks.keys()]);
  if (!details) for (const [label, { check, target }] of checks) {
    const covered = check?.status === 'verified' && !check.viewId && !check.propertyId && !check.rowId && !check.templateId &&
      results.some(({ doc, step }) => doc.id === target?.documentId && step.change?.blockId === target.blockId && step.change?.title === label);
    if (covered) labels.delete(label);
  }
  if (!results.length && !labels.size) return null;
  return <section className="scriba-deliverables" aria-label={t('Resultados')}>
    {results.map(({ step, doc }) => <ResultCard key={step.id} step={step} doc={doc} requestId={turn.requestId}/>)}
    {labels.size > 0 && <div className="scriba-checks">
      {details && plans.map((p, i) => p.convention && <p key={i}>{p.convention}</p>)}
      <ul>{Array.from(labels, label => {
        const step = checks.get(label), ref = step?.target, doc = ref && documents.get(ref.documentId), status = step?.check?.status ?? 'pending';
        const href = doc && ref ? ref.blockId ? recordPath(doc.workspaceId, { ...ref, blockId: ref.blockId }, step?.check?.viewId, step?.check?.rowId) + (step?.check?.templateId ? '&template=' + encodeURIComponent(step.check.templateId) : step?.check?.propertyId && !step.check.rowId ? '&property=' + encodeURIComponent(step.check.propertyId) : '') : pagePath(doc) : undefined;
        return <li key={label}>{href ? <Link href={href}>{label}</Link> : label}
          {(details || status !== 'verified') && <small>{t(states[status])}{step?.note && ' · ' + step.note}</small>}</li>;
      })}</ul>
    </div>}
  </section>;
}
function ChangeDialog({ workspace, step, requestId, name, children, close, restoreFocus }: { workspace: string; step: number; requestId: string; name: string; children: ReactNode; close: () => void; restoreFocus: () => void }) {
  const t = useT(), [data, setData] = useState<Review>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const url = '/api/workspaces/' + workspace + '/scriba';
  const reviewUrl = url + '?receipt=' + requestId + '&step=' + step;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError('');
    const controller = new AbortController();
    void request<Review>(reviewUrl, { signal: controller.signal }).then(setData).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [reviewUrl, attempt]);
  async function undo() {
    if (busy) return; setBusy(true); setError('');
    try { setData(await request<Review>(url + '?undo', { method: 'POST', body: JSON.stringify({ requestId, step }) })); window.dispatchEvent(new Event('amate-database')); window.dispatchEvent(new Event('amate-scriba-receipt')); }
    catch (cause) {
      setError((cause as Error).message);
      // A collaborator can edit after this comparison opened, or the first response can be lost.
      const current = await request<Review>(reviewUrl).catch(() => undefined);
      if (current) { setData(current); if (current.undone || current.conflict) setError(''); }
    } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }} onCloseAutoFocus={e => { e.preventDefault(); restoreFocus(); }} title={name} className="database-dialog"><div className="scriba-change-review">
    {children}
    {error && <p role="alert">{error} <button className="text-link" onClick={() => setAttempt(n => n + 1)}>{t('Reintentar')}</button></p>}{!data && !error && <p role="status">{t('Cargando…')}</p>}
    {data?.undone ? <p role="status">{t('Cambio deshecho')}</p> : data && <>
      {data.conflict && <p role="status"><CircleAlert size={14}/> {t('Hay cambios posteriores. Se conserva la versión actual.')}</p>}
      {data.changes.map((c, i) => <section key={i}><h3>{c.name}</h3><dl><dt>{t('Antes')}</dt><dd><pre>{c.before || '—'}</pre></dd><dt>{t('Ahora')}</dt><dd><pre>{c.current || '—'}</pre></dd></dl></section>)}
      {data.count !== undefined && data.count > data.changes.length && <small>{t('{{n}} de {{total}}', { n: data.changes.length, total: data.count })}</small>}
      {data.canUndo && <button type="button" className="button" disabled={busy} onClick={() => void undo()}>{t('Deshacer este cambio')}</button>}</>}
  </div></Dialog>;
}
