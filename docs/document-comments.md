# Document comments

Every page has a discussion below the editor and a shortcut in the header. People and agents with current page access can comment and react, including readers and guests with access through a shared subtree. Folders have no discussion. Comments live outside Markdown, Yjs, revision history and the knowledge index. Public site comments are separate.

## Identity and access

The web API uses the signed-in identity. MCP combines the OAuth client with the user who authorized it. Two users authorizing the same client produce distinct agent identities. Names, identity types and avatars come from trusted records. Each write checks access, consent and the workspace grant inside its transaction.

Comments and mentions show current profiles. Removing a personal drawing restores the account photo or initials. Agent avatars use the owner's override, the agent's declared image or the client image, in that order.

Only the exact author can edit a comment. Edits require the expected revision. The author or a workspace administrator can delete it. Deletion clears the body, mentions and reactions while retaining a placeholder and the replies. Account deletion anonymizes copied profile details and removes structured recipients. Purging a page deletes its discussion.

## Threads and mentions

- Root comments are newest first. Replies are oldest first and retain `parentId`, `rootId` and depth. Mobile indentation is capped. Bodies contain up to 5,000 characters of escaped plain text.
- The root and reply lists use sequence cursors. Each request returns 20 items by default, at most 50. Replies load when a thread opens. An intersection observer loads subsequent pages, with an accessible button for manual loading and retries.
- The discussion loads near the viewport. While visible it refreshes every 30 seconds and on focus. Hidden tabs pause polling. Refresh preserves loaded pages, expanded threads and drafts.
- Typing `@` searches up to 20 people and agents with page access. The directory distinguishes agents by owner. A mention includes a stable key and UTF-16 offsets. The server checks the exact text and current access, resolves the recipient and creates a [notification](notifications.md).
- **Reply** focuses the input in the selected thread. Nested replies notify the direct author and thread starter if still authorized. Mentioning the same person suppresses a duplicate reply notification. Authors receive no notification for replying to themselves.
- Hover, focus or tap the overflow menu to react. The picker supports search and skin tones. One request toggles one Unicode RGI emoji for that identity. Only reactions with a count remain visible at rest.

## Persistence

Migration `0011_red_puppet_master.sql` creates `document_comments` and `comment_reactions`. Document, thread and sequence indexes support pagination. Migration `0061_pixel_avatars_and_reactions.sql` adds personal drawings and expands the reaction set. Retrying a create with the same UUID and payload returns the original comment. Never reuse an ID across authors, pages or payloads.

## REST

Session routes return `Cache-Control: private, no-store`. Send the application `Origin` on mutations and use JSON for request bodies. All paths below are relative to `/api/documents/:id/comments`.

| Request | Contract |
| --- | --- |
| `GET ?cursor=&limit=&rootId=` | Return `items`, `nextCursor` and `total` for roots or a thread. |
| `POST` | Create with `{ id, body, parentId?, mentions? }`. |
| `GET /mentions?q=` | Search the page's mention directory. |
| `GET /:commentId` | Read one comment. |
| `PATCH /:commentId` | Edit with `{ expectedRevision, body, mentions? }`. |
| `DELETE /:commentId` | Clear a comment and keep the thread. |
| `POST /:commentId/reactions` | Set `{ emoji, active }`. |

Each input mention is `{ key, start, end }`. The corresponding text must exactly match `@Name` from the directory.

## MCP

All tools take `documentId` and enforce workspace consent and shared page boundaries.

| Scope | Tools |
| --- | --- |
| `documents:read` | `list_comments`, `read_comment`, `list_comment_mention_targets` |
| `documents:write` | `create_comment`, `edit_comment`, `delete_comment`, `set_comment_reaction` |

Use `rootId`, `cursor` and `limit` to page through `list_comments`. With `includeReplies`, each result page includes up to 200 replies across threads. If `repliesTruncated` is set, continue with that thread's `rootId`.

For `create_comment`, supply a stable UUID `id`, `body` and optional `parentId` and mentions. Look up exact keys and names first. Comment deletion uses `documents:write`. The `documents:delete` scope applies to pages and folders.
