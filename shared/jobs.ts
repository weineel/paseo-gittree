import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { statusSchema } from "./discovery.ts";
import { workflowResultSchema, workflowStepSchema } from "./workflow-data.ts";

export const authPromptSchema = z.object({
  id: z.uuid(), kind: z.enum(["username", "password", "passphrase", "confirm", "text"]),
  message: z.string(), expiresAt: z.number(),
  transport: z.enum(["git", "ssh"]).optional(), sshPrompt: z.enum(["confirm", "none"]).nullable().optional(),
});
export type AuthPrompt = z.infer<typeof authPromptSchema>;
export const jobProgressSchema = z.object({ phase: z.string(), steps: z.array(workflowStepSchema) });
export type JobProgress = z.infer<typeof jobProgressSchema>;

export const jobTicketSchema = z.object({ id: z.uuid(), key: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const jobResultSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("changes"),
    results: z.array(z.object({ path: z.string(), ok: z.boolean(), error: z.string().optional(), code: z.string().optional() })),
    status: statusSchema.nullable(),
    statusError: z.string().optional(),
  }),
  z.object({ type: z.literal("selection"), applied: z.literal(true) }),
  z.object({ type: z.literal("workflow"), result: workflowResultSchema }),
  z.object({ type: z.literal("conflict"), action: z.enum(["saved", "resolved"]), results: z.array(z.object({ path: z.string(), ok: z.boolean(), error: z.string().optional(), code: z.string().optional() })).optional(), status: statusSchema.nullable(), statusError: z.string().optional() }),
]);
export const jobSnapshotSchema = z.object({
  id: z.uuid(),
  status: z.enum(["running", "succeeded", "failed", "cancelled"]),
  cancelRequested: z.boolean(),
  authPrompt: authPromptSchema.nullable().default(null),
  progress: jobProgressSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  finishedAt: z.number().optional(),
  result: jobResultSchema.optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});
export const unavailableJob = { unavailable: true, code: "JOB_UNAVAILABLE" } as const;
const jobObservationSchema = z.union([jobSnapshotSchema, z.object({ unavailable: z.literal(true), code: z.literal(unavailableJob.code) })]);
export type JobObservation = z.infer<typeof jobObservationSchema>;
export const jobWatch = defineSubscription({
  name: "jobs.watch",
  input: z.object({ ticket: jobTicketSchema.nullable(), revision: z.number().optional() }),
  event: jobObservationSchema,
});
export const jobCancelRpc = defineRpc({ name: "jobs.cancel", input: jobTicketSchema, output: jobObservationSchema });
/** Read progress without claiming an interactive authentication observer. */
export const jobReadRpc = defineRpc({ name: "jobs.read", input: jobTicketSchema, output: jobObservationSchema });
export type JobTicket = z.infer<typeof jobTicketSchema>;
export type JobResult = z.infer<typeof jobResultSchema>;
export type JobSnapshot = z.infer<typeof jobSnapshotSchema>;

const jobOriginSchema = z.object({ workspaceId: z.string(), repositoryId: z.string(), previewId: z.uuid() });
export type JobOrigin = z.infer<typeof jobOriginSchema>;
export const jobFindRpc = defineRpc({ name: "jobs.find", input: jobOriginSchema, output: jobTicketSchema.nullable() });
