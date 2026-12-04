import { z } from "zod";

export const issueSchema = z.object({
  code: z.string(),
  values: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

export type OperationIssue = z.infer<typeof issueSchema>;
