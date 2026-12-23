import { normalizeKey } from '../knowledge/extract';
import type { TemporalPage } from '../temporal/query';

// Route clear historical questions before loading today's sections. Distinguish
// inquiries about the state of a decision from activity / edit attribution.
export function ambiguousDay(question: string) {
  return [...question.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-]\d{4}\b/g)].some(([, a, b]) =>
    Number(a) !== Number(b) && Number(a) <= 12 && Number(b) <= 12);
}

export function temporalQuestion(question: string, followUp = false) {
  const text = normalizeKey(question);
  if (/^(?:(?:por favor|please)[, ]+)?(?:crea|escribe|redacta|edita|corrige|mueve|subraya|actualiza|cambia|modifica|create|write|edit|update|change|move|highlight)\b/.test(text)) return false;
  if (/\b(?:quien(?:es)? (?:edito|editaron|modifico|cambio|escribio)|who (?:edited|changed|wrote)|ediciones recientes|recent edits)\b/.test(text)) return false;
  if (/\b(?:vigencias?|vigentes?|aplicaban?|regian?|constaban?|en vigor|se (?:decidio|acordo|aprobo)|as (?:of|at)|in effect|what applied|was (?:decided|agreed|recorded)|on record|effective on|known (?:at|by)|registrado hasta|memoria temporal)\b/.test(text)) return true;
  const dated = /\b(?:ayer|antes|[12]\d{3}|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|yesterday|last (?:month|year)|january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(text);
  if (followUp && (dated || /\b(?:hoy|today|corte|cutoff|el \d{1,2}|the \d{1,2})\b/.test(text)) &&
    /^[¿¡]?(?:y |and |what about |con (?:el )?corte|segun |al |hasta |en |[12]\d{3})/.test(text)) return true;
  return dated && /\b(?:decisi(?:on|ones|ons)|acuerdos?|eran?|fue(?:ron)?|tenian?|estaban?|politicas?|aplican?|policy|was|were|applied|agreed|tomo|tomaron)\b/.test(text);
}

export function temporalReferences(pages: TemporalPage[]) {
  return pages.flatMap(page => page.results.flatMap(group => group.entries.map(entry => ({
    id: group.documentId, title: group.title, temporalEvent: entry.eventId,
    heading: group.topic + ' · ' + entry.validFrom, link: entry.link,
  }))));
}
