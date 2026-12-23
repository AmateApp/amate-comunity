import type { ScribaPresentation } from '@amate/db';

export function presentationText({ title, items, unit }: ScribaPresentation) {
  return [title, ...items.map(({ label, value }) => `- ${label}: ${value}${unit ? ' ' + unit : ''}`)].join('\n');
}
