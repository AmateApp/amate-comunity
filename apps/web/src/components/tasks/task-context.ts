'use client';

import { createContext } from 'react';
import type { DocumentTask, TaskAssignee, TaskStatus } from '@/lib/task-types';

export type NewTask = { title: string; blockId: string | null; reminder?: boolean; remindAt?: string; person?: TaskAssignee };
export type ReminderDraft = { remindAt?: string };
export const TaskContext = createContext<{
  tasks: DocumentTask[];
  changeStatus: (task: DocumentTask, status: TaskStatus) => Promise<void>;
  create: (draft: NewTask) => void;
  open: (taskId: string, reminder?: ReminderDraft) => void;
} | null>(null);
