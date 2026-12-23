import { z } from 'zod';

export const interfaceRef = z.string().regex(/^c\d{1,12}$/);
export const controlKind = z.enum(['navigation', 'search', 'search-field', 'close-search', 'page', 'folder', 'expand', 'result']);
export const controlLimit = 50;
const documentControls = new Set(['page', 'folder', 'expand', 'result']);
const control = z.strictObject({
  ref: interfaceRef,
  kind: controlKind,
  label: z.string().min(1).max(240),
  documentId: z.uuid().optional(),
  current: z.boolean().optional(),
  expanded: z.boolean().optional(),
  value: z.string().max(200).optional(),
}).refine(item => documentControls.has(item.kind) === Boolean(item.documentId));
export const interfaceSnapshot = z.strictObject({
  controls: z.array(control).max(controlLimit),
  more: z.boolean(),
  searching: z.boolean(),
});
export const interfaceAction = z.strictObject({ applied: z.boolean() });
export type InterfaceControl = z.infer<typeof control>;
export type InterfaceCommand =
  | { action: 'inspect'; text: string }
  | { action: 'use'; control: InterfaceControl; value: string | null };
