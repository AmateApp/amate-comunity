import { connect as openLocalLease, type Socket as LocalLease } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { Server, type Connection, type Document } from '@hocuspocus/server';
import { fileHash, getDb, projectedFile, closeDb, databaseConnection, sessionDatabaseUrl } from '@amate/db';
import { hasRole } from '@amate/db/roles';
import {
  reconcileDocument, decodeSkillText, SKILL_CODEC_VERSION, skillNodeNames, type SkillFormat, DocumentConflictError, InvalidMarkdownError, EDITOR_PROTOCOL_VERSION, companionWriting, editDocument, editSection, readDocument, sectionRanges, validateDocument,
  databaseProtocol, decodeDatabase, appendDatabase, restoreDatabase, updateDatabase, readDatabaseSource, readDatabases, databaseCreateInput, databaseUpdateInput, databaseReadInput,
  type DatabaseReceipt,
} from '@amate/editor';
import Redis from 'ioredis';
import { Client } from 'pg';
import * as Y from 'yjs';
import { z } from 'zod';
import { authorize, ServiceError, verifyToken, verifyPermissionInvalidationToken, type Identity } from './auth';
import { mutateHighlight } from './highlights';
import { DocumentMutex } from './mutex';
import { deploymentIdentity } from './deployment';
import { startNotificationWorker } from './notification-worker';
import { runApplicationOperation } from './applications';
import { registerSkillFolder } from './register-skill';
import { rebuildProjection, fileContext, type SkillGuard, cloneDocument, databaseAtSnapshot, loadDocument, operationFingerprint, persistUpdate, readSnapshot, replayOperation, snapshotDocument } from './persistence';

const mutationSchema = z.object({
  expectedRevision: z.string().max(128).optional(), markdown: z.string().optional(),
  sectionId: z.string().max(200).optional(), expectedHash: z.string().max(128).optional(),
  snapshotId: z.string().max(200).optional(), operationId: z.string().min(1).max(200).optional(),
  skillGuard: z.object({ folderId: z.string().max(200), path: z.string().max(512), packageRevision: z.string().length(64) }).optional(),
  reason: z.enum(['before-delete', 'before-restore', 'manual']).optional(),
}).passthrough();

/** Capabilities the web application checks before relying on them (see `/health`). */
export const COLLABORATION_FEATURES = ['document-shares'] as const;
const permissionsChanged = { code: 4403, reason: 'Los permisos cambiaron. Vuelve a conectar.' };

const reloadEditor = { code: 4409, reason: 'Recarga la página para abrir este bloque con la versión actual del editor.' };
// Protocol 5 introduced databases. Existing database-only tabs can keep their
// session until a block requiring the newer schema reaches the document.
function requiredBlockProtocol(doc: Y.Doc) {
  let protocol = 0;
  for (const node of doc.getXmlFragment('default').createTreeWalker(() => true)) {
    if (node instanceof Y.XmlText) {
      const changes: { attributes?: Record<string, unknown> }[] = node.toDelta();
      if (changes.some(change => Object.keys(change.attributes ?? {}).some(key => /^(underline|textColor)(--|$)/.test(key)))) protocol = Math.max(protocol, 9);
    }
    if (!(node instanceof Y.XmlElement)) continue;
    if ((skillNodeNames as readonly string[]).includes(node.nodeName)) protocol = Math.max(protocol, 8);
    if (node.nodeName === 'voiceNote') protocol = Math.max(protocol, 7);
    if (node.nodeName === 'applicationBlock') protocol = Math.max(protocol, 6);
    if (node.nodeName === 'databaseBlock') protocol = Math.max(protocol, databaseProtocol(decodeDatabase(String(node.getAttribute('spec')))));
  }
  return protocol;
}
function supportsProtocol(connection: Connection, minimum: number) {
  const protocol = Number(new URL(connection.request.url).searchParams.get('editorProtocol'));
  return !minimum || (Number.isInteger(protocol) && protocol >= minimum && protocol <= EDITOR_PROTOCOL_VERSION);
}
function requireBlockSchema(connection: Connection, doc: Y.Doc) {
  if (!supportsProtocol(connection, EDITOR_PROTOCOL_VERSION) && !supportsProtocol(connection, requiredBlockProtocol(doc))) {
    connection.sendStateless(JSON.stringify({ type: 'save-error', code: 'editor_version_mismatch', message: reloadEditor.reason }));
    throw Object.assign(new Error(reloadEditor.reason), reloadEditor);
  }
}

