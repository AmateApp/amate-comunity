'use client';

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Check, CircleAlert, LayoutGrid, MessageCircle, Pencil, Users } from 'lucide-react';
import { DocumentApplication, decodeAppRef } from '@amate/editor';
import type { AppDescription, AppRef, AppSnapshot } from '@amate/editor/application';
import type { ApplicationRuntime } from '@/lib/applications/config';
import { request } from '../../workspace/types';
import { clientLocale, useT } from '@/i18n/client';
import { Button } from '../../ui/button';
import { AmateAgentMotion } from '../../brand-motion';
import { appCall, applicationPlayer } from './instance';
import { showApplicationBlock, useApplicationPreview, type PreviewPhase, type PreviewTarget } from './preview-context';
import { ApplicationEmpty } from './application-empty';
import { ApplicationMenu } from './application-menu';
import { ApplicationSurface, InlineApplicationStatus } from './application-surface';
import type { Admission } from './slots';
import './application.css';

type Description = AppDescription & { runtime: ApplicationRuntime | null };
type Run = { phase: Admission | 'idle' | 'invited' | 'stopped' | 'compiled' | 'capacity' | 'ready' | 'opened' | 'failed'; source?: string; message?: string; diagnostic?: 'compile' | 'preview'; previous?: boolean };
const idle: Run = { phase: 'idle' };

function ApplicationNode({ editor, node, extension }: NodeViewProps) {
  const t = useT();
  let ref: AppRef;
  try { ref = decodeAppRef(node.attrs.reference); }
  catch { return <NodeViewWrapper contentEditable={false} role="alert">{t('Referencia de aplicación no válida.')}</NodeViewWrapper>; }
  const documentId: string = extension.options.documentId;
  return <NodeViewWrapper data-block-id={node.attrs.blockId} contentEditable={false}>
    {documentId ? <ApplicationPanel key={documentId + '/' + node.attrs.blockId}
      documentId={documentId} blockId={node.attrs.blockId} reference={ref} editable={editor.isEditable}
      ambar={!!editor.view.dom.closest('[data-ambar-workspace]')} /> : <strong>{ref.title}</strong>}
  </NodeViewWrapper>;
}

