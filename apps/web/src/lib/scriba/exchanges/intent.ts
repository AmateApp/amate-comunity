import type { ExchangeKind, Member } from './protocol';
import { documentsNamedIn } from '../../document-references';

const normalized = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s: string) => normalized(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const allMembers = /^(?:(?:todo el |el |mi |nuestro |(?:todos )?los (?:miembros|usuarios) (?:del |de (?:mi|este|nuestro) )|the |the whole |the entire |everyone (?:in|on) (?:my|the) )?(?:equipo|espacio|workspace|team)|todos|everyone|everybody)$/;

export function exchangeIntent(value: string, hasAttachments = false): ExchangeKind | undefined {
  // Attachments belong to a private chat turn. Secure exchanges have a separate text composer.
  if (hasAttachments) return undefined;
  const s = normalized(value);
  if (/^(?:[¿?]\s*)?(?:como (?:puedo|funciona)|how (?:do|can)|what is)\b/.test(s)) return undefined;
  if (/\b(?:cambia|cambiar|modifica|modificar|edita|editar|actualiza|actualizar|edit|change|update)\b/.test(s) && /\b(?:compartid[oa] con|shared with)\b/.test(s)) return 'proposal';
  const forward = /\b(dile|diles|pidele|pideles|pide a|avisa(?:le|les)?|notifica(?:le|les)?|manda(?:le|les)?|envia(?:le|les)?|pasaselo|pasale|comunica(?:le|les)?|saluda|tell|send|ask|notify|forward|say hi|greet)\b/;
  if (/\b(para (?:su |que .{0,80})?aprobacion|para que .{0,80}apruebe|for (?:their |her |his )?(?:approval|review)|para (?:su )?revision|visto bueno|propon(?:le|les)?|propuesta (?:para|a))\b/.test(s) || (forward.test(s) && /\b(propuesta|apruebe|approval|proposal)\b/.test(s))) return 'proposal';
  if (!forward.test(s)) return undefined;
  return /\b(revise|revisen|revisa|review|verifique|revisar|ajuste|ajusten|modifique|modifiquen|mejore|compruebe|complete|adjust|improve|check|update)\b/.test(s) ? 'request' : 'message';
}
function onePerson(target: string, members: Member[]) {
  const address = words(target).replace(/^(?:(?:el|la) )?(?:usuari[oa]|companer[oa]|miembro|user|member) /, '');
  const exact = members.filter(m => words(m.name) === address);
  if (exact.length) return exact.length === 1 ? exact[0].id : undefined;
  const first = members.filter(m => words(m.name).split(' ')[0] === address);
  return first.length === 1 ? first[0].id : undefined;
}
function resolveAddress(target: string, members: Member[]) {
  if (allMembers.test(words(target))) return members.map(m => m.id);
  const single = onePerson(target, members);
  if (single) return [single];
  const parts = target.split(/\s+(?:y|and|&)\s+/i);
  const ids = parts.map(name => onePerson(name, members));
  return ids.every((id): id is string => id !== undefined) ? [...new Set(ids)] : [];
}
/** Only the addressee phrase can select a broadcast. Names mentioned in the body never add recipients. */
export function addressedMessage(value: string, members: Member[]) {
  const text = value.trim();
  const directed = /^(?:por favor[, ]+)?(?:di(?:le|les)|p[ií]de(?:le|les)|av[ií]sa(?:le|les)?|(?:env[ií]a|manda)(?:le|les)? (?:un |este )?mensaje|tell|ask|send (?:a )?message to)\s+(?:(?:a|al)\s+)?(.+?)(?:\s+que\s+|\s+to\s+|\s+that\s+|\s*[:,]\s*)(.+)$/isu.exec(text);
  if (directed) return { peers: resolveAddress(directed[1], members), text: directed[2].trim() };
  const hello = /^(?:saluda|(?:env[ií]a|manda)(?:le|les)? un saludo|say hi|greet)\s+(?:(?:a|al|to)\s+)?(.+?)[.!]?$/iu.exec(text);
  if (hello) return { peers: resolveAddress(hello[1], members), text: /^(?:say|greet)/i.test(text) ? 'Hello!' : '¡Hola!' };
}
export function intendedRecipients(text: string, members: Member[]) {
  const explicit = addressedMessage(text, members);
  if (explicit) return explicit.peers;
  const phrase = ' ' + words(text) + ' ';
  const options = members.filter(m => phrase.includes(' ' + words(m.name) + ' '));
  if (options.length === 1) return [options[0].id];
  const first = members.filter(m => phrase.includes(' ' + words(m.name).split(' ')[0] + ' '));
  return first.length === 1 ? [first[0].id] : [];
}
export function exchangeDocument(value: string, documents: readonly { id: string; title: string; scribaMemoryEntry?: string | null }[], current?: string, kind: ExchangeKind = 'request'): { id?: string; choose?: boolean } {
  const phrase = ' ' + words(value) + ' ';
  if (/\b(sin (?:un )?(?:documento|pagina)|without (?:a )?(?:document|page)|no document)\b/.test(phrase)) return {};
  const visible = documents.filter(d => !d.scribaMemoryEntry);
  const named = documentsNamedIn(value, visible);
  if (named.length === 1) return { id: named[0].id };
  if (named.length > 1) return { choose: true };
  const here = visible.find(d => d.id === current);
  if (/\b(est[ea] (?:documento|pagina|carpeta)|this (?:document|page|folder))\b/.test(phrase)) return here ? { id: here.id } : { choose: true };
  if (/\b((?:el|la) (?:documento|pagina|carpeta)|the (?:document|page|folder))\b/.test(phrase)) return { choose: true };
  return kind === 'proposal' && here ? { id: here.id } : {};
}
export function replyIntent(value: string) {
  const s = normalized(value).trim();
  const decision = s.replace(/[.!]+$/, '').trim();
  if (/^(?:si|yes|de acuerdo|(?:si[, ]+)?(?:acepto|apruebo|acepta|aprueba|aprobar|publica|publicalo)(?: (?:el cambio|esta version|esta propuesta|la propuesta|y publica))?|(?:i )?(?:approve|accept|publish)(?: (?:this version|the change|it))?)$/.test(decision)) return 'accept';
  if (/^(?:rechaz[oa]|rechazar|reject|decline)(?:[.! ,]|$)/.test(s)) return 'reject';
  if (/^(?:pide(?:le)?|dile|solicita|necesita|falta|pido cambios|request changes|ask|tell)(?:[.! ,]|$)/.test(s)) return 'changes';
  return 'reply';
}
