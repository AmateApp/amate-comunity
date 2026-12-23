'use client';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Activity, ArrowDown, Check, Copy, MoreHorizontal, Paperclip } from 'lucide-react';
import { MessageScroller } from '@shadcn/react/message-scroller';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ScribaTurn as Turn } from '@/lib/scriba/activity';
import { presentationText } from '@/lib/scriba/presentation';
import { AmateAgentMotion } from '../brand-motion';
import { useT } from '@/i18n/client';
import { request } from '../workspace/types';
import { Dialog } from '../ui/dialog';
import { Message, MessageContent } from '../ui/message';
import { Deliverables } from './deliverables';
import { activityLabel, ToolActivity, type ActivityTurn, type DocumentIndex } from './activity';
import { DataVisual, ScrollableTable } from './visual';
import { FragmentSpan, markTextFragments, type TextFragment } from './stream-fragments';

export type ChatMessageTurn = ActivityTurn & { fragments?: TextFragment[]; error?: string };

function MarkdownTable({ children }: { children?: ReactNode }) {
  const t = useT();
  return <ScrollableTable label={t('Tabla de la respuesta')}>{children}</ScrollableTable>;
}

// Stable component identities preserve table scroll and keyboard focus as text streams in.
const markdownComponents: Components = {
  table: MarkdownTable,
  span: FragmentSpan,
  th: ({ children, style }) => <th scope="col" style={style}>{children}</th>,
  td: ({ children, style }) => <td style={style}><div>{children}</div></td>,
  a: ({ href, children }) => href?.startsWith('/app?')
    ? <Link href={href}>{children}</Link>
    : <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
};
export const ScribaMarkdown = memo(function ScribaMarkdown({ text, fragments }: { text: string; fragments?: TextFragment[] }) {
  return <div className="scriba-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} disallowedElements={['img']}
    rehypePlugins={fragments?.length ? [[markTextFragments, text, fragments]] : undefined} components={markdownComponents}>{text}</ReactMarkdown></div>;
});

