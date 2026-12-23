'use client';

import * as Popover from '@radix-ui/react-popover';
import { Bot, ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { useT } from '@/i18n/client';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';
import { request } from '../workspace/types';
import { toggleAuthor, visibleKeys, type Filter, type Participant } from './filter';
import { FormatInkHighlighterIcon } from './format-ink-highlighter-icon';
import { highlightPalette } from './palette';
import { useHighlights } from './provider';

function displayName(person: Participant, people: Participant[]) {
  if (person.kind !== 'agent' || !people.some(other => other.key !== person.key && other.name === person.name)) return person.name;
  const owner = people.find(other => other.kind === 'human' && other.userId === person.userId);
  return owner ? person.name + ' · ' + owner.name : person.name;
}

function Authors({ authors, documentId, filter, mine, choose, error }: {
  authors: Participant[]; documentId: string; filter: Filter; mine: string;
  choose: (filter: Filter, authors: Participant[]) => void; error?: string;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Participant[]>([]);
  const term = query.trim().toLowerCase();
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request<Participant[]>('/api/documents/' + encodeURIComponent(documentId) + '/highlights?q=' + encodeURIComponent(term),
        { signal: controller.signal }).then(setResults).catch(() => {});
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [documentId, term]);
  const people = new Map(authors.map(a => [a.key, a]));
  for (const person of results) if (!people.has(person.key)) people.set(person.key, { ...person, count: 0 });
  const all = [...people.values()];
  const shown = all.filter(person => person.name.toLowerCase().includes(term));
  return <Popover.Portal>
    <Popover.Content className="ink-popover ink-authors" align="end" sideOffset={7} collisionPadding={10} aria-label={t('Subrayados')}>
      <div className="ink-presets">
        <button type="button" aria-pressed={filter !== 'all' && filter.length === 1 && filter[0] === mine}
          onClick={() => choose([mine], all)}>{t('Solo míos')}</button>
        <button type="button" aria-pressed={filter === 'all'} onClick={() => choose('all', all)}>{t('Todos')}</button>
        <button type="button" aria-pressed={filter.length === 0} onClick={() => choose([], all)}>{t('Ocultar')}</button>
      </div>
      <label className="ink-search"><Search size={15}/><input placeholder={t('Buscar personas y agentes')} aria-label={t('Buscar personas y agentes')}
        value={query} onChange={event => setQuery(event.target.value)}/></label>
      <div className="ink-people">
        {shown.map(person => <label key={person.key}>
          <input type="checkbox" checked={filter === 'all' || filter.includes(person.key)}
            onChange={() => choose(toggleAuthor(filter, all, person.key), all)}/>
          <Avatar size="sm">{person.image && <AvatarImage src={person.image} alt=""/>}
            <AvatarFallback>{person.kind === 'agent' ? <Bot size={15}/> : person.name[0]}</AvatarFallback>
          </Avatar>
          <span>{displayName(person, all)}</span>{person.kind === 'agent' && <small>{t('Agente')}</small>}<small>{person.count}</small>
        </label>)}
        {!shown.length && <p>{t('Sin resultados')}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Popover.Content>
  </Popover.Portal>;
}

export function HighlightControl() {
  const t = useT();
  const context = useHighlights();
  if (!context) return null;
  const { mine, authors, filter } = context;
  const detail = filter === 'all' ? t('Todos') : filter.length === 0 ? t('Ocultos') :
    filter.length > 1 ? t('{{count}} autores', { count: filter.length }) : filter[0] === mine ? t('Míos') :
      authors.find(a => a.key === filter[0])?.name ?? t('Un autor');
  const label = t('Subrayados') + ' · ' + detail;
  return <Popover.Root key={context.documentId}>
    <Popover.Trigger type="button" className="ink-filter" style={{ '--ink-default': highlightPalette[0] } as CSSProperties} aria-label={label} title={label}>
      <FormatInkHighlighterIcon size={16}/>
    </Popover.Trigger>
    <Authors {...context}/>
  </Popover.Root>;
}

export type HighlightDraft = { documentId: string; authorKeys: string[]; mine: string; authors: Participant[]; title?: string };
export function HighlightChip({ draft, change }: { draft: HighlightDraft; change: (draft?: HighlightDraft) => void }) {
  const t = useT();
  const context = useHighlights();
  const { documentId, authorKeys, mine } = draft;
  const authors = context?.documentId === documentId ? [...new Map([...draft.authors, ...context.authors].map(a => [a.key, a])).values()] : draft.authors;
  const names = authorKeys.map(key => {
    const person = authors.find(a => a.key === key);
    return person ? displayName(person, authors) : t('Un autor');
  }).join(' + ');
  return <div className="ink-chip">
    <Popover.Root>
      <Popover.Trigger type="button" title={draft.title}><FormatInkHighlighterIcon size={16}/>
        <span>{t('Subrayados')} · {names || t('Ocultos')}{documentId !== context?.documentId && draft.title && ' · ' + draft.title}</span><ChevronDown size={14}/>
      </Popover.Trigger>
      <Authors {...{ authors, mine, documentId }} filter={authorKeys} choose={(filter, people) =>
        change({ ...draft, authorKeys: visibleKeys(filter, people), authors: people })}/>
    </Popover.Root>
    <button type="button" aria-label={t('Quitar referencia a subrayados')} onClick={() => change()}><X size={15}/></button>
  </div>;
}
