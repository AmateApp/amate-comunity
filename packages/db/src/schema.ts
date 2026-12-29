import type { HighlightAuthor, HighlightSegment, HighlightReceipt, HighlightEvidence } from './highlights';
import { pgTable, uuid, text, date, timestamp, integer, bigint, bigserial, boolean, index, primaryKey, foreignKey, customType, uniqueIndex, check, jsonb, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { knowledgeSearchVector } from './knowledge-text';
import { oauthClient, user } from './auth-schema';
import { taskPriorities, taskStatuses } from './task-statuses';
import { notificationKinds } from './notification-kinds';
import { shareRoles, workspaceRoles } from './roles';
export * from './auth-schema';
export * from './usage-schema';

const bytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
export interface WorkspaceBrandTheme {
  primary?: string; secondary?: string; accent?: string; background?: string; surface?: string;
  logo?: string | null; backgroundImage?: string | null;
}
export interface WorkspaceBranding { light: WorkspaceBrandTheme; dark: WorkspaceBrandTheme }
export interface NavigationLabel { text: string; color: string }
// One encrypted transport per Amate Server. A short-lived operator code
// authorizes changing it even before the first account can receive mail.
export const serverMail = pgTable('server_mail', {
  id: integer('id').primaryKey().default(1),
  credentials: text('credentials'),
  setupHash: text('setup_hash'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
}, t => [check('server_mail_singleton', sql`${t.id} = 1`)]);

export const workspaces = pgTable('workspaces', {
  id: text('id').primaryKey(), name: text('name').notNull(),
  formats: jsonb('formats').$type<{ locale: string; timeZone: string; weekStart: 0 | 1; currency?: string; savings?: 'transfer' | 'outflow' }>(),
  branding: jsonb('branding').$type<WorkspaceBranding>(),
  brandingRevision: integer('branding_revision').notNull().default(0),
  scribaModel: text('scriba_model'),
  homeDocumentId: text('home_document_id').references((): AnyPgColumn => documents.id, { onDelete: 'set null' }),
  taskLabels: jsonb('task_labels').$type<{ statuses: Record<string, string>; tags: Record<string, string>; emojis?: Record<string, string>; colors?: Record<string, "muted" | "foreground" | "success" | "info" | "error"> }>(),
  createdBy: text('created_by').notNull().references(() => user.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const workspaceMembers = pgTable('workspace_members', {
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  role: text('role', { enum: workspaceRoles }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.workspaceId, t.userId] }), index('members_user_idx').on(t.userId)]);
export type CompanionSetup = {
  storage?: { kind: 'local' } | { kind: 's3'; bucket: string; region: string };
  connect?: { provider: 'local' } | { provider: 'lan' | 'tailscale' | 'cloudflare' | 'proxy'; origin: string };
};
export const companionProfiles = pgTable('companion_profiles', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  name: text('name'),
  setup: jsonb('setup').$type<CompanionSetup>(),
  setupWorkspaceId: text('setup_workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
});
// Only the owner of a workspace can connect its file store. Secrets
// never travel with the workspace rows used by the editor or MCP.
export const workspaceStorage = pgTable('workspace_storage', {
  workspaceId: text('workspace_id').primaryKey(),
  userId: text('user_id').notNull(),
  bucket: text('bucket').notNull(),
  region: text('region').notNull(),
  credentials: text('credentials').notNull(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  failedAt: timestamp('failed_at', { withTimezone: true }),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
]);

export const storageQueue = pgTable('storage_queue', {
  workspaceId: text('workspace_id').notNull().references(() => workspaceStorage.workspaceId, { onDelete: 'cascade' }),
  documentId: text('document_id').notNull(),
  generation: integer('generation').notNull().default(1),
  due: timestamp('due', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.workspaceId, t.documentId] }), index('storage_queue_due_idx').on(t.due)]);

export const scribaPreferences = pgTable('scriba_preferences', {
  workspaceId: text('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  mode: text('mode', { enum: ['workspace', 'off', 'gateway', 'key', 'subscription', 'ollama'] }).notNull().default('workspace'),
  provider: text('provider', { enum: ['openai', 'anthropic', 'google'] }),
  model: text('model'),
  credentials: text('credentials'),
  accountLabel: text('account_label'),
  project: text('project'),
  hostId: text('host_id').notNull().$defaultFn(() => crypto.randomUUID()),
  revision: integer('revision').notNull().default(0),
}, t => [
  primaryKey({ columns: [t.workspaceId, t.userId] }),
  foreignKey({ columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
]);
export const notionConnections = pgTable('notion_connections', {
  workspaceId: text('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  id: text('id').notNull(),
  name: text('name'),
  credentials: text('credentials').notNull(),
}, t => [
  primaryKey({ columns: [t.workspaceId, t.userId] }),
  foreignKey({ columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
]);
export type NotionImport = { connectionId: string; pageId: string; parentId: string | null };
export type ScribaPresentation = {
  layout: 'metrics' | 'bars';
  title: string;
  unit: string;
  items: { label: string; value: number }[];
  source?: { documentId: string; blockId: string; groupBy: string; field?: string; operation: 'sum' | 'count' | 'average' | 'percent'; equals?: string; filterHash?: string; viewId?: string; viewKey: string };
};
export type ScribaStep = {
  id: number; tool: string; state: 'running' | 'done' | 'failed'; parallelGroup?: number;
  documentId?: string; blockId?: string; operationId?: string; targetTitle?: string;
  applicationDraft?: { applicationId: string; draftId: string; versionId: string | null; files: number };
  presentation?: ScribaPresentation;
  exchangeKind?: 'message' | 'request' | 'proposal';
  undoId?: string; note?: string;
  plan?: { items: string[]; convention?: string };
  check?: { label: string; assertion?: string; status: 'verified' | 'pending' | 'manual' | 'blocked'; rowId?: string; viewId?: string; propertyId?: string; templateId?: string };
  receipt?: { label: string; highlightId?: string; revision?: string; hash?: string; beforeId?: string; previousParent?: string | null; metadataRevision?: number; taskId?: string; undone?: boolean;
    previousTask?: { title: string; status: 'todo' | 'in_progress' | 'done'; dueAt: string | null; remindAt: string | null; assigneeKeys: string[] };
    parts?: { kind: 'row' | 'view' | 'property' | 'template'; id: string; name: string }[] };
};
export type ScribaAttachment = { id: string; name: string; kind: 'image' | 'table' | 'text' | 'archive'; bytes: number };
export const scribaConversationSettings = pgTable('scriba_conversation_settings', {
  workspaceId: text('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  conversationId: text('conversation_id').notNull(),
  memoryEnabled: boolean('memory_enabled').notNull().default(true),
}, t => [
  primaryKey({ name: 'scriba_conversation_settings_pk', columns: [t.workspaceId, t.userId, t.conversationId] }),
  foreignKey({ name: 'scriba_conversation_settings_member_fk', columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
]);
export const scribaTurns = pgTable('scriba_turns', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  requestId: text('request_id').notNull(),
  role: text('role', { enum: workspaceRoles }).notNull(),
  conversationId: text('conversation_id').notNull().default('default'),
  // Keep private turns out of cross-chat recall even if the member enables memory later.
  memoryEnabled: boolean('memory_enabled').notNull().default(true),
  steps: jsonb('steps').$type<ScribaStep[]>().notNull().default([]),
  highlightEvidence: jsonb('highlight_evidence').$type<HighlightEvidence>(),
  attachments: jsonb('attachments').$type<ScribaAttachment[]>().notNull().default([]),
  conversationTitle: text('conversation_title'),
  conversationPinned: boolean('conversation_pinned').notNull().default(false),
  conversationDeleted: boolean('conversation_deleted').notNull().default(false),
  question: text('question').notNull(),
  notionImport: jsonb('notion_import').$type<NotionImport>(),
  answer: text('answer'),
  localStep: text('local_step'),
  localReply: text('local_reply'),
  state: text('state', { enum: ['working', 'done', 'failed'] }).notNull().default('working'),
  stopRequested: boolean('stop_requested').notNull().default(false),
  lastStepAt: timestamp('last_step_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
  uniqueIndex('scriba_member_request').on(t.workspaceId, t.userId, t.requestId),
  index('scriba_member_history').on(t.workspaceId, t.userId, t.createdAt),
]);
// Keep the object ID after membership deletion so maintenance can erase its private bytes.
export const scribaFiles = pgTable('scriba_files', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id'),
  userId: text('user_id'),
  conversationId: text('conversation_id').notNull(),
  turnId: text('turn_id').references(() => scribaTurns.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['image', 'table', 'text', 'archive'] }).notNull(),
  bytes: integer('bytes').notNull(),
  ready: boolean('ready').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('set null'),
  index('scriba_files_owner').on(t.workspaceId, t.userId, t.conversationId),
  index('scriba_files_expiry').on(t.expiresAt),
]);
export const accountActivations = pgTable('account_activations', {
  id: text('id').primaryKey(), email: text('email').notNull(), tokenHash: text('token_hash').notNull().unique(),
  loginSearch: text('login_search').notNull().default(''),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('activations_email_idx').on(t.email), index('activations_expiry_idx').on(t.expiresAt)]);
export const workspaceInvitations = pgTable('workspace_invitations', {
  id: text('id').primaryKey(), workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  email: text('email').notNull(), role: text('role', { enum: workspaceRoles }).notNull(),
  invitedBy: text('invited_by').notNull().references(() => user.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }), revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, t => [uniqueIndex('invitations_workspace_email_idx').on(t.workspaceId, t.email), index('invitations_expiry_idx').on(t.expiresAt), check('invitations_role_check', sql`${t.role} in ('admin', 'editor', 'reader', 'viewer')`)]);
export const workspaceInviteLinks = pgTable('workspace_invite_links', {
  workspaceId: text('workspace_id').primaryKey(),
  invitedBy: text('invited_by').notNull(),
  nonce: uuid('nonce').notNull().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.invitedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
]);
export const documents = pgTable('documents', {
  id: text('id').primaryKey(), workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  parentId: text('parent_id'), title: text('title').notNull(),
  navigationLabel: jsonb('navigation_label').$type<NavigationLabel>(),
  kind: text('kind', { enum: ['page', 'folder'] }).notNull().default('page'),
  contentRevision: text('content_revision'),
  annotationsRevision: integer('annotations_revision').notNull().default(0),
  skillEnabled: boolean('skill_enabled'),
  skillOrigin: jsonb('skill_origin').$type<{ kind: 'files' | 'zip' | 'github' | 'workspace'; repository?: string; commit?: string; directory?: string }>(),
  skillFormat: text('skill_format', { enum: ['markdown', 'code', 'binary'] }),
  starterFolder: boolean('starter_folder').notNull().default(false),
  publication: text('publication', { enum: ['inherit', 'public', 'private'] }).notNull().default('inherit'),
  scribaMemoryOwner: text('scriba_memory_owner'),
  scribaMemoryEntry: text('scriba_memory_entry', { enum: ['folder', 'guide', 'notes'] }),
  // Template copies point at immutable files in this workspace's storage namespace.
  mediaOrigins: jsonb('media_origins').$type<Record<string, string>>(),
  assetBytes: bigint('asset_bytes', { mode: 'number' }).notNull().default(0),
  revision: integer('revision').notNull().default(0),
  searchText: text('search_text').notNull().default(''),
  createdBy: text('created_by').notNull().references(() => user.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletionId: text('deletion_id'),
  purgedAt: timestamp('purged_at', { withTimezone: true }),
}, t => [
  foreignKey({ name: 'scriba_memory_membership_fk', columns: [t.workspaceId, t.scribaMemoryOwner], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
  uniqueIndex('scriba_memory_entry_idx').on(t.workspaceId, t.scribaMemoryOwner, t.scribaMemoryEntry).where(sql`${t.scribaMemoryOwner} is not null`),
  check('scriba_memory_private', sql`(${t.scribaMemoryOwner} is null and ${t.scribaMemoryEntry} is null) or (${t.scribaMemoryOwner} is not null and ${t.scribaMemoryEntry} is not null and ${t.publication} = 'private' and ((${t.scribaMemoryEntry} = 'folder' and ${t.kind} = 'folder') or (${t.scribaMemoryEntry} in ('guide', 'notes') and ${t.kind} = 'page')))`),
  check('documents_skill_kind', sql`(${t.skillEnabled} is null or ${t.kind} = 'folder') and (${t.skillFormat} is null or (${t.kind} = 'page' and ${t.skillFormat} in ('markdown','code','binary')))`),
  index('documents_skills_idx').on(t.workspaceId).where(sql`${t.skillEnabled} is not null`),
  check('documents_publication_valid', sql`${t.publication} IN ('inherit','public','private')`), check('documents_kind_check', sql`${t.kind} in ('page', 'folder')`), index('documents_tree_idx').on(t.workspaceId, t.parentId), index('documents_active_idx').on(t.workspaceId, t.deletedAt), index('documents_search_idx').using('gin', sql`to_tsvector('simple', ${t.title} || ' ' || ${t.searchText})`)]);
// A workspace cleanup survives tenant deletion. Individual documents retain their accounting row.
export const assetCleanupJobs = pgTable('asset_cleanup_jobs', {
  prefix: text('prefix').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  documentId: text('document_id'),
  cursor: text('cursor'),
  listed: boolean('listed').notNull().default(false),
  listFailures: integer('list_failures').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('asset_cleanup_due_idx').on(t.nextAttemptAt), index('asset_cleanup_workspace_idx').on(t.workspaceId)]);

export const assetCleanupFiles = pgTable('asset_cleanup_files', {
  prefix: text('prefix').notNull().references(() => assetCleanupJobs.prefix, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  versionId: text('version_id').notNull().default(''),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.prefix, t.name, t.versionId] }), index('asset_cleanup_files_due_idx').on(t.prefix, t.nextAttemptAt)]);

export const communitySites = pgTable('community_sites', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  target: text('target').notNull(),
  revision: text('revision').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  logo: text('logo'),
  home: text('home'),
  enabled: boolean('enabled').notNull().default(false),
  comments: boolean('comments').notNull().default(false),
  indexing: boolean('indexing').notNull().default(false),
  passwordHash: text('password_hash'),
}, t => [uniqueIndex('community_sites_destination').on(t.workspaceId, t.target)]);

export const communityReleases = pgTable('community_releases', {
  siteId: text('site_id').notNull().references(() => communitySites.id, { onDelete: 'cascade' }),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  rootId: text('root_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  hidden: boolean('hidden').notNull().default(false),
  title: text('title').notNull(),
  markdown: text('markdown').notNull(),
  navigationLabel: jsonb('navigation_label').$type<NavigationLabel>(),
  version: integer('version').notNull(),
}, t => [primaryKey({ columns: [t.siteId, t.documentId] }), index('community_release_document').on(t.documentId)]);

export const publicReleases = pgTable('document_public_releases', {
  documentId: text('document_id').primaryKey().references(() => documents.id, { onDelete: 'cascade' }),
  title: text('title').notNull(), markdown: text('markdown').notNull(),
  navigationLabel: jsonb('navigation_label').$type<NavigationLabel>(),
  version: integer('version').notNull().default(1),
  releasedAt: timestamp('released_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workspaceTemplates = pgTable('workspace_templates', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  snapshot: jsonb('snapshot').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('workspace_templates_space_idx').on(t.workspaceId)]);

/**
 * Access to one page or folder, inherited by all of its descendants. A share
 * never lowers a role the person already has as a workspace member. `userId`
 * stays null until the address has an activated account.
 */
export const documentShares = pgTable('document_shares', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  role: text('role', { enum: shareRoles }).notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('document_shares_document_email_idx').on(t.documentId, t.email),
  index('document_shares_user_idx').on(t.userId, t.workspaceId), index('document_shares_email_idx').on(t.email),
  check('document_shares_role_check', sql`${t.role} in ('editor', 'reader', 'viewer')`),
]);
export const documentFavorites = pgTable('document_favorites', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.userId, t.documentId] })]);

export const workspaceSidebarShortcuts = pgTable('workspace_sidebar_shortcuts', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  shortcut: text('shortcut').notNull(),
  pinned: boolean('pinned').notNull().default(false),
}, t => [primaryKey({ columns: [t.userId, t.workspaceId, t.shortcut] })]);

export const documentUpdates = pgTable('document_updates', {
  id: bigserial('id', { mode: 'number' }).primaryKey(), documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  update: bytes('update').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('updates_doc_idx').on(t.documentId, t.id)]);
/** Public identity and single-use MLS KeyPackages. Private keys live on the device. */
export const scribaDevices = pgTable('scriba_devices', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  signatureKey: text('signature_key').notNull(),
  label: text('label').notNull().default('Navegador'),
  sessionKey: text('session_key'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
  index('scriba_devices_member').on(t.workspaceId, t.userId),
]);
export const scribaKeyPackages = pgTable('scriba_key_packages', {
  id: text('id').primaryKey(),
  deviceId: text('device_id').notNull().references(() => scribaDevices.id, { onDelete: 'cascade' }),
  data: text('data').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [index('scriba_key_packages_device').on(t.deviceId, t.expiresAt)]);

/** A broadcast has a private exchange with each recipient. */
export const scribaExchanges = pgTable('scriba_exchanges', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  authorId: text('author_id').notNull(),
  recipientId: text('recipient_id').notNull(),
  conversationId: text('conversation_id').notNull(),
  documentId: text('document_id').references(() => documents.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['message', 'request', 'proposal'] }).notNull(),
  state: text('state', { enum: ['open', 'changes', 'rejected', 'accepted', 'applying', 'applied', 'conflict'] }).notNull().default('open'),
  version: integer('version').notNull(),
  proposalId: text('proposal_id'),
  approvedWork: text('approved_work'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.authorId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.recipientId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
  check('scriba_exchange_distinct_members', sql`${t.authorId} <> ${t.recipientId}`),
  index('scriba_exchange_author').on(t.workspaceId, t.authorId, t.updatedAt),
  index('scriba_exchange_recipient').on(t.workspaceId, t.recipientId, t.updatedAt),
]);
export const scribaExchangeEvents = pgTable('scriba_exchange_events', {
  id: text('id').primaryKey(),
  exchangeId: text('exchange_id').notNull().references(() => scribaExchanges.id, { onDelete: 'cascade' }),
  sequence: bigserial('sequence', { mode: 'number' }).notNull(),
  version: integer('version').notNull(),
  senderId: text('sender_id').notNull(),
  action: text('action', { enum: ['message', 'request', 'proposal', 'reply', 'changes', 'reject', 'accept', 'fulfill'] }).notNull(),
  commitment: text('commitment').notNull(),
  envelope: jsonb('envelope').$type<{ deviceId: string; welcome: string; message: string; packages: Record<string, string>; signature: string; changeCommitment: string | null; proposalId: string | null }>().notNull(),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('scriba_exchange_version').on(t.exchangeId, t.version), index('scriba_exchange_sequence').on(t.sequence)]);

export const skillBlobs = pgTable('skill_blobs', {
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  hash: text('hash').notNull(), bytes: bytes('bytes').notNull(),
}, t => [primaryKey({ columns: [t.documentId, t.hash] })]);

export type SkillIssue = { part: string; message: string; severity: 'info' | 'error' };
export const skillProjections = pgTable('skill_projections', {
  documentId: text('document_id').primaryKey().references(() => documents.id, { onDelete: 'cascade' }),
  sourceRevision: text('source_revision').notNull(), codecVersion: integer('codec_version').notNull(),
  hash: text('hash').notNull(), raw: bytes('raw'),
  originalHash: text('original_hash'), originalCanonical: text('original_canonical'),
  metadata: jsonb('metadata').$type<{ name?: string; description?: string; license?: string }>().notNull(),
  diagnostics: jsonb('diagnostics').$type<SkillIssue[]>().notNull(),
  links: jsonb('links').$type<string[]>().notNull(),
}, t => [foreignKey({ columns: [t.documentId, t.originalHash], foreignColumns: [skillBlobs.documentId, skillBlobs.hash] })]);

export const documentSnapshots = pgTable('document_snapshots', {
  id: text('id').primaryKey(), documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  state: bytes('state').notNull(), revision: text('revision').notNull(), markdown: text('markdown').notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }), reason: text('reason').notNull().default('automatic'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('snapshots_doc_idx').on(t.documentId, t.createdAt)]);
/** The latest confirmed change by each editor of a block; never populated from presence. */
export const documentBlockEditors = pgTable('document_block_editors', {
  id: text('id').primaryKey(), documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  blockId: text('block_id').notNull(), actorKey: text('actor_key').notNull(),
  actorKind: text('actor_kind', { enum: ['human', 'agent'] }).notNull(),
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }), clientId: text('client_id'),
  name: text('name').notNull(), image: text('image'),
  beforeMarkdown: text('before_markdown').notNull(), afterMarkdown: text('after_markdown').notNull(),
  active: boolean('active').notNull().default(true),
  changeKind: text('change_kind', { enum: ['content', 'format'] }).notNull(),
  sequence: bigint('sequence', { mode: 'number' }).notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  editedAt: timestamp('edited_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('block_editors_actor_idx').on(t.documentId, t.blockId, t.actorKey),
  index('block_editors_document_idx').on(t.documentId, t.sequence),
  check('block_editors_kind_check', sql`${t.actorKind} in ('human', 'agent')`),
  check('block_editors_change_kind_check', sql`${t.changeKind} in ('content', 'format')`),
]);
export const documentHighlights = pgTable('document_highlights', {
  id: uuid('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  author: jsonb('author').$type<HighlightAuthor>().notNull(),
  color: text('color').notNull(),
  annotationRevision: integer('annotation_revision').notNull().default(1),
  segments: jsonb('segments').$type<HighlightSegment[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, t => [
  index('highlights_active').on(t.documentId, t.createdAt, t.id).where(sql`${t.deletedAt} is null`),
  check('highlight_color', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
  check('highlight_segments', sql`jsonb_array_length(${t.segments}) > 0`),
]);

export const highlightOperations = pgTable('highlight_operations', {
  actorKey: text('actor_key').notNull(), operationId: uuid('operation_id').notNull(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  fingerprint: text('fingerprint').notNull(),
  receipt: jsonb('receipt').$type<HighlightReceipt>().notNull(),
}, t => [primaryKey({ columns: [t.actorKey, t.operationId] }), index('highlight_ops_document').on(t.documentId)]);

export const operations = pgTable('operations', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => user.id),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }), kind: text('kind').notNull(), fingerprint: text('fingerprint').notNull(),
  result: text('result').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('operation_actor_idx').on(t.userId, t.id)]);

export interface CommentMention {
  key: string; kind: 'human' | 'agent'; name: string; userId: string; clientId: string | null;
  /** UTF-16 offsets into the plain-text body, including the @. */
  start: number; end: number;
}
/** Comments are independent of Markdown/Yjs: editing a page never rewrites its conversation. */
export const documentComments = pgTable('document_comments', {
  id: text('id').primaryKey(),
  sequence: bigserial('sequence', { mode: 'bigint' }).notNull(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  parentId: text('parent_id').references((): AnyPgColumn => documentComments.id, { onDelete: 'cascade' }),
  rootId: text('root_id').references((): AnyPgColumn => documentComments.id, { onDelete: 'cascade' }),
  depth: integer('depth').notNull().default(0), replyCount: integer('reply_count').notNull().default(0),
  actorKey: text('actor_key').notNull(), actorKind: text('actor_kind', { enum: ['human', 'agent'] }).notNull(),
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }), clientId: text('client_id'),
  name: text('name').notNull(), image: text('image'), replyTo: text('reply_to'),
  body: text('body').notNull(), mentions: jsonb('mentions').$type<CommentMention[]>().notNull().default([]),
  fingerprint: text('fingerprint').notNull(), revision: integer('revision').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  editedAt: timestamp('edited_at', { withTimezone: true }), deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, t => [
  uniqueIndex('comments_sequence_idx').on(t.sequence),
  index('comments_page_idx').on(t.documentId, t.rootId, t.sequence),
  check('comments_actor_kind_check', sql`${t.actorKind} in ('human', 'agent')`),
  check('comments_thread_check', sql`(${t.parentId} is null and ${t.rootId} is null and ${t.depth} = 0) or (${t.parentId} is not null and ${t.rootId} is not null and ${t.depth} > 0)`),
]);
export const commentReactions = pgTable('comment_reactions', {
  commentId: text('comment_id').notNull().references(() => documentComments.id, { onDelete: 'cascade' }),
  actorKey: text('actor_key').notNull(), emoji: text('emoji').notNull(),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.commentId, t.actorKey, t.emoji] }), check('comment_reactions_emoji_check', sql`${t.emoji} !~ '[[:cntrl:][:space:]]' and char_length(${t.emoji}) between 1 and 32`)]);

// The public discussion has its own storage so editor comments never enter the help center.
export const publicDocumentComments = pgTable('public_document_comments', {
  siteId: text('site_id').references(() => communitySites.id, { onDelete: 'cascade' }),
  id: text('id').primaryKey(),
  sequence: bigserial('sequence', { mode: 'bigint' }).notNull(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('public_comments_document_page_idx').on(t.documentId, t.sequence), index('public_comments_user_idx').on(t.userId)]);

export const documentTasks = pgTable('document_tasks', {
  id: text('id').primaryKey(),
  sequence: bigserial('sequence', { mode: 'bigint' }).notNull(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  blockId: text('block_id'),
  detailDocumentId: text('detail_document_id').references(() => documents.id, { onDelete: 'set null' }),
  statusOption: text('status_option'),
  tagIds: text('tag_ids').array().notNull().default(sql`'{}'::text[]`),
  priorityOption: text('priority_option'),
  priority: text('priority', { enum: taskPriorities }).notNull().default('none'),
  title: text('title').notNull(),
  status: text('status', { enum: taskStatuses }).notNull().default('todo'),
  dueAt: timestamp('due_at', { withTimezone: true }),
  remindAt: timestamp('remind_at', { withTimezone: true }),
  creatorKey: text('creator_key').notNull(),
  fingerprint: text('fingerprint').notNull(),
  revision: integer('revision').notNull().default(0),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, t => [
  index('document_tasks_detail_page_idx').on(t.detailDocumentId).where(sql`${t.detailDocumentId} is not null and ${t.deletedAt} is null`),
  index('document_tasks_page_idx').on(t.documentId, t.sequence).where(sql`${t.deletedAt} is null`),
  check('document_tasks_priority_check', sql`${t.priority} in ('none', 'urgent', 'high', 'medium', 'low')`),
  check('document_tasks_status_check', sql`${t.status} in ('todo', 'in_progress', 'done')`),
]);

export const taskAssignees = pgTable('task_assignees', {
  taskId: text('task_id').notNull().references(() => documentTasks.id, { onDelete: 'cascade' }),
  key: text('actor_key').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  clientId: text('client_id').references(() => oauthClient.clientId, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.taskId, t.key] }), index('task_assignees_identity_idx').on(t.key, t.taskId)]);

/** Inbox events belong to a person or to the exact OAuth identity they authorized. */
export const notifications = pgTable('notifications', {
  id: text('id').primaryKey(), sequence: bigserial('sequence', { mode: 'bigint' }).notNull(),
  recipientKey: text('recipient_key').notNull(), recipientKind: text('recipient_kind', { enum: ['human', 'agent'] }).notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }), clientId: text('client_id'),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: notificationKinds }).notNull().default('mention'),
  commentId: text('comment_id').references(() => documentComments.id, { onDelete: 'cascade' }),
  taskId: text('task_id').references(() => documentTasks.id, { onDelete: 'cascade' }),
  originUserId: text('origin_user_id').references(() => user.id, { onDelete: 'set null' }),
  originClientId: text('origin_client_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
}, t => [
  uniqueIndex('notification_mention_idx').on(t.commentId, t.recipientKey),
  uniqueIndex('notification_task_idx').on(t.taskId, t.kind, t.recipientKey),
  index('notification_delivery_time_idx').on(t.userId, t.createdAt, t.sequence),
  check('notifications_source_check', sql`(${t.kind} in ('mention', 'comment_reply') and ${t.commentId} is not null and ${t.taskId} is null) or (${t.kind} in ('task_assigned', 'task_reminder', 'task_completed') and ${t.taskId} is not null and ${t.commentId} is null)`),
  uniqueIndex('notifications_sequence_idx').on(t.sequence),
  index('notifications_inbox_idx').on(t.userId, t.sequence),
  index('notifications_unread_idx').on(t.userId, t.readAt),
  check('notifications_kind_check', sql`(${t.recipientKind} = 'human' and ${t.clientId} is null) or (${t.recipientKind} = 'agent' and ${t.clientId} is not null)`),
]);
export const notificationPreferences = pgTable('notification_preferences', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  emailMentions: boolean('email_mentions').notNull().default(false),
  emailAgentMentions: boolean('email_agent_mentions').notNull().default(false),
  emailTaskReminders: boolean('email_task_reminders').notNull().default(false),
  locale: text('locale', { enum: ['es', 'en'] }).notNull().default('es'),
});
export interface NotificationEmailPayload {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: string; contentType: string; contentId: string }[];
}
/** Durable, bounded retries. The frozen payload keeps provider idempotency valid. */
export const notificationEmails = pgTable('notification_emails', {
  // A reminder created in development must never reach a real address after a restart.
  deliveryMode: text('delivery_mode', { enum: ['legacy', 'development', 'production'] }).notNull().default('legacy'),
  notificationId: text('notification_id').primaryKey().references(() => notifications.id, { onDelete: 'cascade' }),
  status: text('status', { enum: ['pending', 'sending', 'sent', 'cancelled', 'failed'] }).notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  firstAttemptAt: timestamp('first_attempt_at', { withTimezone: true }),
  payload: jsonb('payload').$type<NotificationEmailPayload>(),
}, t => [index('notification_emails_pending_idx').on(t.status, t.nextAttemptAt)]);
/**
 * How one agent identity (an OAuth client authorized by one person) presents itself. The agent declares the
 * name it goes by where it lives (`declared*`, through MCP) and the person who authorized it may override
 * both (`alias*`). Neither changes the identity key; the OAuth client name and logo remain the fallback.
 */
