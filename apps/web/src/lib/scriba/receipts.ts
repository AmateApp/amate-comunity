import { and, eq, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { documentSnapshots, getDb, operations, scribaTurns, type ScribaStep } from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { cellText, readDatabaseSource, type PageDatabase } from '@amate/editor';
import { access, documentAccess, service, type Actor } from '../service';
import { loadDatabaseSource } from '../database-projection';
import { tasks } from '../document-tasks';
import { callCollaboration } from '../collaboration';
import { AppError } from '../errors';
import { visibleTurns } from './conversations';

type Change = { name: string; before: string; current: string };
const unavailable = () => new AppError('not_found', 'El recibo ya no está disponible.', 404);
const concise = (value: unknown) => value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value, null, 2)).slice(0, 1000);

function differences(before?: PageDatabase, after?: PageDatabase) {
  const changes: Change[] = [];
  const add = (name: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ name, before: concise(a), current: concise(b) });
  };
  add('Nombre', before?.name, after?.name);
  add('Vista de origen', before?.link, after?.link);
  add('Plantilla predeterminada', before?.defaultTemplate, after?.defaultTemplate);
  const previousRows = new Map(before?.rows.map(row => [row.id, row]));
  const currentRows = new Map(after?.rows.map(row => [row.id, row]));
  const properties = new Map([...(before?.properties ?? []), ...(after?.properties ?? [])].map(field => [field.id, field.name]));
  for (const id of new Set([...previousRows.keys(), ...currentRows.keys()])) {
    const left = previousRows.get(id), right = currentRows.get(id), title = (right ?? left)!.title;
    add(title, left?.title, right?.title);
    for (const field of new Set([...Object.keys(left?.values ?? {}), ...Object.keys(right?.values ?? {})])) {
      add(title + ' · ' + (properties.get(field) ?? field), cellText(left?.values[field]), cellText(right?.values[field]));
    }
    add(title + ' · Notas', left?.notes, right?.notes);
    if (left?.blocks || right?.blocks) add(title, left?.blocks, right?.blocks);
  }
  for (const key of ['properties','views','templates'] as const) {
    const left = new Map((before?.[key] ?? []).map(x => [x.id,x])), right = new Map((after?.[key] ?? []).map(x => [x.id,x]));
    for (const id of new Set([...left.keys(), ...right.keys()])) {
      const a = left.get(id), b = right.get(id), item = b ?? a!;
      add(item.name, a, b);
    }
  }
  return changes;
}
export async function reviewChange(actor: Actor, workspace: string, requestId: string, stepId: number, undo = false) {
  const { role } = await access(actor, workspace);
  const scoped = { ...actor, allowedWorkspaceIds: [workspace] };
  const [turn] = await getDb().select({ id: scribaTurns.id, steps: scribaTurns.steps, state: scribaTurns.state }).from(scribaTurns)
    .where(and(visibleTurns(actor.userId, workspace, role), eq(scribaTurns.requestId, requestId)));
  const step = turn?.steps.find(s => s.id === stepId);
  if (!turn || !step?.documentId || !step.receipt || step.receipt.highlightId || step.state !== 'done') throw unavailable();
  const id = step.documentId, receipt = step.receipt;
  if (receipt.undone) return { undone: true, changes: [], canUndo: false, conflict: false };
  type DbTx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];
  async function markUndone(store: DbTx | ReturnType<typeof getDb> = getDb()) {
    await store.update(scribaTurns).set({ steps: sql`jsonb_set(${scribaTurns.steps}, array[${String(turn.steps.indexOf(step!))}::text, 'receipt', 'undone'], 'true'::jsonb)` }).where(eq(scribaTurns.id, turn.id));
  }
  // The mutation may have committed before the client or web process received its response.
  if (step.undoId) {
    const [replayed] = await getDb().select({ id: operations.id }).from(operations).where(and(eq(operations.id, step.undoId), eq(operations.userId, actor.userId), eq(operations.documentId, id)));
    if (replayed) { await markUndone(); return { undone: true, changes: [], canUndo: false, conflict: false }; }
  }
  const { document, identity, member } = await documentAccess(scoped, id, undo ? 'editor' : 'reader');
  const changes: Change[] = [];
  let conflict = false, supported = true;
  const requestKey = step.undoId;
  if (undo && (!requestKey || turn.state === 'working')) throw new AppError('working', 'Espera a que termine la consulta.', 409);
  const blockId = step.blockId;
  if (blockId && ['create_database','update_database'].includes(step.tool)) {
    const current = await loadDatabaseSource(scoped, { documentId: id, blockId });
    conflict = current.hash !== receipt.hash;
    let before: PageDatabase | undefined;
    if (receipt.beforeId) {
      const [snapshot] = await getDb().select({ state: documentSnapshots.state }).from(documentSnapshots)
        .where(and(eq(documentSnapshots.documentId, id), eq(documentSnapshots.id, receipt.beforeId)));
      if (!snapshot) throw unavailable();
      const doc = new Y.Doc();
      try { Y.applyUpdate(doc, snapshot.state); before = readDatabaseSource(doc, blockId).database; }
      finally { doc.destroy(); }
    }
    if (step.tool === 'update_database' && !before) supported = false;
    changes.push(...differences(before, current.database));
    if (undo && !conflict && supported) await callCollaboration(identity, 'undo-database', { operationId: requestKey, blockId, expectedHash: receipt.hash, snapshotId: receipt.beforeId });
  } else if (step.tool === 'edit_section' && receipt.beforeId) {
    const current = await service.readDocument(scoped, id), previous = await service.readVersion(scoped, id, receipt.beforeId);
    conflict = current.revision !== receipt.revision;
    changes.push({ name: document.title, before: previous.markdown, current: current.markdown });
    if (undo && !conflict) await callCollaboration(identity, 'restore', { operationId: requestKey, snapshotId: receipt.beforeId, expectedRevision: receipt.revision });
  } else if (step.tool === 'create_document') {
    const current = document.kind === 'page' ? await service.readDocument(scoped, id) : undefined;
    conflict = document.revision !== receipt.metadataRevision || (!!current && current.revision !== receipt.revision);
    changes.push({ name: document.title, before: '', current: current?.markdown || document.title });
    if (undo && !conflict) await service.deleteDocument(scoped, { id, operationId: requestKey!, expectedRevision: receipt.metadataRevision!, onlyUnchangedCreation: true });
  } else if (step.tool === 'move_document' && receipt.previousParent !== undefined) {
    conflict = document.revision !== receipt.metadataRevision;
    const directory = new Map((await service.listDocuments(scoped, workspace)).map(d => [d.id, d.title]));
    changes.push({ name: document.title, before: receipt.previousParent ? directory.get(receipt.previousParent) ?? '—' : '/', current: document.parentId ? directory.get(document.parentId) ?? '—' : '/' });
    if (undo && !conflict) await service.updateDocument(scoped, { id, parentId: receipt.previousParent, operationId: requestKey!, expectedRevision: receipt.metadataRevision! });
  } else if (receipt.taskId) {
    const current = await tasks.read(scoped, id, receipt.taskId);
    conflict = current.revision !== receipt.metadataRevision;
    changes.push({ name: current.title, before: concise(receipt.previousTask), current: concise({ title: current.title, status: current.status, dueAt: current.dueAt, remindAt: current.remindAt, assigneeKeys: current.assignees.map(p => p.key) }) });
    if (undo && !conflict) {
      if (receipt.previousTask) await tasks.update(scoped, id, current.id, { ...receipt.previousTask, expectedRevision: current.revision }, markUndone);
      else if (step.tool === 'create_task') await tasks.remove(scoped, id, current.id, { expectedRevision: current.revision }, markUndone);
    }
  } else supported = false;
  if (undo) {
    if (conflict || !supported) throw new AppError('conflict', 'El elemento cambió. Revisa la versión actual antes de deshacer.', 409);
    if (!receipt.taskId) await markUndone();
  }
  return { title: receipt.label, conflict, canUndo: hasRole(member.role, 'editor') && supported && !conflict && !undo && !!requestKey && turn.state !== 'working', undone: undo,
    count: changes.length, changes: changes.slice(0, 80).map(c => ({ ...c, before: c.before.slice(0, 4000), current: c.current.slice(0, 4000) })) };
}

export function changedParts(args: Record<string, unknown>): NonNullable<NonNullable<ScribaStep['receipt']>['parts']> {
  const parts: NonNullable<NonNullable<ScribaStep['receipt']>['parts']> = [];
  function add(kind: typeof parts[number]['kind'], item: unknown) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string') return;
    const name = 'name' in item ? item.name : 'title' in item ? item.title : undefined;
    if (typeof name === 'string') parts.push({ kind, id: item.id, name });
  }
  const keys = [['property','properties'],['view','views'],['template','templates'],['row','rows']] as const;
  for (const [key, plural] of keys) {
    if (Array.isArray(args[plural])) for (const item of args[plural]) add(key, item);
    if (Array.isArray(args.changes)) for (const change of args.changes) if (change && typeof change === 'object' && key in change) add(key, change[key]);
  }
  return parts.slice(0, 500);
}
