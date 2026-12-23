import { taskLink, type TaskStatus } from './task-types';

export type NotificationFilter = 'all' | 'human' | 'agent';
export type NotificationEntry = {
  id: string; documentId: string; workspaceId: string; title: string;
  kind: 'mention' | 'comment_reply' | 'task_assigned' | 'task_reminder' | 'task_completed';
  commentId: string | null; taskId: string | null; taskTitle: string | null;
  author: { name: string; kind: 'human' | 'agent' };
  recipient: { name: string; kind: 'human' | 'agent' };
  createdAt: string; readAt: string | null;
};
export type NotificationPage = { items: NotificationEntry[]; nextCursor: string | null; unread: number };
export const notificationStates = ['all', 'unread', 'read', 'pending'] as const;
export type NotificationState = typeof notificationStates[number];
export type InboxEntry = Omit<NotificationEntry, 'kind' | 'documentId'> & {
  kind: NotificationEntry['kind'] | 'member_request'; documentId: string | null;
  message: string | null; taskStatus: TaskStatus | null; originKnown: boolean; exchangeId?: string;
};
export type InboxPage = Omit<NotificationPage, 'items'> & {
  items: InboxEntry[]; hasPending: boolean; canMarkPersonal: boolean; agents: { id: string; name: string }[];
};
export type NotificationSignals = {
  observedAt: string; mention: string | null; message: string | null; reminder: string | null;
};
export type NotificationSummary = { unread: number; mentions?: number; signals?: NotificationSignals };
export type NotificationPreferences = { emailMentions: boolean; emailAgentMentions: boolean; emailTaskReminders: boolean; locale: 'es' | 'en' };
export function notificationLink(entry: Pick<InboxEntry, 'workspaceId' | 'documentId' | 'commentId' | 'taskId' | 'exchangeId'>) {
  if (entry.taskId && entry.documentId) return taskLink(entry.workspaceId, entry.documentId, entry.taskId);
  const params = new URLSearchParams({ workspace: entry.workspaceId });
  if (entry.documentId) params.set('document', entry.documentId);
  if (entry.commentId) params.set('comment', entry.commentId);
  if (entry.exchangeId) params.set('exchange', entry.exchangeId);
  return '/app?' + params;
}
