'use client';

import { useId, useRef, useState } from 'react';
import { ChartColumn, Gamepad2, LayoutGrid } from 'lucide-react';
import type { CollaborativePattern } from '@/lib/applications/collaborative-patterns';
import { useT } from '@/i18n/client';
import { Button } from '../../ui/button';
import { CompanionMark } from '../../brand-mark';

const suggestions = [
  ['Calculadora', 'Crea una calculadora de ingresos mensuales con usuarios, precio y costos.'],
  ['Formulario', 'Crea un formulario local para registrar participantes.'],
  ['Comparador', 'Crea un comparador del costo anual de dos planes.'],
] as const;

export function ApplicationEmpty({ create, insert, busy }: {
  create: (prompt: string) => void; insert: (pattern: CollaborativePattern) => void; busy: boolean;
}) {
  const t = useT(), id = useId(), [prompt, setPrompt] = useState(''), input = useRef<HTMLTextAreaElement>(null);
  return <form className="application-empty" data-reading-control onSubmit={event => { event.preventDefault(); if (!busy && prompt.trim()) create(prompt.trim()); }}>
    <LayoutGrid size={20} aria-hidden="true"/>
    <label htmlFor={id}>{t('¿Qué quieres crear?')}</label><p id={id + '-help'}>{t('Describe una herramienta para usar en este documento.')}</p>
    <textarea id={id} data-app-edit ref={input} value={prompt} maxLength={4000} rows={2} aria-describedby={id + '-help'}
      onChange={event => setPrompt(event.target.value)} placeholder={t('Por ejemplo, una calculadora de ingresos…')}/>
    <div className="application-empty-controls"><div className="application-suggestions">{suggestions.map(([label, idea]) =>
      <button key={label} type="button" onClick={() => { setPrompt(t(idea)); input.current?.focus({ preventScroll: true }); }}>{t(label)}</button>)}</div>
      <Button type="submit" size="sm" disabled={busy || !prompt.trim()}><CompanionMark size={16} inverse/>{t('Crear con Ambar')}</Button></div>
    <div className="application-examples">
      <span>{t('Insertar ejemplo colaborativo')}</span>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => insert('orbit')}><Gamepad2 size={16}/>{t('Duelo de estrellas')}</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => insert('poll')}><ChartColumn size={16}/>{t('Encuesta en vivo')}</Button>
    </div>
  </form>;
}
