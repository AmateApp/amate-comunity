'use client';

import { useState } from 'react';
import { useT } from '@/i18n/client';
import { useCommunity } from '../community';
import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import './setup-options.css';

// Moving data is an installation-wide privilege. The UI can prepare a plan,
// never send database credentials or authorize an export for another tenant.
export function DatabaseSetup({ onContinue }: { onContinue?: () => void }) {
  const t = useT();
  const active = useCommunity()?.database || 'postgres';
  const [choice, setChoice] = useState(active);
  const providers = [
    ['pglite', 'PGlite', t('Uso personal en un equipo. Las operaciones se procesan una a la vez.')],
    ['supabase', 'Supabase', t('Equipos que prefieren PostgreSQL administrado en la nube.')],
    ['postgres', 'PostgreSQL · Docker', t('Organizaciones y equipos que administran sus propios datos. Incluido con Amate Server.')],
    ['external', 'PostgreSQL · ' + t('Externo'), t('Para una instancia PostgreSQL dedicada que ya administras.')],
  ];
  const external = (key: string) => key === 'external' || key === 'supabase';
  const intermediate = external(choice) && external(active);
  return <div className="setup-options">
    <p>{t('Base de datos activa')} · <strong>{providers.find(([key]) => key === active)?.[1]}</strong></p>
    <Select value={choice} onValueChange={setChoice}>
      <SelectTrigger className="input" aria-label={t('Base de datos')}><SelectValue /></SelectTrigger>
      <SelectContent>{providers.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent>
    </Select>
    <p aria-live="polite">{providers.find(([key]) => key === choice)?.[2]}</p>
    {choice !== active && <div className="setup-details">
      <strong>{t('Migrar la instalación')}</strong>
      <p>{t('Se moverán las cuentas, documentos e historiales de todos los espacios. Los archivos se mantienen en su almacenamiento actual. Haz una copia de seguridad y avisa al equipo antes de la pausa.')}</p>
      {intermediate ? <p>{t('Primero migra a PostgreSQL local. Después configura las credenciales del nuevo destino y repite la migración.')}</p> :
        external(choice) && <p>{t('Usa una base vacía y exclusiva. Configura la conexión TLS desde la terminal. No compartas la contraseña aquí.')}</p>}
      <a className="underline" target="_blank" rel="noreferrer" href="https://github.com/AmateApp/amate-comunity/blob/main/docs/database.md">{t('Guía de migración y recuperación')}</a>
      <p>{t('En la terminal del servidor, ejecuta el comando y repite el comando de inicio habitual. Recarga esta página para verificar el destino.')}</p>
      <code>make database TARGET={intermediate ? 'postgres' : choice}</code>
      <Button variant="outline" onClick={() => setChoice(active)}>{t('Cancelar')}</Button>
    </div>}
    {onContinue && <Button disabled={choice !== active} onClick={onContinue}>{t('Continuar')}</Button>}
  </div>;
}