/** Older schemas can remove unknown nodes. Disconnect before applying or broadcasting the durable update. */
function closeIncompatibleEditors(document: Document, next: Y.Doc) {
  let required: number | undefined;
  for (const connection of document.connections.keys()) {
    if (supportsProtocol(connection, EDITOR_PROTOCOL_VERSION)) continue;
    required ??= requiredBlockProtocol(next);
    if (!supportsProtocol(connection, required)) {
      connection.sendStateless(JSON.stringify({ type: 'save-error', code: 'editor_version_mismatch', message: reloadEditor.reason }));
      connection.close(reloadEditor);
    }
  }
}

async function requireConnectionRole(identity: Identity, sessionRole: Identity['role']) {
  if (await authorize(identity) !== sessionRole) {
    // The client's negotiated role stays fixed until it starts a new session.
    throw Object.assign(new Error(permissionsChanged.reason), permissionsChanged);
  }
}

function send(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(data));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    length += buffer.length;
    if (length > 8 * 1024 * 1024) throw new ServiceError('too_large', 'La solicitud es demasiado grande.', 413);
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new ServiceError('invalid_json', 'JSON no válido.'); }
}

function durable(document: Y.Doc): string {
  return JSON.stringify({
    type: 'durable', stateVector: Buffer.from(Y.encodeStateVector(document)).toString('base64'),
    revision: readDocument(document).revision,
  });
}

