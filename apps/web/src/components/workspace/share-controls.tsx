'use client';

import { useEffect, useId, useState } from 'react';
import { Select } from '@base-ui/react/select';
import { Check, ChevronDown, Link2 } from 'lucide-react';
import { shareRoles, type Role } from '@amate/db/roles';
import { useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { roleLabel } from './types';

export const shareRoleDescription: Record<Role, string> = {
  admin: 'Administra miembros, permisos y publicaciones del espacio.',
  editor: 'Crea, edita y comparte páginas y carpetas.',
  reader: 'Lee, comenta, exporta Markdown y consulta el historial.',
  viewer: 'Lee las páginas y participa en los comentarios.',
};

export function ShareRoleSelect({ value, workspace, label, disabled, onChange }: {
  value: Role; workspace: boolean; label: string; disabled?: boolean; onChange: (role: Role) => void;
}) {
  const t = useT();
  const id = useId();
  const roles: readonly Role[] = workspace ? [...shareRoles, 'admin'] : shareRoles;
  return <Select.Root<Role> value={value} disabled={disabled} onValueChange={role => { if (role) onChange(role); }}>
    <Select.Trigger className="select-trigger share-role-trigger" data-slot="select-trigger" aria-label={label}>
      <span>{t(roleLabel[value])}</span><ChevronDown size={14} aria-hidden="true" />
    </Select.Trigger>
    <Select.Portal>
      <Select.Positioner className="share-role-positioner" positionMethod="fixed" align="end" sideOffset={5} alignItemWithTrigger={false} collisionPadding={8}>
        <Select.Popup className="select-content share-role-options">
          <Select.List>{roles.map(role => <Select.Item key={role} value={role} label={t(roleLabel[role])}
            className="select-item share-role-option" aria-label={t(roleLabel[role])} aria-describedby={id + role}>
            <Select.ItemText>{t(roleLabel[role])}</Select.ItemText>
            <small id={id + role}>{t(shareRoleDescription[role])}</small>
            <Select.ItemIndicator className="share-role-check"><Check size={15} /></Select.ItemIndicator>
          </Select.Item>)}</Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}

export function CopyShareLink({ url, label, disabled }: { url: string | (() => Promise<string>); label?: string; disabled?: boolean }) {
  const t = useT();
  const [copies, setCopies] = useState(0);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!copies) return;
    const timer = window.setTimeout(() => setCopies(0), 2000);
    return () => window.clearTimeout(timer);
  }, [copies]);
  async function copy() {
    setBusy(true); setError(''); setManual('');
    try {
      const link = typeof url === 'string' ? new URL(url, window.location.origin).href : url();
      try {
        // Safari needs the clipboard write in the click gesture, even when the URL is still loading.
        if (typeof link !== 'string' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': link.then(value => new Blob([value], { type: 'text/plain' })) })]);
        } else {
          await navigator.clipboard.writeText(typeof link === 'string' ? link : await link);
        }
        setCopies(count => count + 1);
      } catch { setCopies(0); setManual(await link); }
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="share-copy">
    <Button variant="outline" size="sm" disabled={disabled || busy} onClick={() => void copy()}>
      {copies ? <Check size={14} /> : <Link2 size={14} />}<span aria-live="polite">{copies ? t('Copiado') : label || t('Copiar enlace')}</span>
    </Button>
    {manual && <input className="input" readOnly aria-label={t('Enlace para copiar')} value={manual} autoFocus onFocus={event => event.target.select()} />}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