function ApplicationPanel({ documentId, blockId, reference, editable, ambar }: {
  documentId: string; blockId: string; reference: AppRef; editable: boolean; ambar: boolean;
}) {
  const t = useT(), { applicationId, versionId } = reference, tabsId = useId();
  const preview = useApplicationPreview(), target = preview?.session?.target;
  const [standalone, setStandalone] = useState<PreviewTarget>();
  const intent = editable ? (ambar ? target?.documentId === documentId && target.blockId === blockId ? target : undefined : standalone) : undefined;
  const editing = !!intent;
  const [info, setInfo] = useState<Description>();
  const [missing, setMissing] = useState(false), [error, setError] = useState('');
  const [tab, setTab] = useState<'preview' | 'code'>('preview'), [code, setCode] = useState<AppSnapshot>();
  const [run, setRun] = useState<Run>(idle), runRef = useRef(run);
  const [busy, setBusy] = useState(false), working = useRef(false);
  const stoppedApplication = useRef<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const player = useRef<ReturnType<typeof applicationPlayer> | null>(null);
  const joinedVersion = useRef<string | null>(null);
  const playingConsent = useRef(false);
  const tracking = useRef(intent), report = preview?.report;
  useLayoutEffect(() => { tracking.current = intent; }, [intent]);
  const phase = useCallback((value: PreviewPhase) => {
    if (tracking.current) report?.(tracking.current.token, value);
  }, [report]);
  const changeRun = useCallback((next: Run) => { runRef.current = next; setRun(next); }, []);
  useLayoutEffect(() => {
    const instance = applicationPlayer(container.current!);
    player.current = instance;
    joinedVersion.current = null;
    changeRun(!editing && applicationId && stoppedApplication.current === applicationId ? { phase: 'stopped' } : idle);
    setTab('preview'); setError('');
    return () => { instance.stop(); player.current = null; };
  }, [documentId, applicationId, editing, changeRun]);
  const play = useCallback((current: Description, draft: boolean, restart = false) => {
    const draftId = draft ? current.draftId : undefined;
    const source = draftId ?? versionId ?? applicationId;
    if (!applicationId || !source || !current.runtime || current.versionId !== versionId || (draft && !draftId)) return;
    if (joinedVersion.current !== versionId) joinedVersion.current = null;
    if (!draft && current.canCollaborate && !joinedVersion.current) {
      player.current?.stop();
      changeRun({ phase: 'invited' });
      return;
    }
    if (!restart && runRef.current.source === source) {
      const currentPhase = runRef.current.phase;
      if (currentPhase === 'ready' || currentPhase === 'opened' || currentPhase === 'failed') phase(currentPhase);
      return;
    }
    playingConsent.current = !draft && current.consent;
    setError('');
    let compileFailed = false;
    player.current?.open({ runtime: current.runtime, documentId, applicationId, versionId, draftId,
      collaborative: !draft && current.canCollaborate,
      title: (draft && current.draftTitle) || reference.title, height: reference.height, consent: !draft && current.consent }, {
      scheduled(status) {
        changeRun({ phase: status, source });
        if (status === 'loading') phase('loading');
      },
      ready(rendered) {
        const status = rendered ? 'ready' : 'opened'; changeRun({ phase: status, source }); phase(status);
      },
      error(message, stage, previous) {
        changeRun({ phase: 'failed', source, message, diagnostic: stage ?? (compileFailed ? 'compile' : undefined), previous }); phase('failed');
      },
      waitingForSlot(waiting) { changeRun({ phase: waiting ? 'capacity' : 'compiled', source }); },
      compiled(id, messages) {
        compileFailed = messages.length > 0;
        if (!compileFailed) { changeRun({ phase: 'compiled', source }); phase('compiled'); }
        void appCall(documentId, { action: 'report', applicationId, draftId: id, messages }).catch(() => {
          // A newer snapshot may already own the server's diagnostics.
        });
      },
    });
  }, [applicationId, documentId, versionId, reference.title, reference.height, changeRun, phase]);
  const describeSequence = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!applicationId) return;
    const sequence = ++describeSequence.current;
    try {
      const next = await appCall<Description>(documentId, { action: 'describe', applicationId }, signal);
      if (signal?.aborted || sequence !== describeSequence.current || next.versionId !== versionId) return;
      setMissing(false); setInfo(next);
      return next;
    } catch (cause) {
      if (signal?.aborted || sequence !== describeSequence.current) return;
      const status = (cause as { status?: number }).status;
      if (status === 404 || status === 403 || status === 401) {
        joinedVersion.current = null; player.current?.stop(); changeRun(idle); setInfo(undefined); setCode(undefined);
        setMissing(status === 404); phase('unavailable');
      }
      setError((cause as Error).message);
    }
  }, [applicationId, documentId, versionId, phase, changeRun]);
  const receive = useEffectEvent((next: Description) => {
    if (!next.runtime || (editing && !next.draftId)) { player.current?.stop(); changeRun(idle); }
    if (intent && next.draftId && applicationId) {
      preview?.reviewed(intent.token, { applicationId, draftId: next.draftId, title: next.draftTitle || reference.title, versionId: next.versionId });
      if (!intent.paused) play(next, true);
    } else if (!editing && stoppedApplication.current !== applicationId) {
      play(next, false, playingConsent.current !== next.consent);
    }
  });
  useEffect(() => {
    const ac = new AbortController();
    const update = () => { void refresh(ac.signal).then(next => { if (next && !ac.signal.aborted) receive(next); }); };
    update();
    window.addEventListener('amate-applications-changed', update);
    window.addEventListener('focus', update);
    return () => { ac.abort(); window.removeEventListener('amate-applications-changed', update); window.removeEventListener('focus', update); };
  }, [refresh, intent?.token, editing]);
  useEffect(() => {
    if (!intent?.focus) return;
    const frame = requestAnimationFrame(() => showApplicationBlock(blockId, true));
    return () => cancelAnimationFrame(frame);
  }, [blockId, intent?.focus, intent?.token]);
  const draftId = info?.versionId === versionId ? info.draftId : undefined;
  useEffect(() => {
    setCode(undefined);
    if (tab !== 'code' || !editing || !applicationId || !draftId) return;
    const ac = new AbortController();
    void appCall<AppSnapshot>(documentId, { action: 'draft', applicationId }, ac.signal).then(next => {
      if (ac.signal.aborted) return;
      if (next.draftId === draftId) setCode(next);
    }).catch(cause => { if (!ac.signal.aborted) setError(cause.message); });
    return () => ac.abort();
  }, [tab, editing, applicationId, documentId, draftId]);

  const title = reference.title;
  function follow(selection: PreviewTarget) {
    if (ambar) preview?.follow(selection, true); else setStandalone(selection);
  }
  function openChat(prompt?: string, submit = false) {
    window.dispatchEvent(new CustomEvent('amate-edit-application', { detail: { documentId, blockId, prompt, submit } }));
  }
  function edit(prompt?: string, submit = false) {
    follow({ token: crypto.randomUUID(), documentId, blockId, applicationId: missing ? null : applicationId, versionId,
      draftId: missing ? undefined : info?.draftId, title: info?.draftTitle || reference.title });
    if (ambar) openChat(prompt, submit);
  }
  function close() {
    setStandalone(undefined);
    if (ambar) {
      preview?.clear();
      window.dispatchEvent(new Event('amate-close-application'));
    }
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-block-id="' + CSS.escape(blockId) + '"] [data-app-edit]')?.focus({ preventScroll: true });
    });
  }
  async function perform(work: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setError('');
    try { await work(); } catch (cause) { setError((cause as Error).message); }
    finally { working.current = false; setBusy(false); }
  }
  const repair = () => void perform(async () => {
    if (run.diagnostic && run.message && applicationId && draftId) {
      await appCall(documentId, { action: 'report', applicationId, draftId, phase: run.diagnostic, messages: [run.message.slice(0, 600)] });
    }
    openChat(t('Revisa los diagnósticos de esta aplicación y corrige el error.'), true);
  });
  const collaborative = info?.versionId === versionId && info.canCollaborate;
  const active = run.phase !== 'invited' && run.phase !== 'idle' && run.phase !== 'stopped' && (run.phase !== 'failed' || run.previous);
  const preparing = run.phase === 'loading' || run.phase === 'compiled';
  const empty = !applicationId || missing;
  const generating = editing && preview?.generating;
  const open = () => void perform(async () => {
    const instance = player.current;
    const next = await refresh();
    if (!next || player.current !== instance) return;
    if (!editing) stoppedApplication.current = null;
    play(next, editing, true);
  });
  const join = () => {
    if (!info || info.versionId !== versionId || !info.canCollaborate || editing) return;
    joinedVersion.current = versionId;
    stoppedApplication.current = null;
    play(info, false, true);
  };
  const stop = () => {
    joinedVersion.current = null;
    describeSequence.current++;
    if (!editing) stoppedApplication.current = applicationId;
    player.current?.stop(); changeRun({ phase: 'stopped' }); phase('stopped');
  };
  const inline = !editing && !empty;
  const inlineLoading = inline && (!info || !!info.runtime) && !error && (run.phase === 'idle' || preparing || run.phase === 'queued');
  let standby: ReactNode = null;
  if (info && !info.runtime) {
    standby = <p role="status">{t('La ejecución de aplicaciones no está configurada.')}</p>;
  } else if ((editing ? draftId : applicationId) && info?.runtime) {
    if (!editing && collaborative && (run.phase === 'invited' || run.phase === 'stopped')) {
      standby = <div className="application-join">
        <p>{t('Al participar, la aplicación puede compartir tus aportaciones con otras personas que tengan acceso a esta página. No introduzcas contraseñas ni PIN.')}</p>
        <Button size="sm" disabled={busy} onClick={join}>{t('Participar')}</Button>
      </div>;
    } else if (run.phase === 'failed' || run.phase === 'stopped' || intent?.paused) {
      standby = <Button size="sm" variant="outline" disabled={busy} onClick={open}>{t(run.phase === 'failed' ? 'Reintentar' : 'Reanudar aplicación')}</Button>;
    }
  } else if (!empty || !editable || !ambar || editing) {
    standby = <p>{t(editing && empty ? 'Describe la aplicación en la conversación.' : empty && editable && !ambar ? 'Los miembros del espacio pueden crear la aplicación con Ambar.' : empty ? 'Este bloque aún no contiene una aplicación.' : 'Cargando aplicación…')}</p>;
  }
  const status = generating ? empty ? 'Creando aplicación…' : 'Actualizando…' : preparing ? 'Preparando vista previa…' :
    editing && run.phase === 'ready' ? 'Lista para probar.' : '';
  return <ApplicationSurface label={t('Aplicación de Amate')} inline={inline} expandable={!empty} onEscape={editing ? close : undefined}>{(expand, collapse) => <>
    {empty && !editing && editable && ambar ? <ApplicationEmpty create={prompt => edit(prompt, true)} busy={busy}
      insert={pattern => void perform(async () => {
        const { applicationPattern } = await import('@/lib/applications/patterns');
        const { revision } = await request<{ revision: string }>('/api/documents/' + encodeURIComponent(documentId), { cache: 'no-store' });
        await appCall(documentId, { action: 'create', targetBlockId: blockId, source: applicationPattern(pattern, clientLocale()),
          expectedRevision: revision, operationId: crypto.randomUUID() });
      })}/> : <>
      <header className="application-header">{collaborative ? <Users size={17} aria-label={t('Aplicación colaborativa')}/> : <LayoutGrid size={17} aria-hidden="true"/>}<strong>{title}</strong>
        <span className="application-spacer"/>
        {!editing && editable && !empty && <Button size="sm" variant="ghost" data-app-edit onClick={() => { collapse(); edit(); }}><Pencil size={14}/>{t('Editar')}</Button>}
        {expand}
        {info && !empty && <ApplicationMenu info={info} active={!!active} restart={active ? open : undefined}
          stop={stop}
          consent={!editing && versionId && info.runtime && info.canPersist ? enabled => void perform(async () => {
            const instance = player.current;
            await appCall(documentId, { action: 'consent', applicationId: applicationId!, versionId, enabled });
            const next = await refresh();
            if (next && instance === player.current && stoppedApplication.current !== applicationId) play(next, false, playingConsent.current !== next.consent);
          }) : undefined}/>}
      </header>
      {editing && <div className="application-tabbar">
        <div role="tablist" aria-label={t('Edición de aplicación')}>{(['preview', 'code'] as const).map(value =>
          <button key={value} type="button" role="tab" id={tabsId + value} aria-controls={tabsId + value + '-panel'} aria-selected={tab === value}
            tabIndex={tab === value ? 0 : -1} onClick={() => setTab(value)} onKeyDown={event => {
              if (!['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'preview' : event.key === 'End' ? 'code' : value === 'preview' ? 'code' : 'preview';
              setTab(next); document.getElementById(tabsId + next)?.focus({ preventScroll: true });
            }}>{t(value === 'preview' ? 'Vista previa' : 'Código')}</button>)}</div>
        {ambar && <button type="button" className="application-chat-toggle" onClick={() => { collapse(); openChat(); }}><MessageCircle size={15}/>{t('Ambar')}</button>}
      </div>}
    </>}
    {editing && collaborative && <p className="application-inline-status">{t('La vista previa está aislada. Cierra la edición y pulsa Participar para conectarte con otras personas.')}</p>}
    {run.phase === 'capacity' && <div className="application-capacity">
      <p role="status">{t('Todos los cupos están en uso. Puedes detener otra aplicación o reemplazar esta vista previa.')}</p>
      <Button size="sm" variant="outline" onClick={() => player.current?.replacePreview()}>{t('Reemplazar vista previa')}</Button>
    </div>}
    {(error || run.message) && <div className="application-notice" role="alert"><CircleAlert size={17}/><div>
      <strong>{t(run.message ? 'Necesita un ajuste.' : 'No se pudo completar la operación.')}</strong>
      <p>{t(run.previous ? 'Puedes seguir usando la última vista previa disponible.' : run.message ? 'Revisa los detalles antes de volver a probar.' : error)}</p>
      {run.message && <details><summary>{t('Detalles técnicos')}</summary><pre>{t(run.message)}</pre></details>}
      {editing && ambar && run.diagnostic && run.source === draftId && <Button size="sm" variant="outline" disabled={busy} onClick={() => { collapse(); repair(); }}>{t('Pedir a Ambar que lo corrija')}</Button>}
      {error && <Button size="sm" variant="ghost" onClick={open}>{t('Reintentar')}</Button>}
    </div></div>}
    <div className="application-preview" role={editing ? 'tabpanel' : undefined} id={tabsId + 'preview-panel'} aria-labelledby={editing ? tabsId + 'preview' : undefined} hidden={editing && tab !== 'preview'}
      style={inline ? { '--application-height': reference.height + 'px' } as CSSProperties : undefined}>
      <div ref={container} className="application-result"/>
      {(inlineLoading || (editing && (preparing || run.phase === 'queued'))) && <InlineApplicationStatus queued={run.phase === 'queued'}/>}
      {!active && !inlineLoading && !error && standby && <div className="application-standby">{standby}</div>}
    </div>
    {editing && <div className="application-code" role="tabpanel" id={tabsId + 'code-panel'} aria-labelledby={tabsId + 'code'} hidden={tab !== 'code'}>
      {code && code.draftId === draftId ? code.source.files.map(file => <details key={file.path} open={file.path === code.source.entry}>
        <summary>{file.path}</summary><pre><code>{file.content}</code></pre></details>) : <p>{t(applicationId ? 'Cargando código…' : 'El código aparecerá cuando se cree la aplicación.')}</p>}
    </div>}
    {editing && <footer className="application-footer">
      <span role="status" className="application-status" title={run.phase === 'compiled' ? t('Compilación completada.') : undefined}>{status && (generating || preparing ? <AmateAgentMotion size={18} phase="writing"/> : <Check size={15}/>)}{status && t(status)}</span>
      <Button size="sm" variant="ghost" onClick={() => { collapse(); close(); }}>{t('Cerrar edición')}</Button>
    </footer>}
  </>}</ApplicationSurface>;
}
export const ClientApplication = DocumentApplication.extend<{ documentId: string }>({
  addOptions: () => ({ documentId: '' }),
  addNodeView() {
    return ReactNodeViewRenderer(ApplicationNode, {
      stopEvent: ({ event }) => event.target instanceof Element && !!event.target.closest('.amate-application'),
    });
  },
});
