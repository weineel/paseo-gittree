import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { repositoryInput } from "./changes.ts";
import { imageComparisonSchema } from "./images.ts";

export const historyFilterSchema = z.object({ mode: z.enum(["all", "current", "refs"]), refs: z.array(z.string().min(1)).max(10_000).optional() });
export const historyIdentitySchema = z.object({ name: z.string(), email: z.string(), timestamp: z.number(), timezone: z.string() });
export const historyRefSchema = z.object({ name: z.string(), oid: z.string(), kind: z.enum(["local", "remote", "tag", "head"]), symbolic: z.string().optional() });
const metadataState = z.enum(["ready", "tooLarge", "unavailable", "invalid"]);
export const historyRowSchema = z.object({
  oid: z.string(), parents: z.array(z.string()), boundary: z.boolean(), subject: z.string(),
  author: historyIdentitySchema.nullable(), committer: historyIdentitySchema.nullable(),
  metadataState, encoding: z.string().nullable(), encodingWarning: z.boolean(), refs: z.array(historyRefSchema),
});
export const historyPageSchema = z.object({
  snapshotId: z.string(), repositoryPath: z.string(), objectFormat: z.enum(["sha1", "sha256"]), head: z.string().nullable(),
  filter: historyFilterSchema, refs: z.array(historyRefSchema), rows: z.array(historyRowSchema), page: z.number().int().nonnegative(),
  cursor: z.string().nullable(), hasMore: z.boolean(), historyChanged: z.boolean(), shallow: z.boolean(), warnings: z.array(z.string()),
});
export const historyFileEntrySchema = z.object({
  token: z.string(), path: z.string(), originalPath: z.string().optional(), pathEncodingWarning: z.boolean(),
  status: z.string(), similarity: z.number().nullable(), oldOid: z.string().nullable(), newOid: z.string().nullable(), oldMode: z.string(), newMode: z.string(),
});
export const historyDetailSchema = z.object({
  snapshotId: z.string(), oid: z.string(), treeOid: z.string().nullable(), objectParents: z.array(z.string()), traversalParents: z.array(z.string()), selectedParent: z.string().nullable(),
  subject: z.string(), body: z.string().nullable(), author: historyIdentitySchema.nullable(), committer: historyIdentitySchema.nullable(),
  metadataState, encoding: z.string().nullable(), encodingWarning: z.boolean(), refs: z.array(historyRefSchema), boundary: z.boolean(),
  files: z.array(historyFileEntrySchema), filesCursor: z.string().nullable(), totalFiles: z.number().int().nonnegative().nullable(),
  filesState: z.enum(["ready", "unavailable", "tooLarge"]), warnings: z.array(z.string()),
});
const sideSchema = z.object({ oid: z.string().nullable(), mode: z.string(), size: z.number().nullable(), text: z.string().nullable() });
export const historyFileSchema = z.object({
  snapshotId: z.string(), oid: z.string(), selectedParent: z.string().nullable(), entry: historyFileEntrySchema,
  kind: z.enum(["text", "image", "binary", "large", "unavailable", "symlink", "gitlink", "modeOnly"]), reason: z.string().nullable(),
  image: imageComparisonSchema.nullable().optional(),
  old: sideSchema, new: sideSchema, /** Read-only unified hunks, without filesystem/diff headers. */
  patch: z.string().nullable(), warnings: z.array(z.string()),
});
export const historyOpenRpc = defineRpc({ name: "history.open", input: repositoryInput.extend({ filter: historyFilterSchema.optional(), pageSize: z.number().int().min(1).max(100).optional() }), output: historyPageSchema });
export const historyNextRpc = defineRpc({ name: "history.next", input: repositoryInput.extend({ cursor: z.string().min(1) }), output: historyPageSchema });
export const historyCheckRpc = defineRpc({ name: "history.check", input: repositoryInput.extend({ snapshotId: z.string().min(1) }), output: z.object({ historyChanged: z.boolean() }) });
export const historyDetailRpc = defineRpc({ name: "history.detail", input: repositoryInput.extend({ snapshotId: z.string().min(1), oid: z.string().min(1), parent: z.string().nullable().optional(), filesCursor: z.string().optional() }), output: historyDetailSchema });
export const historyFileRpc = defineRpc({ name: "history.file", input: repositoryInput.extend({ snapshotId: z.string().min(1), fileToken: z.string().min(1) }), output: historyFileSchema });
export type HistoryFilter = z.infer<typeof historyFilterSchema>;
export type HistoryIdentity = z.infer<typeof historyIdentitySchema>;
export type HistoryRef = z.infer<typeof historyRefSchema>;
export type HistoryRow = z.infer<typeof historyRowSchema>;
export type HistoryPage = z.infer<typeof historyPageSchema>;
export type HistoryDetail = z.infer<typeof historyDetailSchema>;
export type HistoryFileEntry = z.infer<typeof historyFileEntrySchema>;
export type HistoryFile = z.infer<typeof historyFileSchema>;
