import type { taskStatuses } from '@amate/db';

export const TASK_TITLE_LIMIT = 500;

export type TaskStatus = typeof taskStatuses[number];
export const taskStatusLabels: Record<TaskStatus, string> = {
  todo: 'Pendiente', in_progress: 'En curso', done: 'Completada',
};

export const taskColors = ['muted', 'foreground', 'success', 'info', 'error'] as const;
export type TaskColor = typeof taskColors[number];
export const taskColorNames: Record<TaskColor, string> = {
  muted: 'Gris', foreground: 'Carbón', success: 'Verde', info: 'Azul', error: 'Rojo',
};
export function optionColor(labels: TaskLabels | undefined, key: string): TaskColor {
  const base = key.split('.')[0];
  const defaults: Record<string, TaskColor> = { done: 'success', in_progress: 'info', urgent: 'error', high: 'foreground', medium: 'info' };
  return labels?.colors?.[key] ?? defaults[base] ?? 'muted';
}
export type TaskLabels = {
  colors?: Record<string, TaskColor>;
  statuses: Record<string, string>;
  tags: Record<string, string>;
  emojis?: Record<string, string>;
};
export type TaskSettings = { labels: TaskLabels; canEdit: boolean; canOpenSettings: boolean };

export type TaskAssignee = {
  key: string;
  kind: 'human' | 'agent';
  name: string;
  ownerName?: string;
};

export type DocumentTask = {
  id: string;
  documentId: string;
  blockId: string | null;
  title: string;
  status: TaskStatus;
  tagIds: string[];
  statusOption?: string | null;
  detailDocumentId: string | null;
  dueAt: string | null;
  remindAt: string | null;
  revision: number;
  assignees: TaskAssignee[];
  canManage: boolean;
  canChangeStatus: boolean;
};

export type PersonalTask = Pick<DocumentTask, 'id' | 'documentId' | 'title' | 'status' | 'tagIds' | 'statusOption' | 'detailDocumentId' | 'dueAt' | 'remindAt' | 'revision'> & { documentTitle: string };
export type TaskPage<T> = { items: T[]; nextCursor: string | null };

export function taskLink(workspace: string, documentId: string, task: string) {
  return '/app?' + new URLSearchParams({ workspace, document: documentId, task });
}

export function taskOptions(defaults: Record<string, string>, labels: Record<string, string> = {}) {
  return Object.entries(defaults).flatMap(([base, label]) => [
    { key: base, base, label: labels[base], fallback: label },
    ...Object.entries(labels).filter(([key]) => key.startsWith(base + '.'))
      .sort(([, a], [, b]) => a.localeCompare(b))
      .map(([key, name]) => ({ key, base, label: name, fallback: label })),
  ]);
}

export function tagOptions(labels?: TaskLabels) {
  return Object.entries(labels?.tags ?? {}).sort(([, a], [, b]) => a.localeCompare(b))
    .map(([key, label]) => ({ key, base: key, label, fallback: label }));
}
