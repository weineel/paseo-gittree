import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const workspaceInput = z.object({ workspaceId: z.string().min(1) });
export const workspaceContextRpc = defineRpc({
  name: "workspace.context",
  input: workspaceInput,
  output: z.object({
    workspaceId: z.string(),
    directory: z.string(),
    realDirectory: z.string(),
    gitVersion: z.string(),
  }),
});
