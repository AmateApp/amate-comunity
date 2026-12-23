import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb, user, accountActivations, documentShares, workspaceInviteLinks, workspaceInvitations, workspaceMembers, workspaces, verification, documents, documentSnapshots } from '../../packages/db/src/index';

const mailbox = vi.hoisted(() => ({ messages: [] as { to: string; url: string; idempotencyKey: string }[], fail: false }));
// Only the external mail transport is replaced. Tokens, SQL transactions, password
// hashes, sessions, and the actual Better Auth handlers all run unchanged.
vi.mock('../../apps/web/src/lib/email', async importActual => ({
  ...await importActual<typeof import('../../apps/web/src/lib/email')>(),
  sendEmail: vi.fn(async (message: { to: string; url: string; idempotencyKey: string }) => {
    if (mailbox.fail) throw new Error('Disposable mail transport failure');
    mailbox.messages.push(message);
  }),
}));
import * as Y from 'yjs';
import { readDocument } from '@amate/editor';
import { startPage } from '../../apps/web/src/components/workspace/start-page';
import { getAuth } from '../../apps/web/src/lib/auth';
import { service } from '../../apps/web/src/lib/service';
import { requestRegistration, registrationPreview, resetPasswordPreview, activateAccount, inviteMember, listInvitations, invitationPreview, acceptInvitation, cancelInvitation } from '../../apps/web/src/lib/account-emails';
import { POST } from '../../apps/web/src/app/api/account/[action]/route';

