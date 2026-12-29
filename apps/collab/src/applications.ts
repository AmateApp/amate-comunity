import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { and, desc, eq } from 'drizzle-orm';
import { applicationPersonalState as personal, applicationSources as sources, applicationVersions as versions,
  documentApplications as apps, getDb } from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { APP_ENGINE, allowsAgentApplicationAction, appLimits, appRequest, requiresAppEditor, storedAppSource, applicationBlock, decodeAppRef, DocumentConflictError,
  getDocumentBlockId, readDocument, utf8Bytes, validateAppSize, type AppSource, type AppRef, type AppReceipt } from '@amate/editor';
import { applicationState } from './application-state';
import { authorize, ServiceError, type Identity } from './auth';
import { cloneDocument, operationFingerprint, persistUpdate, replayOperation, type AppTransaction } from './persistence';

function missing(): never { throw new ServiceError('application_unavailable', 'La referencia de aplicación no está disponible en esta página.', 404); }
function findBlock(doc: Y.Doc, blockId: string) {
  return doc.getXmlFragment('default').toArray().find((el): el is Y.XmlElement => el instanceof Y.XmlElement &&
    el.nodeName === 'applicationBlock' && getDocumentBlockId({ attrs: el.getAttributes() }, el) === blockId);
}
async function saveSource(tx: AppTransaction, identity: Identity, id: string, applicationId: string, source: AppSource) {
  // Zod fixes object key order, and virtual file order does not change a module.
  const normalized = { ...source, files: [...source.files].sort((a,b) => a.path < b.path ? -1 : 1) };
  const engine = { ...APP_ENGINE, catalog: normalized.dependencies };
  const hash = createHash('sha256').update(JSON.stringify([applicationId, engine, normalized])).digest('hex');
  await tx.insert(sources).values({ id, applicationId, source: { engine, manifest: normalized }, hash, createdBy: identity.userId });
}
async function snapshot(tx: AppTransaction | ReturnType<typeof getDb>, applicationId: string, id: string) {
  const [row] = await tx.select().from(sources).where(and(eq(sources.id, id), eq(sources.applicationId, applicationId)));
  if (!row) missing();
  const stored = storedAppSource.safeParse(row.source);
  if (!stored.success) throw new ServiceError('unsupported_engine', 'Esta versión del motor no está disponible.', 409);
  return { applicationId, draftId: id, source: stored.data.manifest, hash: row.hash, createdBy: row.createdBy, createdAt: row.createdAt.toISOString() };
}

