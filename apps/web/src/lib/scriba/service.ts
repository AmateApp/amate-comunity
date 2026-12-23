import { allowInference } from '../installation-policy';
import { authorKeys } from '@amate/editor';
import { captureHighlights } from '../highlights';
import { applicationSelection } from '@amate/editor/application';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, scribaConversationSettings as settings, scribaTurns as turns, aiUsage as ledger, workspaces, type ScribaStep } from '@amate/db';
import { hasRole, type Role } from '@amate/db/roles';
import { type LanguageModel } from 'ai';
import { AppError } from '../errors';
import { access, documentAccess, workspaceLock, type Actor } from '../service';
import { models, workspaceModelCatalog } from './model';
import { nativeCatalog } from './model-provider';
import { preference } from './preferences';
import { personalModel } from './personal-models';
import { liveDocumentWrites, type LiveDocumentWrites } from './document-writing';
import { memberCompanionName } from './companion-profile';
import { savedCredential } from './personal-settings';
import { browserOllamaModel } from './ollama';
import { browserSteps, type BrowserTransport } from './browser-step';
import { type Reader } from '../usage/resources';
import { isLocale } from '../../i18n/locale';
import { bindFiles } from './files';
import { filesPerTurn } from './file-policy';
import { attachmentContext } from './attachment-context';
import { conversationId, conversationMessages, visibleTurns } from './conversations';
import { publicStep, scribaActivity, type ScribaEvent } from './activity';
import { reviewDraft } from './exchanges/protocol';
import { billedScribaModel, runScriba, scribaStepTimeoutMs } from './runtime';

const message = z.strictObject({
  requestId: z.uuid(),
  conversationId: conversationId.default('default'),
  expectedMemoryEnabled: z.boolean().optional(),
  question: z.string().trim().min(1).max(4000),
  documentId: z.uuid().optional(),
  application: applicationSelection.optional(),
  highlights: z.strictObject({ documentId: z.uuid(), authorKeys: authorKeys.refine(keys => new Set(keys).size === keys.length) }).optional(),
  openMemoryEntry: z.enum(['folder', 'guide', 'notes']).optional(),
  reviewDraft: reviewDraft.optional(),
  notionImport: z.strictObject({ connectionId: z.uuid(), pageId: z.uuid(), parentId: z.uuid().nullable() }).optional(),
  attachmentIds: z.array(z.uuid()).max(filesPerTurn).refine(ids => new Set(ids).size === ids.length).default([]),
}).refine(input => (!input.highlights || (!input.notionImport && !input.reviewDraft)) && (!input.application || (!!input.documentId && !input.notionImport && !input.reviewDraft && !input.openMemoryEntry)) &&
  (!input.reviewDraft || !input.attachmentIds.length) &&
  (!input.notionImport || (!input.reviewDraft && !input.attachmentIds.length && !input.documentId && input.conversationId !== 'default')));
const scope = (userId: string, w: string) => and(eq(turns.userId, userId), eq(turns.workspaceId, w));
const fields = {
  requestId: turns.requestId,
  question: turns.question,
  conversationId: turns.conversationId,
  steps: turns.steps,
  attachments: turns.attachments,
  highlightEvidence: turns.highlightEvidence,
  answer: turns.answer,
  state: turns.state,
  stopRequested: turns.stopRequested,
  createdAt: turns.createdAt,
};
// A live step can run for three minutes. Allow its receipt to be saved before reclaiming a stale turn.
const expiration = () => new Date(Date.now() - scribaStepTimeoutMs - 60_000);

function publicTurn<T extends { highlightEvidence?: import('@amate/db').HighlightEvidence | null; steps: ScribaStep[]; stopRequested: boolean }>(turn: T) {
  const { steps, stopRequested, highlightEvidence, ...fields } = turn;
  const highlights = highlightEvidence && { documentId: highlightEvidence.documentId, authorKeys: highlightEvidence.authorKeys,
    partial: highlightEvidence.partial, count: highlightEvidence.quotes.length };
  return { ...fields, ...(highlights && { highlights }), ...(stopRequested && { stopRequested }), steps: steps.map(publicStep) };
}

