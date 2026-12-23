import { expect, it } from 'vitest';
import { resolveCitations } from '../scriba/citations';

const page = { id: 'boreal', title: 'Plan [Boreal]', link: '/app?workspace=one&document=boreal' };

it('links a retrieved page to its canonical Amate route, preserving code and unrelated links', () => {
  const invented = 'https://example.test/?workspace=one&document=boreal';
  const code = '`' + invented + '`';
  const other = '[Manual](https://example.org/guide)';
  const answer = [code, '<' + invented + '>', other].join('\n\n');
  const result = resolveCitations(answer, [page], true, 'es');
  expect(result).toContain('[Plan \\[Boreal\\]](' + page.link + ')');
  expect(result).toContain(code);
  expect(result).toContain(other);
  expect(result).not.toContain('Páginas consultadas');
});

it('supplies the pages actually consulted when asked for sources and the model omits them', () => {
  expect(resolveCitations('Respuesta', [page, page], true, 'es').split(page.link)).toHaveLength(2);
  expect(resolveCitations('Respuesta', [page], false, 'es')).toBe('Respuesta');
  expect(resolveCitations('Respuesta', [], true, 'es')).toBe('Respuesta');
});

it('preserves separate citations to two sections on the same page', () => {
  const sections = ['scope', 'review'].map(section => ({ ...page, link: page.link + '&section=' + section, heading: section }));
  const answer = sections.map(source => '[source](' + source.link + ')').join(' / ');
  expect(resolveCitations(answer, sections, true, 'en')).toBe(answer);
  const fallback = resolveCitations('Answer', sections, true, 'en');
  for (const section of sections) expect(fallback).toContain(section.link);
});

it('uses the open page to correct an explicit link without listing it as an unrelated source', () => {
  const open = { id: 'agenda', title: 'Agenda', link: '/app?workspace=one&document=agenda' };
  const answer = resolveCitations('Respuesta', [page], true, 'es', open);
  expect(answer).toContain(page.link);
  expect(answer).not.toContain(open.link);
  expect(resolveCitations('Respuesta', [], true, 'es', open)).toBe('Respuesta');
  expect(resolveCitations('Ver [Agenda](/app?document=agenda)', [], true, 'es', open)).toContain(open.link);
});

it('pins two facts in the same section to their own events and authentic cutoffs', () => {
  const facts = ['one', 'two'].map(temporalEvent => ({ ...page, temporalEvent,
    link: page.link + '&temporalEvent=' + temporalEvent + '&knownAt=2026-11-15T00%3A00%3A00Z', heading: temporalEvent }));
  const answer = facts.map(fact => '[source](' + fact.link.split('&knownAt')[0] + ')').join(' / ');
  const result = resolveCitations(answer, [page, ...facts], true, 'es', page);
  for (const fact of facts) expect(result).toContain(fact.link);
  expect(resolveCitations('[fake](' + page.link + '&temporalEvent=unknown)', facts, true, 'es')).not.toContain('unknown');
});
