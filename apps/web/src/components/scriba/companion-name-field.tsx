'use client';

import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { companionNameLimit, defaultCompanionName } from '@/lib/scriba/companion-name';
import { Button } from '../ui/button';
import { useCompanionProfile } from './companion-entry';

export function CompanionNameField({ onContinue }: { onContinue?: () => void }) {
  const t = useT();
  const { profile, saveName } = useCompanionProfile();
  const [name, setName] = useState(profile.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await saveName(name);
      setSaved(true);
      if (!name.trim()) setName(defaultCompanionName);
      onContinue?.();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="companion-name-form" onSubmit={submit}>
    <label htmlFor="companion-name">{t('Nombre del compañero')}</label>
    <input className="input" id="companion-name" value={name} maxLength={companionNameLimit}
      autoComplete="off" spellCheck={false} placeholder={defaultCompanionName} aria-describedby="companion-name-help"
      onChange={event => { setName(event.target.value); setSaved(false); }} />
    <small id="companion-name-help">{t('Si lo dejas en blanco, se llamará Amber.')}</small>
    {error && <p role="alert" className="form-error">{error}</p>}
    {!onContinue && saved && <p role="status">{t('Nombre guardado.')}</p>}
    <Button type="submit" disabled={busy || (!onContinue && name === profile.name)}>
      {t(busy ? 'Guardando…' : onContinue ? 'Continuar' : 'Guardar nombre')}
    </Button>
  </form>;
}