export function createCollaborationServer(options: {
  publishInvalidation?: (workspaceId: string) => Promise<void>;
  isOwner?: () => boolean;
} = {}) {
  const isOwner = () => options.isOwner?.() ?? true;
  function requireOwner() {
    if (!isOwner()) throw new ServiceError('unavailable', 'La colaboración está recuperando su conexión. Reintenta la operación.', 503);
  }
  const mutex = new DocumentMutex();
  const releases = new WeakMap<Connection, () => void>();
  const durableUpdates = new WeakSet<Connection>();
  const sectionHashes = new WeakMap<Document, Map<string, string>>();
  const expirations = new Map<Connection, ReturnType<typeof setTimeout>>();
  function expireConnection(connection: Connection, identity: Identity) {
    clearTimeout(expirations.get(connection));
    const timer = setTimeout(() => {
      expirations.delete(connection);
      connection.close({ code: 4401, reason: 'La sesión de colaboración caducó.' });
    }, Math.max(0, identity.expiresAt * 1000 - Date.now()));
    timer.unref();
    expirations.set(connection, timer);
  }
  const server = new Server<Identity>({
    name: 'amate', port: Number(process.env.PORT ?? 1234), address: process.env.HOST ?? '0.0.0.0',
    quiet: true, debounce: 300_000, maxDebounce: 300_000, stopOnSignals: false,
    websocketOptions: { maxPayload: 3 * 1024 * 1024 },
    async onConnect({ requestHeaders }) {
      requireOwner();
      const origin = requestHeaders.get('origin');
      const allowed = (process.env.COLLABORATION_ALLOWED_ORIGINS ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000')
        .split(',').map(value => value.trim()).filter(Boolean);
      if (origin && !allowed.includes(origin)) throw new ServiceError('forbidden', 'Origen de colaboración no permitido.', 403);
    },
    async onAuthenticate({ token, documentName, connectionConfig }) {
      requireOwner();
      const identity = await verifyToken(token, documentName);
      identity.role = await authorize(identity, identity.companionWriter);
      requireOwner();
      connectionConfig.readOnly = identity.companionWriter || !hasRole(identity.role, 'editor');
      return identity;
    },
    async connected({ connection, context }) {
      connection.onClose(() => {
        clearTimeout(expirations.get(connection));
        expirations.delete(connection);
      });
      expireConnection(connection, context);
    },
    async onTokenSync({ token, documentName, context, connection }) {
      requireOwner();
      const identity = await verifyToken(token, documentName);
      if (identity.userId !== context.userId || identity.workspaceId !== context.workspaceId || identity.companionWriter !== context.companionWriter) throw new ServiceError('unauthorized', 'No se puede cambiar la identidad de la conexión.', 401);
      await requireConnectionRole(identity, context.role);
      requireOwner();
      identity.role = context.role;
      Object.assign(context, identity);
      expireConnection(connection, identity);
      return identity;
    },
    async onLoadDocument({ documentName }) {
      return mutex.run(documentName, async () => {
        requireOwner();
        const document = await loadDocument(documentName, { refreshMemoryGuide: true });
        if (!isOwner()) { document.destroy(); requireOwner(); }
        return document;
      });
    },
    async beforeHandleMessage({ documentName, connection, context }) {
      const release = await mutex.acquire(documentName);
      try {
        requireOwner();
        await requireConnectionRole(context, context.role);
        requireOwner();
        releases.set(connection, release);
      } catch (error) { release(); throw error; }
    },
    async beforeSync({ type, payload, document, context, connection }) {
      requireOwner();
      requireBlockSchema(connection, document);
      if (type === 0) return;
      if (type !== 1 && type !== 2) throw new ServiceError('invalid_update', 'Tipo de actualización no permitido.');
      if (payload.length > 3 * 1024 * 1024) throw new ServiceError('too_large', 'La actualización es demasiado grande.', 413);
      const clone = cloneDocument(document);
      try {
        Y.applyUpdate(clone, payload);
        requireBlockSchema(connection, clone);
        validateDocument(clone);
        // Read-only clients send their already-known state during the handshake; that is harmless.
        const changed = !Buffer.from(Y.encodeStateAsUpdate(clone)).equals(Buffer.from(Y.encodeStateAsUpdate(document)));
        if (!changed) return;
        if (connection.readOnly) throw new ServiceError('forbidden', 'Este documento es de solo lectura.', 403);
        const persisted = await persistUpdate(context, payload, clone, undefined, document, { reconcileOfflineIds: type === 1 });
        requireOwner();
        closeIncompatibleEditors(document, clone);
        // Publish the whole committed correction together. Hocuspocus applies the
        // original payload next, which Yjs has already integrated in this case.
        if (persisted !== payload) Y.applyUpdate(document, persisted, { source: 'local', context });
        durableUpdates.add(connection);
      } catch (error) {
        connection.sendStateless(JSON.stringify({ type: 'save-error', message: 'Los cambios no fueron confirmados. Se reintentará al reconectar.' }));
        throw error;
      } finally { clone.destroy(); }
    },
    async afterHandleMessage({ document, connection, context }) {
      try {
        requireOwner();
        // Presence-only peers never need the editor's durable save acknowledgement.
        if (context.companionWriter) return;
        const acknowledgement = durable(document);
        if (durableUpdates.has(connection)) document.broadcastStateless(acknowledgement);
        else connection.sendStateless(acknowledgement);
      } finally {
        durableUpdates.delete(connection);
        releases.get(connection)?.(); releases.delete(connection);
      }
    },
    async beforeHandleAwareness({ context, document, states }) {
      if (!context) return;
      for (const state of states.values()) {
        // Presence identity is stamped from the authenticated connection.
        state.user = { id: context.companionWriter ? 'companion:' + context.userId : context.userId, name: context.name, color: context.color };
        if (state.companionWriting !== undefined) {
          const draft = context.companionWriter && companionWriting.safeParse(state.companionWriting);
          if (draft && draft.success && !sectionHashes.has(document)) {
            sectionHashes.set(document, new Map(sectionRanges(document).map(section => [section.id, section.hash])));
            document.once('update', () => sectionHashes.delete(document));
          }
          if (!draft || !draft.success || sectionHashes.get(document)?.get(draft.data.sectionId) !== draft.data.expectedHash) {
            delete state.companionWriting;
          }
        }
      }
    },
    async onStoreDocument({ document, documentName, clientsCount }) {
      await mutex.run(documentName, async () => { if (isOwner()) await snapshotDocument(documentName, document, clientsCount ? 'automatic' : 'disconnect'); });
    },
    async onDisconnect({ document, documentName, clientsCount }) {
      if (clientsCount === 0) await mutex.run(documentName, async () => { if (isOwner()) await snapshotDocument(documentName, document, 'disconnect'); });
    },
    async onDestroy() {
      for (const timer of expirations.values()) clearTimeout(timer);
      expirations.clear();
    },
    async onRequest({ request, response }) {
      await handleHttp(request, response);
      // Hocuspocus uses an empty rejection to signal a handled HTTP response.
      throw null;
    },
  });

  async function invalidateConnections(workspaceId: string): Promise<number> {
    requireOwner();
    let invalidated = 0;
    for (const document of [...server.hocuspocus.documents.values()]) {
      await mutex.run(document.name, async () => {
        for (const connection of [...document.connections.keys()]) {
          const identity = connection.context as Identity;
          if (identity.workspaceId !== workspaceId) continue;
          try {
            const role = await authorize(identity);
            if (role === identity.role) continue;
            connection.close(permissionsChanged);
          } catch {
            connection.close({ code: 4403, reason: 'Acceso revocado.' });
          }
          invalidated += 1;
        }
      });
    }
    return invalidated;
  }

  async function withDocument<T>(identity: Identity, work: (document: Document) => Promise<T>): Promise<T> {
    requireOwner();
    await authorize(identity);
    requireOwner();
    const connection = await server.hocuspocus.openDirectConnection(identity.documentId, identity);
    try {
      return await mutex.run(identity.documentId, async () => {
        requireOwner();
        await authorize(identity);
        requireOwner();
        if (!connection.document) throw new ServiceError('unavailable', 'Documento no disponible.', 503);
        return work(connection.document);
      });
    } finally { await connection.disconnect({ unloadImmediately: false }); }
  }

  async function handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const requestId = randomUUID();
    try {
      if (request.url === '/health' && request.method === 'GET') { send(response, 200, { status: 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION, features: COLLABORATION_FEATURES, ...deploymentIdentity() }); return; }
      requireOwner();
      const permissions = /^\/permissions\/([A-Za-z0-9_-]{1,200})\/invalidate$/.exec(request.url ?? '');
      if (permissions) {
        if (request.method !== 'POST') { send(response, 405, { code: 'method_not_allowed', message: 'Usa POST.' }); return; }
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer ')) throw new ServiceError('unauthorized', 'Falta el token de acceso.', 401);
        const workspaceId = permissions[1]!;
        await verifyPermissionInvalidationToken(authorization.slice(7), workspaceId);
        z.object({}).strict().parse(await readBody(request));
        const invalidated = await invalidateConnections(workspaceId);
        await options.publishInvalidation?.(workspaceId);
        send(response, 200, { invalidated });
        return;
      }
      const match = /^\/documents\/([A-Za-z0-9_-]{1,200})\/(highlights|register-skill|adopt-file|replace-binary|applications|read|edit|edit-section|restore|snapshot|read-database|database-source|undo-database|create-database|update-database)$/.exec(request.url ?? '');
      if (!match) { send(response, 404, { code: 'not_found', message: 'Ruta no encontrada.' }); return; }
      if (request.method !== 'POST') { send(response, 405, { code: 'method_not_allowed', message: 'Usa POST.' }); return; }
      const [, documentId, action] = match;
      const authorization = request.headers.authorization;
      if (!authorization?.startsWith('Bearer ')) throw new ServiceError('unauthorized', 'Falta el token de acceso.', 401);
      const identity = await verifyToken(authorization.slice(7), documentId);
      if (identity.companionWriter) throw new ServiceError('forbidden', 'Esta sesión solo permite mostrar la escritura en vivo.', 403);
      const raw = await readBody(request);
      if (action === 'register-skill') {
        const registered = await registerSkillFolder(identity,raw,withDocument,edit => {
          requireOwner(); closeIncompatibleEditors(edit.document,edit.next);
          Y.applyUpdate(edit.document,edit.update,{source:'local',context:edit.identity});
          edit.document.broadcastStateless(durable(edit.document));
        });
        requireOwner(); send(response,200,registered); return;
      }
      const { captureBefore, ...body } = mutationSchema.extend({ captureBefore: z.boolean().optional() }).parse(raw);
      const result = await withDocument(identity, async document => {
        if (action === 'highlights') {
          const receipt = await mutateHighlight(identity, document, raw);
          requireOwner();
          document.broadcastStateless(JSON.stringify({ type: 'highlights-changed' }));
          return receipt;
        }
        if (action === 'applications') return runApplicationOperation(identity, document, raw, (next, update) => {
          requireOwner();
          closeIncompatibleEditors(document, next);
          Y.applyUpdate(document, update, { source: 'local', context: identity });
          document.broadcastStateless(durable(document));
        }, (versionId, privateUserId) => {
          requireOwner();
          // Never broadcast values. Private responses need only wake the participant
          // and editors. Each recipient reauthorizes its own read after commit.
          const message = JSON.stringify({ type: 'application-state-changed', versionId });
          if (!privateUserId) return document.broadcastStateless(message);
          for (const connection of document.connections.keys()) {
            const peer = connection.context as Identity;
            if (peer.userId === privateUserId || hasRole(peer.role, 'editor')) connection.sendStateless(message);
          }
        });
        if (action === 'read' || action === 'read-database' || action === 'database-source') {
          const renderOnly = action === 'database-source' && identity.databaseDisplay && !identity.agentClientId;
          if (!hasRole(await authorize(identity), renderOnly ? 'viewer' : 'reader')) throw new ServiceError('forbidden', 'No tienes permiso para esta operación.', 403);
          if (action === 'database-source') return readDatabaseSource(document, databaseUpdateInput.shape.blockId.parse((raw as { blockId?: string }).blockId));
          if (action === 'read-database') return readDatabases(document, databaseReadInput.parse(raw));
          const view = readDocument(document);
          const file = await fileContext(identity);
          if (file.format) {
            const current = () => projectedFile(getDb(), documentId, view.revision, SKILL_CODEC_VERSION);
            let projection = await current();
            if (!projection) {
              // The live, locked Y.Doc supplies a reconstruction when the mirror is missing or from another codec.
              await rebuildProjection({ ...identity, documentId }, document, view.revision);
              projection = await current();
            }
            if (projection && file.format !== 'binary') view.markdown = projection.bytes.toString('utf8');
          }
          return file.format ? { ...view, format: file.format } : view;
        }
        await authorize(identity, true);
        if (action === 'snapshot') return snapshotDocument(documentId, document, body.reason ?? 'manual', identity);
        const kind = action === 'edit-section' ? 'section' : action;
        const scopedWrite = body.skillGuard || action === 'adopt-file' || action === 'replace-binary';
        const fingerprint = operationFingerprint(scopedWrite ? [identity.agentClientId ?? null,raw] : raw);
        if (body.operationId) {
          const previous = await replayOperation(identity, body.operationId, kind, fingerprint);
          if (previous) return previous;
        }
        const clone = cloneDocument(document);
        try {
          const file = await fileContext(identity);
          const projection: { adoption?: { title: string; registeredFolder?: string }; format?: SkillFormat; guard?: SkillGuard; bytes?: Buffer } = { guard: body.skillGuard };
          let database: Pick<DatabaseReceipt, 'blockId' | 'hash'> | undefined;
          if (action === 'adopt-file') {
            const { expectedRevision, format, title, registeredFolder } = z.object({ expectedRevision: z.string(), title:z.string(), registeredFolder:z.string().optional(), format: z.enum(['markdown','code']) }).parse(raw);
            projection.adoption = { title,registeredFolder };
            const view = readDocument(document);
            reconcileDocument(clone, expectedRevision, decodeSkillText(view.markdown, format, file.title));
            projection.format = format;
          } else if (action === 'replace-binary') {
            const { expectedRevision, expectedHash, base64 } = z.object({ expectedRevision: z.string(), expectedHash: z.string().optional(), base64: z.base64().max(5_592_408) }).parse(raw);
            if (file.format !== 'binary') throw new ServiceError('invalid_input', 'El archivo requiere texto.');
            const binary = document.getXmlFragment('default').get(0);
            if (expectedHash && (!(binary instanceof Y.XmlElement) || binary.getAttribute('digest') !== expectedHash)) throw new DocumentConflictError();
            projection.bytes = Buffer.from(base64, 'base64');
            reconcileDocument(clone, expectedRevision, { type: 'doc', content: [{ type: 'skillBinary', attrs: { digest: fileHash(projection.bytes) } }] });
          } else if (action === 'undo-database') {
            const { blockId, expectedHash, snapshotId } = databaseUpdateInput.pick({ blockId: true, expectedHash: true, operationId: true }).extend({ snapshotId: z.uuid().optional() }).parse(body);
            restoreDatabase(clone, blockId, expectedHash, snapshotId ? await databaseAtSnapshot(documentId, snapshotId, blockId) : undefined);
          } else if (action === 'create-database') database = appendDatabase(clone, databaseCreateInput.parse(body));
          else if (action === 'update-database') database = updateDatabase(clone, databaseUpdateInput.parse(body));
          else if (action === 'edit-section') {
            if (!body.sectionId || !body.expectedHash || body.markdown === undefined) throw new ServiceError('invalid_input', 'Faltan sectionId, expectedHash o markdown.');
            editSection(clone, body.sectionId, body.expectedHash, body.markdown, file.format, file.title);
            projection.format = file.format ?? undefined;
          } else {
            if (!body.expectedRevision) throw new ServiceError('invalid_input', 'Falta expectedRevision.');
            if (action === 'restore') {
              if (readDocument(document).revision !== body.expectedRevision) throw new DocumentConflictError();
              await snapshotDocument(documentId, document, 'before-restore', identity);
              const snapshot = await readSnapshot(documentId, body.snapshotId ?? '');
              reconcileDocument(clone, body.expectedRevision, snapshot, true);
              if (file.format) projection.format = snapshot.content?.[0]?.type === 'skillBinary' ? 'binary' : snapshot.content?.[0]?.type === 'skillCode' ? 'code' : 'markdown';
            } else {
              if (body.markdown === undefined) throw new ServiceError('invalid_input', 'Falta markdown.');
              editDocument(clone, body.expectedRevision, body.markdown, file.format, file.title);
              projection.format = file.format ?? undefined;
            }
          }
          validateDocument(clone);
          const content = readDocument(clone);
          const before = captureBefore && ['update-database','edit-section'].includes(action) ? await snapshotDocument(documentId, document, 'before-scriba', identity) : null;
          const view = { ...(database ? { ...database, revision: content.revision } : content), ...(before && { beforeId: before.id }), ...(captureBefore && database && { databaseName: readDatabaseSource(clone, database.blockId).database.name }) };
          const update = Y.encodeStateAsUpdate(clone, Y.encodeStateVector(document));
          await persistUpdate(identity, update, clone, body.operationId ? {
            id: body.operationId, kind, fingerprint, result: view,
          } : undefined, document, { file: projection });
          requireOwner();
          closeIncompatibleEditors(document, clone);
          Y.applyUpdate(document, update, { source: 'local', context: identity });
          document.broadcastStateless(durable(document));
          return view;
        } finally { clone.destroy(); }
      });
      requireOwner();
      send(response, 200, result);
    } catch (error) {
      if (error instanceof ServiceError) send(response, error.status, { code: error.code, message: error.message, candidates: error.candidates, requestId });
      else if (error instanceof DocumentConflictError) send(response, 409, { code: 'conflict', message: error.message, requestId });
      else if (error instanceof InvalidMarkdownError) send(response, 400, { code: error.code, message: error.message, requestId });
      else if (error instanceof z.ZodError) send(response, 400, { code: 'invalid_input', message: error.issues.find(issue => issue.code === 'custom')?.message ?? 'Los parámetros de la solicitud no son válidos.', requestId });
      else if ((error as { code?: string; cause?: { code?: string } })?.code === 'P4001' ||
        (error as { cause?: { code?: string } })?.cause?.code === 'P4001')
        send(response, 413, { code: 'storage_limit', message: 'Se alcanzó el límite de almacenamiento del espacio.', requestId });
      else {
        console.error(JSON.stringify({ event: 'collaboration_request_failed', requestId, message: error instanceof Error ? error.message : 'unknown' }));
        send(response, 503, { code: 'unavailable', message: 'No se pudo confirmar la operación. Puedes reintentar con el mismo operationId.', requestId });
      }
    }
  }

  return Object.assign(server, { invalidateConnections });
}

