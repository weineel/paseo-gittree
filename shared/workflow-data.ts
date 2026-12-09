import { z } from "zod";
import { statusSchema } from "./discovery.ts";
import { issueSchema } from "./operation-issue.ts";

const oid = z.string().regex(/^[a-f\d]{40}(?:[a-f\d]{24})?$/);
const name = z.string().min(1).max(1024).refine((value) => !value.includes("\0"));
const message = z.string().max(1024 * 1024).refine((value) => !value.includes("\0"));
export const operationKindSchema = z.enum(["merge", "rebase", "cherry-pick", "revert"]);
export const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("commit"), message, after: z.enum(["push", "sync"]).optional(), publish: z.object({ remote: name, remoteBranch: name }).optional() }),
  z.discriminatedUnion("reuseMessage", [
    z.object({ kind: z.literal("amend"), reuseMessage: z.literal(true) }),
    z.object({ kind: z.literal("amend"), reuseMessage: z.literal(false).optional(), message }),
  ]),
  z.object({ kind: z.literal("branch.switch"), branch: name, expectedOid: oid }),
  z.object({ kind: z.literal("branch.create"), name, startOid: oid, expectedHead: oid.optional(), checkout: z.boolean() }),
  z.object({ kind: z.literal("branch.rename"), branch: name, name, expectedOid: oid }),
  z.object({ kind: z.literal("branch.delete"), branch: name, expectedOid: oid }),
  z.object({ kind: z.literal("tag.create"), name, startOid: oid }),
  z.object({ kind: z.literal("stash.save"), message, includeUntracked: z.boolean() }),
  z.object({ kind: z.literal("stash.restore"), selector: name, oid, restoreIndex: z.boolean(), listToken: name }),
  z.object({ kind: z.literal("stash.drop"), selector: name, oid, listToken: name }),
  z.object({ kind: z.literal("merge"), commitOid: oid }),
  z.object({ kind: z.literal("rebase"), upstreamOid: oid }),
  z.object({ kind: z.literal("cherry-pick"), commitOid: oid, mainline: z.number().int().positive().optional() }),
  z.object({ kind: z.literal("fetch"), remote: name.optional() }),
  z.object({ kind: z.literal("pull") }),
  z.object({ kind: z.literal("push") }),
  z.object({ kind: z.literal("publish"), remote: name, localBranch: name, remoteBranch: name }),
  z.object({ kind: z.literal("sync") }),
  z.object({ kind: z.literal("continue"), operation: operationKindSchema }),
  z.object({ kind: z.literal("abort"), operation: operationKindSchema }),
]);
export const catalogSchema = z.object({
  head: oid.nullable(), branch: z.string().nullable(), upstream: z.string().nullable(),
  branches: z.array(z.object({ name: z.string(), ref: z.string(), oid, current: z.boolean(), remote: z.boolean(), upstream: z.string().nullable() })),
  remotes: z.array(z.object({ name: z.string(), fetchUrls: z.array(z.string()), pushUrls: z.array(z.string()) })),
  stashes: z.array(z.object({ selector: z.string(), oid, subject: z.string() })),
  stashToken: z.string(),
  pull: z.object({ mode: z.enum(["merge", "rebase", "rebase-merges", "interactive", "unspecified"]), ff: z.enum(["true", "false", "only"]).nullable(), autostash: z.boolean() }),
  operation: z.enum(["merge", "rebase", "cherry-pick", "revert"]).nullable(),
  conflicts: z.array(z.string()), status: statusSchema,
});
export const previewSchema = z.object({
  action: actionSchema, head: oid.nullable(), branch: z.string().nullable(),
  stageAll: z.boolean(), paths: z.array(z.string()),
  confirmations: z.array(z.enum(["stage-all", "amend", "publish"])), warnings: z.array(z.string()), blockers: z.array(z.string()),
  warningIssues: z.array(issueSchema.nullable()).optional(), blockerIssues: z.array(issueSchema.nullable()).optional(),
  fingerprint: z.string(),
});
export const workflowStepSchema = z.object({ name: z.string(), state: z.enum(["pending", "running", "succeeded", "failed", "skipped"]), message: z.string().optional(), issueCode: z.string().optional() });
export const workflowResultSchema = z.object({
  state: z.enum(["succeeded", "failed", "needs-resolution", "cancelled"]),
  action: z.string(),
  steps: z.array(workflowStepSchema),
  status: statusSchema.nullable(), statusError: z.string().optional(),
  error: z.string().optional(), code: z.string().optional(), issueCode: z.string().optional(),
  committedOid: oid.optional(),
});
export type WorkflowAction = z.infer<typeof actionSchema>;
export type WorkflowCatalog = z.infer<typeof catalogSchema>;
export type WorkflowPreview = z.infer<typeof previewSchema>;
export type WorkflowStep = z.infer<typeof workflowStepSchema>;
export type WorkflowResult = z.infer<typeof workflowResultSchema>;
