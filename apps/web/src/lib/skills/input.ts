import { z } from 'zod';

export const ICM_REPOSITORY = 'https://github.com/RinDig/icm-architect';
export const ICM_COMMIT = '8bc2f5610d3843b3ffa31a142effe6b6337fef3c';
export const maxFile = 4 * 1024 * 1024;
export const maxArchive = 12 * 1024 * 1024;
export const fileInput = z.object({
  path: z.string().min(1).max(512),
  content: z.string().max(Math.ceil(maxFile / 3) * 4),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});
const source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('files'), files: z.array(fileInput).min(1).max(512) }),
  z.object({ kind: z.literal('zip'), base64: z.base64().max(Math.ceil(maxArchive / 3) * 4) }),
  z.object({
    kind: z.literal('github'),
    repository: z.string().max(240),
    ref: z
      .string()
      .regex(/^[\w./-]{1,160}$/)
      .optional(),
  }),
]);
const id = z.string().min(1).max(200);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const operationId = z.uuid();
const offset = z
  .number()
  .int()
  .min(0)
  .max(32 * 1024 * 1024)
  .default(0);
const nextRead = { skillId: id, expectedPackageRevision: hash.optional(), offset };
export const skillInputs = {
  list_skills: z.object({ workspaceId: id, includeInactive: z.boolean().default(false), offset }),
  read_skill: z.object({ ...nextRead, manifestOffset: offset, forUse: z.boolean().default(false) }),
  read_skill_resource: z.object({ ...nextRead, path: fileInput.shape.path, expectedPackageRevision: hash }),
  import_skill: z.object({
    workspaceId: id,
    parentId: id.nullable(),
    expectedParentRevision: z.number().int().nonnegative().optional(),
    source,
    directory: z.string().max(512).optional(),
    candidateOffset: offset.optional(),
    enabled: z.boolean().default(false),
    operationId,
  }),
  register_skill: z.object({
    folderId: id,
    expectedRevision: z.number().int().nonnegative(),
    enabled: z.boolean().default(false),
    operationId,
  }),
  update_skill_file: z.object({
    skillId: id,
    expectedPackageRevision: hash,
    expectedRevision: hash.nullable(),
    file: fileInput,
    operationId,
  }),
  validate_skill: z.object({ ...nextRead }),
  set_skill_enabled: z.object({ skillId: id, expectedPackageRevision: hash, enabled: z.boolean(), operationId }),
  export_skill: z.object(nextRead),
};
export type SkillImport = z.infer<typeof skillInputs.import_skill>;
export type PortableFile = z.infer<typeof fileInput>;
