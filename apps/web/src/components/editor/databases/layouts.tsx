import { CalendarDays, Columns3, GalleryHorizontalEnd, GanttChart, LayoutDashboard, Link2, List, Newspaper, PanelsTopLeft, Table2 } from 'lucide-react';
import { layoutLabels, layouts, type DatabaseLayout } from '@amate/editor';

export const layoutIcons = { table: Table2, board: Columns3, gallery: PanelsTopLeft, list: List, feed: Newspaper, dashboard: LayoutDashboard, calendar: CalendarDays, timeline: GanttChart };
const descriptions: Record<DatabaseLayout, string> = {
  table: 'Compara propiedades en filas y columnas.',
  board: 'Agrupa tarjetas por estado u otra propiedad.',
  gallery: 'Explora los registros como una colección de fichas.',
  list: 'Recorre los registros en una lista compacta.',
  feed: 'Lee el título y las notas de cada registro.',
  dashboard: 'Consulta el total y la distribución de los registros.',
  calendar: 'Sitúa los registros en el mes según su fecha.',
  timeline: 'Sigue las fechas de los registros en orden.',
};
export const databaseCommands = [
  ...layouts.map(layout => ({ type: 'db-' + layout, label: 'Vista de ' + layoutLabels[layout].toLocaleLowerCase('es'),
    icon: layoutIcons[layout], preview: layout, description: descriptions[layout], keywords: layout === 'table' ? 'table database base de datos inline' : layout })),
  { type: 'db-linked', label: 'Vista enlazada', icon: Link2, preview: 'table' as const,
    description: 'Muestra una vista de otra base y abre sus registros de origen.', keywords: 'relación enlazar linked view embed' },
  { type: 'db-sprint', label: 'Seguimiento de sprint', icon: GalleryHorizontalEnd, preview: 'board' as const,
    description: 'Organiza las tareas de la página por estado, responsables y vencimiento.', keywords: 'sprint tareas tasks proyectos projects' },
];

// Miniatures use the same shapes as the layouts and adapt to the workspace palette.
export function LayoutThumbnail({ layout }: { layout: DatabaseLayout }) {
  return <div className={'db-thumbnail thumb-' + layout} aria-hidden="true">
    <div className="thumb-paper"><div className="thumb-caption" /><div className="thumb-canvas">{Array.from({ length: layout === 'calendar' ? 21 : 9 }, (_, index) => <i key={index} />)}</div></div>
  </div>;
}
