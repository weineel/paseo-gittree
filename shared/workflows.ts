import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { repositoryInput } from "./changes.ts";
import { jobTicketSchema } from "./jobs.ts";
import { actionSchema, catalogSchema, previewSchema } from "./workflow-data.ts";

export const catalogRpc = defineRpc({ name: "workflows.catalog", input: repositoryInput, output: catalogSchema });
export const workflowPreviewRpc = defineRpc({ name: "workflows.preview", input: repositoryInput.extend({ action: actionSchema }), output: previewSchema.extend({ previewId: z.string() }) });
export const workflowRunRpc = defineRpc({ name: "workflows.run", input: repositoryInput.extend({ previewId: z.string().min(1), confirmed: z.boolean() }), output: jobTicketSchema });
