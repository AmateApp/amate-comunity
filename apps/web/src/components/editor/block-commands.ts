import { Type, Heading1, Heading2, Heading3, List, ListOrdered, ListChecks, Quote, Code2, GitFork, Table2, Minus, ImagePlus, AppWindow, AudioLines } from 'lucide-react';
import { applicationBlock, databaseBlock, emptyVoiceNote, voiceNoteBlock, newDatabase, type DatabaseLayout } from '@amate/editor';
import { mermaidBlock } from './mermaid-code-block';

export const blockTypes = [
  { type: 'paragraph', label: 'Texto', icon: Type },
  { type: 'heading1', label: 'Encabezado 1', icon: Heading1 },
  { type: 'heading2', label: 'Encabezado 2', icon: Heading2 },
  { type: 'heading3', label: 'Encabezado 3', icon: Heading3 },
  { type: 'bulletList', label: 'Lista', icon: List },
  { type: 'orderedList', label: 'Lista numerada', icon: ListOrdered },
  { type: 'taskList', label: 'Lista de tareas', icon: ListChecks },
  { type: 'blockquote', label: 'Cita', icon: Quote },
  { type: 'codeBlock', label: 'Código', icon: Code2 },
  { type: 'mermaid', label: 'Diagrama Mermaid', icon: GitFork },
  { type: 'table', label: 'Tabla', icon: Table2 },
  { type: 'horizontalRule', label: 'Separador', icon: Minus },
  { type: 'applicationBlock', label: 'Aplicación de Amate', icon: AppWindow },
  { type: 'image', label: 'Imagen', icon: ImagePlus },
  { type: 'voiceNote', label: 'Nota de voz', icon: AudioLines },
];

/** Blocks with a portable Markdown source, available in the files of a skill. */
export const portableBlock = (type: string) => type !== 'applicationBlock' && type !== 'voiceNote' && !type.startsWith('db-');
/** A package image is a relative path. Its fields let the member point it at a file in the folder. */
export const packageImage = () => ({ type: 'skillImage', attrs: { path: 'assets/image.png', alt: '' } });

export function blockContent(type: string, t: (label: string) => string) {
  const paragraph = { type: 'paragraph' };
  if (type === 'voiceNote') return voiceNoteBlock(emptyVoiceNote);
  if (type === 'applicationBlock') return applicationBlock({ format: 1, title: t('Aplicación de Amate'), applicationId: null, versionId: null, height: 240 });
  if (type === 'db-linked') return databaseBlock({ ...newDatabase('table', 'records', t), name: t('Vista enlazada'), properties: [], awaitingSource: true });
  if (type.startsWith('db-')) {
    const sprint = type === 'db-sprint';
    return databaseBlock(newDatabase(sprint ? 'board' : type.slice(3) as DatabaseLayout, sprint ? 'tasks' : 'records', t));
  }
  if (type === 'mermaid') return mermaidBlock();
  if (type.startsWith('heading')) return { type: 'heading', attrs: { level: Number(type.at(-1)) } };
  if (type === 'bulletList' || type === 'orderedList' || type === 'taskList') return { type, content: [{ type: type === 'taskList' ? 'taskItem' : 'listItem', content: [paragraph] }] };
  if (type === 'blockquote') return { type, content: [paragraph] };
  if (type === 'table') return { type, content: Array.from({ length: 3 }, (_, row) => ({ type: 'tableRow', content: Array.from({ length: 3 }, () => ({ type: row === 0 ? 'tableHeader' : 'tableCell', content: [paragraph] })) })) };
  return { type };
}