export async function runApplicationOperation(identity: Identity, document: Y.Doc, raw: unknown,
  applyCommitted: (next: Y.Doc, update: Uint8Array) => void,
  invalidateState: (versionId: string, privateUserId?: string) => void) {
  if (!identity.applicationService) throw new ServiceError('forbidden', 'Esta operación requiere una sesión de Amate.', 403);
  const input = appRequest.parse(raw);
  if (identity.agentClientId && !allowsAgentApplicationAction(input.action)) throw new ServiceError('forbidden', 'Esta operación requiere una sesión de Amate.', 403);
  const edit = requiresAppEditor(input.action);
  await authorize(identity, edit);
  const limits = () => {
    try { return appLimits(process.env.AMATE_APP_LIMITS); }
    catch { throw new ServiceError('configuration', 'La configuración de los límites de aplicaciones no es válida.', 503); }
  };
  if ('source' in input) {
    const configured = limits();
    try { validateAppSize(input.source, configured); } catch { throw new ServiceError('too_large', 'Las fuentes superan el límite de la aplicación.', 413); }
  }
  const kind = 'application-' + input.action, fingerprint = operationFingerprint(input);
  if ('operationId' in input) {
    const prior = await replayOperation(identity, input.operationId, kind, fingerprint);
    if (prior) return prior;
  }
  const revision = () => readDocument(document).revision;
  if ('expectedRevision' in input && revision() !== input.expectedRevision) throw new DocumentConflictError();
  const documentId = identity.documentId;
  async function commit(ref: Omit<AppRef, 'versionId' | 'applicationId'> & { applicationId: string }, blockId: string,
    sourceId: string, operationId: string, save?: (tx: AppTransaction) => Promise<void>) {
    const versionId = randomUUID();
    const next = cloneDocument(document);
    try {
      let element = findBlock(next, blockId);
      if (!element) {
        element = new Y.XmlElement('applicationBlock');
        element.setAttribute('blockId', blockId);
        next.getXmlFragment('default').push([element]);
      }
      element.setAttribute('reference', applicationBlock({ ...ref, versionId }).attrs.reference);
      const update = Y.encodeStateAsUpdate(next, Y.encodeStateVector(document));
      const result: AppReceipt = { applicationId: ref.applicationId, blockId, versionId, draftId: sourceId, revision: readDocument(next).revision };
      await persistUpdate(identity, update, next, { id: operationId, kind, fingerprint, result }, document, { saveResource: async tx => {
        await save?.(tx);
        const [latest] = await tx.select({ number: versions.number }).from(versions)
          .where(eq(versions.applicationId, ref.applicationId)).orderBy(desc(versions.number)).limit(1);
        await tx.insert(versions).values({ id: versionId, applicationId: ref.applicationId, sourceId,
          number: (latest?.number ?? 0) + 1, publishedBy: identity.userId });
      } });
      applyCommitted(next, update);
      return result;
    } finally { next.destroy(); }
  }
  if (input.action === 'create') {
    const applicationId = randomUUID(), draftId = randomUUID(), blockId = input.targetBlockId ?? randomUUID();
    const element = findBlock(document, blockId);
    if (input.targetBlockId && !element) missing();
    return commit({ format: 1, applicationId, title: input.source.title, height: 240 }, blockId, draftId, input.operationId, async tx => {
      const [occupied] = await tx.select({ id: apps.id }).from(apps).where(and(eq(apps.documentId, documentId), eq(apps.blockId, blockId)));
      if (occupied) throw new DocumentConflictError('El bloque ya contiene una aplicación.');
      await tx.insert(apps).values({ id: applicationId, blockId, documentId, draftId });
      await saveSource(tx, identity, draftId, applicationId, input.source);
    });
  }

  const [app] = await getDb().select().from(apps).where(and(eq(apps.documentId, documentId), eq(apps.id, input.applicationId)));
  if (!app) missing();
  // Restoring imported Markdown can give a previously removed block a new CRDT identity.
  // Its application still belongs to this document. A reference alone never crosses that boundary.
  const matches = (node: unknown): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === 'applicationBlock' &&
    decodeAppRef(node.getAttribute('reference')).applicationId === app.id;
  const original = findBlock(document, app.blockId);
  const element = matches(original) ? original : document.getXmlFragment('default').toArray().find(matches);
  if (!element) missing();
  const blockId = getDocumentBlockId({ attrs: element.getAttributes() }, element)!;
  const ref = decodeAppRef(element.getAttribute('reference'));
  if (ref.applicationId !== app.id || ('versionId' in input && ref.versionId !== input.versionId)) missing();
  const versionKey = and(eq(versions.applicationId, app.id), eq(versions.id, ref.versionId ?? ''));
  const [version] = ref.versionId ? await getDb().select().from(versions).where(versionKey) : [];
  if (ref.versionId && !version) missing();
  // A document restore also restores the source being edited. The database head
  // is only needed for blocks created before saves carried an immutable version.
  const sourceId = version?.sourceId ?? app.draftId;
  if (input.action === 'publish') {
    // Compatibility with older clients and the one-time migration of unattached sources.
    if (input.expectedDraft !== app.draftId) throw new DocumentConflictError();
    const [attached] = await getDb().select({ id: versions.id }).from(versions)
      .where(and(eq(versions.applicationId, app.id), eq(versions.sourceId, app.draftId))).limit(1);
    if (attached) throw new DocumentConflictError('Esta versión ya forma parte del documento.');
    const source = await snapshot(getDb(), app.id, app.draftId);
    return commit({ ...ref, applicationId: app.id, title: source.source.title }, blockId, app.draftId, input.operationId);
  }
  if (input.action === 'update') {
    if (input.expectedDraft !== sourceId) throw new DocumentConflictError('La aplicación cambió. Vuelve a leerla.');
    const nextSource = randomUUID();
    return commit({ ...ref, applicationId: app.id, title: input.source.title }, blockId, nextSource, input.operationId, async tx => {
      await saveSource(tx, identity, nextSource, app.id, input.source);
      await tx.update(apps).set({ draftId: nextSource, diagnostics: null }).where(eq(apps.id, app.id));
    });
  }
  let invalidation: { versionId: string; privateUserId?: string } | undefined;
  const result = await getDb().transaction(async tx => {
    const role = await authorize(identity, edit, tx, true);
    if (input.action === 'draft') return { ...await snapshot(tx, app.id, sourceId), blockId, versionId: ref.versionId };
    const currentDiagnostics = (app.diagnostics?.sourceId ?? app.draftId) === sourceId ? app.diagnostics : null;
    if (input.action === 'report') {
      if (input.draftId !== sourceId) throw new DocumentConflictError();
      const diagnostics = input.phase === 'compile' ? { compile: input.messages, preview: null } :
        { compile: currentDiagnostics?.compile ?? null, preview: input.messages };
      await tx.update(apps).set({ diagnostics: { ...diagnostics, sourceId } }).where(eq(apps.id, app.id));
      return { saved: true };
    }
    if (input.action === 'diagnostics') return { draftId: sourceId, compilerMessages: currentDiagnostics?.compile ?? null, sharedPreviewMessages: currentDiagnostics?.preview ?? null };
    if (input.action === 'source' || input.action === 'published') {
      const { source, hash, createdBy, createdAt } = await snapshot(tx, app.id, sourceId);
      const result = { applicationId: app.id, source, hash, createdBy, createdAt };
      if (input.action === 'source') return result;
      if (!version) missing();
      return { ...result, version: { id: version.id, number: version.number,
        publishedBy: version.publishedBy, publishedAt: version.publishedAt.toISOString() } };
    }
    const current = await snapshot(tx, app.id, sourceId);
    const canCollaborate = !!version && current.source.capabilities.includes('shared-state');
    if (input.action === 'read-shared' || input.action === 'write-shared') {
      if (!version || !canCollaborate) throw new ServiceError('forbidden', 'Esta versión no admite colaboración.', 403);
      const outcome = await applicationState(tx, version.id, identity.userId, hasRole(role, 'editor'), limits(),
        input.action === 'write-shared' ? input.change : undefined);
      if (!('applied' in outcome)) return outcome;
      if (outcome.applied) invalidation = { versionId: version.id, privateUserId: outcome.privateUserId };
      return { applied: outcome.applied };
    }
    const canPersist = !!version && current.source.capabilities.includes('personal-state');
    const scope = and(eq(personal.versionId, version?.id ?? ''), eq(personal.userId, identity.userId));
    if (input.action === 'describe') {
      const [consent] = canPersist ? await tx.select({ id: personal.versionId }).from(personal).where(scope) : [];
      return { revision: revision(), versionId: ref.versionId, number: version?.number ?? null, canPersist, canCollaborate, consent: !!consent,
        ...(hasRole(role, 'editor') && { draftId: sourceId, draftTitle: current.source.title }) };
    }
    if (!version || !canPersist) throw new ServiceError('forbidden', 'Esta versión no tiene estado personal.', 403);
    if (input.action === 'consent') {
      if (input.enabled) await tx.insert(personal).values({ versionId: version.id, userId: identity.userId }).onConflictDoNothing();
      else await tx.delete(personal).where(scope);
      return { enabled: input.enabled };
    }
    const [state] = await tx.select().from(personal).where(scope).for('update');
    if (!state) throw new ServiceError('forbidden', 'Activa el estado personal para esta versión.', 403);
    if (input.action === 'read-state') return { value: state.value };
    if (utf8Bytes(input.value) > limits().stateBytes) throw new ServiceError('too_large', 'El estado personal supera el límite.', 413);
    try { JSON.parse(input.value); } catch { throw new ServiceError('invalid_state', 'El estado debe ser JSON válido.'); }
    await tx.update(personal).set({ value: input.value }).where(scope);
    return { saved: true };
  });
  if (invalidation) invalidateState(invalidation.versionId, invalidation.privateUserId);
  return result;
}
