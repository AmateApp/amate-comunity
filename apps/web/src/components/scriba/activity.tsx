import { useState } from 'react';
import Link from 'next/link';
import { Check, CircleAlert, FileText, Folder, LoaderCircle } from 'lucide-react';
import { AmateAgentMotion } from '../brand-motion';
import { useT } from '@/i18n/client';
import type { ScribaTurn as Turn } from '@/lib/scriba/activity';
import { NavigationBadge } from '../workspace/navigation-badge';
import type { DocumentSummary } from '../workspace/types';

export type DocumentIndex = ReadonlyMap<string, DocumentSummary>;

const toolLabels: Record<string, string> = {
  query_temporal_memory: 'Consultar vigencia',
  list_document_highlights: 'Consultar subrayados', create_highlight: 'Subrayar', update_highlight: 'Cambiar subrayado', delete_highlight: 'Quitar subrayado',
  create_application_draft: 'Crear aplicación', update_application_draft: 'Actualizar aplicación',
  read_application_draft: 'Leer aplicación', application_diagnostics: 'Consultar diagnósticos de aplicación',
  inspect_interface: 'Consultar los controles visibles', press_interface: 'Pulsar un control de Amate', fill_search: 'Escribir en el buscador',
  read_notion_page: 'Leer la página de Notion', adapt_notion_page: 'Adaptar el formato a Amate',
  plan_deliverables: 'Anotar entregables', verify_deliverable: 'Comprobar un entregable', report_dependency: 'Anotar una dependencia',
  read_attachment: 'Leer adjunto', read_memory: 'Leer mis recuerdos', remember_quote: 'Guardar un recuerdo', recall_questions: 'Buscar en mis conversaciones',
  load_workspace_tools: 'Abrir las herramientas del espacio',
  search_knowledge: 'Buscar en el conocimiento del espacio', get_workspace_guide: 'Consultar la guía del espacio',
  get_document_context: 'Consultar el contexto de la página', read_sections: 'Leer secciones', recent_changes: 'Revisar cambios recientes',
  lookup_entity: 'Buscar una entidad', list_documents: 'Explorar el árbol de documentos', search_documents: 'Buscar documentos',
  list_skills: 'Consultar habilidades', read_skill: 'Leer habilidad', read_skill_resource: 'Leer recurso', validate_skill: 'Validar habilidad',
  import_skill: 'Crear habilidad', register_skill: 'Registrar habilidad', update_skill_file: 'Editar archivo', set_skill_enabled: 'Cambiar habilitación', export_skill: 'Exportar habilidad',
  read_document: 'Leer un documento', create_document: 'Crear un documento', edit_section: 'Editar una sección',
  read_database: 'Leer una base de datos', create_database: 'Crear una base de datos', update_database: 'Actualizar una base de datos',
  move_document: 'Mover un documento', list_my_tasks: 'Consultar mis tareas', list_document_tasks: 'Consultar tareas de la página',
  list_comment_mention_targets: 'Consultar el directorio', read_task: 'Leer una tarea', create_task: 'Crear una tarea',
  update_task: 'Actualizar una tarea',
  present_data: 'Preparar una visualización', import_attachment_rows: 'Importar filas', prepare_secure_exchange: 'Preparar intercambio',
};

const writingTools = new Set(['create_highlight', 'update_highlight', 'delete_highlight', 'create_application_draft', 'update_application_draft', 'create_document', 'move_document', 'edit_section',
  'create_database', 'update_database', 'create_task', 'update_task', 'remember_quote', 'import_attachment_rows']);
const planningTools = new Set(['plan_deliverables', 'report_dependency', 'prepare_secure_exchange', 'present_data', 'adapt_notion_page']);

const phaseLabels = {
  waiting: 'Pensando…', reading: 'Consultando tu espacio…', writing: 'Actualizando la página…', answering: 'Escribiendo…',
};

export type ActivityTurn = Turn & { drafting?: boolean; writingDocument?: boolean; streamingText?: boolean };