function CopyAnswer({ text }: { text: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const label = t(state === 'copied' ? 'Respuesta copiada' : state === 'failed' ? 'No se pudo copiar la respuesta.' : 'Copiar respuesta');
  return <button type="button" className="scriba-copy" title={label} aria-label={label}
    onClick={async () => { try { await navigator.clipboard.writeText(text); setState('copied'); } catch { setState('failed'); } }}>
    {state === 'copied' ? <Check size={15} /> : <Copy size={15} />}
    {state !== 'idle' && <span role="status">{label}</span>}
  </button>;
}

export const ChatTurn = memo(function ChatTurn({ turn, documents, onContinue }: { turn: ChatMessageTurn; documents: DocumentIndex; onContinue?: () => void }) {
  const t = useT();
  const [activityOpen, setActivityOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const opening = useRef(false);
  const working = turn.state === 'working';
  const phase = activityLabel(turn);
  const problems = [...new Set(turn.steps.filter(step => step.state === 'failed').map(step => step.note ?? 'No se pudo completar una acción.'))];
  const visuals = turn.steps.flatMap(step => step.state === 'done' && step.presentation ? [{ id: step.id, data: step.presentation }] : []);
  return <>
    <MessageScroller.Item messageId={turn.requestId + '-user'}>
      <Message align="end"><MessageContent className="scriba-question"><span className="sr-only">{t('Tú')}</span>{turn.question}
        {turn.highlights && <small className="scriba-files">{t('Subrayados')} · {turn.highlights.count}{turn.highlights.partial && ' · ' + t('Cobertura parcial')}</small>}
        {!!turn.attachments?.length && <ul className="scriba-files" aria-label={t('Archivos adjuntos')}>{turn.attachments.map(file =>
          <li key={file.id}><Paperclip size={13} aria-hidden="true"/><span title={file.name}>{file.name}</span></li>)}</ul>}
      </MessageContent></Message>
    </MessageScroller.Item>
    <MessageScroller.Item messageId={turn.requestId}>
      <Message><MessageContent className="scriba-reply">
        <div className="scriba-byline"><span className="scriba-author"><AmateAgentMotion size={21} /><span title={t('Ambar')}>{t('Ambar')}</span></span>
          {phase && <span className="scriba-phase"><i aria-hidden="true"/>{t(phase)}</span>}
        </div>
        {turn.answer && <ScribaMarkdown text={turn.answer} fragments={turn.fragments}/>}
        {!working && <Deliverables turn={turn} documents={documents} />}
        {!working && visuals.map(visual => <DataVisual key={visual.id} data={visual.data} />)}
        {turn.state === 'failed' && <p className="scriba-incomplete" role="status" aria-live="polite">{t(turn.stopRequested ? 'Respuesta detenida.' : turn.error || 'Esta consulta quedó incompleta.')}</p>}
        {!turn.stopRequested && problems.map(message => <p key={message} className="scriba-incomplete">{t(message)}</p>)}
        {onContinue && <button type="button" className="scriba-continue text-link" onClick={onContinue}>{t('Continuar la consulta')}</button>}
        <div className="scriba-reply-actions" data-working={working || undefined}>
          {!working && turn.answer && <CopyAnswer text={[turn.answer, ...visuals.map(visual => presentationText(visual.data))].join('\n\n')}/>}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger ref={menu} className="icon-button" aria-label={t('Opciones de respuesta')}><MoreHorizontal size={17}/></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content" align="start" sideOffset={4}
              onCloseAutoFocus={e => { if (opening.current) { opening.current = false; e.preventDefault(); } }}>
              <DropdownMenu.Item className="dropdown-item" onSelect={() => { opening.current = true; setActivityOpen(true); }}>
                <Activity size={15}/>{t('Ver actividad')}
              </DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
        {activityOpen && <Dialog open onOpenChange={setActivityOpen} title={t('Ver actividad')} className="scriba-activity-dialog"
          onCloseAutoFocus={e => { e.preventDefault(); menu.current?.focus(); }}>
          <ToolActivity turn={turn} documents={documents}/>
          <Deliverables turn={turn} documents={documents} details/>
        </Dialog>}
      </MessageContent></Message>
    </MessageScroller.Item>
  </>;
});

export function EarlierTurns({ url, conversation, before, documents }: { url: string; conversation: string; before: string; documents: DocumentIndex }) {
  const t = useT();
  const [older, setOlder] = useState<Turn[]>([]);
  const [hasOlder, setHasOlder] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function load() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({ conversation, before: older[0]?.requestId ?? before });
      const page = await request<{ turns: Turn[]; hasOlder: boolean }>(url + '?' + params, { signal: controller.signal, cache: 'no-store' });
      if (!controller.signal.aborted) { setOlder(current => [...page.turns, ...current]); setHasOlder(page.hasOlder); }
    } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
    finally { active.current = null; setLoading(false); }
  }
  return <>
    {hasOlder && <button className="scriba-earlier" onClick={() => void load()} disabled={loading}>{t(loading ? 'Cargando…' : 'Ver mensajes anteriores')}</button>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {older.map(turn => <ChatTurn key={turn.requestId} turn={turn} documents={documents} />)}
  </>;
}

const scrollEdge = 56;

export function ConversationScroll({ children }: { children: ReactNode }) {
  const t = useT();
  const viewport = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  return <MessageScroller.Provider defaultScrollPosition="end" scrollEdgeThreshold={scrollEdge} autoScroll={following}>
    <MessageScroller.Root className="scriba-thread">
      <MessageScroller.Viewport ref={viewport} preserveScrollOnPrepend className="scriba-viewport" aria-label={t('Conversación con Ambar')}
        onScroll={event => {
          const el = event.currentTarget;
          setFollowing(el.scrollHeight - el.clientHeight - el.scrollTop <= scrollEdge);
        }}>
        <MessageScroller.Content className="scriba-messages" role="group" aria-live="off">{children}</MessageScroller.Content>
      </MessageScroller.Viewport>
      {!following && <button type="button" className="scriba-scroll" onClick={() => {
        const el = viewport.current;
        if (el) { el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); el.focus({ preventScroll: true }); }
        setFollowing(true);
      }}><ArrowDown size={15}/>{t('Ir al final')}</button>}
    </MessageScroller.Root>
  </MessageScroller.Provider>;
}
