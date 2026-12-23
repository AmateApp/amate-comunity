const words = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Return every matching title so callers can distinguish namesakes by their location. */
export function documentsNamedIn<T extends { title: string }>(text: string, documents: readonly T[]) {
  const phrase = ' ' + words(text) + ' ';
  return documents.filter(document => {
    const title = words(document.title);
    return title.length > 0 && phrase.includes(' ' + title + ' ');
  });
}
