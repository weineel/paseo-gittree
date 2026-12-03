import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const changeSchema = z.object({
  path: z.string(), originalPath: z.string().optional(),
  indexStatus: z.string(), worktreeStatus: z.string(),
  kind: z.enum(["ordinary", "rename", "untracked", "conflict"]),
  submodule: z.string().optional(),
});
export const statusSchema = z.object({
  branch: z.string().nullable(), head: z.string().nullable(), upstream: z.string().nullable(),
  ahead: z.number(), behind: z.number(), changes: z.array(changeSchema),
  operation: z.enum(["merge", "rebase", "cherry-pick", "revert"]).nullable(), fingerprint: z.string(),
  referencesFingerprint: z.string().optional(),
});
export const repositorySchema = z.object({
  id: z.string(), path: z.string(), gitDirectory: z.string(), commonDirectory: z.string(), superproject: z.string().optional(),
  source: z.enum(["workspace", "descendant", "parent"]), kind: z.enum(["repository", "worktree", "submodule"]),
  status: statusSchema.nullable(), statusError: z.string().nullable(),
  ready: z.boolean().optional(), changeCount: z.number().optional(),
});
export const issueSchema = z.object({ path: z.string(), kind: z.string(), message: z.string() });
export const scanStateSchema = z.object({
  root: z.string(), phase: z.enum(["scanning", "watching", "cancelled"]), complete: z.boolean(),
  coverageComplete: z.boolean().optional(),
  repositories: z.array(repositorySchema), issues: z.array(issueSchema), scannedDirectories: z.number(),
  reason: z.string(), sequence: z.number(),
  baseSequence: z.number().optional(), removed: z.array(z.string()).optional(), diffVersion: z.string().optional(),
});
export const scanWatch = defineSubscription({
  name: "workspace.watch",
  input: z.object({ workspaceId: z.string().min(1), exclusions: z.array(z.string()), revision: z.number(), refreshCause: z.enum(["snapshot", "manual", "reconnect"]).optional(), target: z.object({ id: z.string(), path: z.string().optional(), file: z.string().optional(), group: z.enum(["index", "worktree"]).optional() }).optional(), discover: z.boolean().optional(), incremental: z.boolean().optional(), summary: z.boolean().optional(), preferred: z.array(z.string()).optional(), details: z.array(z.string()).optional() }),
  event: scanStateSchema,
});
export type ScanState = z.infer<typeof scanStateSchema>;
export type Repository = z.infer<typeof repositorySchema>;
export type Change = z.infer<typeof changeSchema>;
