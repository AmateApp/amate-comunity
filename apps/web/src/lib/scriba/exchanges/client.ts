import { authentic, body, commitment, from64, identityLabel, to64, type Delivery, type Device, type EventPage, type ExchangeBody,
  type Header, type Packet, type Publication, type Target } from './protocol';
import { decrypt, encrypt, newPacket, newSigningKey } from './mls';
import { box, get, keys, unbox, write } from './device-store';

export class DeliveryError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
export async function exchangeApi<T>(url: string, query = '', input?: unknown): Promise<T> {
  const response = await fetch(url + query, { cache: 'no-store', ...(input === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }) });
  const data = await response.json();
  if (!response.ok) throw new DeliveryError(data.error?.code ?? 'unavailable', data.error?.message ?? 'No se pudo entregar el mensaje.');
  return data;
}
type Own = { key: CryptoKey; device: Device; prefix: string; url: string; w: string };
type SecretPacket = Packet & { secret: string };
type Pending = { header: Header; body: ExchangeBody; publication?: Publication; originConversation?: string; sealed?: Delivery; error?: string };
const lock = <T>(name: string, f: () => Promise<T>) => navigator.locks.request('amate-scriba/' + name, f);
async function signing(own: Own) {
  const raw = await unbox<string>(own.key, own.prefix + '/sign');
  if (!raw) throw new Error('No se pudo abrir la clave de este dispositivo.');
  return { publicKey: from64(own.device.signatureKey), signKey: from64(raw) };
}
const localId = (own: Own, name: string, id: string) => own.prefix + '/' + name + '/' + id;
export async function openDevice(w: string, userId: string): Promise<Own> {
  const unavailable = 'Abre Amate en un navegador actualizado que permita guardar mensajes seguros en este dispositivo.';
  if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB || !navigator.locks) throw new Error(unavailable);
  const prefix = JSON.stringify([w, userId]), url = '/api/workspaces/' + w + '/scriba/exchanges';
  return lock(prefix, async () => {
    let own = await get<Own>(prefix);
    if (!own) {
      const pair = await newSigningKey();
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      own = { key, w, prefix, url, device: { id: crypto.randomUUID(), userId, signatureKey: to64(pair.publicKey) } };
      await write([[prefix, own], [prefix + '/sign', await box(key, prefix + '/sign', to64(pair.signKey))]]);
    }
    const count = await exchangeApi<number>(url, '?stock=' + own.device.id);
    if (count < 8) {
      const pair = await signing(own), local = own;
      const packets = await Promise.all(Array.from({ length: 24 - count }, () => newPacket(w, local.device, pair)));
      const rows = await Promise.all(packets.map(async p => {
        const id = localId(local, 'prekey', p.id);
        return [id, await box(local.key, id, p)] as [string, unknown];
      }));
      await write(rows);
      const key = await crypto.subtle.importKey('pkcs8', pair.signKey, 'Ed25519', false, ['sign']);
      const proof = to64(new Uint8Array(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(identityLabel(w, own.device)))));
      await exchangeApi(url, '?enroll', { device: own.device, proof, packets: packets.map(({ id, data }) => ({ id, data })) });
    }
    return own;
  }).catch(error => {
    if (error instanceof DOMException && ['NotSupportedError', 'SecurityError', 'InvalidStateError'].includes(error.name)) throw new Error(unavailable);
    throw error;
  });
}
async function deliverPending(own: Own, id: string) {
  const pending = await unbox<Pending>(own.key, id);
  if (!pending || pending.error) return;
  const { header: h } = pending;
  try {
    if (!pending.sealed) {
      const targets = await exchangeApi<Target[]>(own.url, '?targets=' + encodeURIComponent(h.peerId) + '&device=' + own.device.id);
      if (!targets.some(t => t.userId === h.peerId)) return;
      pending.sealed = await encrypt(h, pending.body, own.device, await signing(own), targets, pending.publication);
      await write([[id, await box(own.key, id, pending)]]);
    }
    await exchangeApi(own.url, '', { delivery: pending.sealed, publication: pending.publication, originConversation: pending.originConversation });
    const cache = localId(own, 'event', h.id);
    await write([[cache, await box(own.key, cache, pending.body)]], [id]);
  } catch (err) {
    if (err instanceof DeliveryError && err.code === 'key_race') {
      delete pending.sealed;
      await write([[id, await box(own.key, id, pending)]]);
    } else if (err instanceof DeliveryError && ['input', 'not_found', 'forbidden', 'decision', 'integrity', 'conflict'].includes(err.code)) {
      pending.error = err.message;
      await write([[id, await box(own.key, id, pending)]]);
    } else throw err;
  }
}
export async function drain(own: Own) {
  return lock(own.prefix + '/outbox', async () => {
    const rows = await keys(own.prefix + '/outbox/');
    for (const id of rows) {
      try { await deliverPending(own, id); }
      catch (e) {
        // The encrypted outbox already owns this send. Retry transport failures independently.
        if (e instanceof TypeError || e instanceof DeliveryError) continue;
        const pending = await unbox<Pending>(own.key, id);
        if (pending) await write([[id, await box(own.key, id, { ...pending, error: 'No se pudo verificar el mensaje seguro.' })]]);
      }
    }
    return pendingMessages(own);
  });
}
export async function pendingMessages(own: Own) {
  const rows = await keys(own.prefix + '/outbox/');
  const all = await Promise.all(rows.map(id => unbox<Pending>(own.key, id)));
  return all.flatMap(p => p ? [{ id: p.header.id, peerId: p.header.peerId, text: p.body.text, error: p.error }] : []);
}
export async function discard(own: Own, id: string) {
  await lock(own.prefix + '/outbox', () => write([], [localId(own, 'outbox', id)]));
}
export async function queue(own: Own, entries: { header: Header; body: ExchangeBody; publication?: Publication; originConversation?: string }[]) {
  await lock(own.prefix + '/outbox', async () => {
    const rows = await Promise.all(entries.map(async item => {
      const id = localId(own, 'outbox', item.header.id);
      return [id, await box(own.key, id, item)] as [string, unknown];
    }));
    await write(rows);
  });
  return drain(own);
}
/** Use the already linked device. Previewing an inbox row never acknowledges the exchange. */
export async function requestPreview(workspaceId: string, userId: string, exchangeId: string) {
  const own = await get<Own>(JSON.stringify([workspaceId, userId]));
  if (!own) return null;
  const query = new URLSearchParams({ thread: exchangeId, before: '2', forDevice: own.device.id });
  const page = await exchangeApi<EventPage>(own.url, '?' + query);
  const event = page.events.find(item => item.header.action === 'request' && item.header.peerId === userId);
  return event ? (await openEvent(own, event, page.devices)).text : null;
}
export async function openEvent(own: Own, d: Delivery, directory: EventPage['devices']) {
  const h = d.header;
  if (h.workspaceId !== own.w || ![h.senderId, h.peerId].includes(own.device.userId)) throw new Error('No se pudo verificar el mensaje seguro.');
  const signer = directory.find(v => v.id === d.envelope.deviceId);
  if (!signer || !await authentic(d, signer)) throw new Error('No se pudo verificar el mensaje seguro.');
  const id = localId(own, 'event', h.id);
  return lock(id, async () => {
    const cached = await unbox<ExchangeBody>(own.key, id);
    if (cached) {
      if (await commitment(h, cached) !== d.commitment) throw new Error('No se pudo verificar el mensaje seguro.');
      return body.parse(cached);
    }
    const privateId = localId(own, 'prekey', d.envelope.packages[own.device.id] ?? '');
    const packet = await unbox<SecretPacket>(own.key, privateId);
    if (!packet) throw new Error('Este mensaje está disponible en el dispositivo que lo recibió.');
    const verified = await decrypt(d, own.device, packet, directory);
    await write([[id, await box(own.key, id, verified)]], [privateId]);
    return verified;
  });
}
export type ExchangeDevice = Awaited<ReturnType<typeof openDevice>>;
