'use client';

import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Flag } from 'lucide-react';
import { useT } from '@/i18n/client';
import { optionColor, tagOptions, type TaskColor, type TaskLabels } from '@/lib/task-types';

export function TagIcon({ emoji, color }: { emoji?: string; color: TaskColor }) {
  return <span className="task-tag-icon" aria-hidden="true" style={{ color: `var(--amate-${color})` }}>
    {emoji || <Flag size={14} />}
  </span>;
}

export function TaskTag({ id, labels, badge = false }: { id: string; labels?: TaskLabels; badge?: boolean }) {
  if (!labels?.tags[id]) return null;
  const color = optionColor(labels, id);
  return <span className={badge ? 'task-tag task-tag-badge' : 'task-tag'} style={{ color: `var(--amate-${color})` }}>
    <TagIcon emoji={labels.emojis?.[id]} color={color} /><span>{labels.tags[id]}</span>
  </span>;
}

export function TagBadges({ ids, labels }: { ids: string[]; labels?: TaskLabels }) {
  const t = useT();
  if (!ids.length) return <span className="muted">{t('Sin etiqueta')}</span>;
  return <>{ids.map(id => <TaskTag key={id} id={id} labels={labels} badge />)}</>;
}

export function TaskTagPicker({ ids, labels, change, disabled }: {
  ids: string[]; labels?: TaskLabels; change: (ids: string[]) => void; disabled?: boolean;
}) {
  const t = useT();
  return <Menu.Root><Menu.Trigger type="button" aria-label={t('Etiquetas')} disabled={disabled || !labels}
    className="task-tags-trigger"><span className="task-tags-selection"><TagBadges ids={ids} labels={labels} /></span><ChevronDown size={13} aria-hidden="true" /></Menu.Trigger>
    <Menu.Portal><Menu.Content className="dropdown-content" align="start" sideOffset={4}>
      {tagOptions(labels).map(({ key }) => <Menu.CheckboxItem className="dropdown-item" key={key} checked={ids.includes(key)}
        onCheckedChange={checked => change(checked ? [...ids, key] : ids.filter(id => id !== key))}>
        <TaskTag id={key} labels={labels} /><Menu.ItemIndicator className="ml-auto"><Check size={14} /></Menu.ItemIndicator>
      </Menu.CheckboxItem>)}
      {!Object.keys(labels?.tags ?? {}).length && <Menu.Label className="task-menu-label">{t('Aún no hay etiquetas.')}</Menu.Label>}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
