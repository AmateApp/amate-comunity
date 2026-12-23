import { z } from 'zod';

export const labelLimit = 12;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
export const labelLength = (text: string) => graphemes ? Array.from(graphemes.segment(text)).length : Array.from(text).length;
export const navigationLabelInput = z.object({
  text: z.string().trim().min(1).max(256).refine(
    text => labelLength(text) <= labelLimit && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text),
    'Usa hasta 12 caracteres en una sola línea.',
  ),
  color: z.string().regex(/^#[\da-f]{6}$/i, 'Usa un color hexadecimal de seis dígitos.'),
}).strict();