function turnPhase(turn?: ActivityTurn) {
  if (!turn) return 'idle';
  if (turn.state !== 'working') return turn.state;
  if (turn.drafting || turn.writingDocument) return 'writing';
  const running = turn.steps.filter(step => step.state === 'running');
  if (running.length) {
    const groups = new Set(running.map(step => step.parallelGroup ?? step.id));
    const batch = turn.steps.filter(step => groups.has(step.parallelGroup ?? step.id));
    if (batch.some(step => writingTools.has(step.tool))) return 'writing';
    return batch.every(step => planningTools.has(step.tool)) ? 'waiting' : 'reading';
  }
  return (turn.streamingText ?? Boolean(turn.answer)) ? 'answering' : 'waiting';
}

export function activityLabel(turn: ActivityTurn) {
  if (turn.state === 'working' && turn.stopRequested) return 'Deteniendo respuesta…';
  const phase = turnPhase(turn);
  return phase === 'done' || phase === 'failed' || phase === 'idle' ? undefined : phaseLabels[phase];
}

export function ScribaHeading({ turn, children, greet, paused, reducedMotion, onGreeted }: {
  turn?: ActivityTurn; children: React.ReactNode; greet: boolean; paused: boolean; reducedMotion: boolean; onGreeted: () => void;
}) {
  const phase = turnPhase(turn);
  // Only acknowledge a turn whose work was visible in this opening of the panel.
  const [workingId, setWorkingId] = useState<string>();
  if (reducedMotion && workingId) setWorkingId(undefined);
  if (!reducedMotion && turn?.state === 'working' && turn.requestId !== workingId) setWorkingId(turn.requestId);
  return <>
    <span className="scriba-mark" aria-hidden="true">
      <AmateAgentMotion size={24} phase={phase} replayKey={turn?.requestId} acknowledge={workingId === turn?.requestId} greet={greet} paused={paused}
        onAnimationEnd={event => {
          if (event.animationName === 'am-motion-hello') onGreeted();
          if (event.animationName === 'am-motion-nod') setWorkingId(undefined);
        }} />
    </span>
    <div className="scriba-heading-text">{children}</div>
  </>;
}

function CreatedDocumentLink({ document }: { document: DocumentSummary }) {
  const t = useT();
  const Icon = document.kind === 'folder' ? Folder : FileText;
  const label = t(document.kind === 'folder' ? 'Abrir la carpeta {{title}}' : 'Abrir la página {{title}}', { title: document.title });
  return <Link className="scriba-created-link" aria-label={label} title={label} prefetch={false}
    href={'/app?' + new URLSearchParams({ workspace: document.workspaceId, document: document.id })}>
    <Icon size={15} aria-hidden="true" /><span className="scriba-created-name">{document.title}</span><NavigationBadge label={document.navigationLabel} />
  </Link>;
}

export function ToolActivity({ turn, documents }: { turn: Turn; documents: DocumentIndex }) {
  const t = useT();
  const working = turn.state === 'working';
  if (!turn.steps.length) return <p className="muted">{t('Sin herramientas en esta respuesta.')}</p>;
  return <div className="scriba-activity">
      <ol>{turn.steps.map(step => {
        const state = step.state === 'running' && !working ? 'failed' : step.state;
        const Icon = state === 'running' ? LoaderCircle : state === 'done' ? Check : CircleAlert;
        const status = t(state === 'running' ? 'En curso' : state === 'done' ? 'Completado' : 'Falló');
        const linked = step.createdDocumentId ?? step.skillDocumentId;
        const document = linked && documents.get(linked);
        return <li key={step.id} data-state={state}>
          <span className="scriba-trace-marker"><Icon size={12} aria-hidden="true" /></span>
          <span className={state === 'failed' ? 'scriba-trace-error-label' : 'sr-only'}>{status}<span className="sr-only">. </span></span>
          {document ? <>{step.skillDocumentId && <span>{t(toolLabels[step.tool])} </span>}<CreatedDocumentLink document={document} /></> : <span>{t(toolLabels[step.tool] ?? 'Paso de Ambar')}{state === 'failed' && step.note && <small> · {t(step.note)}</small>}</span>}
        </li>;
      })}</ol>
  </div>;
}
