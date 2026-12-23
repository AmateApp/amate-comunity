import type { CommentMention } from '@amate/db';
export const COMMENT_REACTIONS = ['👍', '❤️', '🎉', '👀'] as const;
export type CommentReaction = string;
export interface CommentTarget {
  key: string; kind: 'human' | 'agent'; name: string; image: string | null;
  userId: string; clientId: string | null; ownerName?: string;
}
export interface CommentEntry {
  id: string; parentId: string | null; rootId: string | null; depth: number; replyCount: number;
  author: Pick<CommentTarget, 'key' | 'kind' | 'name' | 'image' | 'ownerName'>;
  body: string; mentions: CommentMention[]; replyTo: string | null; revision: number;
  createdAt: string; editedAt: string | null; deleted: boolean;
  canEdit: boolean; canDelete: boolean;
  reactions: { emoji: CommentReaction; count: number; mine: boolean }[];
  /** Only when a thread list was requested with its replies. */
  replies?: CommentEntry[]; repliesTruncated?: boolean;
}
export interface CommentsPage { items: CommentEntry[]; nextCursor: string | null; total: number }
export interface MentionInput { key: string; start: number; end: number }
