import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const IMAGE_MAX_PIXELS = 16_000_000;
export const imageSideSchema = z.object({
  id: z.string().nullable(), format: z.enum(["png", "jpeg", "gif", "webp", "svg"]).nullable(),
  state: z.enum(["ready", "large", "invalid", "lfs", "unavailable"]),
  size: z.number(), width: z.number().nullable(), height: z.number().nullable(),
  delays: z.array(z.number()),
});
export const imageComparisonSchema = z.object({
  old: imageSideSchema.nullable(), new: imageSideSchema.nullable(), identical: z.boolean(),
});
export const imageFrameRpc = defineRpc({
  name: "images.frame",
  input: z.object({ workspaceId: z.string().min(1), repositoryId: z.string().min(1), id: z.string().min(1), frame: z.number().int().nonnegative() }),
  output: z.instanceof(Uint8Array),
});
export type ImageSide = z.infer<typeof imageSideSchema>;
export type ImageComparison = z.infer<typeof imageComparisonSchema>;

export function imageFormat(path: string): ImageSide["format"] {
  const extension = path.split(".").at(-1)?.toLowerCase();
  if (extension === "jpg" || extension === "jpeg") return "jpeg";
  if (extension === "png" || extension === "gif" || extension === "webp" || extension === "svg") return extension;
  return null;
}
