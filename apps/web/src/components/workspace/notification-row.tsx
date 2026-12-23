'use client';

import { useEffect, useState, type MouseEvent } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bell, Box, Clock3 } from 'lucide-react';
import { useT } from '@/i18n/client';
import { notificationLink, type InboxEntry } from '@/lib/notification-types';
import { dateLabel, relativeTime } from './types';

function RequestPreview({ entry, userId }: { entry: InboxEntry; userId: string }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const { workspaceId, exchangeId } = entry;
  useEffect(() => {
    if (!exchangeId) return;
    let active = true;
    void import('@/lib/scriba/exchanges/client').then(client => client.requestPreview(workspaceId, userId, exchangeId))
      .then(value => { if (active) setText(value); }).catch(() => { if (active) setText(null); });
    return () => { active = false; };
  }, [workspaceId, exchangeId, userId]);
  return text || t('Petición privada en Ambar');
}

export function NotificationRow({ entry, userId, busy, onRead, onOpen, onSnooze }: {
  entry: InboxEntry; userId: string; busy: boolean; onRead: () => void; onOpen: () => void; onSnooze: (minutes: 60 | 1440) => void;
}) {
  const t = useT();
  const agent = entry.recipient.kind === 'agent';
  const reminder = entry.kind === 'task_reminder';
  const recipient = entry.recipient.name === 'Agente MCP' ? t('Agente MCP') : entry.recipient.name;
  const author = ['Cuenta eliminada', 'Agente MCP'].includes(entry.author.name) ? t(entry.author.name) : entry.author.name;
  let heading: string;
  switch (entry.kind) {
    case 'mention': heading = t(agent ? '{{name}} mencionó a {{agent}}' : '{{name}} te mencionó', { name: author, agent: recipient }); break;
    case 'task_assigned': heading = entry.originKnown
      ? t(agent ? '{{name}} asignó una tarea' : '{{name}} te asignó una tarea', { name: author })
      : t(agent ? 'Tarea asignada' : 'Te asignaron una tarea'); break;
    case 'task_reminder': heading = t('Recordatorio: {{task}}', { task: entry.taskTitle }); break;
    case 'comment_reply': heading = t(agent ? '{{name}} respondió a {{agent}}' : '{{name}} respondió a tu comentario', { name: author, agent: recipient }); break;
    case 'task_completed': heading = entry.originKnown
      ? t(agent ? '{{name}} terminó una tarea que creó {{agent}}' : '{{name}} terminó una tarea que creaste', { name: author, agent: recipient })
      : t('Terminaron una tarea que creaste'); break;
    case 'member_request': heading = t('{{name}} te envió una petición', { name: author }); break;
  }
  const readLabel = t(entry.readAt ? 'Leída' : 'Sin leer');
  const action = entry.exchangeId ? 'Ver petición' : entry.commentId ? 'Ver comentario' : entry.taskId && !reminder ? 'Ver tarea' : 'Abrir documento';
  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!busy) onOpen();
  }
  return <li className={entry.readAt ? '' : 'notification-unread'}>
    <span className={'notification-avatar' + (agent || reminder ? ' notification-symbol' : '')} aria-hidden="true">
      {agent ? <Box /> : reminder ? <Clock3 /> : entry.originKnown ? author.trim().slice(0, 1).toLocaleUpperCase() : <Bell />}
    </span>
    <div className="notification-copy">
      {agent && <small className="notification-recipient">{t('Para {{name}}', { name: recipient })}</small>}
      <div className="notification-subject">
        <strong>{heading}</strong>
        {agent ? <span className="notification-read-state"><span className="sr-only">{readLabel}</span><i aria-hidden="true" /></span>
          : <button type="button" className="notification-read-toggle" title={t(entry.readAt ? 'Marcar como no leída' : 'Marcar como leída')}
            aria-label={t(entry.readAt ? 'Marcar como no leída' : 'Marcar como leída')} disabled={busy} onClick={onRead}><i aria-hidden="true" /><span className="sr-only">{readLabel}</span></button>}
      </div>
      {entry.kind === 'member_request' ? <p className="notification-message"><RequestPreview entry={entry} userId={userId} /></p>
        : reminder ? entry.originKnown && <p className="notification-message">{t('Aviso de {{name}}', { name: author })}</p>
        : <p className="notification-message">{entry.message ?? entry.taskTitle}</p>}
      <p className="notification-meta">{entry.title && <>{entry.title}<span aria-hidden="true"> · </span></>}
        <time dateTime={entry.createdAt} title={dateLabel(entry.createdAt)}>{relativeTime(entry.createdAt, Date.now()) || t('Ahora')}</time>
      </p>
      <div className="notification-row-footer">
        {entry.taskId && entry.taskStatus && <span className="notification-task-status">{t(
          entry.taskStatus === 'done' ? 'Tarea completada' : entry.taskStatus === 'in_progress' ? 'Tarea en curso' : 'Tarea pendiente')}</span>}
        <div className="notification-actions">
          <a href={notificationLink(entry)} onClick={navigate}>{t(action)}</a>
          {reminder && !agent && entry.taskStatus && entry.taskStatus !== 'done' && <DropdownMenu.Root>
            <DropdownMenu.Trigger type="button" disabled={busy}>{t('Posponer')}</DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content notification-menu" align="end" collisionPadding={8}>
              <DropdownMenu.Item className="dropdown-item" onSelect={() => onSnooze(60)}>{t('Una hora')}</DropdownMenu.Item>
              <DropdownMenu.Item className="dropdown-item" onSelect={() => onSnooze(1440)}>{t('24 horas')}</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>}
        </div>
      </div>
    </div>
  </li>;
}
