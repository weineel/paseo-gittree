import { gunzipSync } from "node:zlib";
import { CompositeOperator, ConfigurationFiles, GifDisposeMethod, ImageMagick, initializeImageMagick, Magick, MagickColors, MagickFormat, MagickImage, MagickImageCollection, MagickReadSettings, Point, type IMagickColor } from "@imagemagick/magick-wasm";

declare const GITTREE_IMAGE_WASM: string;
declare const GITTREE_IMAGE_FONT: string;
const formats = { png: MagickFormat.Png, jpeg: MagickFormat.Jpeg, gif: MagickFormat.Gif, webp: MagickFormat.WebP, svg: MagickFormat.Msvg };
type Format = keyof typeof formats;
let ready: Promise<void> | undefined;

function initialize() {
  if (!ready) {
    const configuration = ConfigurationFiles.default;
    configuration.policy.data = configuration.policy.data.replace("</policymap>", `
      <policy domain="delegate" rights="none" pattern="*" />
      <policy domain="coder" rights="none" pattern="{HTTP,HTTPS,URL,FTP,FILE}" />
      <policy domain="coder" rights="read|write" pattern="MVG" />
      <policy domain="resource" name="disk" value="0" />
      </policymap>`);
    ready = initializeImageMagick(gunzipSync(Buffer.from(GITTREE_IMAGE_WASM, "base64")), configuration).then(() => {
      Magick.addFont("Roboto", gunzipSync(Buffer.from(GITTREE_IMAGE_FONT, "base64")));
    });
  }
  return ready;
}

export async function inspectImage(bytes: Uint8Array, format: Format) {
  await initialize();
  const images = MagickImageCollection.create();
  try {
    images.ping(bytes, new MagickReadSettings({ format: formats[format], backgroundColor: MagickColors.Transparent, font: "Roboto" }));
    if (!images.length) throw new Error("The image contains no frames.");
    const dimensions = images.map(image => {
      const width = Math.max(image.page.width, image.width + Math.max(0, image.page.x));
      const height = Math.max(image.page.height, image.height + Math.max(0, image.page.y));
      return image.orientation >= 5 && image.orientation <= 8 ? { width: height, height: width } : { width, height };
    });
    return {
      width: dimensions.reduce((width, image) => Math.max(width, image.width), 0),
      height: dimensions.reduce((height, image) => Math.max(height, image.height), 0),
      delays: images.map(image => Math.max(0, image.animationDelay * 1000 / (image.animationTicksPerSecond || 100))),
    };
  } finally { images.dispose(); }
}

export async function renderImageFrame(bytes: Uint8Array, format: Format, frame: number) {
  await initialize();
  const settings = new MagickReadSettings({ format: formats[format], backgroundColor: MagickColors.Transparent, frameCount: frame + 1, font: "Roboto" });
  return ImageMagick.readCollection(bytes, settings, images => {
    if (frame >= images.length) throw new Error("The requested image frame does not exist.");
    images.coalesce();
    images[frame].autoOrient();
    images[frame].strip();
    return images[frame].write(MagickFormat.Png, data => Uint8Array.from(data));
  });
}

function gifFrames(bytes: Uint8Array) {
  const frames: Array<{ bytes: Uint8Array; control: Uint8Array; transparent: boolean }> = [];
  let offset = 13 + (bytes[10] & 0x80 ? 3 * (1 << ((bytes[10] & 7) + 1)) : 0);
  const header = bytes.subarray(0, offset);
  let control: Uint8Array = new Uint8Array();
  let transparent = false;
  const skipBlocks = () => {
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (!length) return;
      offset += length;
    }
  };
  while (offset < bytes.length) {
    const start = offset;
    const block = bytes[offset++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = bytes[offset++];
      if (label === 0xf9) transparent = Boolean(bytes[offset + 1] & 1);
      skipBlocks();
      if (label === 0xf9) control = bytes.subarray(start, offset);
    } else if (block === 0x2c) {
      const flags = bytes[offset + 8];
      offset += 9 + (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
      offset++; // LZW minimum code size, followed by image data sub-blocks.
      skipBlocks();
      frames.push({ bytes: bytes.subarray(start, offset), control, transparent });
      transparent = false; control = new Uint8Array();
    } else throw new Error("Invalid GIF block.");
  }
  return { header, frames };
}

