# Amate Community product guide

Amate gives people and agents a shared tree of Markdown pages and folders. People work in a collaborative editor. Agents read and write the same pages through MCP with OAuth. The live Y.Doc is the canonical document. Markdown, search results and graph views are representations of that document.

Start with [installation](README.md#installation) to run the software. Use this guide to understand the behavior that contributors need to preserve.

| Topic | Reference |
| --- | --- |
| Deployment and persistence | [Server](deploy/server/README.md), [database migration](docs/database.md), [storage](deploy/server/storage.md), [Connect](apps/connect/README.md) |
| Collaboration | [Access](#access-and-sharing), [comments](docs/document-comments.md), [highlights](docs/document-highlights.md), [notifications](docs/notifications.md) |
| Editor | [Page navigation](#pages-and-folders), [databases](#databases-inside-pages), [mini apps](#mini-apps), [offline reading](docs/offline-reading.md) |
| Agents | [Amber](#amber), [shared skills](#shared-skills), [MCP](#mcp), [knowledge engine](#knowledge-engine), [decisions](#effective-dates) |

## First run

A new account gets a personal workspace, membership and editable onboarding pages with Yjs snapshots in one transaction. The initial page is **Your first document**. The **Getting started with a·mate** folder also contains guides to organizing and sharing, agents and mini apps, **Contributing**, and **Advanced configuration**. The advanced guides cover self-hosting, an editable architecture diagram and a weekly review exercise with a persistent agent. Each member's private memory folder is separate.

The onboarding flow covers these choices.

1. Name the companion or keep **Amber**. The name follows the account across workspaces.
2. Review the installation database. The initial server uses bundled PostgreSQL. The wizard and **Settings → Database** show the active provider, recommendations and the operator command to [move data](docs/database.md).
3. Keep local uploads or enable [S3 synchronization](deploy/server/storage.md) for the personal workspace.
4. Keep access local or prepare [Connect](apps/connect/README.md) for LAN, Tailscale, Cloudflare Tunnel or an HTTPS proxy.
5. Select a [model connection](#model-connections) or continue without AI. Editing, collaboration and MCP remain available.
6. Install the web app on this device or continue in the browser. The browser controls confirmation and shortcut placement. Standalone launches skip this offer.

An invitation retains its original destination through activation and personal setup. A short tour points out the invited workspace, workspace switcher and companion. An administrator can choose a nested page as the home page. Selecting the workspace name returns to it. The arrow opens the switcher.

### Language and appearance

English and Spanish use [i18next catalogs](apps/web/src/i18n/). The explicit `amate_locale` cookie takes precedence over ranked browser language preferences, including regional variants. Unrecognized preferences fall back to English. Users can change language at sign-in or in **Settings → Preferences**. **Appearance** stores the local system, light or dark theme choice.

Activation and recovery links carry the language to a new browser. An existing explicit preference wins. Amate creates [onboarding copies](apps/web/src/lib/onboarding/) in the activation language. Later changes to the interface language leave the user's edited pages intact.

Use `useT()` in components and `format(locale, message, values)` outside React. Supply the locale per request on the server. Keep keys, interpolation variables and plural forms aligned in both catalogs. Use `Intl` for localized dates. See [brand assets](brand/amate/README.md) for icons and motion.

## Pages and folders

The sidebar keeps the workspace switcher and account available as you move through the tree. **Search**, **My tasks** and **Notifications** are pinned initially. Use **More workspace tools** to change shortcuts, including onboarding, favorites and private memory. Favorites and sidebar preferences belong to the account and workspace.

| Action | Shortcut or control |
| --- | --- |
| Find recent pages or search title and body | Command+K on macOS, Ctrl+K on Windows or Linux. Use arrows and Enter to open a result at its matching section. |
| Search, create a page, create a folder or import | Option+K, Option+N, Option+C or Option+I. Use Alt on Windows and Linux. These shortcuts yield to editable fields and browser shortcuts. |
| Add a page, folder or template copy | Choose **+** beside Documents. New items go inside the open folder or at the root. |
| Expand children | Use the folder arrow or stacked page icon. |
| Change the navigation label | Choose **… → Organize → Navigation label** or select the label above the title. Editors can set short text, an emoji and color. |
| Inspect changes | Select the edit time under the title for dates, versions and effective dates. **Show editors** gives block attribution where permitted. |
| Move around a long page | On larger screens, select **Show sections** above the minimap to open **On this page**. Select **Hide sections** to return to the minimap. Tasks and comments appear there when available. |

You can type a title immediately. The server confirms creation before collaborative body editing starts. If the response is lost, the browser retries with the original operation ID. Search snippets and companion citations open their source section.

On mobile the editor keeps the cursor above the keyboard. Press and hold an editable block and swipe left to reveal deletion controls. The gesture works on interactive blocks, including audio, images and tables. On tall blocks the control follows the visible part of the gesture.

Editors can save a page or folder as a template. When making a copy, choose a name, location, assignees and start date. Copies include nested pages, databases, apps and pending tasks with adjusted dates. New copies start inside the workspace and require a separate publication review.

## Access and sharing

The effective role is the highest applicable workspace membership, direct grant or inherited folder grant. [Shared role resolution](packages/db/src/sharing.ts) applies in the web API and collaboration. Check access again for every operation, including search and MCP.

| Role | Capabilities |
| --- | --- |
| Reader | Browse the authorized tree, read visually, comment and react. |
| Advanced reader | Also export Markdown, download for offline reading, inspect versions, see block authors and read structured document content. |
| Editor | Also edit content, manage allowed item shares, create tasks, annotate passages and recover deleted pages. |
| Administrator | Also manage membership, publication and workspace administration. Host-level changes still require operator access. |

A reader's `GET /api/documents/:id` response omits Markdown and sections. The browser receives a read-only WebSocket session. `GET /api/documents/:id/export` and MCP `read_document` require advanced reader access or higher.

**Share** targets the selected page or folder. From the workspace view it opens workspace sharing. Administrators can invite members by [email or a single-use link and PIN](apps/connect/README.md#invite-household-members). Copying an internal page URL preserves the recipient's existing access.

Editors can grant other members reader, advanced reader or editor access to an item. Descendants inherit the grant. Manage grants at their origin. Revocation closes affected collaboration sessions. Previously accepted external grants retain their original subtree until revoked. Old pending document invitations do not activate on registration.

**Share → Publish** lists the proposed pages and visibility exceptions. Review the exact descendants before publishing. **View as a visitor** opens the reader. A visitor can read, play published audio and run published mini app versions. Personal app data stays private. Authenticated comments, site passwords, indexing, snapshot updates and withdrawal follow the [publishing rules](deploy/server/README.md#publishing).

## Editing and discussion

The [shared editor](packages/editor/src/) defines the schema and Markdown conversion for browsers and agents. Deploy compatible web and collaboration versions together. Reload existing clients after a schema change. The [editor protocol](packages/editor/src/collaboration-protocol.ts) tracks compatibility.

- **Formatting.** Select text to underline or color it. The picker remembers up to ten custom colors in this browser. Markdown supports `<u>text</u>` and `<span style="color:#397354">text</span>`.
- **Comments.** A page has a collapsible discussion with replies, mentions and reactions. Readers can participate. See [threading, REST and MCP](docs/document-comments.md).
- **Highlights.** Select a passage across formatting or paragraphs. The marker offers six colors and custom HEX values. Use F2, hover or tap to inspect authors. Toggle your mark to remove it or change its color in place. The local filter defaults to your contributions and can include individual authors or everyone. The annotations themselves are shared. Basic readers and public visitors cannot use this feature.
- **Selection changes.** Text typed inside a highlight joins it. Typing just outside stays outside. Removing the passage detaches the annotation. Restoring a version reevaluates anchors. Attach visible highlights to chat to retain the page and authors selected at that moment. See [annotation revisions and evidence](docs/document-highlights.md).
- **Math.** Use the formula control or type `$E = mc^2$` inline. For a display equation use a separate paragraph or put `$$` delimiters on their own lines in Markdown. Prices, escaped dollar signs and code remain literal. Formulas support up to 8 KiB of LaTeX. KaTeX limits macro expansion and external resource commands. You can save and repair incomplete expressions.
- **Mermaid.** Insert an editable diagram and toggle between source and preview. The source is a standard fenced code block in Yjs and Markdown. Rendering runs locally on demand.
- **Voice notes.** Record or attach 1–60 seconds, pause, resume, save or discard. Use the waveform to seek. Editors can transcribe and retry without losing audio. The shared transcript becomes searchable. The `amate-voice` block retains the text and file reference in versions and exports. The private audio requires access to the source page.
- **Offline reading.** Download one page or a folder tree. See [storage limits, session isolation and reconnect behavior](docs/offline-reading.md).

For generated audio, call `upload_voice_note` with base64 WAV data in 16-bit mono PCM at 16 kHz. Include the transcript or obtain one with `transcribe_voice_note`. Insert the returned Markdown block with `edit_section`. Use a separate operation ID for each mutation.

## Databases inside pages

A database block organizes records inside a document. Its views and properties are independent of the installation's database provider.

Type `/` at the start of a paragraph or use the insert menu. Available layouts include table, board, gallery, list, feed, dashboard, calendar and timeline. Filter the menu by typing, then use the arrow keys and Enter.

Create a row by entering a title in the first column. Open its record to edit notes and properties. Supported types include text, numbers, choices, multiple choices, status, dates, people, checkboxes, URLs, email, phone, relations, rollups, formulas and page tasks. Each view retains filters, sort order and columns. Searching within a view leaves the team's saved filters alone.

Relations use stable identifiers. Reverse relations and rollups link totals to their contributing rows. Computed fields respect current source permissions. Configure date and number language, time zone, week start and currency in **Settings → Calendar and formats**. Budget formulas can account for savings in different ways.

A linked view edits the source records under the source permissions. Use the view menu to copy its link, embed it elsewhere or manage templates. A sprint tracker shares tasks across table, board and calendar views. Assignees, due dates and reminders stay on the underlying page tasks.

For MCP, `read_database` discovers blocks, properties and paginated records. Pass `viewId` to apply saved filtering and ordering. A `multi_select` value looks like `{"choices":["Poetry","Fiction"]}`. Use the page revision with `create_database` and the block hash with `update_database`. Keep the same `operationId` on exact retries. For a sprint use `source: "tasks"` and pass the `blockId` to `create_task` or `list_document_tasks`.

## Mini apps

Insert a mini app into an editable page. Start from a calculator, form or comparison example, or describe a tool to Amber. The private conversation is linked to the selected block. A working preview remains available while an update loads. Reduced motion preferences apply to the loading state.

For group activities, choose **Star duel** or **Live poll** in an empty block, or request a collaborative app from Amber. Signed-in readers select **Join** on the same page. Each source version has separate data. Editors can run activities and send individual feedback. See [collaborative mini apps](docs/collaborative-mini-apps.md) for access rules and the shared-state API.

Apps start near the viewport. Expand, stop, restart or return to the page from the block. Each tab limits active apps. An unused offscreen app can release its slot. Apps you have interacted with retain their inputs while you scroll. On desktop the editor and chat can appear together. Mobile lets you switch between them.

See the Spanish interface in the [page](docs/screenshots/mini-apps/in-page.png), [desktop editor](docs/screenshots/mini-apps/desktop-light.png) and [expanded mobile view](docs/screenshots/mini-apps/mobile-dark.png). The [screenshot directory](docs/screenshots/mini-apps/) includes creation, chat, keyboard and theme examples.

Saving updates the shared block. Private pages enforce page permissions. A live publication follows saved updates, while a fixed release keeps its reviewed source. The current version needs user consent before accessing personal JSON state through `window.amate.readState()` or `window.amate.writeState(value)`.

Format 1 accepts a default-exported React component and local JavaScript, JSX, TypeScript, TSX and CSS files. Consult the [application schema](packages/editor/src/application.ts) for the supported package catalog. The optional `@amate/shadcn-ui` catalog provides controls and composition helpers under `@/components/ui/`. Use local CSS and `--amate-*` tokens for custom layouts. The isolated iframe receives the effective theme, locale and motion preference.

The Yjs block contains the title, height and reference. The database stores source versions and personal data. Collaboration commits the source, immutable version and Yjs update in one transaction before broadcasting. See [runtime configuration](deploy/server/README.md#configuration-and-data).

Agents can request complete examples with `read_application_pattern`. Use the page revision with `create_application_draft`. Read the current source with `read_application_draft` and include its identifier when saving with `update_application_draft`. Use `application_diagnostics` for browser errors. Each write needs its own operation ID.

## Tasks and reminders

Open **Tasks** at the end of a page and press Enter after each title. Alternatively use the block menu or type `@` and choose an eligible person or agent. The block text becomes the initial task title. Assignments can refer to the stable block ID.

Type `Read the draft. Remind me in 20 minutes` or `@remind Friday at 2pm`. Review the proposed time before saving. Select the underlined phrase to change or remove the reminder. For a block with an existing task, choose that task or create a new reminder. The delivery time and due date are independent. Advanced settings contain due date, state and tags.

**My tasks** collects assignments for the current workspace. Search or filter by state and tag. Open a task to edit, complete or create a private detail page. [Notifications](docs/notifications.md) link to the precise task or comment. Snoozing affects your own reminder. Device sound preferences independently cover mentions, assignments, agent messages, reminders and completed companion work.

MCP agents use `list_my_tasks`, `list_document_tasks`, `read_task` and `list_notifications` with `documents:read`. Resolve assignees through `list_comment_mention_targets`. An empty `assigneeKeys` defaults to the creator unless `assignToMe` is false. With the appropriate role and `documents:write` use `create_task`, `update_task` and `delete_task`. Reuse the create UUID for a retry. Updates and deletions require the task revision. [Task state and assignment logic](apps/web/src/lib/document-tasks.ts) is shared.

## Effective dates

A confirmed decision has two time axes. The effective date answers which agreement applied on a given day. The recording cutoff limits the answer to entries already recorded at that time. Effective dates use the workspace calendar. A cutoff can be local end of day or a UTC instant.

1. Save a paragraph, open its block menu and choose **Record effective dates**. Review a quote of up to 600 characters. Select or create a concept and enter the agreed value.
2. Enter the first effective date and optionally the first day the decision stops applying. Confirm future entries as scheduled. Reload if the paragraph or concept changes while the form is open.
3. Open **Effective dates** from the edit timestamp or history. **Decision changed** starts a new interval. **Correct record** replaces a value or date and requires a reason. **View previous record** preserves access to prior evidence. **End validity** leaves a gap until the next agreement.
4. **View evidence** shows the original quote and flags changed or missing paragraphs. Its link retains the event, effective date and recording cutoff.

Only a person with editing permission can confirm a decision. Advanced readers and authorized agents can inspect sources within their current access. Editing, moving, copying or restoring pages and rebuilding the index never confirm decisions automatically. Folder searches follow the current tree. Coverage begins with explicit records, including backdated ones.

For example, suppose payment terms were recorded as 30 days on October 1. On November 12, a change to 15 days was recorded effective November 1. On November 20 someone corrected that entry to 20 days. Keeping the effective day fixed gives these answers.

| Records available through | Terms on November 5 | Evidence |
| --- | --- | --- |
| November 5 | 30 days | October 1 agreement |
| November 15 | 15 days | November 12 entry |
| November 21 | 20 days | November 20 correction |

Ask Amber which terms applied on November 5 based on the records available by November 15, and request a citation. Missing evidence should be reported explicitly.

## Shared skills

A skill is a workspace folder with a `SKILL.md` entry point. Choose **Create or import skill** to start from scratch, import a ZIP, select a public GitHub repository or install ICM Architect. Select a subdirectory when several skills share one repository. **Use as skill** registers an existing folder while preserving page IDs, comments and tasks. See the [Agent Skills specification](https://agentskills.io/specification).

Use the visual editor for Markdown and the property fields for name, description, license and YAML. The file editor exposes source syntax where necessary. Scripts and data files use a code editor. Binary resources support replacement and download. Link files relative to the package, for example `references/rules.md`. Add an image to the package before referencing it. Portable files support Markdown-compatible blocks. Use ordinary workspace pages for databases, mini apps and voice notes.

Saving makes the new revision available to the catalog and the next agent read. Incomplete packages retain their diagnostics. Amber selects only valid, enabled skills. The portable `allowed-tools` field grants no additional rights. Document permissions still apply.

| Operation | Agent tools and requirements |
| --- | --- |
| Discover | `list_skills` returns a paginated catalog. |
| Load | `read_skill` returns the entry file and manifest. When using a skill, request `forUse=true`. Continue both cursors at the same revision. |
| Read a resource | `read_skill_resource` requires a package path and expected revision. Reload the package if paths or content change. |
| Install | `import_skill` accepts files, ZIP or GitHub and records the resolved commit. `register_skill` indexes an existing folder. |
| Maintain | `update_skill_file` adds or changes files. `validate_skill` returns diagnostics. `set_skill_enabled` changes availability. Reuse each operation ID only for identical retries. |
| Export | `export_skill` streams ZIP chunks at the requested revision. Reading portable files and exporting require advanced reader access or higher. |

Unchanged files export byte for byte. Editing can normalize Markdown delimiters, whitespace and line endings. Projection changes trigger regeneration on the next read. Storage accounting includes retained originals, generated files, binary resources, revisions and template snapshots. Identical assets are deduplicated by page and hash.

The [ICM Architect fixture](tests/fixtures/skills/README.md) pins 25 original files and the MIT license. Try asking Amber to use ICM Architect to prepare a monthly close in the Operations folder. Build creates pages at the chosen destination. `AGENTS.md` and `CONTEXT.md` carry guidance across conversations. Restructure inventories the current tree and references before proposing changes.

### Existing Notion imports

The file importer hides new Notion imports. Existing OAuth redirects can complete and pending jobs can resume. Already imported pages stay editable. The member's model adapts Markdown. The importer consults Notion for temporary private download links and linked databases. Results link to created pages and allow retries for pending work.

If maintaining an existing integration, keep read access scoped to the relevant pages. The [Notion OAuth connection](https://developers.notion.com/guides/authorization/overview) uses `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` and the exact application origin followed by `/api/notion/oauth`. Docker reads optional credentials from `.local/server-integrations.env`. Disconnecting removes the member's encrypted credential for the workspace.

## Amber

The companion button opens chat in the lower right corner. On mobile, chat fills the screen. On desktop you can keep editing while it runs. The header shows the current phase. **Stop response** keeps partial output. **View activity** shows tool calls. **Continue request** resumes interrupted work by rechecking current pages and completed steps.

Amber uses the member's identity and workspace permissions. Each message carries the current page or folder as context. Ask Amber to summarize this page, create a guide here or find another document by title, path or contents. Section citations point to the sources. During collaborative writing, other readers can follow the companion's cursor. Requests involving visible controls, such as expanding a folder or opening a search result, run in the originating tab. Keep that tab open.

For a multi-page deliverable, Amber can plan the work, check records, relations, views, templates and calculations, then report missing inputs. Inspect the recorded changes before undoing a supported document operation.

### Memory and conversations

Open the private memory folder from chat or the document tree. **How memory works** is read-only. **My notes** uses the editor and keeps versions. Each member has a separate folder. On the first read, Amber can add knowledge metadata while preserving the notes.

Memory starts enabled in each conversation. Disable **Use memory in this chat** to stop reading and saving memories and searching other conversations for that chat. The thread stays in the member's private history. Private memory and chat do not belong in published pages, shared skill packages or S3 exports.

### Model connections

Open the companion's personal settings from chat or **Settings → Agents**. The model belongs to the member and workspace. A change applies to the next request. A model connection never expands document permissions.

| Connection | Configuration |
| --- | --- |
| Server Ollama | Run `make ai` or configure the [server endpoint](deploy/server/README.md#models-and-integrations). Choose a model with tool support. |
| Ollama on this computer | Run Ollama on the device where you use chat. Allow the exact Amate origin in `OLLAMA_ORIGINS`. |
| Personal API key | Select OpenAI, Anthropic or Google. Supply your key and request the provider's model catalog. The provider account bears usage costs. |
| ChatGPT | Choose the authorization flow and approve delegated access. Use models available to that account. |
| Configured provider connections | Where available, use an authorized Claude Console key or a Gemini project with the required Google permissions. |
| Off | Continue using documents, search and connected agents without companion inference. |

For ChatGPT on loopback, dynamic registration uses `http://127.0.0.1:<port>/api/scriba/oauth/openai`. Hosted installations need a client approved for delegated access. Set `SCRIBA_CHATGPT_CLIENT_ID` and the client secret if issued. For Google use `SCRIBA_GOOGLE_CLIENT_ID` and `SCRIBA_GOOGLE_CLIENT_SECRET`. Register the public `BETTER_AUTH_URL` origin with the matching `/api/scriba/oauth/openai` or `/api/scriba/oauth/google` path. These credentials are separate from account sign-in.

For the optional local Codex CLI integration test, sign in with `codex login` and run `pnpm test:scriba`. It starts isolated services and uses a real local subscription. Keep `AMATE_SCRIBA_RUNTIME=codex-local` limited to loopback development with disposable data.

### Attachments and dictation

Attach up to three files per message, each up to 4 MiB after preparation. Supported inputs include XLSX, CSV, TSV, DOCX, plain text, Markdown, PDFs with selectable text, JPG, PNG and WebP. The browser prepares PDFs and large photos. The server strips photo metadata, limits the longest side to 1,920 px and compresses readable document content. The private file store retains the resulting representation for that member and conversation.

Use the microphone for up to a minute, then confirm or cancel. Server-side Whisper processes the audio in memory. Review the transcript in the draft before sending. Dictation and published voice note blocks have different lifecycles.

### Workspace messages

Use **Workspace messages** or ask Amber to request a review from a teammate. Each recipient gets a separate conversation. For a proposed edit, select a page and section and compare the previous and proposed content. You can also propose a rename or move. Sending a proposal requires edit access. The recipient needs at least advanced reader access. They can approve the exact version, reject it with a reason or ask for clarification. Changes to the source require another review.

Open **Linked devices** to inspect or unlink browsers. A new device starts receiving messages when linked. Counts and sounds reflect messages that device can open. If a recipient has never opened the workspace, the sender's browser retains the pending request for a later attempt. **View request** in the inbox opens the original exchange and shares its read marker.

Message bodies, drafts and feedback use [MLS](https://datatracker.ietf.org/doc/html/rfc9420). The server still handles participants, linked document IDs and exchange status. On approval the browser sends the exact edit to the document service for a fresh permission check. Asking a model to draft a suggestion sends the selected section and instructions to the chosen provider. See the [implementation's security notes](https://github.com/LukaJCB/ts-mls#%EF%B8%8F-security-disclaimer).

## MCP

Open **Settings → Agents → Connect new**. Copy the setup prompt or follow the manual instructions for your client. Use the installation's `/mcp` URL, Streamable HTTP and OAuth. Review the selected workspaces and scopes before granting consent. Refresh `tools/list` after a server update. Start with `whoami` and `list_workspaces`.

The [MCP route](apps/web/src/app/mcp/route.ts) handles stateless requests. The 2025 protocol profiles negotiate through `initialize`. The 2026 profile supplies capabilities and version on each request. The server uses OAuth discovery, PKCE S256, consent, token issuance and JWKS. It accepts client metadata documents and supports dynamic registration for compatible clients.

Scopes are `documents:read`, `documents:write` and `documents:delete`. A grant covers the selected workspaces. New workspaces require consent. Check current access on every call. A workspace marked `access: "shared"` restricts the client to the granted subtree with its effective roles. Sharing and account administration stay in the application.

### Identity and delivery

`whoami` returns the identity key, name, client, authorizing account and workspaces. `update_my_profile` sets agent profile information. A drawn avatar uses 16 rows of 16 hexadecimal palette indices with zero for transparent pixels. **Settings → Agents → Your agents** lets the authorizing member override the name or image. Clearing the override restores the supplied profile.

Agents can poll `list_notifications` or subscribe to events through `events/list`, `events/subscribe` and `events/unsubscribe`. Manual destinations support signed webhooks and Claude routine triggers. See [notification delivery and retries](docs/notifications.md#mcp-and-webhooks). Deliveries carry `webhook-id`, `webhook-timestamp` and `webhook-signature`. MCP subscriptions include `X-MCP-Subscription-Id`. Deduplicate retries by delivery ID.

### Reading and writing

1. Use `list_documents` or `search_documents` to locate a node. Check `kind` and the returned role.
2. `read_document` returns Markdown, a content `revision`, a `metadataRevision` and sections with stable IDs and hashes. A folder has empty Markdown and sections. Its revision is the metadata revision as text.
3. Use `edit_document` with the content revision or `edit_section` with a section ID and hash. Each section ends at the next heading of any level. The opening text belongs to `preamble`. Include the heading when replacing a named section. Additional headings create new sections.
4. `create_document` creates a new node each time. The default kind is `page`. Use `kind: "folder"` without Markdown for a folder. `parentId` nests either kind. Use `set_navigation_label` for display labels and `metadataRevision` as `expectedRevision` for `move_document` and `delete_document`.
5. Preserve `operationId` when retrying the exact same mutation. On `conflict`, reread the affected document or section and issue a fresh operation for the revised change.

Browser and MCP updates share the active Y.Doc and mutex. Persist before broadcasting. Never overwrite collaborative state with an old Markdown export. See [comment tools](docs/document-comments.md#mcp), [highlight selectors](docs/document-highlights.md), [task operations](#tasks-and-reminders) and [mini apps](#mini-apps).

## Knowledge engine

For a weekly review, ask a persistent agent to read the workspace guide, inspect changes since the previous review, open relevant sections and record decisions with links to their sources. Keep stable team conventions in a root `AGENTS` page and more specific rules in an `AGENTS` page in each folder. Folder instructions are returned nearest first. Respect current access on every pass.

| Tool | Use |
| --- | --- |
| `get_workspace_guide` | Read the writing protocol, accessible instructions, annotated tree, frequently linked pages, missing links and recent changes. Supply a document ID for folder instructions. |
| `search_knowledge` | Find sections by multilingual similarity and case- and accent-insensitive keyword coverage. Filter by type, tag or highlight author. |
| `get_document_context` | Inspect fields, outline, ancestors, children, typed relations, backlinks, entities, URLs and similar pages. |
| `read_sections` | Retrieve only the required sections and their hashes. |
| `lookup_entity` | Find references to identifiers, tags and external URLs. Omit the name for frequently referenced entities. |
| `query_temporal_memory` | Check [confirmed decisions](#effective-dates) by effective day, recording cutoff, time range, concept, document or folder. |
| `recent_changes` | Review modified pages and block-level authorship. Distinct agent identities remain separate. |

### Writing conventions

The [knowledge protocol](apps/web/src/lib/knowledge/protocol.ts) is the authoritative contract. On an ordinary page, place one fenced `amate` block at the beginning, outside lists and quotes. Portable skill files keep their own properties.

```amate
type:: decision
status:: accepted
tags:: storage, recovery
summary:: Keep a tested off-host backup of every installation.
```

The block remains in Yjs, MCP reads and Markdown exports. Human-facing previews hide it. Never use hidden metadata to store secrets. Older pages may have a leading field list. Preserve its values when moving them into the block.

- Link pages by their `/app?workspace=<workspaceId>&document=<documentId>` URL to survive renames. A title link such as `[[Quarterly review]]` can describe a missing page. Unresolved titles appear in the knowledge map.
- A link in a field creates a typed relation such as `depends-on` or `supersedes`. Mention important relationships in the visible text too. Backtick identifiers make useful entity references.
- Record changelog entries under newest-first dated headings on a `type:: changelog` page. Give each decision its own page with context, decision, consequences and alternatives. Supersede accepted decisions with a new linked page.

### Indexing and permissions

`knowledge_documents`, `knowledge_chunks` and `knowledge_edges` are rebuildable projections of the tree and persisted Yjs snapshots and updates. The web service refreshes stale entries using document update timestamps, including moves, renames and trash operations. Unchanged chunks retain their vectors.

The optional local embedding model is `Xenova/paraphrase-multilingual-MiniLM-L12-v2`. A normalized vector occupies 384 signed bytes. Similarity runs in memory per workspace. Set `KNOWLEDGE_EMBEDDINGS=off` to skip embeddings. When unavailable, search reports `semantic: false` and keyword and graph tools continue working.

Knowledge tools require advanced reader access or higher. Filter every map, result, relationship, entity and change by current document access and workspace consent. A shared index must never reveal inaccessible titles or snippets.

## Trash and account lifecycle

Editors and administrators can search, preview and recover deleted pages and folders for 30 days from `deletedAt`. A shared `deletionId` groups one subtree deletion. Recovery restores descendants removed by the same operation. Older deletions stay in Trash. A recovered item returns to the root if its parent is unavailable.

Permanent deletion requires confirmation. Purge marks `purgedAt`, removes content, revisions and projections, and schedules object cleanup. Maintenance retains media still referenced by active pages, recoverable items, versions or templates. It rechecks references before deleting stored files.

Use `GET /api/trash?workspaceId=…` and `GET /api/documents/:id/trashed` for inspection. `POST /api/documents/:id/recover` and `POST /api/documents/:id/purge` require `expectedRevision` and `operationId`.

**Settings → Usage** reports resources on this installation. Existing `tab=plan` links open Usage. The **Danger zone** has separate actions, each requiring an application session, JSON, the installation origin and the exact name in `confirmation`.

| Action | Endpoint | Consequence |
| --- | --- | --- |
| Leave a workspace | `POST /api/workspaces/:id/leave` | Returning requires a new invitation. The last administrator must first appoint another administrator or delete the workspace. |
| Delete a workspace | `DELETE /api/workspaces/:id` | An administrator permanently removes the workspace and its history for everyone. This bypasses Trash. |
| Delete an account | `DELETE /api/account` | Revoke sessions and connections. Remove sole-member workspaces. Shared workspaces need a remaining administrator. Supply `expectedSpaces` to detect changes since review. |

See [account lifecycle handling](apps/web/src/lib/account-lifecycle.ts) for permission checks and cleanup.