async function selectedModel(w: string, db: Reader) {
  const [row] = await db.select({ model: workspaces.scribaModel }).from(workspaces).where(eq(workspaces.id, w));
  return row.model ?? nativeCatalog()[0].id;
}
export async function scribaSettings(actor: Actor, w: string, country: string) {
  await access(actor, w, 'admin');
  const [model, catalog] = await Promise.all([selectedModel(w, getDb()), workspaceModelCatalog(w, country)]);
  return { model, ...catalog };
}
export async function configureScriba(actor: Actor, w: string, raw: unknown) {
  await access(actor, w, 'admin');
  const { model } = z.strictObject({ model: z.string().min(1).max(180) }).parse(raw);
  if (!(await models()).some((m) => m.id === model && m.toolUse))
    throw new AppError('model', 'Elige un modelo disponible que admita herramientas.');
  return getDb().transaction(async (tx) => {
    await workspaceLock(tx, w);
    await access(actor, w, 'admin', tx);
    await tx.update(workspaces).set({ scribaModel: model }).where(eq(workspaces.id, w));
    return { model };
  });
}
async function recent(userId: string, w: string, role: Role, db: Reader, conversation?: string, before?: string, limit = 40) {
  const visible = and(visibleTurns(userId, w, role), conversation ? eq(turns.conversationId, conversation) : undefined);
  // Keep PostgreSQL's timestamp precision so turns created in the same millisecond page correctly.
  const cursor = before ? (await db.select({ id: turns.id, stamp: sql<string>`${turns.createdAt}::text` })
    .from(turns).where(and(visible, eq(turns.requestId, before))))[0] : undefined;
  if (before && !cursor) throw new AppError('not_found', 'No se encontró la consulta.', 404);
  const rows = await db
    .select({ ...fields, lastStepAt: turns.lastStepAt })
    .from(turns)
    .where(and(visible, cursor ? sql`(${turns.createdAt}, ${turns.id}) < (${cursor.stamp}::timestamptz, ${cursor.id})` : undefined))
    .orderBy(desc(turns.createdAt), desc(turns.id))
    .limit(limit);
  return rows
    .reverse()
    .map(({ lastStepAt, ...row }) =>
      row.state === 'working' && (lastStepAt ?? row.createdAt) < expiration() ? { ...row, state: 'failed' as const } : row,
    );
}
export async function scribaHistory(actor: Actor, w: string, conversation?: string) {
  const member = await access(actor, w);
  return (await recent(actor.userId, w, member.role, getDb(), conversation)).map(publicTurn);
}

async function conversationMemoryEnabled(userId: string, workspace: string, id: string, db: Reader) {
  const [row] = await db.select({ enabled: settings.memoryEnabled }).from(settings).where(and(
    eq(settings.workspaceId, workspace), eq(settings.userId, userId), eq(settings.conversationId, id),
  ));
  return row?.enabled ?? true;
}

export async function setConversationMemory(actor: Actor, workspace: string, id: string, memoryEnabled: boolean) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspace);
    await access(actor, workspace, 'viewer', tx);
    const [working] = await tx.select({ id: turns.id }).from(turns).where(and(
      scope(actor.userId, workspace), eq(turns.conversationId, id), eq(turns.state, 'working'),
      gte(sql`coalesce(${turns.lastStepAt}, ${turns.createdAt})`, expiration().toISOString()),
    )).limit(1);
    if (working) throw new AppError('scriba_busy', 'Ambar está respondiendo la consulta anterior.', 409);
    await tx.insert(settings).values({ workspaceId: workspace, userId: actor.userId, conversationId: id, memoryEnabled })
      .onConflictDoUpdate({ target: [settings.workspaceId, settings.userId, settings.conversationId], set: { memoryEnabled } });
    return { memoryEnabled };
  });
}

export async function scribaHistoryPage(actor: Actor, w: string, conversation: string, before?: string) {
  const { role } = await access(actor, w);
  const db = getDb();
  const [page, memoryEnabled] = await Promise.all([
    recent(actor.userId, w, role, db, conversation, before, 41),
    conversationMemoryEnabled(actor.userId, w, conversation, db),
  ]);
  return { turns: page.slice(-40).map(publicTurn), hasOlder: page.length > 40, memoryEnabled };
}

export async function stopScribaTurn(actor: Actor, workspace: string, requestId: string) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspace);
    const { role } = await access(actor, workspace, 'viewer', tx);
    const [row] = await tx.update(turns).set({ stopRequested: true }).where(and(
      visibleTurns(actor.userId, workspace, role), eq(turns.requestId, requestId), eq(turns.state, 'working'),
    )).returning({ id: turns.id });
    return { stopping: Boolean(row) };
  });
}

