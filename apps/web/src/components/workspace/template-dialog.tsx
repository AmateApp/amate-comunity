'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useCommunity } from '../community';
import { useT } from '@/i18n/client';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { request, type Workspace, type DocumentSummary } from './types';

type Library = { templates: { id: string; name: string }[]; members: { id: string; name: string }[] };

export function TemplateDialog({ workspace, documents, source, initialParentId, onClose, onCreated }: {
  workspace: Workspace; documents: DocumentSummary[]; source?: DocumentSummary; onClose: () => void; onCreated: (id?: string) => void;
  initialParentId?: string;
}) {
  const t = useT();
  const community = useCommunity();
  const url = '/api/workspaces/' + workspace.id + '/templates';
  const [library, setLibrary] = useState<Library>();
  const [selected, setSelected] = useState('');
  const [name, setName] = useState(source?.title ?? '');
  const [parentId, setParent] = useState(initialParentId ?? '');
  const [assignees, setAssignees] = useState<string[]>([]);
  const [visibility, setVisibility] = useState('private');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [attempt, setAttempt] = useState(0);
  const retry = useRef<{ key: string; operationId: string } | null>(null);
  useEffect(() => {
    if (source) return;
    const controller = new AbortController();
    void request<Library>(url, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setLibrary(data);
      if (data.templates[0]) { setSelected(data.templates[0].id); setName(data.templates[0].name); }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [url, source, attempt]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(''); setBusy(true);
    const value = source ? { name: name.trim(), sourceId: source.id } : { name: name.trim(), parentId: parentId || null, visibility, assigneeIds: assignees };
    const key = JSON.stringify([selected, value]);
    if (retry.current?.key !== key) retry.current = { key, operationId: crypto.randomUUID() };
    try {
      const result = await request<{ id: string }>(source ? url : url + '/' + selected, { method: 'POST', body: JSON.stringify({ ...value, operationId: retry.current.operationId }) });
      onCreated(source ? undefined : result.id);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  const title = t(source ? 'Guardar como plantilla' : 'Crear desde plantilla');
  return <Dialog open onOpenChange={value => { if (!value && !busy) onClose(); }} title={title}
    description={t(source ? 'Guarda una copia de esta estructura, sus páginas, tareas, bases de datos y aplicaciones.' : 'Elige una plantilla de este espacio para crear una copia independiente.')}>
    {error && <p className="form-error" role="alert">{t(error)} {!library && !source && <button type="button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>{t('Reintentar')}</button>}</p>}
    {!source && !library ? !error && <p role="status">{t('Cargando…')}</p> : !source && !library?.templates.length
      ? <p>{t('Abre el menú de una página o carpeta y elige «Guardar como plantilla».')}</p>
      : <form className="space-y-4" onSubmit={submit}>
        {!source && <label className="field-label">{t('Plantilla')}<select className="input" value={selected} onChange={event => {
          setSelected(event.target.value); setName(library?.templates.find(item => item.id === event.target.value)?.name ?? '');
        }}>{library?.templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <label className="field-label">{t(source ? 'Nombre de la plantilla' : 'Nombre de la copia')}<input required className="input" maxLength={200} value={name} onChange={event => setName(event.target.value)} /></label>
        {!source && <>
          <label className="field-label">{t('Ubicación de destino')}<select className="input" value={parentId} onChange={event => setParent(event.target.value)}>
            <option value="">{t('Raíz del espacio')}</option>{documents.filter(item => !item.scribaMemoryEntry).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select></label>
          {community ? <p className="field-help">{t('Revisa la copia en Compartir → Publicar antes de publicarla.')}</p> : <label className="field-label">{t('Visibilidad')}<select className="input" value={visibility} onChange={event => setVisibility(event.target.value)}>
            <option value="private">{t('Solo miembros del espacio')}</option>{workspace.role === 'admin' && <option value="public">{t('Publicado en la web')}</option>}
          </select></label>}
          <fieldset><legend className="field-label">{t('Responsables de las tareas')}</legend>
            <p className="field-help">{t('Sin selección, las tareas se te asignan a ti. Las fechas se trasladan al nuevo inicio.')}</p>
            <div className="max-h-28 overflow-y-auto">{library?.members.map(person => <label key={person.id} className="flex items-center gap-2">
              <input type="checkbox" checked={assignees.includes(person.id)} onChange={event => setAssignees(old => event.target.checked ? [...old, person.id] : old.filter(id => id !== person.id))} />{person.name}
            </label>)}</div>
          </fieldset>
        </>}
        <div className="dialog-actions"><Button type="submit" disabled={busy || !name.trim()}>{busy ? t('Guardando…') : title}</Button></div>
      </form>}
  </Dialog>;
}
