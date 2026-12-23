import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { format } from '../../i18n/messages';
import type { Locale } from '../../i18n/locale';

type PageSource = { id: string; title: string; link: string; heading?: string; temporalEvent?: string };
const markdown = unified().use(remarkParse).use(remarkGfm);
const pageLink = (page: PageSource) => '[' + (page.heading ? page.title + ' · ' + page.heading : page.title).replace(/[[\]\\]/g, '\\$&').replace(/\s+/g, ' ') + '](' + page.link + ')';

/** Resolve citations against the pages actually supplied by knowledge. Preserve other links and code examples. */
export function resolveCitations(answer: string, pages: PageSource[], requested: boolean, locale: Locale, openPage?: PageSource) {
  const references = openPage ? [...pages, openPage] : pages;
  if (!references.length) return answer;
  const sources = new Map(pages.map(page => [page.link, page]));
  const tree = markdown.parse(answer);
  const pending = [...tree.children];
  const replacements: { start: number; end: number; value: string }[] = [];
  let cited = false;
  while (pending.length) {
    const node = pending.pop()!;
    if ('children' in node) pending.push(...node.children);
    if (node.type !== 'link' && node.type !== 'definition') continue;
    const url = URL.parse(node.url, 'https://amate.invalid');
    if (!url || !['http:', 'https:'].includes(url.protocol) || !['/', '/app', '/app/'].includes(url.pathname)) continue;
    const id = url.searchParams.get('document');
    const event = url.searchParams.get('temporalEvent');
    const candidates = references.filter(source => source.id === id && (source.temporalEvent ?? null) === event);
    if (event && !candidates.length) {
      // A generated event URL has no authority. Only link returned evidence.
      const start = node.position?.start.offset, end = node.position?.end.offset;
      if (start !== undefined && end !== undefined)
        replacements.push({ start, end, value: node.type === 'link' ? answer.slice(start, end).split('](')[0].slice(1) : '' });
      continue;
    }
    const page = candidates.find(source => source.link === node.url)
      ?? candidates.find(source => event && new URL(source.link, url).searchParams.get('knownAt') === url.searchParams.get('knownAt'))
      ?? candidates.find(source => new URL(source.link, url).searchParams.get('section') === url.searchParams.get('section') && url.searchParams.has('section'))
      ?? candidates.find(source => new URL(source.link, url).searchParams.has('section')) ?? candidates[0];
    if (!page) continue;
    if (page.temporalEvent || !pages.some(source => source.temporalEvent)) cited = true;
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (node.url === page.link || start === undefined || end === undefined) continue;
    const value = node.type === 'definition' ? answer.slice(start, end).replace(node.url, page.link) : pageLink(page);
    replacements.push({ start, end, value });
  }
  for (const { start, end, value } of replacements.sort((a, b) => b.start - a.start))
    answer = answer.slice(0, start) + value + answer.slice(end);
  if (requested && !cited && sources.size) {
    const links = [...sources.values()].map(page => '- ' + pageLink(page));
    answer += '\n\n**' + format(locale, 'Páginas consultadas') + '**\n\n' + links.join('\n');
  }
  return answer;
}