export const agentProfiles = pgTable('agent_profiles', {
  clientId: text('client_id').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  declaredName: text('declared_name'), declaredImage: text('declared_image'),
  aliasName: text('alias_name'), aliasImage: text('alias_image'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.clientId, t.userId] })]);
/**
 * Where to wake an agent identity when its inbox receives an event. `manual` endpoints are configured by the
 * person who authorized the agent; `mcp` ones come from the MCP Events extension (events/subscribe) and expire.
 * Delivery always re-checks the notification's visibility, so revoked access or consent stops it.
 */
export const agentWebhooks = pgTable('agent_webhooks', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  source: text('source', { enum: ['manual', 'mcp'] }).notNull(),
  format: text('format', { enum: ['standard', 'claude_routine'] }).notNull().default('standard'),
  url: text('url').notNull(),
  /** Standard Webhooks signing secret (`whsec_` + base64). */
  secret: text('secret').notNull(),
  /** Bearer token some destinations require (for example a Claude scheduled task trigger). */
  token: text('token'),
  events: text('events').array().notNull(),
  workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  /** For `mcp` subscriptions: the subscribed event name and its canonical arguments. */
  eventName: text('event_name'), arguments: jsonb('arguments').$type<Record<string, unknown>>(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  lastStatus: text('last_status'), lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('agent_webhooks_identity_idx').on(t.clientId, t.userId),
  check('agent_webhooks_https_check', sql`${t.url} like 'https://%'`),
]);
/** One delivery per endpoint and notification; retries reuse the id so receivers can deduplicate. */
export const agentWebhookDeliveries = pgTable('agent_webhook_deliveries', {
  id: text('id').primaryKey(),
  webhookId: text('webhook_id').notNull().references(() => agentWebhooks.id, { onDelete: 'cascade' }),
  notificationId: text('notification_id').notNull().references(() => notifications.id, { onDelete: 'cascade' }),
  status: text('status', { enum: ['pending', 'sending', 'sent', 'cancelled', 'failed'] }).notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('agent_webhook_delivery_unique_idx').on(t.webhookId, t.notificationId),
  index('agent_webhook_delivery_pending_idx').on(t.status, t.nextAttemptAt),
]);
/** Conservatively counts every send attempt, including uncertain provider responses. */
export const notificationEmailBudgets = pgTable('notification_email_budgets', {
  period: text('period').primaryKey(), attempts: integer('attempts').notNull().default(0),
});

