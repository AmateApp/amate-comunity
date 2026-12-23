import { createHash } from 'node:crypto';
import { embedSafely } from './knowledge/embeddings';
import { taskStatusLabels, type TaskLabels, type TaskStatus } from './task-types';
import { format } from '../i18n/messages';
import type { Locale } from '../i18n/locale';

type Candidate = { task: { title: string; status: TaskStatus; statusOption: string | null; tagIds: string[] }; documentTitle: string };
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const vectors = new Map<string, Float32Array>();

export async function searchTaskRows<T extends Candidate>(rows: T[], query: string, labels: TaskLabels, locale: Locale) {
  const filters: { status: boolean; value: string }[] = [];
  const phrase = fold(query.replace(/(?:^|\s)(estado|status|etiqueta|tag):(?:"([^"]+)"|(\S+))/gi, (_, field, quoted, word) => {
    filters.push({ status: /^(estado|status)$/i.test(field), value: fold(quoted || word) });
    return ' ';
  }));
  const words = phrase.split(/\s+/);
  const candidates = rows.flatMap(row => {
    const task = row.task;
    const status = fold(labels.statuses[task.statusOption ?? task.status] || format(locale, taskStatusLabels[task.status]));
    const tags = task.tagIds.map(id => fold(labels.tags[id] ?? ''));
    if (!tags.length) tags.push(fold(format(locale, 'Sin etiqueta')));
    if (!filters.every(filter => filter.status ? status === filter.value : tags.includes(filter.value))) return [];
    const passage = task.title + ' · ' + row.documentTitle;
    const haystack = fold([passage, status, ...tags].join(' '));
    const exact = words.every(word => haystack.includes(word));
    return [{ row, passage, exact, metadata: phrase === status || tags.includes(phrase) }];
  });
  if (!phrase || candidates.every(item => item.exact) || candidates.some(item => item.metadata)) return candidates.filter(item => !phrase || item.exact).map(item => item.row);
  const queryVector = candidates.length && phrase.length >= 3 ? await embedSafely([phrase], 'query') : null;
  if (!queryVector) return candidates.filter(item => item.exact).map(item => item.row);
  const key = (text: string) => createHash('sha256').update(queryVector.model + '\n' + text).digest('hex');
  const ranked = [];
  for (let i = 0; i < candidates.length; i += 32) {
    const batch = candidates.slice(i, i + 32);
    const missing = [...new Set(batch.filter(item => !item.exact && !vectors.has(key(item.passage))).map(item => item.passage))];
    const embedded = await embedSafely(missing, 'passage');
    embedded?.vectors.forEach((vector, index) => {
      if (vectors.size >= 4096) vectors.delete(vectors.keys().next().value!);
      vectors.set(key(missing[index]), vector);
    });
    for (const item of batch) {
      const vector = vectors.get(key(item.passage));
      const score = item.exact ? 2 : vector?.reduce((sum, v, j) => sum + v * queryVector.vectors[0][j], 0) ?? 0;
      if (score >= 0.42) ranked.push({ row: item.row, score });
    }
  }
  return ranked.sort((a, b) => b.score - a.score).map(item => item.row);
}