/** Decode one patch at a time, retaining only the current canvas and disposal backup. */
export async function createImageDecoder(bytes: Uint8Array, format: Format, width: number, height: number) {
  await initialize();
  const webp: Array<{ bytes: Uint8Array; x: number; y: number; dispose: boolean; replace: boolean }> = [];
  const gif = format === "gif" ? gifFrames(bytes) : undefined;
  // WebP permits an application-defined canvas background. Preserve alpha for
  // the viewer's checkerboard, including rectangles cleared between frames.
  const background = MagickColors.Transparent;
  if (format === "webp") {
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 12; offset + 8 <= input.length;) {
      const kind = input.toString("ascii", offset, offset + 4), length = input.readUInt32LE(offset + 4);
      const data = input.subarray(offset + 8, offset + 8 + length);
      if (data.length !== length) throw new Error("Incomplete WebP animation chunk.");
      if (kind === "ANMF" && length >= 16) {
        const payload = data.subarray(16), header = Buffer.alloc(12), extended = Buffer.alloc(18);
        // ANMF offsets use two-pixel units. Wrap its bitstream as a still WebP,
        // including VP8X so lossy frames with an ALPH chunk retain transparency.
        extended.write("VP8X"); extended.writeUInt32LE(10, 4); extended[8] = 0x10;
        extended.writeUIntLE(data.readUIntLE(6, 3), 12, 3);
        extended.writeUIntLE(data.readUIntLE(9, 3), 15, 3);
        header.write("RIFF"); header.writeUInt32LE(payload.length + extended.length + 4, 4); header.write("WEBP", 8);
        webp.push({ bytes: Buffer.concat([header, extended, payload]), x: data.readUIntLE(0, 3) * 2, y: data.readUIntLE(3, 3) * 2, dispose: Boolean(data[15] & 1), replace: Boolean(data[15] & 2) });
      }
      offset += 8 + length + (length & 1);
    }
  }
  const canvas = MagickImage.create(MagickColors.Transparent, width, height);
  let cursor = -1;
  let previous: { x: number; y: number; width: number; height: number; dispose: number; background: IMagickColor; backup?: Uint8Array } | undefined;
  return {
    pixels: width * height,
    frame(index: number) {
      try {
        if (index < cursor) { canvas.read(MagickColors.Transparent, width, height); cursor = -1; previous = undefined; }
        while (cursor < index) {
          if (previous?.dispose === GifDisposeMethod.Previous && previous.backup) {
            canvas.read(previous.backup, new MagickReadSettings({ format: MagickFormat.Rgba, width, height, depth: 8 }));
          } else if (previous?.dispose === GifDisposeMethod.Background) {
            const area = previous;
            const clear = gif?.frames[cursor + 1]?.transparent ? MagickColors.Transparent : area.background;
            ImageMagick.read(clear, area.width, area.height, patch => canvas.composite(patch, CompositeOperator.Copy, new Point(area.x, area.y)));
          }
          cursor++;
          const webpFrame = webp[cursor];
          const gifFrame = gif?.frames[cursor];
          const frameBytes = gifFrame ? Buffer.concat([gif!.header, gifFrame.control, gifFrame.bytes, Buffer.from([0x3b])]) : webpFrame?.bytes ?? bytes;
          const settings = new MagickReadSettings({ format: formats[format], frameIndex: webpFrame || gifFrame ? 0 : cursor, frameCount: 1, backgroundColor: MagickColors.Transparent, font: "Roboto" });
          ImageMagick.read(frameBytes, settings, patch => {
            const x = webpFrame?.x ?? patch.page.x, y = webpFrame?.y ?? patch.page.y;
            const dispose = webpFrame ? webpFrame.dispose ? GifDisposeMethod.Background : GifDisposeMethod.None : patch.gifDisposeMethod;
            const transparent = gifFrame?.transparent ?? patch.hasAlpha;
            const clear = format === "webp" ? background : transparent ? MagickColors.Transparent : patch.backgroundColor;
            if (cursor === 0) {
              canvas.read(clear, width, height);
              if (!canvas.hasAlpha) canvas.hasAlpha = true;
            }
            const backup = dispose === GifDisposeMethod.Previous
              ? canvas.getPixels(pixels => pixels.toByteArray(0, 0, width, height, "RGBA")!) : undefined;
            canvas.composite(patch, webpFrame?.replace ? CompositeOperator.Copy : CompositeOperator.Over, new Point(x, y));
            previous = { x, y, width: patch.width, height: patch.height, dispose, background: clear, backup };
          });
        }
        canvas.strip();
        return canvas.write(MagickFormat.Png, data => Uint8Array.from(data));
      } catch (error) {
        canvas.read(MagickColors.Transparent, width, height); cursor = -1; previous = undefined;
        throw error;
      }
    },
    dispose() { canvas.dispose(); previous = undefined; },
  };
}
