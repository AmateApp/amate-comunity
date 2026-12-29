import { z } from 'zod';

export const APP_ENGINE = { format: 1, compiler: 'esbuild@0.28.2', engine: 1, catalog: { react: '19.3.1', 'react-dom': '19.3.1' } } as const;
// The version belongs to Amate's packaged registry snapshot. Existing React-only manifests retain their engine and hash.
export const APP_UI_VERSION = '1.0.0';
export const APP_UI_CATALOG = { ...APP_ENGINE.catalog, '@amate/shadcn-ui': APP_UI_VERSION } as const;
export const APP_UI_MODULES = {
  badge: ['Badge', 'badgeVariants'], button: ['Button', 'buttonVariants'],
  card: ['Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardAction', 'CardContent', 'CardFooter'],
  composition: ['AppLayout', 'FieldGroup', 'ResultPanel', 'Metric', 'AppMessage', 'useAppLanguage'],
  checkbox: ['Checkbox'], input: ['Input'], label: ['Label'],
  'native-select': ['NativeSelect', 'NativeSelectOption', 'NativeSelectOptGroup'],
  separator: ['Separator'], slider: ['Slider'], textarea: ['Textarea'],
} as const;
export const APP_LAYOUT_UTILITIES = [
  'flex', 'grid', 'flex-col', 'flex-wrap', 'items-center', 'justify-between', 'w-full', 'text-center',
  ...[2, 3, 4, 6].flatMap(size => ['gap-' + size, 'p-' + size]),
];
export const APP_LANGUAGE = 'amate-app';
export const APP_ASSETS = '/application-engine/v1';
export const appLimitsSchema = z.strictObject({
  files: z.int().min(1).max(24).default(16),
  fileBytes: z.int().min(256).max(65536).default(32768),
  sourceBytes: z.int().min(1024).max(262144).default(131072),
  compileMs: z.int().min(1000).max(60000).default(20000),
  stateBytes: z.int().min(64).max(32768).default(16384),
  messageBytes: z.int().min(1024).max(131072).default(65536),
  messagesPerSecond: z.int().min(2).max(60).default(24),
  activeApps: z.int().min(1).max(8).default(3),
});
export type AppLimits = z.infer<typeof appLimitsSchema>;
export const appLimits = (setting?: string): AppLimits => appLimitsSchema.parse(setting ? JSON.parse(setting) : {});
export const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;
const path = z.string().max(128).refine(value => !value.split('/').includes('node_modules')).regex(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(tsx?|jsx?|css)$/);
const title = z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/);
export const appSourceSchema = z.strictObject({
  format: z.literal(1), title, entry: path.regex(/\.[jt]sx?$/),
  files: z.array(z.strictObject({ path, content: z.string().max(65536) })).min(1).max(24),
  dependencies: z.strictObject({ react: z.literal(APP_ENGINE.catalog.react), 'react-dom': z.literal(APP_ENGINE.catalog['react-dom']),
    '@amate/shadcn-ui': z.literal(APP_UI_VERSION).optional() }),
  capabilities: z.array(z.enum(['personal-state', 'shared-state'])).max(2)
    .refine(values => new Set(values).size === values.length),
}).superRefine((source, ctx) => {
  const paths = new Set(source.files.map(file => file.path));
  if (paths.size !== source.files.length || !paths.has(source.entry))
    ctx.addIssue({ code: 'custom', message: 'Revisa las rutas duplicadas y el punto de entrada.' });
});
export const storedAppSource = z.strictObject({
  engine: z.strictObject({ format: z.literal(APP_ENGINE.format), engine: z.literal(APP_ENGINE.engine),
    compiler: z.literal(APP_ENGINE.compiler), catalog: appSourceSchema.shape.dependencies }),
  manifest: appSourceSchema,
});
export type AppSource = z.infer<typeof appSourceSchema>;
export function validateAppSize(source: AppSource, limits: AppLimits) {
  if (source.files.length > limits.files || source.files.some(file => utf8Bytes(file.content) > limits.fileBytes) ||
      utf8Bytes(JSON.stringify(source)) > limits.sourceBytes) throw new RangeError('Las fuentes superan el límite de la aplicación.');
}
export const appRefSchema = z.strictObject({
  format: z.literal(1), title, applicationId: z.uuid().nullable(), versionId: z.uuid().nullable(),
  height: z.int().min(120).max(900).default(240),
}).refine(ref => ref.applicationId || !ref.versionId);
export type AppRef = z.infer<typeof appRefSchema>;
export function decodeAppRef(value: unknown): AppRef {
  if (typeof value !== 'string' || value.length > 1024) throw new Error('Referencia de aplicación no válida.');
  return appRefSchema.parse(JSON.parse(value));
}