export async function startCollaborationServer(options: { handleSignals?: boolean } = {}) {
  const directUrl = sessionDatabaseUrl(process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL);
  type Owner = { server: ReturnType<typeof createCollaborationServer>; active: boolean; stop: () => Promise<void> };
  let current: Owner | undefined;
  let starting: Promise<Owner> | undefined;
  let retiring = Promise.resolve();
  let recoveryFailed = false;
  let stopping = false;
  let stopPromise: Promise<void> | undefined;
  let stopNotifications = () => {};

  async function createOwner(): Promise<Owner> {
    // The lock belongs to this dedicated session, never to a pooled connection.
    const lease = new Client({ ...databaseConnection(directUrl), application_name: 'amate-collab-owner', connectionTimeoutMillis: 10000, query_timeout: 10000 });
    let localLease: LocalLease | undefined;
    let leaseError: Error | undefined;
    let owner: Owner | undefined;
    let closing: Promise<void> | undefined;
    let redis: Redis | undefined;
    let subscriber: Redis | undefined;
    const server = createCollaborationServer({
      isOwner: () => owner?.active ?? false,
      publishInvalidation: async workspaceId => { await redis?.publish('amate:permissions', workspaceId); },
    });
    const close = () => closing ??= (async () => {
      try { await server.destroy(); }
      finally {
        if (owner) owner.active = false;
        subscriber?.disconnect();
        redis?.disconnect();
        // Closing the session releases its lock. Never query a broken session.
        localLease?.destroy();
        await lease.end();
        await closeDb();
      }
    })();
    function lost(error: Error) {
      if (leaseError) return;
      leaseError = error;
      if (!owner) return;
      // Fence this generation synchronously before closing clients or awaiting I/O.
      owner.active = false;
      if (closing) return;
      if (current === owner) current = undefined;
      subscriber?.disconnect();
      redis?.disconnect();
      console.warn(JSON.stringify({ event: 'collaboration_lease_lost', message: error.message }));
      retiring = close();
      void retiring.catch(error => {
        recoveryFailed = true;
        console.error(JSON.stringify({ event: 'collaboration_recovery_failed', message: error instanceof Error ? error.message : 'unknown' }));
      });
    }
    lease.on('error', lost);
    lease.on('end', () => lost(new Error('La conexión de propiedad se cerró.')));
    try {
      if (process.env.AMATE_DATABASE === 'pglite') {
        await new Promise<void>((resolve, reject) => {
          const socket = localLease = openLocalLease('/ipc/.s.PGSQL.5432.owner');
          const denied = new Error('PGlite collaboration lease unavailable');
          socket.setTimeout(10000, () => socket.destroy(denied));
          socket.on('error', reject);
          socket.once('close', () => { reject(denied); lost(denied); });
          socket.once('data', result => {
            socket.setTimeout(0);
            if (result.toString() === 'ok') resolve();
            else reject(denied);
          });
        });
      }
      await lease.connect();
      const { rows } = await lease.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(hashtext('amate-collab-owner')) AS acquired");
      if (!rows[0]?.acquired) throw new Error('A collaboration owner is already running. Deploy a single replica.');
      if (leaseError) throw leaseError;
      owner = { server, active: true, stop: close };
      redis = process.env.REDIS_URL ? new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 3 }) : undefined;
      subscriber = redis?.duplicate();
      redis?.on('error', error => console.error(JSON.stringify({ event: 'redis_error', message: error.message })));
      subscriber?.on('error', error => console.error(JSON.stringify({ event: 'redis_subscriber_error', message: error.message })));
      if (subscriber) {
        await subscriber.subscribe('amate:permissions');
        subscriber.on('message', (_channel, workspaceId: string) => {
          if (!owner?.active) return;
          void server.invalidateConnections(workspaceId).catch(error => {
            console.error(JSON.stringify({ event: 'permission_invalidation_failed', message: error instanceof Error ? error.message : 'unknown' }));
          });
        });
      }
      if (leaseError) throw leaseError;
      return owner;
    } catch (error) {
      await close();
      throw error;
    }
  }

  async function getOwner(): Promise<Owner> {
    await retiring;
    if (stopping) throw new Error('The collaboration server is shutting down.');
    if (current?.active) return current;
    starting ??= createOwner().then(async owner => {
      if (stopping || !owner.active) { await owner.stop(); throw new Error('The collaboration server is shutting down.'); }
      current = owner;
      console.info(JSON.stringify({ event: 'collaboration_ready', port: Number(process.env.PORT ?? 1234) }));
      return owner;
    }).finally(() => { starting = undefined; });
    return starting;
  }

  // Keep HTTP and health checks alive while PostgreSQL is unavailable. Only application
  // traffic reacquires ownership, with a fresh Hocuspocus instance and documents.
  const gateway = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/ready') {
      void getOwner().then(() => send(response, 200, { status: 'ready' }))
        .catch(() => send(response, 503, { status: 'unavailable' }));
      return;
    }
    if (request.method === 'GET' && request.url === '/health') {
      send(response, recoveryFailed || stopping ? 503 : 200, { status: recoveryFailed || stopping ? 'unavailable' : 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION, features: COLLABORATION_FEATURES, ...deploymentIdentity() });
      return;
    }
    void getOwner().then(owner => owner.server.requestHandler(request, response)).catch(error => {
      console.error(JSON.stringify({ event: 'collaboration_unavailable', message: error instanceof Error ? error.message : 'unknown' }));
      if (!response.headersSent) send(response, 503, { code: 'unavailable', message: 'La colaboración está recuperando su conexión. Reintenta la operación.' });
      else response.destroy();
    });
  });
  gateway.on('upgrade', (request, socket, head) => {
    void getOwner().then(owner => {
      if (!socket.destroyed) owner.server.httpServer.emit('upgrade', request, socket, head);
    }).catch(() => {
      if (!socket.destroyed) socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    });
  });
  const stop = () => stopPromise ??= (async () => {
    stopping = true;
    stopNotifications();
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    const closed = new Promise<void>(resolve => { gateway.close(() => resolve()); });
    await starting?.catch(() => undefined);
    await retiring;
    await current?.stop();
    current = undefined;
    await closed;
  })();
  function onSignal() {
    void stop().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
  }
  try {
    // Initial startup still fails if another owner holds the lock: no rolling
    // deploy or second replica can claim readiness without acquiring ownership.
    await getOwner();
    await new Promise<void>((resolve, reject) => {
      gateway.once('error', reject);
      gateway.listen(Number(process.env.PORT ?? 1234), process.env.HOST ?? '0.0.0.0', () => {
        gateway.off('error', reject);
        resolve();
      });
    });
    if (options.handleSignals !== false) {
      process.on('SIGTERM', onSignal);
      process.on('SIGINT', onSignal);
    }
    stopNotifications = startNotificationWorker();
    return { server: gateway, stop };
  } catch (error) { await stop(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startCollaborationServer().catch(error => { console.error(error); process.exit(1); });
}