async function claim(actor: Actor, w: string, input: z.infer<typeof message>, locale: 'es' | 'en') {
  return getDb().transaction(async (tx) => {
    await workspaceLock(tx, w);
    const { role } = await access(actor, w, input.notionImport ? 'editor' : 'viewer', tx);
    const mine = scope(actor.userId, w);
    const expired = await tx
      .update(turns)
      .set({ state: 'failed', localStep: null, localReply: null })
      .where(and(mine, eq(turns.state, 'working'), lt(sql`coalesce(${turns.lastStepAt}, ${turns.createdAt})`, expiration().toISOString())))
      .returning({ id: turns.id });
    if (expired.length)
      await tx
        .update(ledger)
        .set({ state: 'failed', reservedMicros: 0 })
        .where(
          inArray(
            ledger.id,
            expired.map((row) => row.id),
          ),
        );
    const [previous] = await tx
      .select({ ...fields, role: turns.role, notionImport: turns.notionImport })
      .from(turns)
      .where(and(mine, eq(turns.requestId, input.requestId)));
    if (previous) {
      const { notionImport, ...saved } = previous;
      if (previous.highlightEvidence) await documentAccess({ ...actor, allowedWorkspaceIds: [w] }, previous.highlightEvidence.documentId, 'reader', tx);
      if (!hasRole(role, previous.role) || previous.question !== input.question || previous.conversationId !== input.conversationId ||
          previous.highlightEvidence?.documentId !== input.highlights?.documentId ||
          JSON.stringify(previous.highlightEvidence?.authorKeys) !== JSON.stringify(input.highlights?.authorKeys) ||
          previous.attachments.map(f => f.id).join() !== input.attachmentIds.join() ||
          notionImport?.connectionId !== input.notionImport?.connectionId ||
          notionImport?.pageId !== input.notionImport?.pageId || notionImport?.parentId !== input.notionImport?.parentId)
        throw new AppError('scriba_conflict', 'La consulta cambió.', 409);
      return { previous: saved } as const;
    }
    const [pending] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(and(mine, eq(turns.state, 'working')))
      .limit(1);
    if (pending) throw new AppError('scriba_busy', 'Ambar está respondiendo la consulta anterior.', 409);
    const memoryEnabled = await conversationMemoryEnabled(actor.userId, w, input.conversationId, tx);
    if (input.expectedMemoryEnabled !== undefined && input.expectedMemoryEnabled !== memoryEnabled)
      throw new AppError('scriba_memory_changed', 'Cambió la memoria de este chat. Revisa el modo antes de enviar tu mensaje.', 409);
    const highlightEvidence = input.highlights && await captureHighlights(tx, actor, w, input.highlights, locale);
    const history = input.notionImport ? [] : await recent(actor.userId, w, role, tx, input.conversationId);
    const id = randomUUID();
    await tx
      .insert(turns)
      .values({
        id,
        userId: actor.userId,
        workspaceId: w,
        role,
        requestId: input.requestId,
        question: input.question,
        highlightEvidence,
        notionImport: input.notionImport,
        conversationId: input.conversationId,
        memoryEnabled,
      });
    const attachments = await bindFiles(tx, actor, w, input.conversationId, id, input.attachmentIds);
    if (attachments.length) await tx.update(turns).set({ attachments }).where(eq(turns.id, id));
    return { id, role, history, attachments, memoryEnabled, highlightEvidence } as const;
  });
}

async function workspaceModelForTurn(actor: Actor, w: string, role: Role, id: string) {
  const catalog = await models();
  return getDb().transaction(async (tx) => {
    await workspaceLock(tx, w);
    await access(actor, w, role, tx);
    const selected = await selectedModel(w, tx);
    const price = catalog.find((m) => m.id === selected && m.toolUse);
    if (!price) throw new AppError('model', 'Elige un modelo disponible que admita herramientas.', 409);
    // The shared billing ledger contains usage only. Member chat text belongs to the membership-scoped transcript.
    await tx
      .insert(ledger)
      .values({
        id,
        workspaceId: w,
        model: price.id,
      });
    return billedScribaModel(actor, role, price, {
      id,
      workspaceId: w,
    });
  });
}

