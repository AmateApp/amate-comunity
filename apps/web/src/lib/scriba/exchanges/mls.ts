import {
  contentTypes, makeKeyPackageRef, createApplicationMessage, createCommit, createGroup, defaultCredentialTypes, encode,
  generateKeyPackageWithKey, generateSignatureKeyPair, getCiphersuiteImpl, getGroupMembers, getLeafNodeAt,
  joinGroup, keyPackageDecoder, keyPackageEncoder, mlsMessageDecoder, mlsMessageEncoder,
  privateKeyPackageDecoder, privateKeyPackageEncoder, processKeyPackage, processMessage, wireformats,
  zeroOutUint8Array, type Decoder, type KeyPackage, type MlsContext, type SignatureKeyPair,
} from 'ts-mls';
import { authenticatedData, authentic, body, commitment, changeCommitment, publicationOf, from64, identityLabel, signatureInput, to64,
  type Delivery, type Device, type ExchangeBody, type Header, type Packet, type Publication, type Target } from './protocol';

const utf8 = new TextEncoder();
const text = new TextDecoder('utf-8', { fatal: true });
const suite = () => getCiphersuiteImpl('MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519');
function invalid(): never { throw new Error('No se pudo verificar el mensaje seguro.'); }
function frame<T>(decoder: Decoder<T>, value: string): T {
  const bytes = from64(value);
  const decoded = decoder(bytes, 0);
  if (!decoded || decoded[1] !== bytes.length) return invalid();
  return decoded[0];
}
function credential(w: string, d: Device) {
  return { credentialType: defaultCredentialTypes.basic, identity: utf8.encode(identityLabel(w, d)) };
}
async function context(w: string, devices: Device[]): Promise<MlsContext> {
  const trusted = new Map(devices.map(d => [identityLabel(w, d), d.signatureKey]));
  return { cipherSuite: await suite(), authService: { batchSize: 32, async validateCredentialBatch(batches) {
    for (const c of batches.flat()) {
      if (!('identity' in c.credential) || c.credential.credentialType !== defaultCredentialTypes.basic ||
        trusted.get(text.decode(c.credential.identity)) !== to64(c.signaturePublicKey)) return { kind: 'error', error: 'Unrecognized device credential' };
    }
    return { kind: 'ok' };
  } } };
}
export async function newSigningKey() { return generateSignatureKeyPair(await suite()); }
export async function packetReference(kp: KeyPackage) { return to64(await makeKeyPackageRef(kp, (await suite()).hash)); }
export async function newPacket(workspace: string, device: Device, keys: SignatureKeyPair) {
  const pair = await generateKeyPackageWithKey({ cipherSuite: await suite(), credential: credential(workspace, device), signatureKeyPair: keys });
  return { id: await packetReference(pair.publicPackage), data: to64(encode(keyPackageEncoder, pair.publicPackage)), secret: to64(encode(privateKeyPackageEncoder, pair.privatePackage)) };
}
export function inspectPacket(w: string, device: Device, packet: Packet) {
  const kp = frame(keyPackageDecoder, packet.data);
  if (kp.cipherSuite !== 1 || !('identity' in kp.leafNode.credential) ||
    text.decode(kp.leafNode.credential.identity) !== identityLabel(w, device) ||
    to64(kp.leafNode.signaturePublicKey) !== device.signatureKey) return invalid();
  return kp;
}
/** A fresh MLS group per immutable delivery permits independent, out-of-order and offline delivery. */
export async function encrypt(h: Header, payload: ExchangeBody, sender: Device, keys: SignatureKeyPair, targets: Target[], ownPublication?: Publication): Promise<Delivery> {
  const ctx = await context(h.workspaceId, [sender, ...targets]);
  const own = await generateKeyPackageWithKey({ cipherSuite: ctx.cipherSuite, credential: credential(h.workspaceId, sender), signatureKeyPair: keys });
  const state = await createGroup({ context: ctx, groupId: utf8.encode(h.id), keyPackage: own.publicPackage, privateKeyPackage: own.privatePackage });
  const proposals = await Promise.all(targets.map(target => {
    if (!target.packet) return invalid();
    return processKeyPackage({ context: ctx, state, keyPackage: inspectPacket(h.workspaceId, target, target.packet) });
  }));
  const commit = await createCommit({ context: ctx, state, extraProposals: proposals, ratchetTreeExtension: true });
  if (!commit.welcome) return invalid();
  const digest = await commitment(h, payload);
  const app = await createApplicationMessage({ context: ctx, state: commit.newState, message: utf8.encode(JSON.stringify(payload)), authenticatedData: authenticatedData(h, digest) });
  const operation = h.action === 'fulfill' ? ownPublication : publicationOf(payload);
  if (!!operation !== ['proposal', 'fulfill'].includes(h.action)) return invalid();
  const outbound = { changeCommitment: operation ? await changeCommitment(h, operation) : null, deviceId: sender.id, welcome: to64(encode(mlsMessageEncoder, commit.welcome)),
    message: to64(encode(mlsMessageEncoder, app.message)), packages: Object.fromEntries(targets.map(d => [d.id, d.packet!.id])) };
  const unsigned = { header: h, commitment: digest, envelope: outbound };
  const signature = to64(await ctx.cipherSuite.signature.sign(keys.signKey, signatureInput(unsigned)));
  [...commit.consumed, ...app.consumed].forEach(zeroOutUint8Array);
  return { ...unsigned, envelope: { ...outbound, signature } };
}
export async function decrypt(d: Delivery, own: Device, p: Packet & { secret: string }, directory: Device[]): Promise<ExchangeBody> {
  const { header: h, envelope: e } = d;
  const sender = directory.find(device => device.id === e.deviceId);
  if (!sender || !await authentic(d, sender) || e.packages[own.id] !== p.id) return invalid();
  const groupDevices = directory.filter(device => device.id === sender.id || Object.hasOwn(e.packages, device.id));
  if (groupDevices.some(device => device.userId !== h.senderId && device.userId !== h.peerId)) return invalid();
  const ctx = await context(h.workspaceId, groupDevices);
  const welcome = frame(mlsMessageDecoder, e.welcome), app = frame(mlsMessageDecoder, e.message);
  const privateKeys = frame(privateKeyPackageDecoder, p.secret);
  if (welcome.wireformat !== wireformats.mls_welcome || app.wireformat !== wireformats.mls_private_message) return invalid();
  const state = await joinGroup({ context: ctx, welcome: welcome.welcome, keyPackage: inspectPacket(h.workspaceId, own, p), privateKeys });
  if (text.decode(state.groupContext.groupId) !== h.id || getGroupMembers(state).length !== groupDevices.length) return invalid();
  const opened = await processMessage({ context: ctx, state, message: app });
  if (opened.kind !== 'applicationMessage' || to64(getLeafNodeAt(state, opened.senderLeafIndex).signaturePublicKey) !== sender.signatureKey ||
    to64(opened.aad) !== to64(authenticatedData(h, d.commitment))) return invalid();
  const value = body.parse(JSON.parse(text.decode(opened.message)));
  const operation = publicationOf(value);
  if (await commitment(h, value) !== d.commitment || !!operation !== (h.action === 'proposal')) return invalid();
  if (h.action === 'proposal' && (!operation || await changeCommitment(h, operation) !== e.changeCommitment)) return invalid();
  opened.consumed.forEach(zeroOutUint8Array);
  return value;
}

/** The relay checks the framing, clear authenticated data and Welcome destinations without holding any MLS secrets. */
export async function validateRouting(d: Delivery, keys: string[]) {
  try {
    const welcome = frame(mlsMessageDecoder, d.envelope.welcome), app = frame(mlsMessageDecoder, d.envelope.message);
    if (welcome?.wireformat !== wireformats.mls_welcome || welcome.welcome.cipherSuite !== 1 ||
      app?.wireformat !== wireformats.mls_private_message || app.privateMessage.contentType !== contentTypes.application ||
      app.privateMessage.epoch !== 1n || text.decode(app.privateMessage.groupId) !== d.header.id ||
      to64(app.privateMessage.authenticatedData) !== to64(authenticatedData(d.header, d.commitment))) return false;
    const impl = await suite(), actual = welcome.welcome.secrets.map(s => to64(s.newMember)).sort();
    const expected = await Promise.all(keys.map(async data => {
      const kp = frame(keyPackageDecoder, data);
      return to64(await makeKeyPackageRef(kp, impl.hash));
    }));
    return JSON.stringify(actual) === JSON.stringify(expected.sort());
  } catch { return false; }
}
