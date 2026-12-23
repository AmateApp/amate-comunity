import { expect, it } from 'vitest';
import { decrypt, encrypt, newPacket, newSigningKey, validateRouting } from '../scriba/exchanges/mls';
import { authentic, from64, signatureInput, to64, type Header } from '../scriba/exchanges/protocol';

it('delivers RFC 9420 ciphertext to the intended device and authenticates the content and routing', async () => {
  const w = crypto.randomUUID();
  const make = async (userId: string) => {
    const key = await newSigningKey();
    const device = { userId, id: crypto.randomUUID(), signatureKey: to64(key.publicKey) };
    return { key, device, packet: await newPacket(w, device, key) };
  };
  const [a, b, outsider] = await Promise.all(['ana', 'bruno', 'otra'].map(make));
  const h: Header = { workspaceId: w, exchangeId: crypto.randomUUID(), id: crypto.randomUUID(), senderId: 'ana', peerId: 'bruno',
    kind: 'message', action: 'message', documentId: null, version: 1, proposalId: null };
  const text = { salt: crypto.randomUUID(), text: 'Mensaje privado de prueba' };
  const d = await encrypt(h, text, a.device, a.key, [{ ...b.device, packet: b.packet }]);
  const dir = [a.device, b.device];
  expect(JSON.stringify(d)).not.toContain(text.text);
  expect(await decrypt(d, b.device, b.packet, dir)).toEqual(text);
  await expect(decrypt(d, outsider.device, outsider.packet, dir)).rejects.toThrow();
  expect(await authentic({ ...d, header: { ...h, peerId: 'otra' } }, a.device)).toBe(false);
  const broken = structuredClone(d);
  const bytes = from64(broken.envelope.message);
  bytes[bytes.length - 1] ^= 1;
  broken.envelope.message = to64(bytes);
  await expect(decrypt(broken, b.device, b.packet, dir)).rejects.toThrow();
  // The MLS authenticated ciphertext itself must fail, even inside an otherwise valid delivery signature.
  const key = await crypto.subtle.importKey('pkcs8', new Uint8Array(a.key.signKey), 'Ed25519', false, ['sign']);
  broken.envelope.signature = to64(new Uint8Array(await crypto.subtle.sign('Ed25519', key, signatureInput(broken))));
  await expect(decrypt(broken, b.device, b.packet, dir)).rejects.toThrow();
  const extra = structuredClone(d);
  extra.envelope.message = to64(new Uint8Array([...from64(extra.envelope.message), 0]));
  expect(await validateRouting(d, [b.packet.data])).toBe(true);
  expect(await validateRouting(extra, [b.packet.data])).toBe(false);
});

it('addresses only the named recipient and binds plain-language approval to an unconditional decision', async () => {
  const { addressedMessage, exchangeDocument, exchangeIntent, replyIntent } = await import('../scriba/exchanges/intent');
  const people = [{id:'ana',name:'Ana'}, {id:'bruno',name:'Bruno'}];
  expect(addressedMessage('Dile a Bruno que Ana saluda al equipo', people)).toEqual({peers:['bruno'],text:'Ana saluda al equipo'});
  expect(addressedMessage('Saluda al equipo',people)?.peers).toEqual(['ana','bruno']);
  expect(addressedMessage('Saluda a los usuarios de mi workspace',people)?.peers).toEqual(['ana','bruno']);
  expect(addressedMessage('Dile al usuario Bruno que revise los costos',people)?.peers).toEqual(['bruno']);
  expect(addressedMessage('Diles a Ana y Bruno que terminó la revisión',people)?.peers).toEqual(['ana','bruno']);
  expect(addressedMessage('Diles a Ana y Luis que terminó la revisión',people)?.peers).toEqual([]);
  expect(addressedMessage('Dile a Ana que revise', [...people,{id:'otra',name:'Ana'}])?.peers).toEqual([]);
  expect(exchangeIntent('Cambia la página compartida con Bruno')).toBe('proposal');
  expect(exchangeIntent('Dile a Ana que revise las cifras')).toBe('request');
  expect(exchangeIntent('Dile a Ana que revise las cifras', true)).toBeUndefined();
  expect(replyIntent('Apruebo esta versión')).toBe('accept');
  expect(replyIntent('Apruebo si detallas el soporte')).toBe('reply');
  expect(replyIntent('No apruebo')).toBe('reply');
  const docs = [{ id:'uno', title:'Contratos' }, { id:'dos', title:'Costos anuales' }, { id:'privada', title:'Mis recuerdos', scribaMemoryEntry:'notes' }];
  expect(exchangeDocument('revise la página Costos anuales', docs, 'uno')).toEqual({ id:'dos' });
  expect(exchangeDocument('revise este documento', docs, 'uno')).toEqual({ id:'uno' });
  expect(exchangeDocument('revise la página Viajes', docs, 'uno')).toEqual({ choose:true });
  expect(exchangeDocument('revise la página Mis recuerdos', docs, 'uno')).toEqual({ choose:true });
  expect(exchangeDocument('revise sin documento', docs, 'uno')).toEqual({});
});
