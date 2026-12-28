'use client';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { ScribaAttachment } from '@amate/db';
import { ArrowLeft, ArrowUp, Check, LayoutGrid, FolderLock, Inbox, NotebookPen, Paperclip, Settings2, Square, X } from 'lucide-react';
import { useT } from '@/i18n/client';
import { hasPendingDeliverables, type PublicScribaStep, type ScribaChanges as Changes, type ScribaTurn as Turn } from '@/lib/scriba/activity';
import { scribaMemoryPath, scribaPath } from '@/lib/workspace-links';
import type { ConversationSummary } from '@/lib/scriba/conversations';
import { request, type DocumentSummary } from '../workspace/types';
import { fadeDuration } from './stream-fragments';
import { notifyUsageChanged } from '../usage/usage-refresh';
import { useHighlights } from '../highlights/provider';
import { visibleKeys } from '../highlights/filter';
import { HighlightChip, type HighlightDraft } from '../highlights/authors';
import { AttachmentPicker, discardFile } from './attachment-picker';
import { Dictation } from './dictation';
import { checkLocalModel, submitTurn } from './local-inference';
import { ChatTurn, ConversationScroll, EarlierTurns, type ChatMessageTurn } from './messages';
import { activityLabel, ScribaHeading } from './activity';
import { showApplicationBlock, useApplicationPreview } from '../editor/applications/preview-context';
import { useSounds } from '../workspace/notification-sounds';
import { useExchangeMailbox } from './exchange-mailbox';
import { Exchanges } from './exchanges';
import { AmateAgentMotion } from '../brand-motion';
import { CompanionGaze } from './companion-gaze';
import { usePageVisible, useReducedMotion } from '../brand-motion/playback';
import { ConversationMenu } from './conversation-history';
import { ChatTooltip, ChatTooltipProvider } from './chat-tooltip';
import type { ComposeSeed } from './exchange-compose';
import { exchangeApi, openDevice, queue } from '@/lib/scriba/exchanges/client';
import type { Member } from '@/lib/scriba/exchanges/protocol';
import { addressedMessage, exchangeDocument, exchangeIntent } from '@/lib/scriba/exchanges/intent';
import './scriba.css';

type HistoryResponse = { conversations: ConversationSummary[]; current?: ConversationSummary; latest?: string | null; selected: string; hasOlder: boolean; turns: Turn[]; memoryEnabled: boolean };
const fullScreenChat = '(max-width: 760px), (max-width: 999px) and (max-height: 520px) and (pointer: coarse)';

function reconcileTurn(saved: Turn, local?: ChatMessageTurn): ChatMessageTurn {
  if (!local) return saved;
  // A checkpoint can trail the last frame received before a disconnect or stop.
  const retainPartial = saved.state !== 'done' && local.answer && (!saved.answer || local.answer.startsWith(saved.answer));
  const answer = retainPartial ? local.answer : saved.answer;
  return { ...saved, answer, fragments: answer === local.answer ? local.fragments : undefined,
    ...(saved.state === 'failed' && { error: local.error }) };
}

