import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const workspacePreferencesSchema = z.object({
  exclusions: z.array(z.string()).default([]),
  selectedRepositories: z.array(z.string()).default([]),
  selectionInitialized: z.boolean().default(false),
  view: z.enum(["tree", "list"]).default("tree"),
  collapsed: z.array(z.string()).default([]),
  compactFolders: z.boolean().default(true),
  graphExpanded: z.boolean().default(false),
  graphRepositoryId: z.string().nullable().default(null),
});
export type WorkspacePreferences = z.infer<typeof workspacePreferencesSchema>;
export const preferences = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    language: z.enum(["en", "zh-CN"]).default("en"),
    workspaces: z.record(z.string(), workspacePreferencesSchema).default({}),
  }),
});
