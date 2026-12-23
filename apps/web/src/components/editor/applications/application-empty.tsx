'use client';

import { useId, useRef, useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import { useT } from '@/i18n/client';
import { Button } from '../../ui/button';
import { CompanionMark } from '../../brand-mark';

const suggestions = [
  ['Calculadora', 'Crea una calculadora de ingresos mensuales con usuarios, precio y costos.'],
  ['Formulario', 'Crea un formulario local para registrar participantes.'],
  ['Comparador', 'Crea un comparador del costo anual de dos planes.'],
] as const;

export function ApplicationEmpty({ create }: { create: (prompt: string) => void }) {
  const t = useT(), id = useId(), [prompt, setPrompt] = useState(''), input = useRef<HTMLTextAreaElement>(null);
  return <form className="application-empty" data-reading-control onSubmit={event => { event.preventDefault(); if (prompt.trim()) create(prompt.trim()); }}>
    <LayoutGrid size={20} aria-hidden="true"/>
    <label htmlFor={id}>{t('¿Qué quieres crear?')}</label><p id={id + '-help'}>{t('Describe una herramienta para usar en este documento.')}</p>
    <textarea id={id} data-app-edit ref={input} value={prompt} maxLength={4000} rows={2} aria-describedby={id + '-help'}
      onChange={event => setPrompt(event.target.value)} placeholder={t('Por ejemplo, una calculadora de ingresos…')}/>
    <div className="application-empty-controls"><div className="application-suggestions">{suggestions.map(([label, idea]) =>
      <button key={label} type="button" onClick={() => { setPrompt(t(idea)); input.current?.focus({ preventScroll: true }); }}>{t(label)}</button>)}</div>
      <Button type="submit" size="sm" disabled={!prompt.trim()}><CompanionMark size={16} inverse/>{t('Crear con Ambar')}</Button></div>
  </form>;
}
