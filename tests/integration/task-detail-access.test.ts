import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { closeDb, documents, documentShares, documentTasks, getDb, oauthClient, oauthConsent, oauthWorkspaceGrant,
  user, workspaceMembers, workspaces } from '../../packages/db/src';
import { tasks } from '../../apps/web/src/lib/document-tasks';
import { service, type Actor } from '../../apps/web/src/lib/service';

const db = getDb(), w = randomUUID(), other = randomUUID();
const owner = { userId: randomUUID() }, member = { userId: randomUUID() };
const agent = { ...member, agentClientId: randomUUID(), allowedWorkspaceIds: [w, other] };
const consent = { id: randomUUID(), clientId: agent.agentClientId, ...member, scopes: ['documents:read'], createdAt: new Date(), updatedAt: new Date() };
let page: string, task: string, detail: string;

beforeAll(async () => {
  await db.insert(user).values([owner, member].map(({ userId: id }) => ({ id, email: id + '@example.test', name: 'Lector' })));
  for (const workspaceId of [w, other]) {
    await db.insert(workspaces).values({ id: workspaceId, createdBy: owner.userId, name: 'QA' });
    await db.insert(workspaceMembers).values([{ workspaceId, ...owner, role: 'admin' }, { workspaceId, ...member, role: 'reader' }]);
  }
  await db.insert(oauthClient).values({ id: randomUUID(), clientId: agent.agentClientId, ...member, redirectUris: [] });
  await db.insert(oauthConsent).values(consent);
  await db.insert(oauthWorkspaceGrant).values({ id: randomUUID(), ...member, clientId: agent.agentClientId, workspaceIds: [w, other] });
  page = (await service.createDocument(owner, { workspaceId: w, title: 'Tareas' })).id;
  const created = await tasks.create(owner, page, { id: randomUUID(), title: 'Instrucciones', assigneeKeys: ['agent:' + agent.agentClientId + ':' + member.userId] });
  task = created.id;
  detail = (await tasks.attachDocument(owner, page, task, { expectedRevision: created.revision })).detailDocumentId!;
});
afterAll(async () => {
  for (const id of [w, other]) await db.delete(workspaces).where(eq(workspaces.id, id));
  for (const actor of [owner, member]) await db.delete(user).where(eq(user.id, actor.userId));
  await closeDb();
});

async function links(actor: Actor) {
  return [(await tasks.read(actor, page, task)).detailDocumentId, (await tasks.list(actor, page)).items[0].detailDocumentId,
    (await tasks.mine(actor, w)).items[0].detailDocumentId];
}

it('uses the target effective role for all three reads and preserves viewer links for people', async () => {
  expect(detail).toBeTruthy();
  expect(await links(agent)).toEqual([detail, detail, detail]);
  const membership = and(eq(workspaceMembers.userId, member.userId), eq(workspaceMembers.workspaceId, w));
  await db.update(workspaceMembers).set({ role: 'viewer' }).where(membership);
  expect(await links(agent)).toEqual([null, null, null]);
  expect((await tasks.read(member, page, task)).detailDocumentId).toBe(detail);
  const share = { id: randomUUID(), documentId: page, workspaceId: w, ...member, email: member.userId + '@example.test', role: 'reader' as const };
  await db.insert(documentShares).values(share);
  expect(await links(agent)).toEqual([detail, detail, detail]); // Inherited from the parent page.
  await db.update(documents).set({ parentId: null }).where(eq(documents.id, detail));
  expect(await links(agent)).toEqual([null, null, null]);
  await db.update(workspaceMembers).set({ role: 'reader' }).where(membership);
});

it('hides stale, foreign, folder and private memory targets even when the actor belongs to both spaces', async () => {
  const foreign = await service.createDocument(owner, { workspaceId: other, title: 'Otro espacio' });
  const folder = await service.createDocument(owner, { workspaceId: w, title: 'Carpeta', kind: 'folder' });
  const [memory] = await db.insert(documents).values({ id: randomUUID(), workspaceId: w, title: 'Privado', createdBy: member.userId,
    publication: 'private', scribaMemoryOwner: member.userId, scribaMemoryEntry: 'notes' }).returning();
  for (const target of [foreign.id, folder.id, memory.id]) {
    await db.update(documentTasks).set({ detailDocumentId: target }).where(eq(documentTasks.id, task));
    expect(await links(agent)).toEqual([null, null, null]);
    expect((await tasks.read(owner, page, task)).detailDocumentId).toBeNull();
  }
  await db.update(documentTasks).set({ detailDocumentId: detail }).where(eq(documentTasks.id, task));
  await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, detail));
  expect(await links(agent)).toEqual([null, null, null]);
  const stale = await service.createDocument(owner, { workspaceId: w, title: 'Purgado' });
  await db.update(documents).set({ purgedAt: new Date(), deletedAt: new Date() }).where(eq(documents.id, stale.id));
  await db.update(documentTasks).set({ detailDocumentId: stale.id }).where(eq(documentTasks.id, task));
  expect(await links(agent)).toEqual([null, null, null]);
  await db.update(documentTasks).set({ detailDocumentId: detail }).where(eq(documentTasks.id, task));
  await db.update(documents).set({ deletedAt: null }).where(eq(documents.id, detail));
});

it('honors token workspace restrictions and rechecks the live client, consent, read scope and workspace grant', async () => {
  for (const allowedWorkspaceIds of [[], [other]]) {
    const restricted = { ...agent, allowedWorkspaceIds };
    for (const read of [() => tasks.read(restricted, page, task), () => tasks.list(restricted, page), () => tasks.mine(restricted, w)]) {
      await expect(read()).rejects.toMatchObject({ status: 404 });
    }
  }
  async function revoked() {
    await expect(tasks.read(agent, page, task)).rejects.toMatchObject({ status: 404 });
    await expect(tasks.list(agent, page)).rejects.toMatchObject({ status: 404 });
    expect((await tasks.mine(agent, w)).items).toEqual([]);
  }
  await db.update(oauthClient).set({ disabled: true }).where(eq(oauthClient.clientId, agent.agentClientId));
  await revoked();
  await db.update(oauthClient).set({ disabled: false }).where(eq(oauthClient.clientId, agent.agentClientId));
  await db.delete(oauthConsent).where(eq(oauthConsent.id, consent.id));
  await revoked();
  await db.insert(oauthConsent).values({ ...consent, scopes: ['documents:write'] });
  await revoked();
  await db.update(oauthConsent).set({ scopes: ['documents:read'] }).where(eq(oauthConsent.id, consent.id));
  await db.update(oauthWorkspaceGrant).set({ workspaceIds: [other] }).where(eq(oauthWorkspaceGrant.clientId, agent.agentClientId));
  await revoked();
});