export function requiresAppEditor(action: AppRequest['action']) {
  return ['create', 'update', 'publish', 'draft', 'report', 'diagnostics'].includes(action);
}

export function allowsAgentApplicationAction(action: AppRequest['action']) {
  return ['create', 'update', 'draft', 'diagnostics'].includes(action);
}
const id = z.uuid();
const revision = z.string().min(1).max(128);
export const createAppInput = z.strictObject({ source: appSourceSchema, expectedRevision: revision, operationId: id, targetBlockId: z.string().regex(/^[\w-]{1,200}$/).optional() });
export const updateAppInput = z.strictObject({ applicationId: id, source: appSourceSchema, expectedDraft: id, operationId: id });
export const applicationSelection = z.strictObject({
  blockId: createAppInput.shape.targetBlockId.unwrap(), applicationId: id.nullable(), draftId: id.optional(),
});
export type ApplicationSelection = z.infer<typeof applicationSelection>;
const app = z.strictObject({ applicationId: id });
const version = app.extend({ versionId: id });
export const diagnostic = z.string().min(1).max(600);
// The host supplies the document and version. The service derives the participant and role.
export const sharedChange = z.strictObject({
  scope: z.enum(['shared', 'managed', 'entry', 'submission', 'delivery']),
  expectedRevision: z.int().nonnegative(),
  managedRevision: z.int().nonnegative().optional(),
  recipient: id.optional(),
  value: z.string().max(32768),
}).refine(change => (change.scope === 'delivery') === !!change.recipient);
export type SharedCell = { revision: number; value: unknown };
export type SharedSnapshot = {
  me: string; canManage: boolean;
  shared: SharedCell; managed: SharedCell;
  entries: Record<string, SharedCell>;
  submissions: Record<string, SharedCell>;
  deliveries: Record<string, SharedCell>;
};
export const appRequest = z.discriminatedUnion('action', [
  createAppInput.extend({ action: z.literal('create') }),
  updateAppInput.extend({ action: z.literal('update') }),
  app.extend({ action: z.literal('publish'), expectedDraft: id, expectedRevision: revision, operationId: id }),
  app.extend({ action: z.literal('describe') }),
  app.extend({ action: z.literal('draft') }),
  app.extend({ action: z.literal('source'), versionId: id.nullable() }),
  version.extend({ action: z.literal('published') }),
  app.extend({ action: z.literal('diagnostics') }),
  app.extend({ action: z.literal('report'), draftId: id, phase: z.enum(['compile','preview']).default('compile'), messages: z.array(diagnostic).max(5) }),
  version.extend({ action: z.literal('consent'), enabled: z.boolean() }),
  version.extend({ action: z.literal('read-shared') }),
  version.extend({ action: z.literal('write-shared'), change: sharedChange }),
  version.extend({ action: z.literal('read-state') }),
  version.extend({ action: z.literal('write-state'), value: z.string().max(32768) }),
]);
export type AppRequest = z.input<typeof appRequest>;
export type AppReceipt = { applicationId: string; blockId: string; draftId: string; versionId: string | null; revision: string };
export type ApplicationSourceSnapshot = { applicationId: string; source: AppSource; hash: string; createdBy: string | null; createdAt: string };
export type AppSnapshot = ApplicationSourceSnapshot & { draftId: string; blockId: string; versionId: string | null };
export type PublishedApplication = ApplicationSourceSnapshot & { version: { id: string; number: number; publishedBy: string | null; publishedAt: string } };
export type AppDescription = { revision: string; versionId: string | null; number: number | null; draftId?: string; draftTitle?: string; canPersist: boolean; canCollaborate: boolean; consent: boolean };
