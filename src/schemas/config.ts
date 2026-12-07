// Configuration schema (TECHNICAL_SPEC.md §11). Unknown keys are rejected with the key named.
import { z } from 'zod';

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const RepoConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  defaultBranch: z.string().min(1).max(255).nullable().optional(),
  branches: z
    .strictObject({
      staleDays: int(1, 3650).optional(),
      maxBranches: int(1, 1000).optional(),
      ignore: z.array(z.string().min(1).max(255)).max(100).optional(),
    })
    .optional(),
  history: z.strictObject({ defaultSince: z.string().max(40).optional() }).optional(),
});

export const UserConfigSchema = RepoConfigSchema.extend({
  baseRef: z.enum(['remote', 'local']).optional(),
  history: z
    .strictObject({ defaultSince: z.string().max(40).optional(), maxCount: int(1, 5000).optional() })
    .optional(),
  scan: z
    .strictObject({ recentCommits: int(0, 200).optional(), record: z.boolean().optional() })
    .optional(),
  workingTree: z
    .strictObject({ untracked: z.enum(['normal', 'no']).optional(), maxFiles: int(1, 5000).optional() })
    .optional(),
  remote: z
    .strictObject({ freshHours: int(1, 8760).optional(), staleDays: int(1, 3650).optional() })
    .optional(),
  git: z
    .strictObject({
      commandTimeoutMs: int(100, 600_000).optional(),
      concurrency: int(1, 32).optional(),
    })
    .optional(),
  hook: z
    .strictObject({ budgetMs: int(500, 60_000).optional(), commandTimeoutMs: int(100, 60_000).optional() })
    .optional(),
  claude: z.strictObject({ maxChars: int(500, 100_000).optional() }).optional(),
  storage: z
    .strictObject({
      retentionDays: int(1, 3650).optional(),
      maxScansPerWorktree: int(1, 10_000).optional(),
      recordPaths: z.boolean().optional(),
    })
    .optional(),
});

/** Effective configuration after merging defaults, files, environment and flags. */
export const EffectiveConfigSchema = z.object({
  defaultBranch: z.string().nullable(),
  baseRef: z.enum(['remote', 'local']),
  branches: z.object({ maxBranches: z.number(), staleDays: z.number(), ignore: z.array(z.string()) }),
  history: z.object({ defaultSince: z.string(), maxCount: z.number() }),
  scan: z.object({ recentCommits: z.number(), record: z.boolean() }),
  workingTree: z.object({ untracked: z.enum(['normal', 'no']), maxFiles: z.number() }),
  remote: z.object({ freshHours: z.number(), staleDays: z.number() }),
  git: z.object({ commandTimeoutMs: z.number(), concurrency: z.number() }),
  hook: z.object({ budgetMs: z.number(), commandTimeoutMs: z.number() }),
  claude: z.object({ maxChars: z.number() }),
  storage: z.object({ retentionDays: z.number(), maxScansPerWorktree: z.number(), recordPaths: z.boolean() }),
});

export type RepoConfig = z.infer<typeof RepoConfigSchema>;
export type UserConfig = z.infer<typeof UserConfigSchema>;
export type EffectiveConfig = z.infer<typeof EffectiveConfigSchema>;
