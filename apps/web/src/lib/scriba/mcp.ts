import { appName } from '../app-name';
import type { ApplicationSelection } from '@amate/editor/application';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { dynamicTool, jsonSchema, type ToolSet } from 'ai';
import type { Role } from '@amate/db/roles';
import { z } from 'zod';
import { buildDocumentServer } from '../mcp-tools';
import { applicationTools } from './application-tools';
import { changedParts } from './receipts';
import { tasks } from '../document-tasks';
import { access, documentAccess, type Actor } from '../service';
import { scribaActivity } from './activity';
import { skillContext } from './skill-context';
import { stableOperationId } from './operation-id';
import type { LiveDocumentWrites } from './document-writing';

const skillWrites = ['import_skill', 'register_skill', 'update_skill_file', 'set_skill_enabled'];
export const highlightWrites = ['create_highlight', 'update_highlight', 'delete_highlight'];
const memberTools = [
  'list_document_highlights', ...highlightWrites,
  'check_project_links','list_skills', 'read_skill', 'read_skill_resource', 'validate_skill', 'export_skill', ...skillWrites,
  'list_my_tasks',
  'list_document_tasks',
  'list_comment_mention_targets',
  'read_task',
  'create_task',
  'update_task',
  'list_documents',
  'search_documents',
  'read_document',
  'transcribe_voice_note',
  'read_database',
  'create_database',
  'update_database',
  'get_workspace_guide',
  'get_document_context',
  'query_temporal_memory',
  'recent_changes',
  'search_knowledge',
  'lookup_entity',
  'read_sections',
  'create_document',
  'edit_section',
  'move_document',
];