// ── Knowledge engine ────────────────────────────────────────────────────────
// Everything below is a projection of the document tree and its Yjs content.
// It can be dropped and rebuilt at any time; nothing here is a source of truth.
export interface KnowledgeOutlineEntry { sectionId: string; title: string; level: number; chars: number }
/** One row per indexed page: metadata declared in its Markdown plus index bookkeeping. */
export const knowledgeDocuments = pgTable('knowledge_documents', {
  documentId: text('document_id').primaryKey().references(() => documents.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  engineVersion: integer('engine_version').notNull(),
  /** `documents.updated_at` observed before reading the content that was indexed. */
  sourceUpdatedAt: timestamp('source_updated_at', { withTimezone: true }).notNull(),
  contentHash: text('content_hash').notNull(),
  docType: text('doc_type'), status: text('status'),
  summary: text('summary').notNull().default(''),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  fields: jsonb('fields').$type<Record<string, string>>().notNull().default({}),
  outline: jsonb('outline').$type<KnowledgeOutlineEntry[]>().notNull().default([]),
  chars: integer('chars').notNull().default(0),
  /** Embedding model of this page's chunks; null when they were stored without vectors. */
  embeddingModel: text('embedding_model'),
  indexedAt: timestamp('indexed_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('knowledge_documents_workspace_idx').on(t.workspaceId)]);
/** Retrieval units: one or more per section, with an optional int8-quantized unit vector. */
export const knowledgeChunks = pgTable('knowledge_chunks', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  sectionId: text('section_id').notNull(), headingPath: text('heading_path').notNull().default(''),
  ordinal: integer('ordinal').notNull(), content: text('content').notNull(),
  /** Hash of the exact text that was embedded, so unchanged chunks keep their vector. */
  embeddingHash: text('embedding_hash').notNull(),
  embedding: bytes('embedding'),
}, t => [
  index('knowledge_chunks_workspace_idx').on(t.workspaceId), index('knowledge_chunks_document_idx').on(t.documentId, t.ordinal),
  index('knowledge_chunks_text_idx').using('gin', knowledgeSearchVector(sql`${t.headingPath}`, sql`${t.content}`)),
]);
/**
 * Graph edges leaving a page. Targets are stored as written (`targetKey`) and
 * resolved against current titles at query time, so renames never leave stale links.
 */
export const knowledgeEdges = pgTable('knowledge_edges', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  sectionId: text('section_id').notNull(), relation: text('relation').notNull(),
  targetKind: text('target_kind', { enum: ['document', 'title', 'code', 'tag', 'url'] }).notNull(),
  targetKey: text('target_key').notNull(), label: text('label').notNull(),
}, t => [
  index('knowledge_edges_document_idx').on(t.documentId),
  index('knowledge_edges_target_idx').on(t.workspaceId, t.targetKind, t.targetKey),
  check('knowledge_edges_kind_check', sql`${t.targetKind} in ('document', 'title', 'code', 'tag', 'url')`),
]);

// Each save pins an immutable source version in the document. draft_id is the legacy name for the latest saved source.
export const documentApplications = pgTable('document_applications', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  blockId: text('block_id').notNull(), draftId: text('draft_id').notNull(),
  diagnostics: jsonb('diagnostics').$type<{ sourceId?: string; compile: string[] | null; preview: string[] | null }>(),
}, t => [uniqueIndex('application_document_block').on(t.documentId, t.blockId)]);
export const applicationSources = pgTable('application_sources', {
  id: text('id').primaryKey(),
  applicationId: text('application_id').notNull().references(() => documentApplications.id, { onDelete: 'cascade' }),
  source: jsonb('source').notNull(), hash: text('hash').notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('app_source_identity').on(t.applicationId, t.id)]);
export const applicationVersions = pgTable('application_versions', {
  id: text('id').primaryKey(), applicationId: text('application_id').notNull(), sourceId: text('source_id').notNull(),
  number: integer('number').notNull(), publishedBy: text('published_by').references(() => user.id, { onDelete: 'set null' }),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [foreignKey({ columns: [t.applicationId, t.sourceId], foreignColumns: [applicationSources.applicationId, applicationSources.id] }).onDelete('cascade'),
  uniqueIndex('app_version_number').on(t.applicationId, t.number)]);
export const applicationPersonalState = pgTable('application_personal_state', {
  versionId: text('version_id').notNull().references(() => applicationVersions.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  value: text('value'),
}, t => [primaryKey({ columns: [t.versionId, t.userId] })]);

// Collaborative mini apps have a fresh namespace on every source version. Only the
// random participant ID crosses the sandbox boundary, never the account ID.
export const applicationSharedState = pgTable('application_shared_state', {
  versionId: text('version_id').primaryKey().references(() => applicationVersions.id, { onDelete: 'cascade' }),
  shared: text('shared'), managed: text('managed'),
});
export const applicationParticipants = pgTable('application_participants', {
  id: uuid('id').primaryKey().defaultRandom(),
  versionId: text('version_id').notNull().references(() => applicationVersions.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  entry: text('entry'), submission: text('submission'), delivery: text('delivery'),
}, t => [uniqueIndex('application_participant_identity').on(t.versionId, t.userId)]);

// Confirmed decisions belong to a page, independently of its Yjs snapshots.
export const temporalTopics = pgTable('document_temporal_topics', {
  id: uuid('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), normalized: text('normalized').notNull(),
}, t => [
  uniqueIndex('temporal_topic_name').on(t.documentId, t.normalized),
  uniqueIndex('temporal_topic_source').on(t.documentId, t.id),
  check('temporal_topic_length', sql`length(${t.name}) between 1 and 120`),
]);

export const temporalEvents = pgTable('document_temporal_events', {
  id: uuid('id').primaryKey(), documentId: text('document_id').notNull(), topicId: uuid('topic_id').notNull(),
  entryId: uuid('entry_id').notNull(), previousId: uuid('previous_id'),
  kind: text('kind', { enum: ['set', 'end', 'correct'] }).notNull(),
  value: text('value'), reason: text('reason'),
  validFrom: date('valid_from').notNull(), validUntil: date('valid_until'),
  recordedAt: timestamp('recorded_at', { withTimezone: true, precision: 3 }).notNull(),
  timeZone: text('time_zone').notNull(), revision: integer('revision').notNull(),
  authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  blockId: text('block_id').notNull(), blockHash: text('block_hash').notNull(), sectionId: text('section_id'),
  contentRevision: text('content_revision').notNull(), quote: text('quote').notNull(), quoteStart: integer('quote_start').notNull(),
  operationId: uuid('operation_id').notNull(), fingerprint: text('fingerprint').notNull(),
}, t => [
  foreignKey({ name: 'temporal_event_topic', columns: [t.documentId, t.topicId], foreignColumns: [temporalTopics.documentId, temporalTopics.id] }).onDelete('cascade'),
  uniqueIndex('temporal_entry_source').on(t.topicId, t.entryId, t.id),
  foreignKey({ name: 'temporal_previous_entry', columns: [t.topicId, t.entryId, t.previousId], foreignColumns: [t.topicId, t.entryId, t.id] }),
  uniqueIndex('temporal_correction_once').on(t.previousId),
  uniqueIndex('temporal_topic_revision').on(t.topicId, t.revision),
  uniqueIndex('temporal_operation').on(t.authorId, t.operationId),
  index('temporal_document_cut').on(t.documentId, t.recordedAt),
  index('temporal_topic_day').on(t.topicId, t.validFrom, t.recordedAt),
  check('temporal_interval', sql`${t.validUntil} is null or (${t.value} is not null and ${t.validUntil} > ${t.validFrom})`),
  check('temporal_event_kind', sql`(${t.kind} = 'correct' and ${t.previousId} is not null and ${t.previousId} <> ${t.id} and ${t.reason} is not null)
    or (${t.previousId} is null and ${t.entryId} = ${t.id} and ((${t.kind} = 'set' and ${t.value} is not null) or (${t.kind} = 'end' and ${t.value} is null)))`),
  check('temporal_text_limits', sql`length(${t.quote}) between 1 and 600 and length(${t.value}) between 1 and 500 and length(${t.reason}) between 1 and 500`),
]);
