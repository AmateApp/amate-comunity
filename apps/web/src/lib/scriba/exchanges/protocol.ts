import { z } from 'zod';

const memberId = z.string().min(1).max(200);
const base64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const conversation = z.union([z.literal('default'), z.uuid()]);
export const kind = z.enum(['message', 'request', 'proposal']);
export const action = z.enum(['message', 'request', 'proposal', 'reply', 'changes', 'reject', 'accept', 'fulfill']);
export const state = z.enum(['open', 'changes', 'rejected', 'accepted', 'applying', 'applied', 'conflict']);
export const change = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('section'), sectionId: z.string().min(1).max(200), expectedHash: z.string().min(1).max(200),
    before: z.string().max(100000), markdown: z.string().max(100000) }),
  z.strictObject({ type: z.literal('rename'), expectedRevision: z.number().int().nonnegative(), before: z.string().max(200), title: z.string().trim().min(1).max(200) }),
  z.strictObject({ type: z.literal('move'), expectedRevision: z.number().int().nonnegative(), before: z.uuid().nullable(), parentId: z.uuid().nullable() }),
]);
export const body = z.strictObject({ salt: z.uuid(), text: z.string().trim().max(4000), change: change.optional(), changeSalt: z.uuid().optional() });
export const publication = z.strictObject({ salt: z.uuid(), change });
export const reviewDraft = z.strictObject({ sectionId: z.string().min(1).max(200), expectedHash: z.string().min(1).max(200),
  feedback: z.string().max(4000).optional(), previousMarkdown: z.string().max(100000).optional() });
export type ReviewDraft = z.infer<typeof reviewDraft>;
export const header = z.strictObject({
  workspaceId: z.uuid(), exchangeId: z.uuid(), id: z.uuid(), senderId: memberId, peerId: memberId,
  documentId: z.uuid().nullable(), kind, action, version: z.number().int().positive(),
  proposalId: z.uuid().nullable(),
});
export const device = z.strictObject({ id: z.uuid(), userId: memberId, signatureKey: base64(44) });
// Devices may still have enrolled packages identified by an opaque UUID.
const packageId = z.union([base64(44).length(44), z.uuid()]);
export const packet = z.strictObject({ id: packageId, data: base64(8000) });
export const envelope = z.strictObject({
  deviceId: z.uuid(), welcome: base64(200000), message: base64(1200000),
  packages: z.record(z.uuid(), packageId), changeCommitment: base64(44).nullable(), signature: base64(88),
});
export const delivery = z.strictObject({ header, commitment: base64(44), envelope });
export const submission = z.strictObject({ delivery, publication: publication.optional(), originConversation: conversation.optional() });
export type ExchangeKind = z.infer<typeof kind>;
export type ExchangeAction = z.infer<typeof action>;
export type ExchangeBody = z.infer<typeof body>;
export type Publication = z.infer<typeof publication>;
export type Change = z.infer<typeof change>;
export type Header = z.infer<typeof header>;
export type Device = z.infer<typeof device>;
export type Packet = z.infer<typeof packet>;
export type Delivery = z.infer<typeof delivery>;
export type Member = { id: string; name: string };
export type Target = Device & { packet?: Packet };
export type Thread = {
  id: string; authorId: string; recipientId: string; documentId: string | null; conversationId: string;
  kind: ExchangeKind; state: z.infer<typeof state>; version: number; proposalId: string | null;
  peer: Member; unread: number; updatedAt: string;
};
export type MemberInbox = { items: Thread[]; next: string | null; unread: number; last: number };
export type MailSummary = { unread: number; last: number; incoming: number; from?: string; pendingReviewId?: string | null };
export type EventPage = { events: Delivery[]; devices: Device[]; next: number | null; unread: string[] };

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
export const binding = (h: Header) => [
  'amate.scriba.exchange.v1', h.workspaceId, h.exchangeId, h.id, h.senderId, h.peerId,
  h.documentId, h.kind, h.action, h.version, h.proposalId,
];
export const authenticatedData = (h: Header, digest: string) => encode([binding(h), digest]);
export const identityLabel = (w: string, d: Pick<Device, 'id' | 'userId'>) => JSON.stringify(['amate.scriba.device.v1', w, d.userId, d.id]);
export function to64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export const from64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export async function commitment(h: Header, value: ExchangeBody) {
  return to64(new Uint8Array(await crypto.subtle.digest('SHA-256', encode([binding(h), body.parse(value)]))));
}
export function publicationOf(value: ExchangeBody): Publication | undefined {
  return value.change && value.changeSalt ? { salt: value.changeSalt, change: value.change } : undefined;
}
export async function changeCommitment(h: Header, value: Publication) {
  return to64(new Uint8Array(await crypto.subtle.digest('SHA-256', encode(['amate.scriba.publication.v1', binding(h), publication.parse(value)]))));
}
export function signatureInput(d: Omit<Delivery, 'envelope'> & { envelope: Omit<Delivery['envelope'], 'signature'> }) {
  const e = d.envelope;
  return encode([binding(d.header), d.commitment, e.changeCommitment, e.deviceId, e.welcome, e.message, Object.entries(e.packages).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);
}
export async function authentic(d: Delivery, signer: Device) {
  if (d.header.senderId !== signer.userId || d.envelope.deviceId !== signer.id) return false;
  const key = await crypto.subtle.importKey('raw', from64(signer.signatureKey), 'Ed25519', false, ['verify']);
  return crypto.subtle.verify('Ed25519', key, from64(d.envelope.signature), signatureInput(d));
}
