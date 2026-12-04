// The bundle contract (docs/bundles.md "The manifest"): the manifest's shape as a zod schema.
// Delivery validates against it, and `schemas/manifest.v2.json`, the JSON Schema published for
// publishers in any language, is generated from it (test/deliver.test.ts checks the committed
// file matches). Optional fields can be added within a version; the schema file is the latest.
import { z } from 'zod';
import { FORMATS } from './model.js';

/**
 * The package version in which the manifest's shape last changed. Any change to the schema
 * bumps `VERSION` and sets this to it, so a publisher can compare a bundle's
 * `generator.version` with the version of its own copy of the schema. A test pins the schema's
 * hash to this value, so a schema change can't slip through without it.
 */
export const MANIFEST_REVISED_IN = '0.3.0';

const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const nullableTimestamp = timestamp.nullable();
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const sessionEntrySchema = z.object({
  file: z.string().regex(/^[A-Za-z0-9_-]+(?:-\d+)?\.html$/),
  sha256: sha256Hex,
  /** The file's size in bytes. Optional so bundles written before it still pass. */
  size_bytes: z.number().int().nonnegative().optional(),
  store: z.string(),
  format: z.enum(FORMATS as [string, ...string[]]),
  session_id: z.string(),
  title: z.string(),
  cwd: z.string().nullable(),
  git_branch: z.string().nullable(),
  started_at: nullableTimestamp,
  updated_at: nullableTimestamp,
  exported_at: timestamp,
  user_turns: z.number().int().nonnegative(),
  models: z.array(z.string()),
  overlap: z.object({ from: timestamp, to: timestamp }).nullable(),
  signals: z.record(z.string(), z.unknown()).nullable(),
  redactions: z.record(z.string(), z.number().int().nonnegative()),
  images: z.number().int().nonnegative(),
  /** Optional so bundles written before it still pass. Export always writes it. */
  outline: z
    .object({
      prompts: z.array(z.object({ n: z.number().int().positive(), text: z.string() })),
      omitted: z.number().int().nonnegative(),
    })
    .optional(),
});

export const manifestSchema = z
  .object({
    format_version: z.literal(2),
    kind: z.enum(['change', 'adhoc']),
    change: z
      .object({
        label: z.string().nullable(),
        repo: z.string(),
        branch: z.string().nullable(),
        base: z.string(),
        merge_base: z.string(),
        commits: z.array(z.string()),
      })
      .nullable(),
    adhoc: z
      .object({ label: z.string().nullable(), description: z.string().nullable() })
      .nullable(),
    created_at: timestamp,
    created_by: z.string().optional(),
    generator: z.object({ name: z.literal('ai-chat-export'), version: z.string() }),
    sessions: z.array(sessionEntrySchema).min(1),
    extensions: z.record(z.string(), z.string()),
    bundle_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  })
  .refine(
    (m) =>
      (m.kind === 'change') === (m.change !== null) && (m.kind === 'adhoc') === (m.adhoc !== null),
    {
      message: 'a change bundle has change and no adhoc; an adhoc bundle the reverse',
    },
  );

/** Problems with a manifest's shape, as short messages (paths and issues, never values). */
export function manifestProblems(value: unknown): string[] {
  const result = manifestSchema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.map((i) => `${i.path.join('.') || '(manifest)'}: ${i.message}`);
}

/** The JSON Schema for the manifest, as published in `schemas/manifest.v2.json`. */
export function manifestJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(manifestSchema, {
    target: 'draft-2020-12',
    unrepresentable: 'any',
  });
  return {
    $id: 'https://github.com/zachmueller/ai-chat-export/schemas/manifest.v2.json',
    title: 'ai-chat-export bundle manifest, format 2',
    description:
      "manifest.json in a bundle delivered by ai-chat-export. bundle_digest is sha256 of the canonical manifest (keys sorted at every level, no whitespace) without bundle_digest; each session entry carries its file's sha256. " +
      `Shape last changed in ai-chat-export ${MANIFEST_REVISED_IN}.`,
    ...schema,
  };
}
