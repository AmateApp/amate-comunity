'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Check, Loader2, X } from 'lucide-react';
import type { Role } from '@amate/db/roles';
import { isLocalIdentity } from '@/lib/local-identity';
import { useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { ShareRoleSelect, shareRoleDescription } from './share-controls';
import { request } from './types';

type Contact = { email: string; name: string | null };
const address = z.email().max(254);

export function ShareInvite({ resource, workspace, existing, onChange, onDone }: {
  resource: string; workspace: boolean; existing: Set<string>; onChange: (role: Role) => Promise<Set<string>>; onDone: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Contact[]>([]);
  const [role, setRole] = useState<Role>('editor');
  const [suggestions, setSuggestions] = useState<Contact[]>([]);
  const [searchError, setSearchError] = useState('');
  const [searching, setSearching] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const term = query.split(/[,;\n]/).at(-1)!.trim();

  useEffect(() => {
    mounted.current = true; input.current?.focus({ preventScroll: true });
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setSearching(true); setSearchError(''); setSuggestions([]);
    const timer = setTimeout(async () => {
      try {
        const items = await request<Contact[]>(resource + '/share-suggestions?q=' + encodeURIComponent(term), { signal: controller.signal });
        if (!controller.signal.aborted) setSuggestions(items);
      } catch (cause) { if (!controller.signal.aborted) setSearchError((cause as Error).message); }
      finally { if (!controller.signal.aborted) setSearching(false); }
    }, term ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [resource, term]);

  function toggle(contact: Contact) {
    const picked = selected.some(person => person.email === contact.email);
    setSelected(previous => picked ? previous.filter(person => person.email !== contact.email) : [...previous, contact]);
    if (!picked) setQuery(query.replace(/[^,;\n]*$/, ''));
    setError(''); input.current?.focus();
  }

  const typedEmail = term.toLowerCase();
  const canPickEmail = workspace && !isLocalIdentity(typedEmail) && address.safeParse(typedEmail).success && !existing.has(typedEmail)
    && !suggestions.some(contact => contact.email === typedEmail) && !selected.some(contact => contact.email === typedEmail);
  const choices = canPickEmail ? [...suggestions, { email: typedEmail, name: null }] : suggestions;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const typed = query.split(/[,;\n]/).map(value => value.trim().toLowerCase()).filter(Boolean);
    const emails = [...new Set([...selected.map(person => person.email), ...typed])];
    if (!emails.length) return;
    if (workspace && emails.some(isLocalIdentity)) {
      setError(t('Para una cuenta local, usa una invitación por enlace o QR.')); return;
    }
    const invalid = emails.find(email => !address.safeParse(email).success);
    if (invalid) { setError(t('«{{email}}» no es un correo válido.', { email: invalid })); return; }
    const duplicate = emails.find(email => existing.has(email));
    if (duplicate) { setError(t('Ya hay un acceso o una invitación para {{email}}.', { email: duplicate })); return; }
    inFlight.current = true;
    setSending(true); setError('');
    const remaining = [...emails];
    let failure = '';
    try {
      for (const email of emails) {
        await request(resource + (workspace ? '/invitations' : '/shares'), { method: 'POST', body: JSON.stringify({ email, role }) });
        remaining.shift();
      }
    } catch (cause) { failure = (cause as Error).message; }
    const saved = await onChange(role);
    inFlight.current = false;
    if (!mounted.current) return;
    setSending(false);
    const unsent = remaining.filter(email => !saved.has(email));
    if (!unsent.length) { onDone(); return; }
    setSelected([]); setQuery(unsent.join(', '));
    setError(saved.has(remaining[0]) ? t('Quedan invitaciones por enviar.')
      : t('No se pudo invitar a {{email}}. {{error}}', { email: remaining[0], error: failure }));
  }

  return <form className="share-invite" onSubmit={submit}>
    <div className="share-compose">
      <input ref={input} className="input" type="text" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false}
        aria-label={t(workspace ? 'Invitar por correo' : 'Compartir por correo')} value={query} disabled={sending}
        placeholder={t(workspace ? 'Nombre o correos, separados por comas' : 'Buscar miembros del espacio')} onChange={event => { setQuery(event.target.value); setError(''); }} />
      <Button type="submit" size="sm" disabled={sending || (!query.trim() && !selected.length)}>{sending && <Loader2 size={14} className="spin" />}{t('Invitar')}</Button>
    </div>
    {selected.length > 0 && <div className="share-recipients">{selected.map(contact =>
      <button type="button" key={contact.email} disabled={sending} onClick={() => toggle(contact)} aria-label={t('Quitar a {{email}} de la invitación', { email: contact.email })}>
        {contact.name || contact.email}<X size={12} />
      </button>)}</div>}
    <div className="share-invite-role"><div>{t('Permiso de la invitación')}<small>{t(shareRoleDescription[role])}</small></div>
      <ShareRoleSelect value={role} workspace={workspace} label={t(workspace ? 'Rol del nuevo miembro' : 'Rol de la persona')} disabled={sending} onChange={setRole} />
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <h3 className="share-caption">{t(canPickEmail && !suggestions.length ? 'Invitar por correo' : 'Personas sugeridas')}</h3>
    {searchError ? <p className="form-error" role="alert">{searchError}</p>
      : searching ? <p className="share-hint" role="status">{t('Buscando colaboradores…')}</p>
      : !choices.length ? <p className="share-hint">{t(!workspace ? 'Solo puedes compartir con miembros de este espacio.' : term ? 'Puedes invitar a alguien escribiendo su correo completo.' : 'Cuando compartas contenido con alguien, aparecerá aquí.')}</p>
      : <div className="share-suggestions">{choices.map(contact => {
        const picked = selected.some(person => person.email === contact.email);
        return <button type="button" className="share-person share-suggestion" key={contact.email} aria-pressed={picked} disabled={sending} onClick={() => toggle(contact)}>
          <span className="share-avatar" aria-hidden="true">{(contact.name || contact.email).slice(0, 1).toUpperCase()}</span>
          <span className="share-person-name"><strong>{contact.name || contact.email}</strong>{contact.name && <small>{contact.email}</small>}</span>
          <span className="share-choice" aria-hidden="true">{picked && <Check size={12} />}</span>
        </button>;
      })}</div>}
    <p className="share-invite-note">{workspace ? t('La invitación por correo vence en 7 días.') : t('Solo puedes compartir con miembros de este espacio.')}</p>
  </form>;
}
