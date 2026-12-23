import type { KnowledgeOutlineEntry } from '@amate/db';

/** Match the passage in the current Markdown even while the knowledge index catches up. */
export function searchPassage(title: string, markdown: string, query: string, outline: KnowledgeOutlineEntry[] = []) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
  let heading = -1, bestScore = 0, snippet = '', section: string | undefined;
  let fence = '', internal = false;
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const marker = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker && (!fence || (marker[1].startsWith(fence) && !marker[2].trim()))) {
      if (fence) { fence = ''; internal = false; }
      else { fence = marker[1]; internal = /^(?:amate-|scriba-)/i.test(marker[2].trim()); }
      continue;
    }
    if (internal) continue;
    const isHeading = !fence && /^#{1,6}\s/.test(line);
    if (isHeading) heading++;
    const value = line.replace(/^#{1,6}\s+/, '').trim();
    const lower = value.toLowerCase();
    const hits = terms.map(term => lower.indexOf(term)).filter(index => index >= 0);
    const score = hits.length * 2 + (hits.length && isHeading ? 1 : 0);
    if (!snippet) snippet = value.slice(0, 180);
    if (score <= bestScore) continue;
    bestScore = score;
    const start = Math.max(0, Math.min(...hits) - 55);
    snippet = (start ? '…' : '') + value.slice(start, start + 180) + (value.length > start + 180 ? '…' : '');
    section = heading < 0 ? 'preamble' : outline[heading]?.sectionId ?? 'heading:' + heading;
  }
  // Selecting an exact page title opens its canonical route, even if a few title words also occur in the body.
  const exactTitle = title.trim().toLowerCase() === query.trim().toLowerCase();
  return { snippet, ...(!exactTitle && section && { section }) };
}
