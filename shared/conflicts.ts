import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { issueSchema } from "./operation-issue.ts";
import { repositoryInput } from "./changes.ts";
import { jobTicketSchema } from "./jobs.ts";

export const conflictViewSchema = z.object({
  path: z.string(), fingerprint: z.string(), exists: z.boolean(),
  kind: z.enum(["text", "binary", "large", "missing", "symlink", "submodule", "unsupported"]),
  content: z.string().nullable(), bytes: z.number(), reason: z.string().nullable(), issue: issueSchema.optional(),
  lineEnding: z.enum(["lf", "crlf", "mixed"]), markers: z.boolean(),
  stages: z.array(z.object({ stage: z.number(), mode: z.string(), oid: z.string() })),
});
export const resolutionReviewSchema = z.object({
  previewId: z.string(),
  targets: z.array(z.object({ path: z.string(), missing: z.boolean(), markers: z.boolean(), kind: conflictViewSchema.shape.kind })),
  issues: z.array(z.object({ path: z.string(), error: z.string(), code: z.string().optional() })),
});
export const conflictReadRpc = defineRpc({ name: "conflicts.read", input: repositoryInput.extend({ path: z.string().min(1) }), output: conflictViewSchema });
export const conflictSaveRpc = defineRpc({ name: "conflicts.save", input: repositoryInput.extend({ requestId: z.string().min(1).max(128), path: z.string(), fingerprint: z.string(), content: z.string().max(1024 * 1024) }), output: jobTicketSchema });
export const conflictDeleteRpc = defineRpc({ name: "conflicts.delete", input: repositoryInput.extend({ requestId: z.string().min(1).max(128), path: z.string(), fingerprint: z.string(), confirmed: z.literal(true) }), output: jobTicketSchema });
export const conflictFindRpc = defineRpc({ name: "conflicts.find", input: z.union([conflictSaveRpc.input, conflictDeleteRpc.input]), output: jobTicketSchema.nullable() });
export const resolutionPreviewRpc = defineRpc({ name: "conflicts.preview", input: repositoryInput.extend({ paths: z.array(z.string()).min(1), directoryScope: z.string().optional(), expectedView: z.object({ path: z.string(), fingerprint: z.string() }).optional() }), output: resolutionReviewSchema });
export const resolutionApplyRpc = defineRpc({ name: "conflicts.resolve", input: repositoryInput.extend({ previewId: z.string() }), output: jobTicketSchema });
export type ConflictView = z.infer<typeof conflictViewSchema>;
export type ResolutionReview = z.infer<typeof resolutionReviewSchema>;
