/** A reply notifies the author of the comment it answers; a completed task notifies its creator. */
export const notificationKinds = ['mention', 'comment_reply', 'task_assigned', 'task_reminder', 'task_completed'] as const;
export type NotificationKind = typeof notificationKinds[number];
/** Every inbox event can wake an agent through a webhook. */
export const agentWebhookEvents = notificationKinds;
