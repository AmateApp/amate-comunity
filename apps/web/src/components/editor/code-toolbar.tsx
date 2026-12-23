'use client';

import { useId, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Search, WrapText } from 'lucide-react';
import { useT } from '@/i18n/client';
import { codeLanguageId, codeLanguageLabel, codeLanguages, languageAliases } from '@/lib/code-languages';
import { ReadingCopyButton } from './reading-copy-button';

type Props = { language?: string | null; detected?: string; source: string; change?: (value: string) => void };
const languages = Object.entries(codeLanguages).map(([id, label]) => ({
  id, label, aliases: Object.keys(languageAliases).filter(key => languageAliases[key] === id),
}));

export function CodeToolbar({ language, detected, source, change }: Props) {
  const t = useT();
  const [wrap, setWrap] = useState(false), [open, setOpen] = useState(false);
  const id = codeLanguageId(language || '');
  const automatic = detected ? t('Automático · {{language}}', { language: codeLanguageLabel(detected) }) : t('Automático');
  const label = id === 'plaintext' ? t('Texto sin formato') : language ? codeLanguageLabel(language)
    : change ? automatic : detected ? codeLanguageLabel(detected) : t('Código');
  return <div className="code-block-heading" contentEditable={false} data-reading-control="" data-wrap={wrap}>
    {change ? <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="code-block-language" aria-label={t('Lenguaje del bloque de código')} title={label}>
        <span>{label}</span><ChevronDown size={13} />
      </Popover.Trigger>
      <Popover.Portal><Popover.Content className="code-picker" align="start" sideOffset={4} collisionPadding={10}
        aria-label={t('Lenguaje del bloque de código')}>
        <LanguageSearch current={id} automatic={automatic} choose={value => { change(value); setOpen(false); }} />
      </Popover.Content></Popover.Portal>
    </Popover.Root> : <span>{label}</span>}
    <ReadingCopyButton text={source} />
    <button type="button" title={t('Ajustar líneas')} aria-label={t('Ajustar líneas')} aria-pressed={wrap}
      onMouseDown={e => e.preventDefault()} onClick={() => setWrap(!wrap)}><WrapText size={15} /></button>
  </div>;
}

function LanguageSearch({ current, automatic, choose }: { current: string; automatic: string; choose: (value: string) => void }) {
  const t = useT(), listId = useId(), list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(''), [active, setActive] = useState(0);
  const term = query.trim().toLowerCase();
  const choices = [
    { id: '', label: automatic, aliases: ['auto'] },
    { id: 'plaintext', label: t('Texto sin formato'), aliases: ['txt', 'plain text'] },
    ...languages,
  ].filter(item => !term || [item.id, item.label.toLowerCase(), ...item.aliases].some(name => name.includes(term)));
  if (term) choices.sort((a, b) => Number(b.id === codeLanguageId(term)) - Number(a.id === codeLanguageId(term)));
  const move = (next: number) => {
    setActive(next);
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  };
  return <>
    <label><Search size={15} /><input role="combobox" autoComplete="off" aria-label={t('Buscar lenguaje')} placeholder={t('Buscar lenguaje')}
      aria-expanded="true" aria-controls={listId} aria-activedescendant={choices[active] ? listId + '-' + active : undefined}
      value={query} onChange={e => { setQuery(e.target.value); move(0); }} onKeyDown={e => {
        if (!choices.length || e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') { e.preventDefault(); choose(choices[active]!.id); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          move((active + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length);
        }
      }} /></label>
    <div id={listId} ref={list} role="listbox" aria-label={t('Lenguaje del bloque de código')}>
      {choices.map(({ id, label }, index) => <button key={id} type="button" role="option" tabIndex={-1} id={listId + '-' + index}
        aria-selected={id === current} data-active={active === index} onPointerMove={() => setActive(index)}
        onMouseDown={e => e.preventDefault()} onClick={() => choose(id)}>{label}{id === current && <Check size={14} />}</button>)}
    </div>
    {!choices.length && <span role="status">{t('Sin resultados')}</span>}
  </>;
}