/** The HTTP MCP endpoint keeps its OAuth contract. First-party calls use the signed-in member and exactly one grant. */
export async function connectScriba(
  userId: string,
  workspace: string,
  role: Role,
  signal: AbortSignal,
  activity = scribaActivity(),
  writing?: LiveDocumentWrites,
  requestId: string = crypto.randomUUID(),
  selection?: ApplicationSelection & { documentId: string },
  archive?: (id: string) => Promise<string>,
  skillCharacterBudget = 64000,
) {
  const actor: Actor & { allowedWorkspaceIds: string[] } = { userId, allowedWorkspaceIds: [workspace], captureChanges: true, companionHighlights: true };
  const server = buildDocumentServer(actor, ['documents:read', 'documents:write']);
  const client = new Client({ name: 'scriba', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const close = () => Promise.allSettled([client.close(), server.close()]);
  try {
    await server.connect(remote);
    await client.connect(local);
    const allowed = new Set(memberTools);
    const tools: ToolSet = {};
    const readContext = skillContext(skillCharacterBudget);
    const creations = new Map<string, Promise<string>>();
    const temporalContinuations = new Set<string>();
    const temporalPages: import('../temporal/query').TemporalPage[] = [];
    const changes = { documents: false };
    for (const { name, description, inputSchema } of (await client.listTools()).tools) {
      if (!allowed.has(name)) continue;
      const writesDocument = ['create_document', 'edit_section', 'move_document', 'create_database', 'update_database', 'create_task', 'update_task'].includes(name);
      const properties = { ...inputSchema.properties };
      if (name === 'import_skill' && archive) properties.source = { anyOf: [properties.source,
        { type: 'object', properties: { kind: { const: 'attachment' }, id: { type: 'string' } }, required: ['kind','id'], additionalProperties: false }],
        description: 'Use an attachment ID for a ZIP in this conversation when the member asks to install it.' };
      const scoped = Object.hasOwn(properties, 'workspaceId');
      delete properties.workspaceId;
      const pageWrite = highlightWrites.includes(name) || name === 'create_document' || name === 'edit_section' || skillWrites.includes(name);
      if (pageWrite) properties.operationId = { type: 'string', description: `Optional. ${appName} supplies a stable operation ID.` };
      // Give a new page an authorized address before the model starts authoring its content.
      if (name === 'create_document') delete properties.markdown;
      if (name === 'edit_section') {
        const markdown = properties.markdown;
        delete properties.markdown;
        properties.markdown = markdown;
      }
      const schema = {
        ...inputSchema,
        properties,
        required: inputSchema.required?.filter(key => key !== 'workspaceId' && !(pageWrite && key === 'operationId')),
      };
      tools[name] = dynamicTool({
        description: name === 'create_document'
          ? 'Create an empty page or folder in the workspace. Use the returned page id and preamble hash with edit_section to write its contents.'
          : name === 'edit_section' ? description + ' Send the destination and expectedHash first, then markdown last so collaborators can follow the edit.' : description,
        inputSchema: jsonSchema<Record<string, unknown>>(schema as Parameters<typeof jsonSchema>[0]),
        strict: false,
        ...(name === 'edit_section' && writing && {
          onInputStart: ({ toolCallId }: { toolCallId: string }) => writing.start(toolCallId),
          onInputDelta: ({ toolCallId, inputTextDelta }: { toolCallId: string; inputTextDelta: string }) => writing.delta(toolCallId, inputTextDelta),
        }),
        execute: async (input, { abortSignal, toolCallId }) => {
          const callSignal = abortSignal ? AbortSignal.any([signal, abortSignal]) : signal;
          callSignal.throwIfAborted();
          await access(actor, workspace, role);
          const args: Record<string, unknown> = {
            ...(input as Record<string, unknown>),
            ...(scoped && { workspaceId: workspace }),
          };
          const creationKey = name === 'create_document' ? JSON.stringify([args.parentId ?? null, args.kind ?? 'page', args.title, args.markdown ?? '', args.navigationLabel ?? null]) : undefined;
          if (pageWrite && !z.uuid().safeParse(args.operationId).success) {
            args.operationId = stableOperationId(['scriba', workspace, userId, requestId, name, creationKey ?? (skillWrites.includes(name) || highlightWrites.includes(name) ? args : [args.id, args.sectionId, args.expectedHash, args.markdown])]);
          }
          if (name === 'import_skill' && archive) {
            const attached = z.object({ kind: z.literal('attachment'), id: z.uuid() }).safeParse(args.source);
            if (attached.success) args.source = { kind:'zip', base64:await archive(attached.data.id) };
          }
          const call = () => activity.run(name, async step => {
            if (highlightWrites.includes(name)) {
              step.documentId = String(args.documentId);
              step.operationId = String(args.operationId);
              await activity.checkpoint();
            }
            if (writesDocument) {
              const documentId = z.uuid().safeParse(args.documentId ?? args.id);
              if (documentId.success) step.documentId = documentId.data;
              const operationId = z.uuid().safeParse(args.operationId);
              if (operationId.success) step.operationId = operationId.data;
              const title = args.title ?? args.name;
              if (typeof title === 'string') step.targetTitle = title.slice(0, 180);
              if (typeof args.blockId === 'string') step.blockId = args.blockId;
              else if (name === 'create_database') step.blockId = step.operationId;
              await activity.checkpoint();
            }
            const beforeMove = name === 'move_document' && step.documentId ? await documentAccess(actor, step.documentId, 'editor') : undefined;
            const beforeTask = name === 'update_task' && step.documentId && typeof args.taskId === 'string' ? await tasks.read(actor, step.documentId, args.taskId) : undefined;
            const result = await client.callTool({ name, arguments: args }, { signal: callSignal });
            const text = result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
            if (result.isError) {
              let code: string | undefined;
              try { code = z.object({ code: z.string() }).parse(JSON.parse(text)).code; } catch { /* Some MCP errors are plain text. */ }
              step.note = code === 'conflict' ? 'El origen cambió durante la consulta.' : code === 'forbidden' || code === 'insufficient_scope' ? 'Falta permiso para esta operación.' : code === 'not_found' ? 'Origen no disponible' : 'Revisa los datos de este paso.';
              throw new Error(text.slice(0, 1200));
            }
            if (name === 'query_temporal_memory') {
              const page: import('../temporal/query').TemporalPage = JSON.parse(text);
              temporalPages.push(page);
              if (typeof args.cursor === 'string') temporalContinuations.delete(args.cursor);
              if (page.nextCursor) temporalContinuations.add(page.nextCursor);
              if (page.results.length === 1) step.documentId = page.results[0].documentId;
            }
            if (writesDocument) {
              changes.documents = true;
              const saved = JSON.parse(text);
              if (name === 'create_document') step.documentId = saved.id;
              if (name === 'create_database' || name === 'update_database') step.blockId = saved.blockId;
              const label = String(saved.title ?? saved.databaseName ?? args.title ?? args.name ?? saved.sections?.find((s: { id: string }) => s.id === args.sectionId)?.title ?? (name === 'update_database' ? 'Base de datos' : 'Documento')).slice(0, 180);
              step.receipt = { label, revision: typeof saved.revision === 'string' ? saved.revision : undefined, hash: saved.hash, beforeId: saved.beforeId,
                metadataRevision: saved.metadataRevision ?? (typeof saved.revision === 'number' ? saved.revision : undefined),
                ...(beforeMove && { previousParent: beforeMove.document.parentId }), ...(step.blockId && { parts: changedParts(args) }),
                ...(['create_task','update_task'].includes(name) && { taskId: saved.id }),
                ...(beforeTask && { previousTask: { title: beforeTask.title, status: beforeTask.status, dueAt: beforeTask.dueAt, remindAt: beforeTask.remindAt, assigneeKeys: beforeTask.assignees.map(p => p.key) } }) };
              if (saved.createdHere !== false) step.undoId = crypto.randomUUID();
            }
            if (highlightWrites.includes(name)) {
              const saved = JSON.parse(text);
              const label = saved.effect === 'created' ? 'Subrayado creado' : saved.effect === 'deleted' ? 'Subrayado eliminado'
                : saved.effect === 'updated' ? 'Subrayado actualizado' : 'Subrayado';
              step.receipt = { label, revision: String(saved.annotationRevision), highlightId: saved.highlightId };
            }
            if (skillWrites.includes(name) || name === 'read_skill' || name === 'read_skill_resource') {
              const saved = JSON.parse(text);
              step.documentId = saved.documentId ?? saved.skillId;
              if (step.documentId) {
                const target = saved.path ?? saved.created?.find((file: { path: string }) => file.path === 'SKILL.md')?.path ?? saved.name ?? 'SKILL.md';
                step.targetTitle = target;
                if (skillWrites.includes(name)) {
                  changes.documents = true;
                  step.receipt = { label:target, revision:saved.revision };
                }
              }
            }
            if (name === 'read_skill' || name === 'read_skill_resource') return readContext(text);
            if (name === 'list_document_highlights' && text.length > 24000) {
              const page = JSON.parse(text);
              return JSON.stringify({ documentId: page.documentId, contentRevision: page.contentRevision,
                annotationsRevision: page.annotationsRevision, partial: true, truncated: true, continuation: page.continuation,
                excerpt: text.slice(0, 21000) });
            }
            return text.length <= 24000
              ? text
              : JSON.stringify({ truncated: true, excerpt: text.slice(0, 23500) });
          });
          // Coalesce duplicate page creations within a turn.
          if (name === 'edit_section' && writing) return call().finally(() => writing.end(toolCallId));
          if (creationKey === undefined) return call();
          const pending = creations.get(creationKey) ?? call();
          creations.set(creationKey, pending);
          return pending;
        },
      });
    }
    Object.assign(tools, applicationTools(actor, workspace, activity, signal, changes, selection));
    return { tools, close, changes, temporalPages, temporalContinuations };
  } catch (error) {
    await close();
    throw error;
  }
}
