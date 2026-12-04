import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { CompositeOperator, ImageMagick, initializeImageMagick, MagickColor, MagickFormat, MagickImage, MagickImageCollection, Point } from "@imagemagick/magick-wasm";

let initialized: Promise<void> | undefined;
async function initialize() {
  initialized ??= readFile(fileURLToPath(import.meta.resolve("@imagemagick/magick-wasm/magick.wasm"))).then(bytes => initializeImageMagick(bytes));
  await initialized;
}

export async function raster(color: string, width = 32, height = width, format: "PNG" | "JPEG" | "WEBP" = "PNG") {
  await initialize();
  return ImageMagick.read(new MagickColor(color), width, height, image => {
    image.strip();
    return image.write(format, bytes => Buffer.from(bytes));
  });
}

export async function animation(format: "GIF" | "WEBP", delay: number, colors = ["blue", "green"]) {
  await initialize();
  const images = MagickImageCollection.create();
  try {
    for (const color of colors) {
      const image = MagickImage.create(new MagickColor(color), 8, 8);
      image.settings.setDefine(MagickFormat.WebP, "lossless", true);
      image.animationDelay = delay;
      image.animationTicksPerSecond = 100;
      images.push(image);
    }
    return images.write(format, bytes => Buffer.from(bytes));
  } finally { images.dispose(); }
}

export async function pixel(bytes: Uint8Array) {
  await initialize();
  return ImageMagick.read(bytes, MagickFormat.Png, image => image.getPixels(pixels => Array.from(pixels.toByteArray(0, 0, 1, 1, "RGBA")!)));
}

export async function hasVisiblePixels(bytes: Uint8Array) {
  await initialize();
  return ImageMagick.read(bytes, MagickFormat.Png, image => image.getPixels(pixels =>
    pixels.toByteArray(0, 0, image.width, image.height, "A")!.some(alpha => alpha > 0)));
}

export async function deltaAnimation(format: "GIF" | "WEBP") {
  await initialize();
  const images = MagickImageCollection.create();
  try {
    for (let frame = 0; frame < 3; frame++) {
      const image = MagickImage.create(new MagickColor("transparent"), 32, 32);
      image.backgroundColor = new MagickColor("transparent");
      image.animationDelay = 20;
      ImageMagick.read(new MagickColor("red"), 8, 8, patch => image.composite(patch, CompositeOperator.Over, new Point(frame * 8, 0)));
      ImageMagick.read(new MagickColor("blue"), 1, 1, patch => image.composite(patch, CompositeOperator.Over, new Point(31, 31)));
      images.push(image);
    }
    if (format === "GIF") images.optimize();
    return images.write(format, bytes => Buffer.from(bytes));
  } finally { images.dispose(); }
}

export async function rgba(bytes: Uint8Array) {
  await initialize();
  return ImageMagick.read(bytes, image => image.getPixels(pixels => pixels.toByteArray(0, 0, image.width, image.height, "RGBA")!));
}

export async function disposalTransition() {
  await initialize();
  const images = MagickImageCollection.create();
  try {
    images.push(MagickImage.create(new MagickColor("blue"), 32, 32));
    for (const color of ["red", "green"]) {
      const image = MagickImage.create(new MagickColor("transparent"), 32, 32);
      ImageMagick.read(new MagickColor(color), 8, 8, patch => image.composite(patch, CompositeOperator.Over, new Point(8, 8)));
      images.push(image);
    }
    for (const image of images) { image.gifDisposeMethod = 2; image.animationDelay = 20; }
    return images.write(MagickFormat.Gif, data => Buffer.from(data));
  } finally { images.dispose(); }
}
