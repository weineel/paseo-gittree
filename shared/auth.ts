import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { jobTicketSchema } from "./jobs.ts";

export { authPromptSchema, type AuthPrompt } from "./jobs.ts";
/** Answers are transient RPC input: never log, persist or echo this contract's input. */
export const authResponseRpc = defineRpc({
  name: "auth.respond",
  input: z.object({ ticket: jobTicketSchema, promptId: z.uuid(), answer: z.string().max(8192).nullable() }),
  output: z.object({ accepted: z.literal(true) }),
});
