import "server-only";

import sharp, { type Metadata } from "sharp";

/**
 * Agency logo normalisation (P0-E9-4A.3-R1).
 *
 * The original upload is never stored. It is:
 *   1. size-checked (≤ 2 MB) and identified by its FILE SIGNATURE only
 *      (PNG, JPEG or WebP): SVG, GIF, HEIC, TIFF and anything executable are
 *      refused before any decoder runs, whatever the name or declared type;
 *   2. header-read and bounded BEFORE decoding (≤ 4096 px a side, ≤ 16.7 MP,
 *      one frame), and decoded with a pixel limit, so a decompression bomb is
 *      refused instead of expanded;
 *   3. re-encoded from decoded pixels to a PNG of at most 600 × 300 px. No
 *      EXIF, XMP, ICC, text or other metadata survives the re-encode.
 * The database re-verifies the PNG structure itself (recruitment_png_ok).
 */

export const LOGO_MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const LOGO_MAX_STORED_BYTES = 512 * 1024;
const MAX_INPUT_SIDE = 4096;
const MAX_INPUT_PIXELS = 4096 * 4096;
const MIN_INPUT_SIDE = 32;
const MAX_ASPECT = 8;
const OUTPUT_WIDTH = 600;
const OUTPUT_HEIGHT = 300;

export type LogoFormat = "png" | "jpeg" | "webp";

export type LogoRejection =
  | "empty"
  | "too_large"
  | "unsupported_type"
  | "undecodable"
  | "too_many_pixels"
  | "too_small"
  | "bad_proportions"
  | "animated";

export type ProcessedLogo = { png: Buffer; width: number; height: number };

export class LogoError extends Error {
  constructor(readonly reason: LogoRejection) {
    super(`logo rejected: ${reason}`);
    this.name = "LogoError";
  }
}

/** The format named by the file's leading bytes, or null. */
export function logoFormatOf(bytes: Uint8Array): LogoFormat | null {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (bytes.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (bytes.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
    return "webp";
  return null;
}

export const LOGO_REJECTION_MESSAGES: Record<LogoRejection, string> = {
  empty: "Choose an image file.",
  too_large: "The logo must be 2 MB or smaller.",
  unsupported_type: "Use a PNG, JPEG or WebP image. SVG and other formats are not accepted.",
  undecodable: "This image could not be read. Export it again as PNG or JPEG.",
  too_many_pixels: "The image is too large. Use one no bigger than 4096 × 4096 pixels.",
  too_small: "The image is too small. Use one at least 32 pixels on each side.",
  bad_proportions: "The logo is too narrow or too tall. Keep it within 8 : 1.",
  animated: "Animated images are not accepted.",
};

export async function processLogo(input: Uint8Array): Promise<ProcessedLogo> {
  if (input.byteLength === 0) throw new LogoError("empty");
  if (input.byteLength > LOGO_MAX_UPLOAD_BYTES) throw new LogoError("too_large");
  const format = logoFormatOf(input);
  if (!format) throw new LogoError("unsupported_type");

  const options = { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", animated: false } as const;
  let metadata: Metadata;
  try {
    // Reads the header only; nothing is decoded yet.
    metadata = await sharp(input, options).metadata();
  } catch {
    throw new LogoError("undecodable");
  }
  // The decoder must agree with the signature (no polyglot or mislabelled input).
  if (metadata.format !== format) throw new LogoError("unsupported_type");
  if ((metadata.pages ?? 1) > 1) throw new LogoError("animated");
  const { width, height } = metadata;
  if (!width || !height) throw new LogoError("undecodable");
  if (width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE || width * height > MAX_INPUT_PIXELS)
    throw new LogoError("too_many_pixels");
  if (width < MIN_INPUT_SIDE || height < MIN_INPUT_SIDE) throw new LogoError("too_small");
  if (Math.max(width / height, height / width) > MAX_ASPECT) throw new LogoError("bad_proportions");

  try {
    const pipeline = sharp(input, options)
      .rotate() // apply EXIF orientation to the pixels, then drop all metadata
      .resize(OUTPUT_WIDTH, OUTPUT_HEIGHT, { fit: "inside", withoutEnlargement: true });
    let { data, info } = await pipeline
      .clone()
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer({ resolveWithObject: true });
    if (data.byteLength > LOGO_MAX_STORED_BYTES) {
      ({ data, info } = await pipeline
        .clone()
        .png({ palette: true, quality: 90, compressionLevel: 9 })
        .toBuffer({ resolveWithObject: true }));
    }
    if (data.byteLength > LOGO_MAX_STORED_BYTES) throw new LogoError("too_large");
    return { png: data, width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof LogoError) throw error;
    throw new LogoError("undecodable");
  }
}