export function ScribaChat({ workspace, userId, userName, documents, refreshDocuments, documentId, requestedExchange, onChange }: {
  workspace: string; userId: string; userName: string; documentId?: string; onChange: (changes: Changes) => void;
  documents: DocumentSummary[]; refreshDocuments: () => Promise<unknown>; requestedExchange?: string | null;
}) {
  const t = useT();
  const url = '/api/workspaces/' + workspace + '/scriba';
  const mailbox = useExchangeMailbox(workspace, userId);
  const { notify } = useSounds();
  const [exchange, setExchange] = useState<{ seed?: ComposeSeed; unread: boolean; active?: string }>();
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dock = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const activeRequest = useRef<{ controller: AbortController; requestId: string; settled: Promise<void> } | null>(null);
  const threadGeneration = useRef(0);
  const sendGeneration = useRef(0);
  const preview = useApplicationPreview();
  const contextBlock = useRef<string | undefined>(undefined);
  const [queuedPrompt, setQueuedPrompt] = useState<{ blockId: string; text: string }>();
  const appTarget = preview?.session?.target;
  const contextual = !!appTarget && !exchange;
  const pendingCompletion = useRef<string | null>(null);
  useEffect(() => () => activeRequest.current?.controller.abort(), []);
  const [open, setOpen] = useState(false);
  const [modalContext, setModalContext] = useState(false);
  useEffect(() => {
    const panel = dock.current;
    if (!open || !contextual || !panel) return;
    const narrow = window.matchMedia('(max-width: 999px)');
    const siblings = Array.from(panel.parentElement?.children ?? []).filter((node): node is HTMLElement =>
      node instanceof HTMLElement && node !== panel && !node.inert);
    const update = () => {
      for (const sibling of siblings) sibling.inert = narrow.matches;
      setModalContext(narrow.matches);
    };
    update(); narrow.addEventListener('change', update);
    return () => { narrow.removeEventListener('change', update); for (const sibling of siblings) sibling.inert = false; setModalContext(false); };
  }, [open, contextual]);
  useEffect(() => {
    if (!requestedExchange) return;
    setExchange({ unread: false, active: requestedExchange });
    setSelected(current => current ?? crypto.randomUUID());
    setOpen(true);
    const url = new URL(window.location.href);
    url.searchParams.delete('exchange');
    window.history.replaceState(null, '', url);
  }, [requestedExchange]);
  const pageVisible = usePageVisible();
  const reducedMotion = useReducedMotion();
  const [greeting, setGreeting] = useState<'pending' | 'playing' | 'finished'>('pending');
  if (reducedMotion && greeting === 'playing') setGreeting('finished');
  const [text, setText] = useState('');
  const ink = useHighlights();
  const [highlightDraft, setHighlightDraft] = useState<HighlightDraft>();
  const [attachments, setAttachments] = useState<ScribaAttachment[]>([]);
  const [uploading, setUploading] = useState(false), [dictating, setDictating] = useState(false);
  const draftAttempt = useRef<{ key: string; id: string } | null>(null);
  const [turns, setTurns] = useState<ChatMessageTurn[]>([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]), [currentSession, setCurrentSession] = useState<ConversationSummary>();
  const [selected, setSelected] = useState<string>();
  const [previousConversation, setPreviousConversation] = useState<string | null>(null);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [savingMemory, setSavingMemory] = useState(false);
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopPending, setStopPending] = useState<string>();
  const [activeTurnId, setActiveTurnId] = useState<string>();
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [connectionError, setConnectionError] = useState('');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setConnectionError('');
    void request<{ localModel: string | null }>(url + '?connection', { signal: controller.signal })
      .then(result => result.localModel ? checkLocalModel(result.localModel, controller.signal) : undefined)
      .catch(cause => { if (!controller.signal.aborted) setConnectionError(cause.message); });
    return () => controller.abort();
  }, [open, url, connectionAttempt]);
  const workingTurn = turns.findLast(row => row.state === 'working');
  const hasWorkingTurn = Boolean(workingTurn);
  const stopping = Boolean(workingTurn && (workingTurn.stopRequested || workingTurn.requestId === stopPending));
  const sendLabel = t(workingTurn ? (stopping ? 'Deteniendo respuesta…' : 'Detener respuesta') : 'Enviar mensaje');
  const waiting = sending || hasWorkingTurn;
  const sendingHere = sending && sendGeneration.current === threadGeneration.current;
  const watchHistory = (open && !exchange) || hasWorkingTurn;
  useEffect(() => {
    if (open) (exchange || window.matchMedia('(pointer: coarse)').matches ? heading.current : input.current)?.focus({ preventScroll: true });
  }, [open, exchange]);
  useEffect(() => {
    const panel = dock.current;
    const viewport = window.visualViewport;
    if (!open || !panel || !viewport) return;
    // The on-screen keyboard can resize the visual viewport without changing 100dvh.
    const fitViewport = () => {
      if (viewport.scale === 1) {
        panel.style.setProperty('--scriba-viewport-height', `${viewport.height}px`);
        panel.style.setProperty('--scriba-viewport-top', `${viewport.offsetTop}px`);
      } else {
        panel.style.removeProperty('--scriba-viewport-height');
        panel.style.removeProperty('--scriba-viewport-top');
      }
    };
    fitViewport();
    viewport.addEventListener('resize', fitViewport);
    viewport.addEventListener('scroll', fitViewport);
    return () => {
      viewport.removeEventListener('resize', fitViewport);
      viewport.removeEventListener('scroll', fitViewport);
    };
  }, [open]);
  function announceCompletion(turn: Turn) {
    if (turn.state !== 'done' || turn.stopRequested || hasPendingDeliverables(turn)) return;
    if (turn.changes?.documents || turn.steps.some(step => step.state === 'done' &&
      (step.createdDocumentId || (step.change && !step.change.undone)))) notify('completion', turn.requestId);
  }
  function finishTurn(turn: Turn) {
    if (pendingCompletion.current !== turn.requestId || turn.state === 'working') return;
    pendingCompletion.current = null;
    announceCompletion(turn);
  }
  useEffect(() => {
    const reconnect = () => setReload(n => n + 1);
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, []);
  const followPendingDraft = useEffectEvent((turn: Turn) => {
    const step = turn.steps.findLast(item => item.application && item.application.documentId === documentId);
    if (step?.application) preview?.follow({ ...step.application, token: turn.requestId + '/' + step.id });
  });
  useEffect(() => {
    if (!watchHistory || sendingHere || savingMemory) return;
    const ac = new AbortController();
    const generation = threadGeneration.current;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await request<HistoryResponse>(url + '?conversations&recent' + (selected ? '&conversation=' + selected : ''), { signal: ac.signal, cache: 'no-store' });
        if (ac.signal.aborted || generation !== threadGeneration.current) return;
        setTurns(previous => data.turns.map(saved => reconcileTurn(saved, previous.find(row => row.requestId === saved.requestId))));
        const latest = data.turns.at(-1);
        if (latest) finishTurn(latest);
        setHasOlder(data.hasOlder);
        setConversations(data.conversations);
        setPreviousConversation(data.latest ?? null);
        setCurrentSession(data.current ?? data.conversations.find(item => item.id === data.selected));
        setSelected(data.selected);
        setMemoryEnabled(data.memoryEnabled ?? true);
        setReady(true);
        setLoadError('');
        const pending = data.turns.findLast(row => row.state === 'working');
        if (pending) {
          pendingCompletion.current ??= pending.requestId;
          setGreeting('finished');
          setActiveTurnId(pending.requestId);
          followPendingDraft(pending);
          timer = setTimeout(() => void load(), 1800);
        } else {
          setGreeting(previous => previous === 'pending' ? 'playing' : previous);
        }
      } catch (e) {
        if (!ac.signal.aborted) {
          setLoadError((e as Error).message);
          if (hasWorkingTurn) timer = setTimeout(() => void load(), 3000);
        }
      }
    }
    void load();
    return () => { ac.abort(); clearTimeout(timer); };
  }, [url, watchHistory, sendingHere, savingMemory, reload, selected, hasWorkingTurn]);

  useEffect(() => { const update = () => { setReload(v => v + 1); void refreshDocuments().catch(() => {}); }; window.addEventListener('amate-scriba-receipt', update); return () => window.removeEventListener('amate-scriba-receipt', update); }, [refreshDocuments]);
  const busy = waiting || savingMemory;
  const generationStatus = preview?.setGenerating;
  useEffect(() => { generationStatus?.(!!appTarget && !!workingTurn?.drafting); }, [appTarget, workingTurn?.drafting, generationStatus]);
  const openDraft = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent<{ documentId: string; blockId: string; prompt?: string; submit?: boolean }>).detail;
    if (detail.documentId !== documentId) return;
    if (contextBlock.current !== detail.blockId && !waiting && !text && !attachments.length) resetThread(crypto.randomUUID(), true);
    contextBlock.current = detail.blockId;
    setExchange(undefined); setOpen(true);
    if (detail.prompt && detail.submit) setQueuedPrompt({ blockId: detail.blockId, text: detail.prompt });
    else if (detail.prompt && !text) setText(detail.prompt);
  });
  useEffect(() => {
    const closeEditor = () => { setQueuedPrompt(undefined); setOpen(false); };
    window.addEventListener('amate-edit-application', openDraft);
    window.addEventListener('amate-close-application', closeEditor);
    return () => { window.removeEventListener('amate-edit-application', openDraft); window.removeEventListener('amate-close-application', closeEditor); };
  }, []);
  const submitQueued = useEffectEvent((value: string) => { void send(value, 'block'); });
  useEffect(() => {
    if (!queuedPrompt || !ready || busy || uploading || dictating || !open || appTarget?.blockId !== queuedPrompt.blockId) return;
    setQueuedPrompt(undefined);
    submitQueued(queuedPrompt.text);
  }, [queuedPrompt, ready, busy, uploading, dictating, open, appTarget?.blockId]);
  const latest = turns.at(-1);
  const current = latest?.requestId === activeTurnId ? latest : undefined;
  const documentIndex = useMemo(() => new Map(documents.filter(doc => doc.workspaceId === workspace).map(doc => [doc.id, doc])), [documents, workspace]);
  const createdIds = Array.from(new Set(current?.steps.flatMap(step => step.createdDocumentId ? [step.createdDocumentId] : []))).reverse();
  const openDocument = documentId ? documentIndex.get(documentId) : undefined;
  const openDocumentId = openDocument?.scribaMemoryEntry ? undefined : openDocument?.id;
  const openMemoryEntry = memoryEnabled ? openDocument?.scribaMemoryEntry ?? undefined : undefined;
  const missing = createdIds.filter(id => !documentIndex.has(id)).join(',');
  useEffect(() => {
    if (!missing) return;
    // Coalesce concurrent creations; titles and navigation labels always come from the authorized tree.
    const timer = setTimeout(() => void refreshDocuments().catch(() => {}), 120);
    return () => clearTimeout(timer);
  }, [missing, refreshDocuments]);
  function close() {
    setGreeting(previous => previous === 'playing' ? 'finished' : previous);
    setOpen(false);
    setQueuedPrompt(undefined);
    if (appTarget) {
      preview?.clear();
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-block-id="' + CSS.escape(appTarget.blockId) + '"] [data-app-edit]')?.focus({ preventScroll: true }));
    } else requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  function switchThread(id: string) {
    if (id === selected || sendingHere || hasWorkingTurn || savingMemory) return;
    setGreeting('finished');
    resetThread(id);
  }
  function startConversation() {
    if (!appTarget && !waiting && !text && !attachments.length) resetThread(crypto.randomUUID());
    setExchange(undefined);
    setOpen(true);
  }
  function resetThread(id: string, keepBlockPreview = false) {
    threadGeneration.current++;
    if (!activeRequest.current) {
      for (const file of attachments) discardFile(url, selected ?? 'default', file.id);
    }
    setHighlightDraft(undefined); setAttachments([]); draftAttempt.current = null;
    if (!keepBlockPreview) preview?.clear();
    contextBlock.current = undefined; setQueuedPrompt(undefined);
    pendingCompletion.current = null;
    setReady(false); setTurns([]); setText(''); setError(''); setLoadError(''); setActiveTurnId(undefined); setCurrentSession(undefined); setSelected(id);
  }
  async function changeMemory(enabled: boolean) {
    if (!selected || !ready || busy) return;
    setSavingMemory(true); setError('');
    const generation = threadGeneration.current;
    try {
      const saved = await request<{ memoryEnabled: boolean }>(url + '?conversation=' + selected, {
        method: 'PATCH', body: JSON.stringify({ memoryEnabled: enabled }),
      });
      if (generation === threadGeneration.current) setMemoryEnabled(saved.memoryEnabled);
    } catch (cause) {
      if (generation === threadGeneration.current) {
        setError((cause as Error).message);
        setReload(n => n + 1);
      }
    } finally { setSavingMemory(false); }
  }
  async function stopTurn() {
    if (!workingTurn || stopping) return;
    const { requestId } = workingTurn;
    const generation = threadGeneration.current;
    const active = activeRequest.current?.requestId === requestId ? activeRequest.current : null;
    setStopPending(requestId);
    setError('');
    try {
      // A click during submission must wait until the server has had a chance to claim the turn.
      await active?.settled;
      const result = await request<{ stopping: boolean }>(url + '?stop', { method: 'POST', body: JSON.stringify({ requestId }) });
      if (result.stopping) {
        setTurns(current => current.map(row => row.requestId === requestId ? { ...row, stopRequested: true } : row));
      }
      setReload(value => value + 1);
    } catch (cause) {
      if (generation === threadGeneration.current) setError((cause as Error).message);
    } finally {
      setStopPending(current => current === requestId ? undefined : current);
    }
  }
  async function send(value: string, source: 'composer' | 'block' | 'continue' = 'composer') {
    const fromBlock = source === 'block';
    const highlights = !fromBlock && highlightDraft ? { documentId: highlightDraft.documentId, authorKeys: highlightDraft.authorKeys } : undefined;
    const files = fromBlock ? [] : attachments;
    const question = value.trim() || (files.length ? t('Analiza los archivos adjuntos.') : '');
    if (!question || !ready || busy || uploading || dictating || activeRequest.current) return;
    const generation = threadGeneration.current;
    sendGeneration.current = generation;
    const sameThread = () => generation === threadGeneration.current;
    // Once accepted, a failed turn can be continued from history. Only restore
    // unaccepted input, and never overwrite a newer message.
    if (source === 'composer') setText('');
    const restoreInput = () => {
      if (source !== 'continue') setText(current => current || value);
    };
    setGreeting('finished');
    const intent = !highlights && !appTarget && exchangeIntent(question, files.length > 0);
    if (intent) {
      setError(''); setSending(true);
      try {
        const members = await exchangeApi<Member[]>(mailbox.url, '?members');
        const addressed = addressedMessage(question, members);
        const target = intent === 'message' ? {} : exchangeDocument(addressed?.text ?? question, [...documentIndex.values()], openDocumentId, intent);
        if (intent !== 'proposal' && addressed?.peers.length && !target.choose) {
          const own = mailbox.device ?? await openDevice(workspace, userId);
          const entries = addressed.peers.map(peerId => ({ header: { workspaceId: workspace, senderId: userId, peerId,
            id: crypto.randomUUID(), exchangeId: crypto.randomUUID(), documentId: target.id ?? null,
            kind: intent, action: intent, version: 1, proposalId: null }, originConversation: selected ?? 'default',
            body: { salt: crypto.randomUUID(), text: addressed.text } }));
          const pending = await queue(own, entries);
          const delivered = entries.length === 1 && !pending.some(p => p.id === entries[0].header.id);
          mailbox.reload();
          if (sameThread()) setExchange({ unread: false, active: delivered ? entries[0].header.exchangeId : undefined });
        } else if (sameThread()) {
          setExchange({ seed: { kind: intent, text: addressed?.text ?? question, peers: addressed?.peers,
            documentId: target.id }, unread: false });
        }
      } catch (e) {
        if (sameThread()) {
          restoreInput();
          setError((e as Error).message);
        }
      }
      finally { setSending(false); }
      return;
    }
    const controller = new AbortController();
    if (!appTarget) preview?.allowFollowing();
    const application = appTarget?.documentId === openDocumentId && appTarget
      ? { blockId: appTarget.blockId, applicationId: appTarget.applicationId, draftId: appTarget.draftId } : undefined;
    const attachmentIds = files.map(file => file.id);
    const key = JSON.stringify([selected, openDocumentId, openMemoryEntry, memoryEnabled, question, attachmentIds, application, highlights]);
    const requestId = draftAttempt.current?.key === key ? draftAttempt.current.id : crypto.randomUUID();
    let settleSubmission!: () => void;
    const settled = new Promise<void>(resolve => { settleSubmission = resolve; });
    activeRequest.current = { controller, requestId, settled };
    draftAttempt.current = { key, id: requestId };
    setSending(true); setError(''); setActiveTurnId(requestId);
    setTurns(current => [...current.filter(row => row.requestId !== requestId), { requestId, question, attachments: files, answer: null, steps: [], state: 'working' }]);
    const update = (change: (turn: ChatMessageTurn) => ChatMessageTurn) => setTurns(current => current.map(row => row.requestId === requestId ? change(row) : row));
    let accepted = false;
    let partial = '', nextTextStartsStep = true;
    let lastDraftStep = -1;
    const followDraft = (step?: PublicScribaStep) => {
      const app = step?.application ?? step?.editingApplication;
      if (!step || !app || step.id <= lastDraftStep || app.documentId !== documentId) return;
      lastDraftStep = step.id;
      preview?.follow({ ...app, token: requestId + '/' + step.id });
    };
    try {
      const turn = await submitTurn<Turn>(url, { requestId, question, conversationId: selected, expectedMemoryEnabled: memoryEnabled,
        documentId: openDocumentId, application, openMemoryEntry, attachmentIds, highlights }, controller.signal, event => {
        if (!sameThread()) return;
        if (event.type === 'application-input') update(row => row.drafting ? row : { ...row, drafting: true });
        else if (event.type === 'document-writing') update(row => ({ ...row, writingDocument: event.active }));
        else if (event.type === 'step') {
          followDraft(event.step);
          update(row => ({ ...row, streamingText: false, drafting: row.drafting && !event.step.tool.endsWith('_application_draft'),
            steps: [...row.steps.filter(step => step.id !== event.step.id), event.step].sort((a, b) => a.id - b.id) }));
        } else if (event.type === 'text-start') {
          nextTextStartsStep = true;
          update(row => row.streamingText ? { ...row, streamingText: false } : row);
        } else if (event.delta) {
          const reset = nextTextStartsStep;
          const start = reset ? 0 : partial.length;
          partial = (reset ? '' : partial) + event.delta;
          nextTextStartsStep = false;
          const answer = partial, received = performance.now();
          const fragment = { start, end: answer.length, received };
          update(row => ({ ...row, answer, drafting: false, streamingText: true,
            fragments: [...(reset ? [] : row.fragments ?? []).filter(f => received - f.received < fadeDuration), fragment] }));
        }
      }, () => {
        settleSubmission();
        if (controller.signal.aborted || !sameThread()) return;
        accepted = true;
        pendingCompletion.current = requestId;
        if (!fromBlock) {
          setAttachments([]);
          setHighlightDraft(undefined);
        }
        draftAttempt.current = null;
      }, workspace);
      if (controller.signal.aborted) return;
      if (turn.changes) { onChange(turn.changes); if (turn.changes.documents) window.dispatchEvent(new Event('amate-applications-changed')); }
      if (!sameThread()) { announceCompletion(turn); return; }
      update(row => reconcileTurn(turn, row));
      finishTurn(turn);
      followDraft(turn.steps.findLast(step => (step.application ?? step.editingApplication)?.documentId === documentId));
      const prepared = turn.state === 'done' && turn.steps.find(step => step.state === 'done' && step.exchangeKind)?.exchangeKind;
      if (prepared) setExchange({ seed: { kind: prepared, text: question, documentId: prepared === 'message' ? undefined : exchangeDocument(question, [...documentIndex.values()], openDocumentId, prepared).id }, unread: false });
    } catch (e) {
      if (!controller.signal.aborted && sameThread()) {
        const message = (e as Error).message;
        if (accepted) {
          update(row => ({ ...row, error: message, drafting: false, writingDocument: false }));
          setReload(n => n + 1);
        } else {
          setError(message);
          restoreInput();
          setTurns(rows => rows.filter(row => row.requestId !== requestId));
        }
      }
    } finally {
      settleSubmission();
      activeRequest.current = null;
      setSending(false);
      if (accepted) notifyUsageChanged(workspace);
    }
  }

  const announcement = current?.state === 'working' ? activityLabel(current)
    : current?.state === 'done' ? 'Respuesta lista' : undefined;
  return <ChatTooltipProvider delayDuration={350}>
    {!open && <ChatTooltip label={mailbox.from ? t('Mensaje de {{peer}}', { peer: mailbox.from }) : t('Abrir Ambar')}>
      <button ref={trigger} type="button" className="scriba-trigger" data-new={mailbox.pulse || undefined}
        aria-label={mailbox.unread ? t(mailbox.unread === 1 ? 'Abrir Ambar (1 mensaje sin leer)' : 'Abrir Ambar ({{count}} mensajes sin leer)', { count: mailbox.unread }) : t('Abrir Ambar')}
        aria-haspopup="dialog" aria-expanded={false} onClick={startConversation}>
        {waiting || !pageVisible || mailbox.pulse
          ? <AmateAgentMotion size={24} phase={waiting ? 'waiting' : 'idle'} replayKey={activeTurnId} paused={!pageVisible} />
          : <CompanionGaze />}
        {mailbox.unread > 0 && <span className="exchange-badge" aria-hidden="true">{mailbox.unread > 99 ? '99+' : mailbox.unread}</span>}
        {mailbox.pulse && mailbox.from && <span className="exchange-arrival" aria-hidden="true">{t('Mensaje de {{peer}}', { peer: mailbox.from })}</span>}
        {waiting && <span className="scriba-working-dot" aria-label={t('Ambar está trabajando…')} />}
      </button>
    </ChatTooltip>}
    <span className="sr-only" role="status">{mailbox.unread > 0 ? t(mailbox.unread === 1 ? 'Ambar tiene 1 mensaje sin leer.' : 'Ambar tiene {{count}} mensajes sin leer.', { count: mailbox.unread }) : ''}</span>
    {open && <section ref={dock} role="dialog" aria-modal={modalContext || undefined} aria-labelledby={panelId + '-title'} id={panelId} className="scriba-dock" data-app-preview={(!exchange && !!preview?.session) || undefined}
      onClick={event => {
        if ((!modalContext && !window.matchMedia(fullScreenChat).matches) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!(event.target instanceof Element)) return;
        if (event.target.closest('[data-open-draft]')) setOpen(false);
        else if (event.target.closest('a[href^="/app?"]:not([target]):not([download])')) close();
      }}
      onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className="scriba-panel">
      <header className="scriba-heading">
        <ScribaHeading turn={current} paused={!pageVisible} reducedMotion={reducedMotion} greet={greeting === 'playing' && ready && !waiting && !exchange}
          onGreeted={() => setGreeting('finished')}><h2 id={panelId + '-title'} ref={heading} tabIndex={-1}>{t('Ambar')}</h2></ScribaHeading>
        <ConversationMenu url={url} recent={conversations} current={currentSession} ready={ready} waiting={busy}
          onSelect={id => { setExchange(undefined); switchThread(id); }} onRenamed={() => setReload(n => n + 1)}
          focusChat={() => (window.matchMedia('(pointer: coarse)').matches ? heading.current : input.current)?.focus({ preventScroll: true })}>
          <DropdownMenu.Item className="dropdown-item" aria-label={t(exchange ? 'Volver a mi conversación' : 'Mensajes del espacio')} onSelect={() => { setGreeting('finished'); setExchange(exchange ? undefined : { unread: !!mailbox.unread }); }}>
            <Inbox size={16}/>{t(exchange ? 'Volver a mi conversación' : 'Mensajes del espacio')}{mailbox.unread > 0 && <small>{mailbox.unread}</small>}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="dropdown-separator"/>
          <DropdownMenu.CheckboxItem className="dropdown-item" checked={memoryEnabled} disabled={!ready || busy}
            aria-description={t(memoryEnabled ? 'Ambar puede consultar tus recuerdos, guardar notas y retomar preguntas de otros chats.'
              : 'Los mensajes que envíes en privado quedan en el historial de este chat y fuera de la memoria de Ambar.')}
            onSelect={event => event.preventDefault()} onCheckedChange={enabled => void changeMemory(enabled === true)}>
            <NotebookPen size={16}/>{t('Usar memoria en este chat')}{memoryEnabled && <Check size={15}/>}
          </DropdownMenu.CheckboxItem>
          <DropdownMenu.Item asChild><Link className="dropdown-item" href={scribaMemoryPath(workspace)} onClick={close}><FolderLock size={16}/>{t('Abrir carpeta de memoria')}</Link></DropdownMenu.Item>
          <DropdownMenu.Item asChild><Link className="dropdown-item" href={scribaPath(workspace)} onClick={close}><Settings2 size={16}/>{t('Configurar Ambar')}</Link></DropdownMenu.Item>
        </ConversationMenu>
        <ChatTooltip label={t(contextual ? 'Cerrar edición' : 'Cerrar')}>
          <button className="icon-button" aria-label={t(contextual ? 'Cerrar edición' : 'Cerrar')} onClick={close}><X size={18} /></button>
        </ChatTooltip>
      </header>
      {appTarget && contextual && <div className="scriba-app-context">
        <LayoutGrid size={15} aria-hidden="true"/><span>{t(appTarget.applicationId ? 'Editando {{title}}' : 'Creando una aplicación', { title: appTarget.title })}</span>
        <button type="button" className="application-chat-toggle" onClick={() => { setOpen(false); requestAnimationFrame(() => showApplicationBlock(appTarget.blockId, true)); }}>
          <ArrowLeft size={14}/>{t('Ver aplicación')}</button>
      </div>}
      {!exchange && mailbox.pendingReviewId && <div className="scriba-review-notice">
        <span role="status">{t('Cambios propuestos')} · {t('Pendiente de aprobación')}</span>
        <button className="text-link" onClick={() => setExchange({ unread: false, active: mailbox.pendingReviewId! })}>{t('Revisar propuesta')}</button>
      </div>}
      {!exchange && !mailbox.pendingReviewId && mailbox.from && <button className="exchange-incoming" onClick={() => setExchange({ unread: true })}><Inbox size={14}/>{t('Mensaje de {{peer}}', { peer: mailbox.from })}</button>}
      {exchange ? <Exchanges key={exchange.active} box={mailbox} userName={userName} documents={documents} initial={exchange.seed} activeId={exchange.active} pickUnread={exchange.unread}
        conversation={selected ?? 'default'} onDocumentChange={refreshDocuments}
        onBack={id => { setExchange(undefined); if (id) switchThread(id); }} /> : <>
      <ConversationScroll key={selected ?? 'loading'}>
        {!ready && !loadError && <p className="muted" role="status">{t('Cargando conversación…')}</p>}
        {ready && !turns.length && <div className="scriba-empty">
          <h3>{t(contextual ? '¿Qué te gustaría cambiar?' : '¿En qué trabajamos?')}</h3>
          {!contextual && previousConversation && previousConversation !== selected && <button type="button" className="scriba-previous-chat"
            disabled={sendingHere || savingMemory} onClick={() => {
              switchThread(previousConversation);
              (window.matchMedia('(pointer: coarse)').matches ? heading.current : input.current)?.focus({ preventScroll: true });
            }}>{t('Volver al último chat')}</button>}
        </div>}
        {hasOlder && selected && turns.length > 0 && <EarlierTurns key={turns[0].requestId} url={url} conversation={selected} before={turns[0].requestId} documents={documentIndex} />}
        {turns.map(turn => <ChatTurn key={turn.requestId} turn={turn} documents={documentIndex}
          onContinue={turn === latest && ready && !busy && !uploading && !dictating && !attachments.length &&
            (turn.state === 'failed' || turn.steps.some(step => step.state === 'failed') || hasPendingDeliverables(turn))
            ? () => void send(t('Continúa la consulta anterior. Revisa lo guardado y completa lo pendiente.'), 'continue') : undefined}/>)}
      </ConversationScroll>
      <div className="scriba-compose">
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement ? t(announcement) : ''}</span>
        {connectionError && <div role="status" className="share-hint">{t(connectionError)}{' '}
          <Link className="text-link" href={scribaPath(workspace)} onClick={close}>{t('Configurar Ambar')}</Link>{' · '}
          <button className="text-link" onClick={() => setConnectionAttempt(value => value + 1)}>{t('Reintentar')}</button>
        </div>}
        {loadError && <p className="form-error" role="alert">{loadError}{' '}<button className="text-link" onClick={() => setReload(v => v + 1)}>{t('Reintentar')}</button></p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {highlightDraft && <HighlightChip draft={highlightDraft} change={setHighlightDraft}/>}
        <form onSubmit={event => { event.preventDefault(); void send(text); }}>
          {attachments.length > 0 && <ul className="scriba-files" aria-label={t('Archivos adjuntos')}>
            {attachments.map(file => <li key={file.id}><Paperclip size={13} aria-hidden="true"/><span title={file.name}>{file.name}</span>
              <button type="button" disabled={sending} aria-label={t('Quitar {{name}}', { name: file.name })} onClick={() => {
                setAttachments(current => current.filter(f => f.id !== file.id)); discardFile(url, selected ?? 'default', file.id);
              }}><X size={13}/></button></li>)}
          </ul>}
          <textarea readOnly={dictating} ref={input} aria-label={t('Mensaje para Ambar')} placeholder={t(contextual ? 'Pide un cambio…' : 'Escribe a Ambar…')} value={text} maxLength={4000} rows={2}
            onChange={event => setText(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); event.currentTarget.form?.requestSubmit();
            } }} />
          <div className="scriba-compose-actions" data-dictating={dictating || undefined}>
            <AttachmentPicker onHighlights={ink?.ready && !appTarget && !highlightDraft ? () => setHighlightDraft({
              documentId: ink.documentId, authors: ink.authors, mine: ink.mine, title: openDocument?.title,
              authorKeys: visibleKeys(ink.filter, ink.authors),
            }) : undefined} key={selected} url={url} conversation={selected ?? 'default'} count={attachments.length}
              disabled={!ready || waiting || dictating} busy={uploading} onBusy={setUploading} onError={setError}
              onFile={file => setAttachments(current => [...current, file])}/>
            <Dictation key={'mic-' + selected} url={url} disabled={!ready || waiting || uploading || text.length >= 4000} onBusy={setDictating} onError={setError}
              onText={transcript => {
                const combined = [text.trimEnd(), transcript].filter(Boolean).join(' ');
                if (combined.length > 4000) setError(t('El mensaje admite 4000 caracteres. Revisa el final de la transcripción.'));
                setText(combined.slice(0, 4000)); input.current?.focus();
              }}/>
            {!dictating && <ChatTooltip label={sendLabel} canDisable>
              <button type={workingTurn ? 'button' : 'submit'} className="scriba-send" aria-label={sendLabel}
                onClick={workingTurn ? () => void stopTurn() : undefined}
                disabled={workingTurn ? stopping : !ready || busy || uploading || (!text.trim() && !attachments.length)}>
                {workingTurn ? <Square size={12} fill="currentColor" aria-hidden="true" /> : <ArrowUp size={17} aria-hidden="true" />}
              </button>
            </ChatTooltip>}
          </div>
        </form>
      </div></>}
      </div>
    </section>}
  </ChatTooltipProvider>;
}
