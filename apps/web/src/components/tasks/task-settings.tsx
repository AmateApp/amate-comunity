'use client';

import dynamic from 'next/dynamic';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import { CheckCircle2, Circle, CircleDot, Ellipsis, Plus } from 'lucide-react';
import { TagIcon, TaskTag } from './task-tags';
import { Dialog } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useEffect, useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { optionColor, taskColors, taskColorNames, type TaskColor, taskOptions, tagOptions, taskStatusLabels, type TaskSettings as Preferences } from '@/lib/task-types';
import { request } from '../workspace/types';

const EmojiPicker = dynamic(() => import('../workspace/navigation-emoji-picker'));
const path = (workspaceId: string) => '/api/workspaces/' + workspaceId + '/task-settings';

export function useTaskSettings(workspaceId: string) {
  const [value, setValue] = useState<Preferences>();
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    request<Preferences>(path(workspaceId), { signal: abort.signal })
      .then(settings => { if (!abort.signal.aborted) setValue(settings); })
      .catch(cause => { if (!abort.signal.aborted) setError(cause.message); });
    return () => abort.abort();
  }, [workspaceId]);
  return { value, error };
}

export function WorkspaceTaskSettings({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const { value, error } = useTaskSettings(workspaceId);
  return value ? <TaskLabelsForm workspaceId={workspaceId} settings={value} /> :
    <p role={error ? 'alert' : 'status'}>{error || t('Cargando…')}</p>;
}

const groups = [
  { key: 'statuses', title: 'Estados', add: 'Nuevo estado', defaults: taskStatusLabels },
  { key: 'tags', title: 'Etiquetas', add: 'Nueva etiqueta', defaults: {} },
] as const;

type OptionDraft = { group: typeof groups[number]; key?: string; creationId?: string; base: string; name: string; color: TaskColor; emoji?: string; remove?: boolean };

function TaskLabelsForm({ workspaceId, settings }: { workspaceId: string; settings: Preferences }) {
  const t = useT();
  const [labels, setLabels] = useState(settings.labels);
  const [draft, setDraft] = useState<OptionDraft | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [pickingEmoji, setPickingEmoji] = useState(false);
  function open(option: OptionDraft) { setPickingEmoji(false); setDraft(option); setError(''); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy || !settings.canEdit) return;
    setBusy(true); setError('');
    try {
      const key = draft.key ?? draft.base + '.' + draft.creationId;
      const result = await request<Preferences>(path(workspaceId), { method: 'PATCH',
        body: JSON.stringify({ group: draft.group.key, key, ...(draft.remove ? { remove: true } : { name: draft.name.trim(), color: draft.color, ...(draft.group.key === 'tags' && { emoji: draft.emoji ?? '' }), existing: Boolean(draft.key) }) }) });
      setLabels(result.labels); setDraft(null);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="workspace-task-options">
    {groups.map(group => <section key={group.key} aria-label={t(group.title)}>
      <header><h2>{t(group.title)}</h2>{settings.canEdit && <Button variant="outline" size="sm"
        onClick={() => open({ group, creationId: crypto.randomUUID(), base: group.key === 'statuses' ? 'todo' : 'custom', name: '', color: 'muted' })}>
        <Plus size={14} />{t(group.add)}</Button>}</header>
      <ul>{(group.key === 'tags' ? tagOptions(labels) : taskOptions(group.defaults, labels.statuses)).map(({ key, base, label, fallback }) => {
        const name = label || t(fallback);
        const Icon = base === 'done' ? CheckCircle2 : base === 'in_progress' ? CircleDot : Circle;
        const color = optionColor(labels, key);
        const protectedOption = Object.hasOwn(group.defaults, key);
        const reason = t('Amate necesita esta opción predeterminada.');
        return <li key={key}>{group.key === 'tags' ? <TaskTag id={key} labels={labels} /> : <><Icon style={{ color: `var(--amate-${color})` }} aria-hidden="true" size={16} data-category={base} />
          <span>{name}</span>{key !== base && <small>{labels.statuses[base] || t(fallback)}</small>}</>}
          {settings.canEdit && <Menu.Root><Menu.Trigger asChild><Button variant="ghost" size="icon"
            aria-label={t('Opciones de {{value0}}', { value0: name })}><Ellipsis size={16} /></Button></Menu.Trigger>
            <Menu.Portal><Menu.Content className="dropdown-content" align="end" sideOffset={4}>
              <Menu.Item className="dropdown-item" onSelect={() => open({ group, key, base, name, color, emoji: labels.emojis?.[key] })}>{t('Editar')}</Menu.Item>
              {protectedOption ? <Tooltip.Provider delayDuration={150} disableHoverableContent><Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <div className="task-protected-action">
                    <Menu.Item className="dropdown-item task-delete" disabled aria-description={reason}>{t('Eliminar')}</Menu.Item>
                  </div>
                </Tooltip.Trigger>
                <Tooltip.Portal><Tooltip.Content className="task-protected-tooltip" side="left" sideOffset={5} collisionPadding={8}>
                  {reason}
                </Tooltip.Content></Tooltip.Portal>
              </Tooltip.Root></Tooltip.Provider> :
                <Menu.Item className="dropdown-item task-delete" onSelect={() => open({ group, key, base, name, color, remove: true })}>
                  {t('Eliminar')}
                </Menu.Item>}
            </Menu.Content></Menu.Portal></Menu.Root>}
        </li>;
      })}</ul>
    </section>)}
    {draft && <Dialog open onOpenChange={visible => { if (!visible && !busy) setDraft(null); }}
      title={t(draft.remove ? 'Eliminar opción' : draft.key ? (draft.group.key === 'statuses' ? 'Editar estado' : 'Editar etiqueta') : draft.group.add)}>
      <form onSubmit={save}>{draft.remove ? <p>{draft.group.key === 'tags' ? t('Se quitará esta etiqueta de las tareas que la usan.') : t('Al eliminar «{{name}}», sus tareas pasarán a «{{fallback}}».', {
          name: draft.name, fallback: labels.statuses.todo || t('Pendiente'),
        })}</p> : <><Label htmlFor="task-option-name">{t('Nombre')}</Label>
        <Input id="task-option-name" autoFocus required maxLength={40} value={draft.name} disabled={busy}
          onChange={event => setDraft({ ...draft, name: event.target.value })} />
        {!draft.key && draft.group.key === 'statuses' && <div className="task-option-category"><Label htmlFor="task-option-base">{t('Categoría')}</Label>
          <Select value={draft.base} disabled={busy} onValueChange={base => setDraft({ ...draft, base })}>
            <SelectTrigger id="task-option-base"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(draft.group.defaults).map(([base, label]) => <SelectItem key={base} value={base}>
              {labels[draft.group.key][base] || t(label)}</SelectItem>)}</SelectContent>
          </Select></div>}
        {draft.group.key === 'tags' && <div className="task-option-category">
          <Button variant="outline" onClick={() => setPickingEmoji(!pickingEmoji)} aria-expanded={pickingEmoji}>
            <TagIcon emoji={draft.emoji} color={draft.color} />{t('Elegir emoji')}</Button>
          {draft.emoji && <Button variant="ghost" onClick={() => setDraft({ ...draft, emoji: '' })}>{t('Quitar emoji')}</Button>}
          {pickingEmoji && <EmojiPicker onSelect={emoji => { setDraft({ ...draft, emoji }); setPickingEmoji(false); }} />}
        </div>}
        <fieldset className="task-color-picker" disabled={busy}><legend>{t('Color')}</legend>
          {taskColors.map(color => <label key={color} title={t(taskColorNames[color])}>
            <input type="radio" name="task-color" aria-label={t(taskColorNames[color])} checked={draft.color === color}
              onChange={() => setDraft({ ...draft, color })} />
            <span style={{ backgroundColor: `var(--amate-${color})` }} />
          </label>)}
        </fieldset></>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="dialog-actions"><Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>{t('Cancelar')}</Button>
          <Button type="submit" variant={draft.remove ? 'danger' : 'default'} disabled={busy || !draft.name.trim()}>{t(draft.remove ? 'Eliminar' : 'Guardar')}</Button></div>
      </form>
    </Dialog>}
  </div>;
}
