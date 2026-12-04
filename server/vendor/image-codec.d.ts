type ImageFormat = "png" | "jpeg" | "gif" | "webp" | "svg";
export function inspectImage(bytes: Uint8Array, format: ImageFormat): Promise<{ width: number; height: number; delays: number[] }>;
export function renderImageFrame(bytes: Uint8Array, format: ImageFormat, frame: number): Promise<Uint8Array>;
export interface ImageDecoder {
  readonly pixels: number;
  frame(index: number): Uint8Array;
  dispose(): void;
}
export function createImageDecoder(bytes: Uint8Array, format: ImageFormat, width: number, height: number): Promise<ImageDecoder>;
