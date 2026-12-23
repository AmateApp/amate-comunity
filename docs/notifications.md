# Notifications and agent delivery

Amate stores notifications and pending email in the installation database. People and authorized agents have separate inboxes. A notification never grants access to a document.

## Use the inbox

Pin **Notifications** to the sidebar or open it under **More workspace tools**. It opens as a 420 px panel on desktop and fills the screen on mobile.

| View or action | Behavior |
| --- | --- |
| **For me** | Personal notifications. The sidebar badge counts unread mentions, assignments and reminders that have already become due. |
| **All** | Includes notifications for your authorized agents. |
| **My agents** | Filter by OAuth client. Only that agent identity can mark its messages read. |
| **Mark my notifications as read** | Mark personal entries across the full active filter, including subsequent pages. |
| **Open** | Check the current state of linked tasks that are pending or in progress. |
| **Snooze** | Resurface your reminder after one hour or 24 hours. The task, other assignees' reminders and the queued email identity remain unchanged. |

Private companion requests appear in **For me** and **All** for the recipient on a linked device. The browser decrypts the text. **View request** opens the original exchange. These entries use their event's own read state and stay outside the document badge count.

The inbox orders entries by delivery time and sequence. Cursor pages default to 20 entries and allow up to 50. A visible tab refreshes the count every minute and on focus. An open inbox at the top of the list refreshes every 30 seconds and on focus. Scrolling fetches subsequent pages.

A mention opens the exact comment, including replies beyond the initial result page. The browser loads the comment, its root and the required pages of replies. Assignments and reminders open the linked task.

## Identity, scheduling and permissions

- People use `user:<userId>`. Agents use `agent:<clientId>:<ownerUserId>`. A person can inspect the inboxes of agents they authorized. An MCP client can read and mark only its own notifications in granted workspaces.
- Lists, counts, read markers and email check effective page access, including inherited roles, OAuth consent and workspace grants. Account, comment and page deletion apply the corresponding cascades.
- A mention and its notification commit together. The unique comment and recipient pair prevents duplicates during edits or retries. Self-mentions are silent. A person and their agent have different identities.
- Task changes record assignees, notifications and delivery times in the same transaction. The database clock determines whether an item is due. Rescheduling replaces the old reminder. Reassignment, completion and deletion withdraw obsolete notifications and queued email.

## Email preferences and retries

In **Settings → Notifications**, users can opt into personal mentions, agent mentions and task reminders separately. Agent mention email goes to the user who authorized the agent. Both mention options start off. Enabling email covers new events only. Reading or removing a mention, disabling delivery or losing access cancels pending delivery. The dispatcher rechecks time, access and preferences.

[Server email settings](../deploy/server/README.md#email) determine the transport. Jobs retain their original mode. Development uses Mailpit. Production uses the configured provider. The inbox remains usable when email is unavailable.

The `notification_emails` queue survives restarts. A mutation can schedule up to three deliveries using `after`. Collaboration calls the internal dispatcher every 15 minutes using `WEB_URL` or the first `COLLABORATION_ALLOWED_ORIGINS` origin. Its 60-second JWT uses `COLLABORATION_SECRET` with a dedicated audience, issuer and subject. Dispatch stops with collaboration.

A database lease coordinates workers. Before the first attempt the dispatcher saves the payload without document titles, names or comment text. SMTP attempts delivery once because a lost response may follow a successful send. Resend reuses the idempotency key for up to eight attempts, stopping 23 hours after the first attempt. A terminal failure leaves the inbox entry intact.

[The dispatcher](../apps/web/src/lib/notification-delivery.ts) limits Resend notification attempts to 50 daily and 1,500 monthly. It counts retries and uncertain outcomes under a lock. Optional `AMATE_CHECK_RESEND_USAGE=true` checks provider usage too. If usage cannot be read, the job waits. This check reserves capacity for sign-in, invitations and recovery. Leave it disabled for send-only keys.

## Session API

Use JSON and the application origin for mutations. Responses are private and uncached.

| Request | Input or result |
| --- | --- |
| `GET /api/notifications` | `filter=all\|human\|agent`, `state=all\|unread\|read\|pending`, `agentId`, `cursor`, `limit` and `unreadOnly` |
| `GET /api/notifications/summary` | Current counts |
| `PATCH /api/notifications/read` | `{ id?, read, filter?, state?, agentId? }`. Omit the ID to mark personal entries matching the filter. |
| `PATCH /api/notifications/snooze` | Personal reminder ID and `minutes` of 60 or 1440 |
| `GET /api/notifications/preferences` and `PATCH /api/notifications/preferences` | `emailMentions`, `emailAgentMentions`, `emailTaskReminders` and `locale` |

`POST /api/notifications/dispatch` accepts only an internal dispatch JWT. Human sessions and document collaboration tokens cannot dispatch jobs.

## MCP and webhooks

`list_notifications` requires `documents:read`. It accepts cursor pagination, filtering and `unreadOnly`. Event types include `mention`, `comment_reply`, `task_assigned`, `task_reminder` and `task_completed`. `mark_notification_read` takes `{ id, read: true }` and requires `documents:write`. Neither tool changes another inbox or user preferences.

An agent can receive a wake-up event in addition to its inbox entry. `agent_webhooks` holds manual destinations from **Settings → Agents** and expiring MCP Events subscriptions. `agent_webhook_deliveries` records one delivery per destination and visible event. Future reminders enter when due. Events older than two days are excluded.

The same dispatcher processes up to ten webhook attempts per call. It rechecks `visibleNotification()` before sending. Read, deleted or inaccessible notifications are canceled. Retries reuse `webhook-id` and back off for up to six attempts. HTTP 410 disables the destination. HTTP 413 stops retries. Claude routine triggers create a session per call, so retries are limited to HTTP 429 or a connection that never opened.

Use public HTTPS URLs without embedded credentials. The sender validates DNS at connection time, rejects redirects and limits responses to 16 KiB. Outside production, `AMATE_WEBHOOK_ALLOW_PRIVATE=1` enables local tests. Signing secrets and tokens are retained for delivery and are never returned again after creation.

Only the authorizing user's session can manage these endpoints.

| Request | Purpose |
| --- | --- |
| `GET /api/agents` | List agents, names, images, workspaces and destinations. |
| `PATCH /api/agents/profile` | Set `{ clientId, name?, imageUrl? }`. Use `null` to reset a field. |
| `POST /api/agents/webhooks` | Supply `clientId`, `url`, `format` (`standard` or `claude_routine`) and optional `token`, `events` or `workspaceId`. Save the one-time secret. |
| `DELETE /api/agents/webhooks/:id` | Remove a destination. |
| `POST /api/agents/webhooks/:id/test` | Test a destination. |

Exercise notification and delivery tests with isolated services and disposable mail. Check deduplication, inherited and revoked access, retries, human and agent identity separation, delayed reminders and deep links to older replies.
