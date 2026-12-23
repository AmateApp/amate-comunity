import { eq } from 'drizzle-orm';
import { getDb, workspaces } from '@amate/db';
import { hasRole } from '@amate/db/roles';
import { calculateDatabase, civilDay, databaseProperties, defaultFormats, rowsForView, sourceKey, workspaceFormats, type DatabaseProjection, type DatabaseSource, type DatabaseTarget, type ReadDatabaseInput } from '@amate/editor';
import { access, documentAccess, workspaceScope, type Actor } from './service';
import { callCollaboration } from './collaboration';
import { tasks } from './document-tasks';
import { AppError } from './errors';

async function storedFormats(workspace: string) {
  const [row] = await getDb().select({ formats: workspaces.formats }).from(workspaces).where(eq(workspaces.id, workspace));
  return row?.formats ?? defaultFormats;
}
export async function databaseFormats(actor: Actor, workspace: string, update?: unknown) {
  if (update === undefined) { await workspaceScope(actor, workspace); return storedFormats(workspace); }
  const formats = workspaceFormats.parse(update);
  return getDb().transaction(async tx => {
    await access(actor, workspace, 'admin', tx);
    await tx.update(workspaces).set({ formats }).where(eq(workspaces.id, workspace));
    return formats;
  });
}

export async function loadDatabaseSource(actor: Actor, target: DatabaseTarget, surface: 'data' | 'display' = 'data') {
  const display = surface === 'display' && !actor.agentClientId;
  const { identity, document, member } = await documentAccess(actor, target.documentId, display ? 'viewer' : 'reader');
  const data = await callCollaboration<Pick<DatabaseSource, 'database' | 'hash'>>(display ? { ...identity, databaseDisplay: true } : identity, 'database-source', { blockId: target.blockId });
  return { ...target, ...data, workspaceId: document.workspaceId, navigationLabel: document.navigationLabel, canEdit: hasRole(member.role, 'editor') };
}
export async function databaseProjection(actor: Actor, target: DatabaseTarget, surface: 'data' | 'display' = 'data'): Promise<DatabaseProjection> {
  const host = await loadDatabaseSource(actor, target, surface);
  const scoped = { ...actor, allowedWorkspaceIds: [host.workspaceId] };
  const formats = await storedFormats(host.workspaceId);
  const link = host.database.link;
  const root = link ? await loadDatabaseSource(scoped, link, surface) : host;
  if (root.database.link || (link && !root.database.views.some(v => v.id === link.viewId))) throw new AppError('missing_view', 'La vista de origen ya no está disponible.', 409);
  const sources = new Map<string, DatabaseSource>([[sourceKey(root), root]]);
  const visited = new Set(sources.keys());
  let layer: DatabaseSource[] = [root];
  while (layer.length) {
    const next: DatabaseTarget[] = [];
    for (const source of layer) for (const field of source.database.properties) {
      if (!field.relation || visited.has(sourceKey(field.relation))) continue;
      if (visited.size >= 64) throw new AppError('database_dependencies', 'La consulta supera el límite de 64 bases relacionadas.', 422);
      visited.add(sourceKey(field.relation)); next.push(field.relation);
    }
    layer = (await Promise.all(next.map(async ref => {
      try {
        const source = await loadDatabaseSource(scoped, ref, surface);
        if (!source.database.link && source.database.source === 'records') { sources.set(sourceKey(ref), source); return source; }
      } catch (error) {
        // Denied, deleted and missing rows never reveal the source title or values.
        if (!(error instanceof AppError) || ![403, 404, 409].includes(error.status)) throw error;
      }
    }))).filter((source): source is NonNullable<typeof source> => !!source);
  }
  // Resolve task references before formulas and rollups so all readers use the native status.
  const taskDetails: DatabaseProjection['cells'] = Object.create(null);
  for (const [key, source] of sources) {
    const taskFields = source.database.properties.filter(f => f.type === 'task');
    if (!taskFields.length && source.database.source !== 'tasks') continue;
    const nativeRows: DatabaseProjection['rows'] = [], byId = new Map<string, { title: string; status: string }>();
    let cursor: string | null = null;
    do {
      const batch = await tasks.list(scoped, source.documentId, { blockId: source.database.source === 'tasks' ? source.blockId : undefined, limit: 100, cursor: cursor ?? undefined });
      for (const task of batch.items) {
        byId.set(task.id, task);
        if (source.database.source === 'tasks') {
          nativeRows.push({ id: task.id, title: task.title, values: { status: task.status, assignees: task.assignees, ...(task.dueAt && { due: civilDay(new Date(task.dueAt), formats.timeZone) }) } });
          if (key === sourceKey(root) && task.canChangeStatus) taskDetails[task.id] = { status: { taskStatusRevision: task.revision } };
        }
      }
      cursor = batch.nextCursor;
    } while (cursor);
    const rows = source.database.source === 'tasks' ? nativeRows.reverse() : source.database.rows.map(row => {
      const values = { ...row.values };
      for (const field of taskFields) {
        const id = values[field.id];
        if (typeof id !== 'string') continue;
        const task = byId.get(id);
        if (task) values[field.id] = task.status; else delete values[field.id];
        if (key === sourceKey(root)) (taskDetails[row.id] ??= Object.create(null))[field.id] = task
          ? { task: { id, title: task.title, status: task.status } } : { state: 'invalid' };
      }
      return { ...row, values };
    });
    sources.set(key, { ...source, database: { ...source.database, rows } });
  }
  const result = calculateDatabase(sources.get(sourceKey(root))!, sources, formats);
  for (const [id, fields] of Object.entries(taskDetails)) Object.assign(result.cells[id] ??= Object.create(null), fields);
  if (surface === 'display' && !root.canEdit) {
    const view = link && root.database.views.find(v => v.id === link.viewId);
    const rows = view ? rowsForView(result.rows, view, databaseProperties(root.database), formats) : result.rows;
    const cells = Object.fromEntries(rows.filter(r => result.cells[r.id]).map(r => [r.id, result.cells[r.id]!]));
    // The read-only component needs only the rendered cells. Keep editable
    // relation IDs, write hashes and template defaults inside the data path.
    const { templates: _templates, defaultTemplate: _default, ...definition } = root.database;
    return { ...root, hash: '', database: { ...definition, rows, views: view ? [view] : definition.views }, rows, cells, formats, viewId: link?.viewId };
  }
  return { ...root, ...result, viewId: link?.viewId, formats };
}

export async function projectedDatabaseRead(actor: Actor, documentId: string, input: ReadDatabaseInput) {
  const data = await databaseProjection(actor, { documentId, blockId: input.blockId! });
  const { database, hash, blockId, formats } = data;
  const viewId = input.viewId ?? data.viewId;
  const view = viewId && database.views.find(v => v.id === viewId);
  if (viewId && !view) throw new AppError('missing_view', 'La vista de origen ya no está disponible.', 404);
  const properties = databaseProperties(database);
  const rows = view ? rowsForView(data.rows, view, properties, formats) : data.rows;
  const page = rows.slice(input.offset, input.offset + input.limit);
  const raw = new Map(database.rows.map(r => [r.id, r]));
  return { ...database, blockId, hash, properties, origin: { documentId: data.documentId, blockId }, formats,
    rows: page.map(r => raw.get(r.id) ?? r), resolved: page.map(r => ({ id: r.id, values: r.values, details: data.cells[r.id] })),
    total: rows.length, nextOffset: rows.length > input.offset + page.length ? input.offset + page.length : null,
    ...(database.source === 'tasks' && { taskTool: 'list_document_tasks' }) };
}
