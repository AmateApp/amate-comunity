import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { closeDb, documentShares, documents, getDb, operations, scribaExchangeEvents, scribaExchanges, user, workspaceMembers, workspaces } from '../../packages/db/src';
import { enroll, linkedDevices, members, stock as available, targets, unlinkDevice } from '../../apps/web/src/lib/scriba/exchanges/directory';
import { history, inbox, summary } from '../../apps/web/src/lib/scriba/exchanges/inbox';
import { sendExchange } from '../../apps/web/src/lib/scriba/exchanges/send';
import { decrypt, encrypt, newPacket, newSigningKey } from '../../apps/web/src/lib/scriba/exchanges/mls';
import { identityLabel, publicationOf, to64, type ExchangeAction, type ExchangeBody, type Header } from '../../apps/web/src/lib/scriba/exchanges/protocol';

const db = getDb(), w = randomUUID(), other = randomUUID(), node = randomUUID();
async function person() {
  const userId = randomUUID(), key = await newSigningKey();
  const device = { id: randomUUID(), userId, signatureKey: to64(key.publicKey) };
  return { userId, key, device };
}
type Person = Awaited<ReturnType<typeof person>>;
let a: Person, b: Person, c: Person;
const before = 'Costos';
beforeAll(async () => {
  [a, b, c] = await Promise.all([person(), person(), person()]);
  for (const p of [a,b,c]) await db.insert(user).values({ id: p.userId, name: 'QA', email: p.userId + '@example.test' });
  for (const id of [w, other]) await db.insert(workspaces).values({ id, createdBy: a.userId, name: 'QA' });
  await db.insert(workspaceMembers).values([{ workspaceId: w, userId: a.userId, role: 'admin' }, { workspaceId: w, userId: b.userId, role: 'editor' }, { workspaceId: other, userId: c.userId, role: 'admin' }]);
  await db.insert(documents).values({ id: node, workspaceId: w, title: before, kind: 'folder', createdBy: a.userId });
});
afterAll(async () => {
  for (const id of [w, other]) await db.delete(workspaces).where(eq(workspaces.id,id));
  for (const p of [a,b,c]) await db.delete(user).where(eq(user.id,p.userId));
  await closeDb();
});
async function upload(p: Person, packet: { id:string; data:string }, sessionKey?: string) {
  const key = await crypto.subtle.importKey('pkcs8', new Uint8Array(p.key.signKey), 'Ed25519', false, ['sign']);
  const proof = to64(new Uint8Array(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(identityLabel(w, p.device)))));
  await enroll(p, w, { device: p.device, proof, packets: [{ id: packet.id, data: packet.data }] }, sessionKey);
}
async function stock(p: Person, sessionKey?: string) {
  const packet = await newPacket(w, p.device, p.key);
  await upload(p, packet, sessionKey);
  return packet;
}
async function prepare(sender: Person, peer: Person, h: Header, content: ExchangeBody) {
  const packet = await stock(peer);
  return { d: await encrypt(h, content, sender.device, sender.key, [{ ...peer.device, packet }]), packet };
}
const payload = (text: string): ExchangeBody => ({ salt: randomUUID(), text });
const proposal = (text: string, revision = 0, title = before): ExchangeBody => ({ ...payload('Revisión de costos'), changeSalt: randomUUID(), change: { type: 'rename', expectedRevision: revision, before: title, title: text } });
function header(from: Person, to: Person, previous?: Header, act: ExchangeAction = 'proposal', priorProposal: string | null = null): Header {
  return { workspaceId: w, exchangeId: previous?.exchangeId ?? randomUUID(), id: randomUUID(), senderId: from.userId, peerId: to.userId, documentId: node,
    kind: 'proposal', action: act, version: (previous?.version ?? 0) + 1, proposalId: priorProposal };
}
it('binds reviewer consent to a verified version, isolates membership and applies concurrent retries once', async () => {
  await stock(a);
  const h = header(a,b), draft = proposal('Estimaciones aprobadas');
  const first = await prepare(a,b,h,draft);
  await sendExchange(a,w,{ delivery:first.d });
  const remaining = await available(b,w,b.device.id);
  await upload(b, first.packet);
  expect(await available(b,w,b.device.id)).toBe(remaining);
  await expect(upload(b, { ...first.packet, id:randomUUID() })).rejects.toMatchObject({code:'integrity'});
  const box = await history(b,w,h.exchangeId);
  expect(await decrypt(box.events[0], b.device, first.packet, box.devices)).toEqual(draft);
  expect(JSON.stringify(box)).not.toContain('Estimaciones aprobadas');
  expect((await members(a,w)).map(m => m.id)).toEqual([b.userId]);
  await expect(history(c,w,h.exchangeId)).rejects.toMatchObject({status:404});
  await expect(targets(a,w,c.userId,a.device.id)).rejects.toMatchObject({status:404});
  await expect(sendExchange(b,other,{delivery:first.d})).rejects.toMatchObject({status:404});
  expect((await inbox(c,other)).items).toEqual([]);
  const accept = await prepare(b,a,header(b,a,h,'accept',h.id),payload('De acuerdo'));
  await expect(sendExchange(b,w,{delivery:accept.d,publication:publicationOf(proposal('Otro texto'))})).rejects.toMatchObject({code:'integrity'});
  const altered = structuredClone(accept.d);
  altered.envelope.signature = first.d.envelope.signature;
  await expect(sendExchange(b,w,{delivery:altered,publication:publicationOf(draft)})).rejects.toMatchObject({code:'integrity'});
  expect((await db.select().from(documents).where(eq(documents.id,node)))[0].title).toBe(before);
  const command = {delivery:accept.d,publication:publicationOf(draft)};
  await Promise.all([sendExchange(b,w,command),sendExchange(b,w,command)]);
  expect((await db.select().from(operations).where(eq(operations.documentId,node)))).toHaveLength(1);
  expect((await db.select().from(documents).where(eq(documents.id,node)))[0]).toMatchObject({title:'Estimaciones aprobadas',revision:1});
  expect((await inbox(a,w)).items[0].state).toBe('applied');
  expect((await summary(a,w)).unread).toBe(1);
});
it('delivers a private rejection, enforces current reader grants in badges and blocks unrelated members', async () => {
  const h = header(a,b), draft = proposal('Pendiente');
  await sendExchange(a,w,{delivery:(await prepare(a,b,h,draft)).d});
  await db.insert(workspaceMembers).values({ workspaceId: w, userId: c.userId, role: 'admin' });
  await expect(history(c,w,h.exchangeId)).rejects.toMatchObject({status:404});
  expect((await inbox(c,w)).items).toEqual([]);
  const decision = header(b,a,h,'reject',h.id), feedback = payload('Detalla las horas de soporte');
  const rejection = await prepare(b,a,decision,feedback);
  await db.update(workspaceMembers).set({role:'viewer'}).where(and(eq(workspaceMembers.workspaceId,w),eq(workspaceMembers.userId,b.userId)));
  try {
    expect((await inbox(b,w)).items).toEqual([]);
    expect((await summary(a,w)).unread).toBe(0);
    await expect(history(b,w,h.exchangeId)).rejects.toMatchObject({status:404});
    await expect(sendExchange(b,w,{delivery:rejection.d})).rejects.toMatchObject({status:403});
    await db.insert(documentShares).values({ id:randomUUID(), workspaceId: w, documentId: node, userId: b.userId, email:b.userId + '@example.test', role:'reader', createdBy:a.userId });
    await sendExchange(b,w,{delivery:rejection.d});
    const received = await history(a,w,h.exchangeId);
    expect(await decrypt(received.events[1],a.device,rejection.packet,received.devices)).toEqual(feedback);
    expect(JSON.stringify(received)).not.toContain(feedback.text);
    expect((await inbox(a,w)).items.find(t => t.id === h.exchangeId)?.state).toBe('rejected');
    expect((await db.select().from(operations).where(eq(operations.documentId,node)))).toHaveLength(1);
  } finally {
    await db.delete(documentShares).where(and(eq(documentShares.documentId,node),eq(documentShares.userId,b.userId)));
    await db.update(workspaceMembers).set({role:'editor'}).where(and(eq(workspaceMembers.workspaceId,w),eq(workspaceMembers.userId,b.userId)));
    await db.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId,w),eq(workspaceMembers.userId,c.userId)));
  }
});
it('unlinks a browser, preserves old verification keys and prevents the same revoked session from enrolling again', async () => {
  const extra = await person(), session = randomUUID();
  const browser = { ...extra, userId:b.userId, device:{ ...extra.device, userId:b.userId } };
  await stock(browser, session);
  expect((await targets(a,w,b.userId,a.device.id)).some(d => d.id === browser.device.id)).toBe(true);
  await expect(unlinkDevice(a,w,browser.device.id)).rejects.toMatchObject({status:404});
  await unlinkDevice(b,w,browser.device.id);
  expect((await linkedDevices(b,w)).some(d => d.id === browser.device.id)).toBe(false);
  expect((await targets(a,w,b.userId,a.device.id)).some(d => d.id === browser.device.id)).toBe(false);
  await expect(available(b,w,browser.device.id)).rejects.toMatchObject({code:'device_revoked'});
  await expect(stock(browser, session)).rejects.toMatchObject({code:'device_revoked'});
  await expect(stock({ ...browser, device:{ ...browser.device, id:randomUUID() } }, session)).rejects.toMatchObject({code:'device_revoked'});
  const thread = (await inbox(b,w)).items[0];
  expect((await history(b,w,thread.id)).devices.some(d => d.id === browser.device.id)).toBe(true);
});
it('keeps stale changes out of the tree and withdraws outstanding requests on membership removal', async () => {
  const h = header(a,b), draft = proposal('Obsoleto', 79);
  await sendExchange(a,w,{delivery:(await prepare(a,b,h,draft)).d});
  const accept = await prepare(b,a,header(b,a,h,'accept',h.id),payload('Apruebo'));
  await sendExchange(b,w,{delivery:accept.d,publication:publicationOf(draft)});
  expect((await db.select().from(scribaExchanges).where(eq(scribaExchanges.id,h.exchangeId)))[0].state).toBe('conflict');
  const h2 = header(a,b);
  await sendExchange(a,w,{delivery:(await prepare(a,b,h2,draft)).d});
  const reply = await prepare(b,a,header(b,a,h2,'reject',h2.id),payload('Falta detalle'));
  await db.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId,w),eq(workspaceMembers.userId,b.userId)));
  await expect(sendExchange(b,w,{delivery:reply.d})).rejects.toMatchObject({status:404});
  expect(await db.select().from(scribaExchangeEvents).where(eq(scribaExchangeEvents.exchangeId,h2.exchangeId))).toHaveLength(0);
});
