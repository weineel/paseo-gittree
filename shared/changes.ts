import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { issueSchema } from "./operation-issue.ts";
import { jobTicketSchema } from "./jobs.ts";
import { imageComparisonSchema } from "./images.ts";

export const repositoryInput = z.object({ workspaceId: z.string().min(1), repositoryId: z.string().min(1) });
export const changeGroupSchema = z.enum(["index", "worktree"]);
export const changeActionSchema = z.enum(["stage", "unstage", "discard"]);
export const diffSchema = z.object({
  path: z.string(), originalPath: z.string().optional(), group: changeGroupSchema,
  fingerprint: z.string(), kind: z.enum(["text", "image", "binary", "large", "conflict", "unsupported"]), reason: z.string().nullable(), issue: issueSchema.optional(),
  image: imageComparisonSchema.nullable().optional(),
  oldMode: z.string().nullable(), newMode: z.string().nullable(), oldExists: z.boolean(), newExists: z.boolean(), oldBytes: z.number(), newBytes: z.number(),
  baseText: z.string().nullable().default(null),
  hunks: z.array(z.object({
    id: z.string(), oldStart: z.number(), oldLines: z.number(), newStart: z.number(), newLines: z.number(),
    lines: z.array(z.object({ id: z.string(), type: z.enum(["context", "add", "delete"]), text: z.string(), ending: z.enum(["lf", "crlf", "none"]), oldLine: z.number().nullable(), newLine: z.number().nullable() })),
  })),
});
export const diffRpc = defineRpc({ name: "changes.diff", input: repositoryInput.extend({ path: z.string().min(1), group: changeGroupSchema }), output: diffSchema });
export const selectionRpc = defineRpc({ name: "changes.selection", input: repositoryInput.extend({
  path: z.string().min(1), group: changeGroupSchema, fingerprint: z.string().min(1),
  selection: z.object({ hunkIds: z.array(z.string()).optional(), lineIds: z.array(z.string()).optional() }), action: changeActionSchema,
}), output: jobTicketSchema });
export const previewChangesRpc = defineRpc({ name: "changes.preview", input: repositoryInput.extend({ group: changeGroupSchema, action: changeActionSchema, paths: z.array(z.string().min(1)).min(1), directoryScope: z.string().min(1).optional(), expectedDiff: z.object({ path: z.string(), fingerprint: z.string() }).optional() }), output: z.object({
  previewId: z.string(), action: changeActionSchema,
  targets: z.array(z.object({ path: z.string(), originalPath: z.string().optional(), kind: z.string(), deleteUntracked: z.boolean() })),
  issues: z.array(z.object({ path: z.string(), error: z.string(), code: z.string().optional() })),
  warnings: z.array(z.object({ path: z.string(), kind: z.string(), message: z.string() })),
}) });
export const applyChangesRpc = defineRpc({ name: "changes.apply", input: repositoryInput.extend({ previewId: z.string().min(1) }), output: jobTicketSchema });
export type FileDiff = z.infer<typeof diffSchema>;
export type ChangePreview = z.infer<typeof previewChangesRpc.output>;
