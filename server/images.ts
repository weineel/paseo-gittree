import { createHash } from "node:crypto";
import { IMAGE_MAX_BYTES, IMAGE_MAX_PIXELS, imageFormat, type ImageComparison, type ImageSide } from "../shared/images.ts";
import { createImageDecoder, inspectImage, renderImageFrame, type ImageDecoder } from "./vendor/image-codec.js";

interface ImageSource { path: string; exists: boolean; size: number; bytes: Buffer | null }
interface RetainedImage { repository: string; bytes: Buffer; side: ImageSide; touched: number; decoder?: ImageDecoder }

/** Retain reviewed bytes so a later frame always belongs to the displayed Git version. */
export class ImagePreviews {
  private readonly images = new Map<string, RetainedImage>();
  private bytes = 0;
  private generation = 0;

  private prune() {
    for (const [id, image] of this.images) {
      if (Date.now() - image.touched <= 10 * 60_000 && this.bytes <= 64 * 1024 * 1024) break;
      this.images.delete(id);
      this.bytes -= image.bytes.length;
      image.decoder?.dispose();
    }
  }

  private async side(repository: string, source: ImageSource): Promise<ImageSide | null> {
    if (!source.exists) return null;
    let format = imageFormat(source.path);
    if (source.bytes?.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) format = "png";
    else if (source.bytes?.subarray(0, 2).equals(Buffer.from([255, 216]))) format = "jpeg";
    else if (/^GIF8[79]a/.test(source.bytes?.subarray(0, 6).toString() ?? "")) format = "gif";
    else if (source.bytes?.subarray(0, 4).toString() === "RIFF" && source.bytes.subarray(8, 12).toString() === "WEBP") format = "webp";
    else if (source.bytes && source.bytes.length <= IMAGE_MAX_BYTES) {
      const encoding = source.bytes[0] === 255 && source.bytes[1] === 254 ? "utf-16le"
        : source.bytes[0] === 254 && source.bytes[1] === 255 ? "utf-16be" : "utf-8";
      if (/<(?:[\w.-]+:)?svg[\s>]/i.test(new TextDecoder(encoding).decode(source.bytes))) format = "svg";
    }
    const side: ImageSide = { id: null, format, state: "invalid", size: source.size, width: null, height: null, delays: [] };
    if (source.size > IMAGE_MAX_BYTES) return { ...side, state: "large" };
    if (!source.bytes) return { ...side, state: "unavailable" };
    if (source.bytes.subarray(0, 200).toString().startsWith("version https://git-lfs.github.com/spec/v1\n")) return { ...side, state: "lfs" };
    if (!format) return side;
    const generation = this.generation;
    const id = createHash("sha256").update(repository).update("\0").update(format).update("\0").update(source.bytes).digest("hex");
    const cached = this.images.get(id);
    if (cached) {
      this.images.delete(id); cached.touched = Date.now(); this.images.set(id, cached);
      return { ...cached.side };
    }
    try {
      const info = await inspectImage(source.bytes, format);
      Object.assign(side, { width: info.width, height: info.height });
      if (info.width <= 0 || info.height <= 0) return side;
      if (info.width * info.height > IMAGE_MAX_PIXELS) return { ...side, state: "large" };
      // Validate the first frame before advertising a ready image.
      await renderImageFrame(source.bytes, format, 0);
      if (generation !== this.generation) throw new Error("Image previews were closed.");
      Object.assign(side, { id, state: "ready", delays: info.delays });
      if (!this.images.has(id)) {
        this.images.set(id, { repository, bytes: source.bytes, side, touched: Date.now() });
        this.bytes += source.bytes.length;
      }
      this.prune();
      return { ...side };
    } catch { return side; }
  }

  async compare(repository: string, old: ImageSource, target: ImageSource): Promise<ImageComparison> {
    const generation = this.generation;
    const before = await this.side(repository, old);
    if (generation !== this.generation) throw new Error("Image previews were closed.");
    const after = await this.side(repository, target);
    if (generation !== this.generation) throw new Error("Image previews were closed.");
    return { old: before, new: after, identical: Boolean(before?.id && before.id === after?.id) };
  }

  async frame(repository: string, id: string, frame: number): Promise<Uint8Array> {
    this.prune();
    const image = this.images.get(id);
    if (!image || image.repository !== repository) throw new Error("Image preview expired. Refresh the diff to load it again.");
    if (!Number.isInteger(frame) || frame < 0 || frame >= image.side.delays.length) throw new Error("Invalid image frame.");
    this.images.delete(id); image.touched = Date.now(); this.images.set(id, image);
    if (image.side.delays.length === 1) return renderImageFrame(image.bytes, image.side.format!, frame);
    if (!image.decoder) {
      const generation = this.generation;
      const decoder = await createImageDecoder(image.bytes, image.side.format!, image.side.width!, image.side.height!);
      if (generation !== this.generation || this.images.get(id) !== image) { decoder.dispose(); throw new Error("Image preview expired."); }
      if (image.decoder) decoder.dispose();
      else image.decoder = decoder;
      let pixels = [...this.images.values()].reduce((total, value) => total + (value.decoder?.pixels ?? 0), 0);
      for (const retained of this.images.values()) {
        if (pixels <= 2 * IMAGE_MAX_PIXELS) break;
        if (retained === image || !retained.decoder) continue;
        pixels -= retained.decoder.pixels; retained.decoder.dispose(); retained.decoder = undefined;
      }
    }
    return image.decoder.frame(frame);
  }

  close() {
    this.generation++;
    for (const image of this.images.values()) image.decoder?.dispose();
    this.images.clear(); this.bytes = 0;
  }
}

export const imagePreviews = new ImagePreviews();