export async function sendToScriba(
  actor: Actor,
  w: string,
  raw: unknown,
  options: { local: boolean; locale: string; transport?: BrowserTransport; interactive?: boolean; onAccepted?: () => void; onEvent?: (event: ScribaEvent) => void },
) {
  const input = message.parse(raw);
  const turn = await claim(actor, w, input.reviewDraft ? { ...input, question: '' } : input, isLocale(options.locale) ? options.locale : 'es');
  if (input.reviewDraft && turn.previous) throw new AppError('scriba_conflict', 'Vuelve a preparar el borrador.', 409);
  options.onAccepted?.();
  if (turn.previous) return publicTurn(turn.previous);
  const { id, role, history } = turn;
  const db = getDb();
  const working = and(eq(turns.id, id), eq(turns.state, 'working'));
  const running = and(working, eq(turns.stopRequested, false));
  const stop = new AbortController();
  let partialAnswer: string | null = null;
  let savedAnswer: string | null = null;
  let nextTextStartsStep = true;
  let stepRevision = 0, savedStepRevision = 0;
  const onEvent = options.onEvent && ((event: ScribaEvent) => {
    if (event.type === 'step') stepRevision++;
    // Secure review drafts stay in the encrypted exchange. Only ordinary chat has a transcript.
    if (!input.reviewDraft && !input.notionImport) {
      if (event.type === 'text-start') nextTextStartsStep = true;
      if (event.type === 'text' && event.delta) {
        partialAnswer = (nextTextStartsStep ? '' : partialAnswer ?? '') + event.delta;
        nextTextStartsStep = false;
      }
    }
    options.onEvent?.(event);
  });
  const activity = scribaActivity(onEvent, async steps => {
    await db.update(turns).set({ steps, lastStepAt: new Date() }).where(working);
  }, stop.signal);
  // Hosted requests leave room to persist receipts within the route's 240-second window.
  const deadline = AbortSignal.timeout(12 * 60_000);
  // The stop request may reach a different replica from the one running inference.
  let finished = false;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  function watchForStop() {
    if (finished || stop.signal.aborted) return;
    stopTimer = setTimeout(async () => {
      try {
        const revision = stepRevision;
        if (revision !== savedStepRevision) {
          await activity.checkpoint();
          savedStepRevision = revision;
        }
        const snapshot = partialAnswer;
        const [row] = snapshot !== savedAnswer
          ? await db.update(turns).set({ answer: snapshot, lastStepAt: new Date() }).where(working).returning({ requested: turns.stopRequested })
          : await db.select({ requested: turns.stopRequested }).from(turns).where(working);
        savedAnswer = snapshot;
        if (!row || row.requested) stop.abort();
      } catch {
        // Retry a failed read on the next poll.
      } finally {
        watchForStop();
      }
    }, 1000);
  }
  watchForStop();

  let writing: LiveDocumentWrites | undefined;
  try {
    const identity = { userId: actor.userId, workspaceId: w };
    const browser = options.transport && browserSteps(identity, id, options.transport);
    const chosen = await preference(identity);
    const mode = chosen?.mode ?? 'workspace';
    if (!allowInference(mode)) throw new AppError('forbidden', 'Acceso denegado.', 403);
    const localCodex = mode === 'workspace' && options.local && process.env.NODE_ENV === 'development' && !process.env.VERCEL;
    // Only a relayed local model depends on the tab. Server-side runs persist their
    // receipts and can finish when the member navigates away or reloads the editor.
    const signal = AbortSignal.any([deadline, stop.signal, ...(mode === 'ollama' && options.transport ? [options.transport.signal] : [])]);
    signal.throwIfAborted();
    const locale = isLocale(options.locale) ? options.locale : 'es';
    if (!input.reviewDraft && !input.notionImport) {
      writing = liveDocumentWrites({ ...actor, allowedWorkspaceIds: [w] }, () => memberCompanionName(actor.userId, locale), signal,
        active => onEvent?.({ type: 'document-writing', active }));
    }
    let model: LanguageModel;
    switch (mode) {
      case 'off':
        throw new AppError('scriba_off', 'Elige una conexión en Configuración → Ambar para comenzar.', 409);
      case 'key':
      case 'subscription':
        if (!chosen.provider || !chosen.model) throw new AppError('scriba_credential', 'Vuelve a conectar el proveedor de Ambar.', 409);
        model = personalModel(chosen.provider, chosen.model, await savedCredential(chosen), input.notionImport ? undefined : onEvent, writing);
        break;
      case 'ollama':
        if (!browser || !chosen.model) throw new AppError('scriba_browser', 'Abre el chat de Ambar en el navegador conectado a Ollama.', 409);
        model = browserOllamaModel(chosen.model, browser);
        break;
      case 'gateway': throw new AppError('model', 'Configura tu proveedor de IA.', 409);
      case 'workspace':
        if (localCodex) {
          const { localCodexModel } = await import('./local-model');
          model = localCodexModel();
        } else model = await workspaceModelForTurn(actor, w, role, id);
        break;
    }
    signal.throwIfAborted();
    const previousFiles = input.reviewDraft || input.notionImport ? [] : history.flatMap(row => row.attachments).slice(-36);
    const files = turn.attachments.length || previousFiles.length
      ? await attachmentContext(actor, w, input.conversationId, turn.attachments, previousFiles, activity) : undefined;
    signal.throwIfAborted();
    const savedDocumentIds = history.flatMap(turn => turn.steps.flatMap(step => {
      if (step.state !== 'done' || !step.receipt || step.receipt.undone || !step.documentId) return [];
      return [step.documentId];
    }));
    const verifyHighlights = async () => {
      if (turn.highlightEvidence) await documentAccess({ ...actor, allowedWorkspaceIds: [w] }, turn.highlightEvidence.documentId, 'reader');
    };
    await verifyHighlights();
    const { answer, changes } = await runScriba({
      highlightEvidence: turn.highlightEvidence,
      files,
      ...input,
      ...options,
      memoryEnabled: turn.memoryEnabled,
      browser: options.interactive ? browser : undefined,
      workspace: w,
      locale, writing,
      activity,
      // The personal ChatGPT adapter relays Responses events itself. The local CLI returns whole steps.
      streamText: !localCodex && !(mode === 'subscription' && chosen?.provider === 'openai') ? onEvent : undefined,
      role,
      userId: actor.userId,
      messages: conversationMessages(history, input.question),
      previousDocumentIds: [...new Set(savedDocumentIds.reverse())].slice(0, 3),
      model,
      signal,
      beforeStep: async () => {
        await verifyHighlights();
        const current = await preference(identity);
        if ((current?.revision ?? 0) !== (chosen?.revision ?? 0) || (chosen && current?.hostId !== chosen.hostId))
          throw new AppError('scriba_changed', 'Cambió la configuración de Ambar. Vuelve a cargarla.', 409);
        const [live] = await db.update(turns).set({ lastStepAt: new Date(), steps: activity.steps })
          .where(running).returning({ id: turns.id });
        if (!live) throw new AppError('scriba_expired', 'La consulta de Ambar venció.', 409);
      },
    });
    return await db.transaction(async (tx) => {
      await workspaceLock(tx, w);
      await access(actor, w, role, tx);
      const [row] = await tx
        .update(turns)
        .set({ answer: input.reviewDraft ? null : answer, state: 'done', steps: activity.steps })
        .where(running)
        .returning(fields);
      if (!row) throw new AppError('scriba_expired', 'La consulta de Ambar venció.', 409);
      await tx.update(ledger).set({ state: 'done', reservedMicros: 0 }).where(eq(ledger.id, id));
      return { ...publicTurn(row), answer, changes };
    });
  } catch (error) {
    const row = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(turns)
        .set({ state: 'failed', answer: partialAnswer, steps: activity.steps.map(step => step.state === 'running' ? { ...step, state: 'failed' as const } : step), localStep: null, localReply: null })
        .where(working)
        .returning(fields);
      await tx.update(ledger).set({ state: 'failed', reservedMicros: 0 }).where(eq(ledger.id, id));
      return row;
    });
    if (row?.stopRequested) return publicTurn(row);
    if (error instanceof AppError) throw error;
    if (deadline.aborted || (error instanceof Error && error.name === 'TimeoutError'))
      throw new AppError('scriba_timeout', 'Ambar alcanzó el límite de tiempo. Puedes continuar la consulta desde el historial.', 504);
    throw new AppError(
      'scriba_unavailable',
      'Ambar no pudo completar la consulta. Revisa el historial antes de repetir una acción.',
      503,
    );
  } finally {
    finished = true;
    writing?.close();
    clearTimeout(stopTimer);
  }
}
