import { appName } from '../app-name';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { tool } from 'ai';
import { aggregates, aggregateValues, cellText, databaseProperties, isNumeric, databaseTarget, recordPath, rowsForView, viewFilterHash, type DatabaseProjection } from '@amate/editor';
import type { ScribaStep } from '@amate/db';
import { databaseProjection } from '../database-projection';
import { documentAccess, type Actor } from '../service';
import type { ScribaActivity } from './activity';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const evidence = z.strictObject({
  label: z.string().min(1).max(160), documentId: z.uuid(), blockId: databaseTarget.shape.blockId.optional(),
  viewId: key.optional(), templateId: key.optional(), propertyId: key.optional(), rowId: key.optional(),
  linkedSource: databaseTarget.extend({ viewId: key.optional() }).optional(), defaultTemplateId: key.optional(),
  equals: z.union([z.number(), z.boolean(), z.string().max(500)]).optional(), relatedRowId: key.optional(),
  minRows: z.number().int().min(0).max(5000).optional(),
});
type Evidence = z.infer<typeof evidence>;
type CheckStatus = NonNullable<ScribaStep['check']>['status'];
function inspect(data: DatabaseProjection, input: Evidence): CheckStatus {
  const { database, rows, cells } = data;
  const viewId = input.viewId ?? data.viewId;
  const view = viewId && database.views.find(v => v.id === viewId);
  if (viewId && !view) return 'pending';
  if (input.linkedSource && (!data.viewId || data.documentId !== input.linkedSource.documentId || data.blockId !== input.linkedSource.blockId || (input.linkedSource.viewId && data.viewId !== input.linkedSource.viewId))) return 'pending';
  if (input.defaultTemplateId && database.defaultTemplate !== input.defaultTemplateId) return 'pending';
  if (input.templateId && !database.templates?.some(t => t.id === input.templateId)) return 'pending';
  if (input.propertyId && !databaseProperties(database).some(f => f.id === input.propertyId)) return 'pending';
  const filtered = view ? rowsForView(rows, view, databaseProperties(database), data.formats) : rows;
  if (input.minRows !== undefined && filtered.length < input.minRows) return 'pending';
  const row = input.rowId ? filtered.find(r => r.id === input.rowId) : undefined;
  if (input.rowId && !row) return 'pending';
  if ((input.equals !== undefined || input.relatedRowId) && (!row || !input.propertyId)) return 'pending';
  const states = (row ? [row] : filtered).flatMap(r => Object.entries(cells[r.id] ?? {})
    .filter(([id]) => !input.propertyId || id === input.propertyId).map(([, cell]) => cell.state));
  if (states.includes('unavailable')) return 'blocked';
  if (states.includes('invalid')) return 'pending';
  if (row && input.propertyId) {
    const detail = cells[row.id]?.[input.propertyId];
    if (input.equals !== undefined && row.values[input.propertyId] !== input.equals) return 'pending';
    if (input.relatedRowId && !detail?.links?.some(r => r.rowId === input.relatedRowId)) return 'pending';
    if (database.properties.find(f => f.id === input.propertyId)?.type === 'relation' && !detail?.links?.length) return 'pending';
  }
  return 'verified';
}
export async function verifyDelivery(actor: Actor, workspace: string, input: Evidence, activity: ScribaActivity) {
  return activity.run('verify_deliverable', async step => {
    step.documentId = input.documentId; step.blockId = input.blockId;
    let status: CheckStatus = 'verified';
    try {
      if (input.blockId) {
        const data = await databaseProjection(actor, { documentId: input.documentId, blockId: input.blockId });
        status = inspect(data, input);
      } else {
        await documentAccess(actor, input.documentId, 'reader');
        if (input.rowId || input.viewId || input.templateId || input.propertyId || input.linkedSource || input.defaultTemplateId || input.minRows !== undefined || input.relatedRowId || input.equals !== undefined) status = 'pending';
      }
    } catch { status = 'blocked'; }
    step.check = { label: input.label, status, assertion: createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0,16), viewId: input.viewId, rowId: input.rowId, templateId: input.templateId ?? input.defaultTemplateId, propertyId: input.propertyId };
    const path = input.blockId ? recordPath(workspace, { documentId: input.documentId, blockId: input.blockId }, input.viewId, input.rowId)
      : '/app?' + new URLSearchParams({ workspace, document: input.documentId });
    const template = input.templateId ?? input.defaultTemplateId;
    const suffix = template ? '&template=' + encodeURIComponent(template) : input.propertyId && !input.rowId ? '&property=' + encodeURIComponent(input.propertyId) : '';
    return { status, link: path + suffix };
  });
}
export function deliveryTools(actor: Actor, workspace: string, activity: ScribaActivity) {
  return {
    plan_deliverables: tool({
      description: 'Before a multi-object build, show the named deliverables and any date, currency or savings convention. Retain this checklist on resume.',
      inputSchema: z.strictObject({ items: z.array(z.string().min(1).max(160)).min(1).max(40), convention: z.string().max(600).optional() }),
      execute: plan => activity.run('plan_deliverables', async step => { step.plan = plan; return { recorded: true }; }),
    }),
    verify_deliverable: tool({
      description: 'Reread a saved object under current permissions. Verify a view, linkedSource, template/defaultTemplateId, field, minimum visible rows, exact numeric result or expected related row. A relation on a named row must contain a link. Use the same label as the plan.',
      inputSchema: evidence, execute: input => verifyDelivery(actor, workspace, input, activity),
    }),
    report_dependency: tool({
      description: 'Mark a named deliverable as manual, blocked or pending and give the reason. Do not mark an object verified here.',
      inputSchema: z.strictObject({ label: z.string().min(1).max(160), status: z.enum(['manual','blocked','pending']), reason: z.string().min(1).max(360) }),
      execute: input => activity.run('report_dependency', async step => { step.check = { label: input.label, status: input.status }; step.note = input.reason; return { recorded: true }; }),
    }),
    present_database_chart: tool({
      description: `Render a live-source bar chart in chat, with a Save as view action. Specify an existing source, grouping field, optional filtered view and numeric measure. Values are calculated by ${appName}.`,
      inputSchema: databaseTarget.extend({ title: z.string().min(1).max(120), groupBy: key, operation: z.enum(aggregates), equals: z.string().max(500).optional(), field: key.optional(), unit: z.string().max(24).default(''), viewId: key.optional() }),
      execute: input => activity.run('present_data', async step => {
        const data = await databaseProjection(actor, input);
        const { database } = data, fields = databaseProperties(database);
        const field = fields.find(f => f.id === input.field);
        if (!fields.some(f => f.id === input.groupBy) || (input.operation !== 'count' && (!field || (input.operation === 'percent' ? field.type !== 'checkbox' && input.equals === undefined : !isNumeric(field))))) throw new Error('Comprueba los campos de la gráfica.');
        const viewId = input.viewId ?? data.viewId, view = database.views.find(v => v.id === viewId);
        if (viewId && !view) throw new Error('La vista de origen ya no está disponible.');
        const rows = view ? rowsForView(data.rows, view, fields, data.formats) : data.rows;
        const groups = new Map<string, typeof rows>();
        for (const row of rows) {
          if (data.cells[row.id]?.[input.groupBy]?.state || (input.field && data.cells[row.id]?.[input.field]?.state)) throw new Error('Origen no disponible');
          const field = row.values[input.groupBy];
          const labels = Array.isArray(field) && field.length ? field.map(p => p.name) : [cellText(field) || 'Sin grupo'];
          for (const label of new Set(labels)) { const list = groups.get(label) ?? []; list.push(row); groups.set(label, list); }
        }
        const items = [...groups].flatMap(([label, records]) => {
          const value = aggregateValues(input, records.map(r => r.values[input.field ?? '']));
          return value === undefined ? [] : [{ label, value }];
        }).sort((a, b) => b.value - a.value);
        if (!items.length) throw new Error('Sin registros');
        const source = { documentId: data.documentId, blockId: data.blockId, viewId, filterHash: viewFilterHash(view), groupBy: input.groupBy, field: input.field, operation: input.operation, equals: input.equals, viewKey: crypto.randomUUID() };
        const unit = input.unit || (input.operation === 'percent' ? '%' : input.operation !== 'count' && field?.format === 'currency' ? field.currency ?? data.formats.currency ?? '' : '');
        step.presentation = { title: input.title, layout: 'bars', unit, items: items.slice(0, 8), source };
        return { displayed: true, totalGroups: items.length, displayedGroups: Math.min(items.length, 8), values: items.slice(0, 8) };
      }),
    }),
  };
}