const appUrl = 'http://localhost:3000';
const users: string[] = [], spaces: string[] = [];
const tag = randomUUID().slice(0, 8);
let address = 20;
const email = () => `mail-${tag}-${randomUUID()}@example.test`;
const credentials = () => ({ name: 'Persona temporal', password: `Amate-${randomUUID()}!`, confirmPassword: '' });
function matchingCredentials() { const data = credentials(); data.confirmPassword = data.password; return data; }
function linkFor(recipient: string, pathname?: string) {
  const message = mailbox.messages.filter(message => message.to === recipient && (!pathname || new URL(message.url).pathname === pathname)).at(-1);
  expect(message).toBeDefined(); return new URL(message!.url);
}
async function person() {
  const recipient = email(), data = matchingCredentials();
  await requestRegistration(recipient);
  await activateAccount(linkFor(recipient).searchParams.get('token')!, data);
  const [created] = await getDb().select().from(user).where(eq(user.email, recipient));
  users.push(created.id);
  return { ...created, password: data.password };
}
async function workspace(owner: { id: string }) {
  const result = await service.createWorkspace({ userId: owner.id }, 'Espacio de prueba'); spaces.push(result.id); return result;
}
async function authRequest(path: string, body?: unknown, cookie?: string) {
  const headers = new Headers({ 'Accept-Language': 'es', Origin: appUrl, 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${address++}` });
  if (cookie) headers.set('Cookie', cookie);
  return getAuth().handler(new Request(`${appUrl}/api/auth/${path}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined }));
}
async function signIn(identity: { email: string; password: string }) {
  const response = await authRequest('sign-in/email', identity); expect(response.status).toBe(200);
  return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
}
async function accountRequest(action: string, body: unknown, cookie?: string, origin = appUrl) {
  const headers = new Headers({ 'Accept-Language': 'es', Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${address++}` });
  if (cookie) headers.set('Cookie', cookie);
  return POST(new Request(`${appUrl}/api/account/${action}`, { method: 'POST', headers, body: JSON.stringify(body) }), { params: Promise.resolve({ action }) });
}
beforeAll(() => {
  const connection = process.env.DATABASE_URL;
  if (!connection || !['localhost', '127.0.0.1'].includes(new URL(connection).hostname)) throw new Error('Email integration tests require an isolated local PostgreSQL database. Use vitest.local.config.ts.');
  // CI and its browser server share this disposable database and its encrypted
  // JWKS. Keep their configured secret consistent instead of replacing it.
  process.env.BETTER_AUTH_SECRET ??= 'disposable_email_integration_secret_123456789012345678901234567890';
});
afterAll(async () => {
  mailbox.fail = false;
  if (spaces.length) await getDb().delete(workspaces).where(inArray(workspaces.id, spaces));
  await getDb().delete(accountActivations).where(like(accountActivations.email, `mail-${tag}-%`));
  if (users.length) await getDb().delete(workspaces).where(inArray(workspaces.createdBy, users));
  if (users.length) await getDb().delete(user).where(inArray(user.id, users));
  await closeDb();
});

describe('activación de cuenta por correo', () => {
  it.each([
    ['es', 'Configuración avanzada', 'Tu primer documento', 'Motor de conocimiento', 'Agentes persistentes'],
    ['en', 'Advanced configuration', 'Your first document', 'Knowledge engine', 'Persistent agents'],
  ] as const)('creates editable Community guides under the starter folder in %s', async (locale, title, first, engine, agents) => {
    vi.stubEnv('AMATE_EDITION', 'community');
    vi.stubEnv('AMATE_MODE', 'development');
    try {
      const recipient = email();
      await requestRegistration(recipient, '', locale);
      await activateAccount(linkFor(recipient).searchParams.get('token')!, matchingCredentials(), locale);
      const [created] = await getDb().select().from(user).where(eq(user.email, recipient));
      users.push(created.id);
      const actor = { userId: created.id };
      const [personal] = await service.listWorkspaces(actor);
      const tree = await service.listDocuments(actor, personal.id);
      const root = tree.find(row => !row.parentId)!;
      const folder = tree.find(row => row.title === title)!;
      expect(folder).toMatchObject({ kind: 'folder', parentId: root.id });
      expect(startPage(tree.map(row => ({ ...row, updatedAt: row.updatedAt.toISOString() })))?.title).toBe(first);
      const pages = tree.filter(row => row.parentId === folder.id);
      expect(pages).toHaveLength(12);
      expect(pages.map(row => row.title)).toEqual(expect.arrayContaining([engine, agents, 'Amate Connect', 'Amate Server']));
      const snapshots = await getDb().select().from(documentSnapshots)
        .where(inArray(documentSnapshots.documentId, pages.map(row => row.id)));
      expect(snapshots).toHaveLength(pages.length);
      const titles = new Set(pages.map(page => page.title));
      for (const snapshot of snapshots) {
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, snapshot.state);
          expect(readDocument(doc).markdown).toEqual(snapshot.markdown);
          for (const [, target] of snapshot.markdown.matchAll(/\[\[([^\]]+)\]\]/g)) expect(titles.has(target), target).toBe(true);
        } finally { doc.destroy(); }
      }
      expect(snapshots.filter(row => row.markdown.includes('```mermaid'))).toHaveLength(1);
      const extra = await workspace(created);
      expect(await service.listDocuments(actor, extra.id)).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });

  it('pide solo correo; crea una cuenta verificada al confirmar la contraseña y exige iniciar sesión', async () => {
    const recipient = email(), input = matchingCredentials();
    const response = await accountRequest('register', { email: recipient.toUpperCase() });
    expect(response.status).toBe(200);
    expect(await getDb().select().from(user).where(eq(user.email, recipient))).toEqual([]);
    const token = linkFor(recipient).searchParams.get('token')!;
    const [pending] = await getDb().select().from(accountActivations).where(eq(accountActivations.email, recipient));
    expect(pending.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(pending.tokenHash).not.toBe(token);
    const mismatch = await accountRequest('activate', { token, ...input, confirmPassword: 'Otra contraseña equivocada' });
    expect(mismatch.status).toBe(400); expect(await mismatch.text()).toContain('no coinciden');
    expect(await registrationPreview(token)).toEqual({ email: recipient });
    const activated = await accountRequest('activate', { token, ...input });
    expect(activated.status).toBe(200); expect(activated.headers.get('set-cookie')).toBeNull();
    expect((await activated.json()).redirectTo).toBe('/sign-in?activated=1');
    const [created] = await getDb().select().from(user).where(eq(user.email, recipient)); users.push(created.id);
    expect(created.emailVerified).toBe(true);
    expect(await (await authRequest('get-session')).json()).toBeNull();
    expect((await authRequest('sign-in/email', { email: recipient, password: input.password })).status).toBe(200);
    await expect(activateAccount(token, input)).rejects.toMatchObject({ code: 'invalid_link' });
    const personal = await service.listWorkspaces({ userId: created.id });
    expect(personal).toHaveLength(1);
    expect(personal[0]).toMatchObject({ name: 'Mi espacio', role: 'admin' });
    const roots = await getDb().select({ title: documents.title, owner: documents.scribaMemoryOwner, publication: documents.publication })
      .from(documents).where(and(eq(documents.workspaceId, personal[0].id), isNull(documents.parentId))).orderBy(documents.createdAt);
    expect(roots).toEqual([
      { title: 'Memoria Amber', owner: created.id, publication: 'private' },
      { title: 'Primeros pasos en a·mate', owner: null, publication: 'inherit' },
    ]);
    const guides = await service.listDocuments({ userId: created.id }, personal[0].id);
    expect(guides).toHaveLength(18);
    expect(guides.some(g => g.title.startsWith('Contributing'))).toBe(true);
    expect(guides.some(guide => guide.title === 'Para desarrolladores' || guide.title === 'Producción actual')).toBe(false);
    const welcome = startPage(guides.map(guide => ({ ...guide, updatedAt: guide.updatedAt.toISOString() })))!;
    expect(welcome.title).toBe('Tu primer documento');
    const snapshots = await getDb().select().from(documentSnapshots).where(inArray(documentSnapshots.documentId, guides.map(guide => guide.id)));
    expect(snapshots).toHaveLength(16);
    for (const snapshot of snapshots) {
      const doc = new Y.Doc();
      try { Y.applyUpdate(doc, snapshot.state); expect(readDocument(doc)).toMatchObject({ markdown: snapshot.markdown, revision: snapshot.revision }); }
      finally { doc.destroy(); }
    }
    expect(snapshots.find(snapshot => snapshot.documentId === welcome.id)?.markdown).toContain('En a·mate, tú y tus agentes');
    const extra = await workspace(created);
    expect(await service.listDocuments({ userId: created.id }, extra.id)).toEqual([]);
    const memory = await getDb().select({ entry: documents.scribaMemoryEntry, owner: documents.scribaMemoryOwner })
      .from(documents).where(eq(documents.workspaceId, extra.id));
    expect(memory).toHaveLength(3);
    expect(memory).toEqual(expect.arrayContaining(['folder', 'guide', 'notes'].map(entry => ({ entry, owner: created.id }))));

  });
  it('bloquea el registro nativo que permitiría saltarse la confirmación por correo', async () => {
    const recipient = email();
    const response = await authRequest('sign-up/email', { email: recipient, name: 'No verificado', password: matchingCredentials().password });
    expect(response.status).toBe(400);
    expect(await getDb().select().from(user).where(eq(user.email, recipient))).toEqual([]);
  });
  it('rechaza enlaces vencidos y preserva la continuación de OAuth en un enlace nuevo', async () => {
    const recipient = email(); await requestRegistration(recipient, '?client_id=example&sig=signed-value');
    const token = linkFor(recipient).searchParams.get('token')!;
    await getDb().update(accountActivations).set({ expiresAt: new Date(0) }).where(eq(accountActivations.email, recipient));
    await expect(activateAccount(token, matchingCredentials())).rejects.toMatchObject({ code: 'invalid_link' });
    await requestRegistration(recipient, '?client_id=example&sig=signed-value');
    const activated = await activateAccount(linkFor(recipient).searchParams.get('token')!, matchingCredentials());
    expect(activated.redirectTo).toBe('/sign-in?client_id=example&sig=signed-value&activated=1');
    const [created] = await getDb().select().from(user).where(eq(user.email, recipient)); users.push(created.id);
  });
  it('dos activaciones simultáneas solo pueden crear una cuenta', async () => {
    const recipient = email(), input = matchingCredentials(); await requestRegistration(recipient); await requestRegistration(recipient);
    const tokens = mailbox.messages.filter(message => message.to === recipient).map(message => new URL(message.url).searchParams.get('token')!);
    const attempts = await Promise.allSettled(tokens.map(token => activateAccount(token, input)));
    expect(attempts.filter(attempt => attempt.status === 'fulfilled')).toHaveLength(1);
    const records = await getDb().select().from(user).where(eq(user.email, recipient)); expect(records).toHaveLength(1); users.push(records[0].id);
    expect(await service.listWorkspaces({ userId: records[0].id })).toHaveLength(1);
  });
  it('no activa usuarios si falla el envío y responde de forma genérica a correos registrados', async () => {
    const recipient = email(); mailbox.fail = true;
    try { await expect(requestRegistration(recipient)).rejects.toThrow('mail transport failure'); } finally { mailbox.fail = false; }
    expect(await getDb().select().from(accountActivations).where(eq(accountActivations.email, recipient))).toEqual([]);
    const existing = await person(); const sent = mailbox.messages.length;
    const duplicate = await requestRegistration(existing.email);
    expect(mailbox.messages).toHaveLength(sent);
    expect(duplicate).toEqual(await requestRegistration(email()));
  });
  it('aplica origen, validación y un límite persistente por dirección', async () => {
    expect((await accountRequest('register', { email: email() }, undefined, 'https://attacker.example')).status).toBe(403);
    expect((await accountRequest('register', { email: 'invalid' })).status).toBe(400);
    const oversized = new Request(`${appUrl}/api/account/register`, { method: 'POST', headers: { Origin: appUrl, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a'.repeat(9000) }) });
    expect((await POST(oversized, { params: Promise.resolve({ action: 'register' }) })).status).toBe(413);
    const recipient = email(); for (let attempt = 0; attempt < 3; attempt++) await requestRegistration(recipient);
    await expect(requestRegistration(recipient)).rejects.toMatchObject({ status: 429 });
  });
});

describe('recuperación con Better Auth y PostgreSQL', () => {
  it('guarda el token cifrado por hash, lo consume una vez y revoca las sesiones anteriores', async () => {
    const identity = await person(); const cookie = await signIn(identity);
    const requested = await authRequest('request-password-reset', { email: identity.email, redirectTo: `${appUrl}/reset-password` });
    expect(requested.status).toBe(200);
    const token = linkFor(identity.email, '/reset-password').searchParams.get('token')!;
    await expect(resetPasswordPreview(token)).resolves.toBeUndefined();
    const [stored] = await getDb().select().from(verification).where(eq(verification.value, identity.id));
    expect(stored.identifier).not.toContain(token);
    const password = matchingCredentials().password;
    expect((await authRequest('reset-password', { token, newPassword: password })).status).toBe(200);
    expect(await (await authRequest('get-session', undefined, cookie)).json()).toBeNull();
    expect((await authRequest('sign-in/email', { email: identity.email, password: identity.password })).status).toBe(401);
    expect((await authRequest('sign-in/email', { email: identity.email, password })).status).toBe(200);
    expect((await authRequest('reset-password', { token, newPassword: matchingCredentials().password })).status).toBe(400);
    await expect(resetPasswordPreview(token)).rejects.toMatchObject({ code: 'invalid_link' });
  });
  it('rechaza tokens vencidos y no revela si un correo desconocido está registrado', async () => {
    const identity = await person();
    const known = await authRequest('request-password-reset', { email: identity.email });
    const token = linkFor(identity.email, '/reset-password').searchParams.get('token')!;
    const unknown = await authRequest('request-password-reset', { email: email() });
    expect(await unknown.json()).toEqual(await known.json());
    await getDb().update(verification).set({ expiresAt: new Date(0) }).where(eq(verification.value, identity.id));
    expect((await authRequest('reset-password', { token, newPassword: matchingCredentials().password })).status).toBe(400);
  });
});

describe('invitaciones por espacio', () => {
  it('crea y activa al colaborador y su membresía en una sola transacción, sin iniciar sesión', async () => {
    const owner = await person(), space = await workspace(owner), recipient = email();
    await inviteMember({ userId: owner.id }, space.id, recipient, 'reader');
    expect((await service.listMembers({ userId: owner.id }, space.id))).toHaveLength(1);
    const token = linkFor(recipient).searchParams.get('token')!;
    expect(await invitationPreview(token)).toMatchObject({ email: recipient, role: 'reader', hasAccount: false });
    expect((await listInvitations({ userId: owner.id }, space.id))).toHaveLength(1);
    const response = await accountRequest('accept-invitation', { token, credentials: matchingCredentials() });
    expect(response.status).toBe(200); expect(response.headers.get('set-cookie')).toBeNull();
    expect((await response.json()).redirectTo).toContain(`/sign-in?activated=1&workspace=${space.id}`);
    const [created] = await getDb().select().from(user).where(eq(user.email, recipient)); users.push(created.id);
    expect(created.emailVerified).toBe(true);
    const [membership] = await getDb().select().from(workspaceMembers).where(and(eq(workspaceMembers.userId, created.id), eq(workspaceMembers.workspaceId, space.id))); expect(membership.role).toBe('reader');
    const personal = (await service.listWorkspaces({ userId: created.id })).find(item => item.role === 'admin')!;
    expect(personal.name).toBe('Mi espacio');
    const ownGuides = await service.listDocuments({ userId: created.id }, personal.id);
    expect(ownGuides).toHaveLength(18);
    expect(await service.listDocuments({ userId: owner.id }, space.id)).toEqual([]);
    const ownerSpace = (await service.listWorkspaces({ userId: owner.id })).find(item => item.name === 'Mi espacio')!;
    const ownerGuides = await service.listDocuments({ userId: owner.id }, ownerSpace.id);
    const ownIds = new Set(ownGuides.map(guide => guide.id));
    expect(ownerGuides.some(guide => ownIds.has(guide.id))).toBe(false);
    expect(await listInvitations({ userId: owner.id }, space.id)).toEqual([]);
    await expect(acceptInvitation(token, created.id)).rejects.toMatchObject({ code: 'invalid_link' });
  });
  it('exige la cuenta invitada si ya existe y no permite suplantarla con un userId en el cuerpo', async () => {
    const owner = await person(), collaborator = await person(), space = await workspace(owner);
    await inviteMember({ userId: owner.id }, space.id, collaborator.email, 'editor');
    const token = linkFor(collaborator.email).searchParams.get('token')!;
    expect((await accountRequest('accept-invitation', { token, userId: collaborator.id })).status).toBe(403);
    expect((await accountRequest('accept-invitation', { token }, await signIn(owner))).status).toBe(403);
    expect((await accountRequest('accept-invitation', { token }, await signIn(collaborator))).status).toBe(200);
    expect((await service.listWorkspaces({ userId: collaborator.id }))).toContainEqual(expect.objectContaining({ id: space.id, role: 'editor' }));
    expect((await service.listWorkspaces({ userId: collaborator.id })).filter(item => item.name === 'Mi espacio')).toHaveLength(1);
  });
  it('reenvía con un token nuevo y permite cancelar el pendiente', async () => {
    const owner = await person(), space = await workspace(owner), recipient = email();
    await inviteMember({ userId: owner.id }, space.id, recipient, 'reader'); const old = linkFor(recipient).searchParams.get('token')!;
    const resent = await inviteMember({ userId: owner.id }, space.id, recipient, 'editor'); const current = linkFor(recipient).searchParams.get('token')!;
    expect(old).not.toBe(current); await expect(invitationPreview(old)).rejects.toMatchObject({ code: 'invalid_link' });
    expect(await invitationPreview(current)).toMatchObject({ role: 'editor' });
    await cancelInvitation({ userId: owner.id }, space.id, resent.id);
    await expect(acceptInvitation(current, undefined, matchingCredentials())).rejects.toMatchObject({ code: 'invalid_link' });
    expect(await getDb().select().from(user).where(eq(user.email, recipient))).toEqual([]);
  });
  it('verifica administración al invitar y vuelve a verificar al aceptar', async () => {
    const owner = await person(), secondAdmin = await person(), editor = await person(), space = await workspace(owner), recipient = email();
    await getDb().insert(workspaceMembers).values([{ workspaceId: space.id, userId: secondAdmin.id, role: 'admin' }, { workspaceId: space.id, userId: editor.id, role: 'editor' }]);
    await expect(inviteMember({ userId: editor.id }, space.id, recipient, 'admin')).rejects.toMatchObject({ status: 403 });
    await inviteMember({ userId: owner.id }, space.id, recipient, 'editor'); const token = linkFor(recipient).searchParams.get('token')!;
    await getDb().update(workspaceMembers).set({ role: 'reader' }).where(and(eq(workspaceMembers.workspaceId, space.id), eq(workspaceMembers.userId, owner.id)));
    await expect(acceptInvitation(token, undefined, matchingCredentials())).rejects.toMatchObject({ code: 'invalid_link' });
    expect(await getDb().select().from(user).where(eq(user.email, recipient))).toEqual([]);
  });
  it('el registro no concede acceso externo a partir de un correo pendiente anterior', async () => {
    const owner = await person(), space = await workspace(owner), recipient = email();
    const folder = await service.createDocument({ userId: owner.id }, { workspaceId: space.id, title: 'Carpeta compartida', kind: 'folder' });
    const page = await service.createDocument({ userId: owner.id }, { workspaceId: space.id, parentId: folder.id, title: 'Página compartida', markdown: 'Hola' });
    const hidden = await service.createDocument({ userId: owner.id }, { workspaceId: space.id, title: 'Página privada', markdown: 'Secreto' });
    await getDb().insert(documentShares).values({ id: randomUUID(), documentId: folder.id, workspaceId: space.id, email: recipient, role: 'reader', createdBy: owner.id });
    await requestRegistration(recipient);
    await activateAccount(linkFor(recipient).searchParams.get('token')!, matchingCredentials());
    const [created] = await getDb().select().from(user).where(eq(user.email, recipient)); users.push(created.id);
    const [share] = await getDb().select().from(documentShares).where(eq(documentShares.documentId, folder.id));
    expect(share.userId).toBeNull();
    const shared = (await service.listWorkspaces({ userId: created.id })).find(item => item.id === space.id);
    expect(shared).toBeUndefined();
    await expect(service.documentDetails({ userId: created.id }, page.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.listVersions({ userId: created.id }, hidden.id)).rejects.toMatchObject({ status: 404 });
    expect(await getDb().select().from(workspaceMembers).where(and(eq(workspaceMembers.userId, created.id), eq(workspaceMembers.workspaceId, space.id)))).toHaveLength(0);
  });
  it('rechaza una invitación vencida y conserva los permisos que ya existan', async () => {
    const owner = await person(), collaborator = await person(), space = await workspace(owner);
    await inviteMember({ userId: owner.id }, space.id, collaborator.email, 'reader'); const token = linkFor(collaborator.email).searchParams.get('token')!;
    await getDb().insert(workspaceMembers).values({ workspaceId: space.id, userId: collaborator.id, role: 'admin' });
    await acceptInvitation(token, collaborator.id);
    const [member] = await getDb().select().from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, space.id), eq(workspaceMembers.userId, collaborator.id))); expect(member.role).toBe('admin');
    const recipient = email(); await inviteMember({ userId: owner.id }, space.id, recipient, 'reader'); const expired = linkFor(recipient).searchParams.get('token')!;
    await getDb().update(workspaceInvitations).set({ expiresAt: new Date(0) }).where(eq(workspaceInvitations.email, recipient));
    await expect(acceptInvitation(expired, undefined, matchingCredentials())).rejects.toMatchObject({ code: 'invalid_link' });
  });
});


describe('Community single-use invitations', () => {
  async function setup() {
    const owner = await person(), w = (await workspace(owner)).id;
    const actor = { userId: owner.id };
    vi.stubEnv('AMATE_EDITION', 'community');
    const { managePair } = await import('../../apps/web/src/lib/community-invitations');
    const issue = async () => {
      const grant = await managePair(actor, w, 'POST');
      if (!grant.url || !grant.pin) throw new Error('Expected a new grant');
      return { nonce: grant.nonce, data: { token: new URL(grant.url).hash.slice(1), pin: grant.pin } };
    };
    return { owner, w, actor, managePair, issue, legacy: 'a'.repeat(22) };
  }

  it('requires both secrets, enforces origin, refuses legacy links and consumes once under contention', async () => {
    try {
      const { w, actor, managePair, issue, legacy } = await setup();
      expect((await accountRequest('register',{ email: randomUUID()+'@example.test', loginSearch:'?join='+legacy })).status).not.toBe(200);
      await expect(managePair({ ...actor, agentClientId: 'agent' }, w, 'POST')).rejects.toMatchObject({ status: 403 });
      const { data } = await issue();
      const status = await managePair(actor, w, 'GET');
      expect(status).not.toHaveProperty('url');
      expect(status).not.toHaveProperty('pin');
      await expect(issue()).rejects.toMatchObject({ status: 409 });
      const credentials = { ...matchingCredentials(), username: 'test_' + tag };
      const body = { ...data, credentials };
      expect((await accountRequest('pair', body, undefined, 'https://example.org')).status).toBe(403);
      expect((await accountRequest('pair', { ...body, role: 'admin' })).status).toBe(400);
      expect((await accountRequest('pair', { ...body, pin: data.pin === '00000000' ? '00000001' : '00000000' })).status).toBe(400);
      const preview = await accountRequest('pair-preview', data);
      expect(await preview.json()).toEqual({ name: 'Espacio de prueba' });
      const sent = mailbox.messages.length;
      const attempts = await Promise.all([accountRequest('pair', body), accountRequest('pair', body)]);
      expect(attempts.map(r => r.status).sort()).toEqual([200, 400]);
      expect(mailbox.messages.length).toBe(sent);
      const [local] = await getDb().select().from(user).where(eq(user.email, credentials.username + '@local.amate.invalid'));
      users.push(local.id);
      expect(local.emailVerified).toBe(false);
      await signIn({ email: local.email, password: credentials.password });
      const [member] = await getDb().select().from(workspaceMembers).where(and(eq(workspaceMembers.userId, local.id), eq(workspaceMembers.workspaceId, w)));
      expect(member.role).toBe('viewer');
      const [personal] = (await service.listWorkspaces(actor)).filter(space => space.id !== w);
      await expect(service.listDocuments({ userId: local.id }, personal.id)).rejects.toMatchObject({ status: 404 });
      await expect(managePair({ userId: local.id }, w, 'GET')).rejects.toMatchObject({ status: 403 });
      await expect(inviteMember(actor, w, local.email, 'editor')).rejects.toThrow();
      expect((await accountRequest('pair', body)).status).toBe(400);
    } finally { vi.unstubAllEnvs(); }
  });

  it('rejects a removed issuer, checks capacity and isolates the personal workspace', async () => {
    try {
      const recipient = await person();
      const cookie = await signIn({ email: recipient.email, password: recipient.password });
      const { owner, w, issue } = await setup();
      const { data } = await issue();
      const body = { ...data, userId: recipient.id };
      vi.stubEnv('AMATE_MEMBER_LIMIT','1');
      expect((await accountRequest('pair', body, cookie)).status).toBe(409);
      vi.stubEnv('AMATE_MEMBER_LIMIT','3');
      await getDb().update(workspaceMembers).set({ role: 'editor' }).where(and(eq(workspaceMembers.workspaceId, w), eq(workspaceMembers.userId, owner.id)));
      expect((await accountRequest('pair-preview', data)).status).toBe(400);
      expect((await accountRequest('pair', body, cookie)).status).toBe(400);
      const mine = await service.listWorkspaces({ userId: recipient.id });
      expect(mine.some(space => space.id === w)).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it('honors email roles, revocation, expiry, session binding and attempt limits', async () => {
    try {
      const recipient = await person(), other = await person();
      const cookie = await signIn({ email: recipient.email, password: recipient.password });
      const { w, actor, managePair, issue } = await setup();
      await inviteMember(actor, w, recipient.email, 'editor');
      const mailToken = linkFor(recipient.email, '/invitation').searchParams.get('token')!;
      const { nonce, data } = await issue();
      const body = { ...data, userId: recipient.id };
      expect((await accountRequest('pair', body, cookie)).status).toBe(409);
      await acceptInvitation(mailToken, recipient.id);
      expect((await accountRequest('pair', body, cookie)).status).toBe(409);
      const [member] = await getDb().select().from(workspaceMembers).where(and(eq(workspaceMembers.userId, recipient.id), eq(workspaceMembers.workspaceId, w)));
      expect(member.role).toBe('editor');
      await managePair(actor, w, 'DELETE', { nonce });
      expect((await accountRequest('pair', body, cookie)).status).toBe(400);
      const second = await issue();
      const otherCookie = await signIn({ email: other.email, password: other.password });
      const valid = { ...second.data, userId: other.id };
      expect((await accountRequest('pair', valid, cookie)).status).toBe(400);
      for (let n = 0; n < 5; n++) expect((await accountRequest('pair', { ...valid,
        pin: second.data.pin === '00000000' ? '00000001' : '00000000' }, otherCookie)).status).toBe(400);
      expect((await accountRequest('pair', valid, otherCookie)).status).toBe(429);
      await getDb().update(workspaceInviteLinks).set({ expiresAt: new Date(0) }).where(eq(workspaceInviteLinks.workspaceId, w));
      expect((await accountRequest('pair', valid, otherCookie)).status).toBe(400);
      const third = await issue();
      await managePair(actor, w, 'DELETE', { nonce: second.nonce });
      expect((await accountRequest('pair', { ...third.data, userId: other.id }, otherCookie)).status).toBe(200);
    } finally { vi.unstubAllEnvs(); }
  });
});
