'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowUpRight, LockKeyhole, Mail, RotateCw, Users, X } from 'lucide-react';
import { hasRole, type Role } from '@amate/db/roles';
import { clientLocale, useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { useVisibleRefresh } from '@/components/comments/use-visible-refresh';
import type { listShares } from '@/lib/sharing';
import { CopyShareLink, ShareRoleSelect } from './share-controls';
import { visibilityLabels } from './document-shortcuts';
import { isLocalIdentity } from '@/lib/local-identity';
import { useCommunity } from '../community';
import { PairInvite } from './pair-invite';
import { ShareInvite } from './share-invite';
import { request, roleLabel, type DocumentSummary, type Member, type Workspace } from './types';

type Grant = Awaited<ReturnType<typeof listShares>>['shares'][number];
type Invitation = { id: string; email: string; role: Role; expiresAt: string };
type Person = { id: string; email: string; name: string | null; role: Role; self?: boolean; pending?: boolean; isMember?: boolean;
  source: 'member' | 'direct' | 'inherited' | 'invitation' | 'self'; inheritedFrom?: Grant['inheritedFrom']; expiresAt?: string };
export type SharingUser = { id: string; name: string; email: string };

async function loadPeople(resource: string, workspace: boolean, userId: string, signal?: AbortSignal): Promise<Person[]> {
  if (workspace) {
    const [members, invitations] = await Promise.all([
      request<Member[]>(resource + '/members', { signal }), request<Invitation[]>(resource + '/invitations', { signal }),
    ]);
    return [
      ...members.map(member => ({ ...member, id: member.userId, self: member.userId === userId, source: 'member' as const })),
      ...invitations.map(invitation => ({ ...invitation, name: null, pending: true, source: 'invitation' as const })),
    ];
  }
  const data = await request<{ shares: Grant[] }>(resource + '/shares', { signal });
  return data.shares.map(share => ({ ...share, source: share.inheritedFrom ? 'inherited' : 'direct' }));
}

export function ShareAccess({ workspace, node, user, inviting, startInvite, finishInvite, inviteTrigger, onWorkspace, onAccessChange, notify }: {
  workspace: Workspace; node?: DocumentSummary; user: SharingUser; inviting: boolean; startInvite: () => void; finishInvite: () => void;
  inviteTrigger: RefObject<HTMLButtonElement | null>; onWorkspace: () => void; onAccessChange: () => void; notify: (message: string) => void;
}) {
  const t = useT();
  const community = useCommunity();
  const isWorkspace = !node;
  const admin = workspace.access !== 'shared' && workspace.role === 'admin';
  const role = node?.role ?? workspace.role;
  const canManage = isWorkspace ? admin : !node.scribaMemoryEntry && workspace.access !== 'shared' && hasRole(role, 'editor');
  const resource = node ? '/api/documents/' + node.id : '/api/workspaces/' + workspace.id;
  const [people, setPeople] = useState<Person[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const section = useRef<HTMLDivElement>(null);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!canManage) return;
    const started = ++revision.current;
    try {
      const result = await loadPeople(resource, isWorkspace, user.id, signal);
      if (!signal?.aborted && started === revision.current) { setPeople(result); setLoadError(''); }
      return result;
    } catch (cause) {
      if (!signal?.aborted && started === revision.current) { setPeople(null); setLoadError((cause as Error).message); }
    }
  }, [resource, canManage, isWorkspace, user.id]);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => { controller.abort(); ++revision.current; };
  }, [refresh]);
  useVisibleRefresh(section, refresh, canManage && !inviting && !busy);

  async function confirmedInvitations(invitedRole: Role) {
    if (node) onAccessChange();
    const current = await refresh();
    const direct = current?.filter(person => person.source !== 'inherited' && person.role === invitedRole);
    return new Set(direct?.map(person => person.email.toLowerCase()));
  }

  async function change(person: Person, method: 'POST' | 'PATCH' | 'DELETE', newRole?: Role) {
    setBusy(true); setError('');
    let path = '/shares';
    let body: object = { shareId: person.id, role: newRole };
    if (person.source === 'member') { path = '/members'; body = { userId: person.id, role: newRole }; }
    if (person.source === 'invitation') {
      path = '/invitations';
      body = method === 'POST' ? { email: person.email, role: newRole ?? person.role } : { invitationId: person.id };
    }
    try {
      await request(resource + path, { method, body: JSON.stringify(body) });
      if (node || person.source === 'member') onAccessChange();
      if (method === 'POST') notify(t('Invitación enviada por correo.'));
      if (method === 'DELETE') notify(t(person.source === 'invitation' ? 'Invitación cancelada.' : 'Acceso retirado.'));
    } catch (cause) { setError((cause as Error).message); }
    finally { await refresh(); setBusy(false); }
  }

  const list = people ?? [];
  const self: Person = { ...user, role, self: true, source: 'self' };
  const rows = list.some(person => person.self) ? list : [self, ...list];
  const link = '/app?workspace=' + encodeURIComponent(workspace.id) + (node ? '&document=' + encodeURIComponent(node.id) : '&view=all');
  const existing = new Set([user.email.toLowerCase(), ...list.filter(person => person.source !== 'inherited').map(person => person.email.toLowerCase())]);
  const onlyAdmin = isWorkspace && list.filter(person => person.source === 'member' && person.role === 'admin').length === 1;
  function personRow(person: Person) {
    const name = person.name || person.email;
    const pendingInvite = person.source === 'invitation';
    const removable = pendingInvite || person.source === 'direct' || (person.source === 'member' && !(onlyAdmin && person.role === 'admin'));
    const editable = removable && person.isMember !== false;
    const note = person.inheritedFrom
      ? person.inheritedFrom.title ? t('Acceso heredado de «{{value0}}»', { value0: person.inheritedFrom.title }) : t('Acceso heredado de un nivel superior')
      : person.expiresAt ? t('Vence el {{date}}', { date: new Date(person.expiresAt).toLocaleDateString(clientLocale()) })
      : person.pending && person.source === 'direct' ? t('Acceso anterior sin aceptar')
      : person.pending ? t('Pendiente de activar su cuenta') : isLocalIdentity(person.email) ? t('Usuario local') + ' · ' + person.email.split('@')[0] : person.name ? person.email : '';
    return <div className="share-person" key={person.source + person.id}>
      <span className="share-avatar" data-pending={person.pending || undefined} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
      <span className="share-person-name"><strong title={name}>{name}{person.self && <small> {t('(tú)')}</small>}</strong>{note && <small title={note}>{note}</small>}
        {(person.pending || (!person.self && editable)) && <span className="share-status">{t(person.pending ? 'Pendiente' : 'Con acceso')}</span>}
      </span>
      {editable ? <ShareRoleSelect workspace={isWorkspace} label={t('Rol de {{value0}}', { value0: name })} value={person.role} disabled={busy} onChange={value => void change(person, pendingInvite ? 'POST' : 'PATCH', value)} />
        : <span className="share-role-label">{t(roleLabel[person.role])}</span>}
      {pendingInvite && <button type="button" className="icon-button" title={t('Reenviar')} aria-label={t('Reenviar invitación a {{value0}}', { value0: person.email })}
        disabled={busy} onClick={() => void change(person, 'POST')}><RotateCw size={14} /></button>}
      {removable && <button type="button" className="icon-button destructive" disabled={busy}
        title={t(pendingInvite ? 'Cancelar invitación' : 'Quitar acceso')} aria-label={t(pendingInvite ? 'Cancelar invitación a {{value0}}' : 'Quitar acceso a {{value0}}', { value0: name })}
        onClick={() => void change(person, 'DELETE')}><X size={14} /></button>}
    </div>;
  }

  const pending = rows.filter(person => person.source === 'invitation');
  return <div ref={section}>
    {inviting && canManage ? <ShareInvite workspace={isWorkspace} resource={resource} existing={existing}
      onChange={confirmedInvitations}
      onDone={() => { finishInvite(); notify(t(isWorkspace ? 'Invitación enviada por correo.' : community ? 'Compartido.' : 'Compartido. Le avisamos por correo.')); }} /> : <>
      <div className="share-body">
        {canManage && <button ref={inviteTrigger} type="button" className="share-invite-entry" aria-label={t('Invitar')} onClick={startInvite}>
          <span className="share-invite-placeholder">{t(isWorkspace ? community ? 'Invitar por correo' : 'Nombre o correos, separados por comas' : 'Buscar miembros del espacio')}</span><span className="button button-default button-sm">{t('Invitar')}</span>
        </button>}
        <h3 className="share-caption">{t('Personas con acceso')}</h3>
        {loadError ? <p className="form-error" role="alert">{loadError} <button type="button" className="underline" onClick={() => void refresh()}>{t('Reintentar')}</button></p>
          : canManage && !people ? <p className="share-hint" role="status">{t('Cargando accesos…')}</p>
          : <div className="share-people">{rows.filter(person => person.source !== 'invitation').map(personRow)}
            {pending.length > 0 && <section aria-label={t('Invitaciones pendientes')}>{pending.map(personRow)}</section>}
          </div>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <h3 className="share-caption">{t('Acceso general')}</h3>
        <div className="share-general"><span className="share-scope-icon"><LockKeyhole size={17} /></span><div>
          <strong>{t(node?.visibility ? visibilityLabels[node.visibility] : 'Miembros del espacio')}</strong>
          <p>{t(isWorkspace ? admin ? community ? 'Invita por correo para asignar un rol o usa un enlace con PIN para dar acceso de lector.' : 'Quien acepte el enlace puede leer todas las páginas y carpetas del espacio. El enlace vence a los 7 días.' : 'Un administrador puede invitar a nuevas personas al espacio.' : node.scribaMemoryEntry ? 'Esta memoria es privada.' : node.visibility === 'private' ? 'Eres el único miembro del espacio.' : node.kind === 'folder'
            ? 'El permiso incluye esta carpeta y todo su contenido.' : 'El permiso incluye esta página y sus subpáginas.')}</p>
        </div></div>
      </div>
      {isWorkspace ? admin && (<PairInvite key={resource} resource={resource} />) : !node.scribaMemoryEntry && <div className="share-footer">{admin
        ? <Button size="sm" variant="ghost" onClick={onWorkspace}><Users size={14} />{t('Compartir espacio')}<ArrowUpRight size={12} /></Button>
        : <span className="share-link-note"><Mail size={13} />{t('Enlace para quienes tienen acceso')}</span>}
        <CopyShareLink url={link} />
      </div>}
    </>}
  </div>;
}

export function InvitationSettings({ workspace, user, notify }: {
  workspace: Workspace; user: SharingUser; notify: (message: string) => void;
}) {
  const t = useT();
  const [inviting, setInviting] = useState(false);
  const inviteTrigger = useRef<HTMLButtonElement>(null);
  return <div className="text-sm">
    {inviting && <Button variant="ghost" size="sm" onClick={() => setInviting(false)}>{t('Volver')}</Button>}
    <ShareAccess workspace={workspace} user={user} inviting={inviting} inviteTrigger={inviteTrigger}
      startInvite={() => setInviting(true)} finishInvite={() => setInviting(false)}
      onWorkspace={() => {}} onAccessChange={() => {}} notify={notify} />
  </div>;
}
