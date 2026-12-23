'use client';

import { Bot, UserRound, X } from 'lucide-react';
import { useEffect, useId, useState, type ChangeEvent, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react';
import { useT } from '@/i18n/client';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { request } from '@/components/workspace/types';
import type { CommentTarget } from '@/lib/comment-types';
import type { TaskAssignee } from '@/lib/task-types';

const maxAssignees = 20;

export function useMentionTargets(documentId: string, query: string | null) {
  const [result, setResult] = useState({ query: null as string | null, items: [] as CommentTarget[], error: '' });
  useEffect(() => {
    if (query === null) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { items } = await request<{ items: CommentTarget[] }>(
          '/api/documents/' + documentId + '/comments/mentions?q=' + encodeURIComponent(query), { signal: abort.signal });
        if (!abort.signal.aborted) setResult({ query, items, error: '' });
      } catch (cause) {
        if (!abort.signal.aborted) setResult({ query, items: [], error: (cause as Error).message });
      }
    }, 130);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [documentId, query]);
  return result.query === query ? { ...result, loading: false } : { items: [], error: '', loading: query !== null };
}

export function Participant({ person }: { person: TaskAssignee }) {
  const t = useT();
  const Icon = person.kind === 'agent' ? Bot : UserRound;
  return <><Icon size={14} aria-hidden="true" /><span>@{person.name}{person.kind === 'agent' && <small> · {t('Agente IA')}{person.ownerName && ' · ' + person.ownerName}</small>}</span></>;
}

export function AssigneeChips({ people, change, disabled }: {
  people: TaskAssignee[]; change: (people: TaskAssignee[]) => void; disabled: boolean;
}) {
  const t = useT();
  if (!people.length) return null;
  return <div className="task-people">{people.map(person =>
    <span className="task-person" key={person.key}><Participant person={person} />{!disabled && <button type="button"
      aria-label={t('Quitar a {{name}}', { name: person.name })} onClick={() => change(people.filter(item => item.key !== person.key))}><X size={13} /></button>}</span>)}</div>;
}

function AssigneeOptions({ id, result, candidates, active, pick }: {
  id: string; result: ReturnType<typeof useMentionTargets>; candidates: TaskAssignee[]; active: number; pick: (person: TaskAssignee) => void;
}) {
  const t = useT();
  return <div id={id} className="comment-mention-menu" role="listbox" aria-label={t('Personas y agentes')}>
    {candidates.map((person, index) => <button type="button" role="option" id={id + '-' + index} key={person.key} aria-selected={active === index}
      tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => pick(person)}><Participant person={person} /></button>)}
    {!candidates.length && <p role="status">{result.error || t(result.loading ? 'Buscando…' : 'No hay coincidencias.')}</p>}
  </div>;
}

function titleMention(input: HTMLInputElement) {
  const caret = input.selectionStart;
  if (caret === null || caret !== input.selectionEnd) return null;
  const match = /(?:^|\s)@([^@\s]{0,80})$/u.exec(input.value.slice(0, caret));
  return match ? { start: caret - match[1].length - 1, caret, query: match[1] } : null;
}

export function useTaskTitleMention({ documentId, inputRef, people, changePeople, changeTitle, disabled }: {
  documentId: string; inputRef: RefObject<HTMLInputElement | null>; people: TaskAssignee[];
  changePeople: (people: TaskAssignee[]) => void; changeTitle: (title: string) => void; disabled: boolean;
}) {
  const id = useId();
  const [mention, setMention] = useState<ReturnType<typeof titleMention>>(null);
  const [index, setIndex] = useState(0);
  const query = !disabled && people.length < maxAssignees ? mention?.query ?? null : null;
  const result = useMentionTargets(documentId, query);
  const candidates = result.items.filter(person => !people.some(current => current.key === person.key));
  const open = query !== null;
  const active = Math.min(index, candidates.length - 1);
  const dismiss = () => setMention(null);

  function pick(person: TaskAssignee) {
    const input = inputRef.current;
    const current = input && titleMention(input);
    if (!open || !input || !current || current.start !== mention?.start || current.caret !== mention.caret || current.query !== query) return;
    // Keep the title as text and store the selected identity as a separate assignee.
    const before = input.value.slice(0, current.start);
    const after = input.value.slice(current.caret).trimStart();
    changePeople([...people, person]);
    changeTitle(before + after);
    dismiss();
    requestAnimationFrame(() => {
      if (document.activeElement === input) input.setSelectionRange(before.length, before.length);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); dismiss();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (candidates[active]) pick(candidates[active]);
    } else if (candidates.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setIndex((active + (event.key === 'ArrowDown' ? 1 : candidates.length - 1)) % candidates.length);
    }
  }

  return {
    dismiss,
    options: open && <AssigneeOptions id={id} result={result} candidates={candidates} active={active} pick={pick} />,
    inputProps: {
      role: 'combobox',
      'aria-autocomplete': 'list' as const,
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': open && active >= 0 ? id + '-' + active : undefined,
      onKeyDown,
      onBlur: dismiss,
      onSelect: (event: SyntheticEvent<HTMLInputElement>) => {
        if (mention && (event.currentTarget.selectionStart !== mention.caret || event.currentTarget.selectionEnd !== mention.caret)) dismiss();
      },
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        changeTitle(event.currentTarget.value);
        setMention(titleMention(event.currentTarget));
        setIndex(0);
      },
    },
  };
}

export function PeoplePicker({ documentId, people, change, disabled, label, assignSelf = false }: {
  documentId: string; people: TaskAssignee[]; change: (people: TaskAssignee[]) => void; disabled: boolean; label?: string; assignSelf?: boolean;
}) {
  const t = useT(), id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const result = useMentionTargets(documentId, open ? query.replace(/^@/, '') : null);
  const candidates = result.items.filter(person => !people.some(current => current.key === person.key));
  const pick = (person: TaskAssignee) => { change([...people, person]); setQuery(''); setOpen(false); setActive(0); };
  return <div>
    <Label htmlFor={id}>{label ?? t('Responsables')}</Label>
    <AssigneeChips people={people} change={change} disabled={disabled} />
    {!disabled && <><Input id={id} value={query} maxLength={80} role="combobox" autoComplete="off"
      placeholder={t('@persona o agente')} aria-expanded={open} aria-controls={open ? id + '-options' : undefined}
      aria-autocomplete="list" aria-activedescendant={open && candidates[active] ? id + '-options-' + active : undefined}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onChange={event => { setOpen(true); setActive(0); setQuery(event.target.value); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); setOpen(true);
          if (candidates.length) setActive(index => (index + (event.key === 'ArrowDown' ? 1 : candidates.length - 1)) % candidates.length);
        }
        if (event.key === 'Enter' && open) { event.preventDefault(); if (candidates[active]) pick(candidates[active]); }
      }} disabled={people.length >= maxAssignees} />
      {open && <AssigneeOptions id={id + '-options'} result={result} candidates={candidates} active={active} pick={pick} />}
      {assignSelf && !people.length && <p className="field-help">{t('Por defecto se te asigna a ti.')}</p>}
    </>}
  </div>;
}
