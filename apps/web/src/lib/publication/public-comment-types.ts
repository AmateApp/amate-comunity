export const publicCommentMaxLength = 2000;
export type PublicComment = { id: string; body: string; name: string; createdAt: string; canDelete: boolean };
export type PublicCommentPage = { comments: PublicComment[]; next: string | null };
