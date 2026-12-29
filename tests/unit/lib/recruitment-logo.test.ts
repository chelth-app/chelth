import { crc32 } from "node:zlib";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  LOGO_MAX_STORED_BYTES,
  LOGO_MAX_UPLOAD_BYTES,
  LogoError,
  logoFormatOf,
  processLogo,
} from "@/lib/images/logo";

/*
 * Agency logo normalisation (P0-E9-4A.3-R1): signature-first identification,
 * bounded decoding and a metadata-free PNG re-encode.
 */

function solid(width: number, height: number) {
  return sharp({
    create: { width, height, channels: 4, background: { r: 15, g: 76, b: 92, alpha: 1 } },
  });
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

/** Inserts a chunk right after IHDR (8-byte signature + 25-byte IHDR). */
function withChunk(png: Buffer, type: string, data: Buffer): Buffer {
  return Buffer.concat([png.subarray(0, 33), chunk(type, data), png.subarray(33)]);
}

function chunkTypes(png: Buffer): string[] {
  const types: string[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    types.push(png.toString("latin1", offset + 4, offset + 8));
    offset += 12 + length;
  }
  return types;
}

async function rejection(input: Uint8Array): Promise<string> {
  try {
    await processLogo(input);
  } catch (error) {
    if (error instanceof LogoError) return error.reason;
    throw error;
  }
  throw new Error("expected the logo to be refused");
}

describe("logo file signatures", () => {
  it("identifies PNG, JPEG and WebP by their leading bytes only", async () => {
    expect(logoFormatOf(await solid(40, 40).png().toBuffer())).toBe("png");
    expect(logoFormatOf(await solid(40, 40).jpeg().toBuffer())).toBe("jpeg");
    expect(logoFormatOf(await solid(40, 40).webp().toBuffer())).toBe("webp");
  });

  it("does not recognise SVG, GIF, PDF or executables", async () => {
    expect(logoFormatOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(logoFormatOf(await solid(40, 40).gif().toBuffer())).toBeNull();
    expect(logoFormatOf(Buffer.from("%PDF-1.7\n"))).toBeNull();
    expect(logoFormatOf(Buffer.from([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // PE "MZ"
    expect(logoFormatOf(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBeNull(); // ELF
  });
});

describe("processLogo", () => {
  it("re-encodes a JPEG as a bounded PNG", async () => {
    const result = await processLogo(await solid(1200, 400).jpeg().toBuffer());
    expect(logoFormatOf(result.png)).toBe("png");
    expect(result.width).toBeLessThanOrEqual(600);
    expect(result.height).toBeLessThanOrEqual(300);
    expect(result.png.byteLength).toBeLessThanOrEqual(LOGO_MAX_STORED_BYTES);
    const meta = await sharp(result.png).metadata();
    expect([meta.width, meta.height]).toEqual([result.width, result.height]);
  });

  it("never enlarges a small logo", async () => {
    const result = await processLogo(await solid(64, 48).png().toBuffer());
    expect([result.width, result.height]).toEqual([64, 48]);
  });

  it("strips EXIF (including location) from a JPEG", async () => {
    const marker = "Fictional Location 30.2672N";
    const input = await solid(200, 100)
      .jpeg()
      .withExif({ IFD0: { ImageDescription: marker, Copyright: marker } })
      .toBuffer();
    expect(input.includes(Buffer.from(marker))).toBe(true);
    const result = await processLogo(input);
    expect(result.png.includes(Buffer.from(marker))).toBe(false);
    const meta = await sharp(result.png).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  });

  it("strips text and other ancillary chunks from a PNG", async () => {
    const marker = "author=Fictional Person";
    const input = withChunk(
      await solid(120, 60).png().toBuffer(),
      "tEXt",
      Buffer.from(`Comment\0${marker}`, "latin1"),
    );
    expect(chunkTypes(input)).toContain("tEXt");
    const result = await processLogo(input);
    expect(result.png.includes(Buffer.from(marker))).toBe(false);
    // Only the chunks the database allow-list accepts remain.
    for (const type of chunkTypes(result.png)) {
      expect(["IHDR", "PLTE", "tRNS", "pHYs", "IDAT", "IEND"]).toContain(type);
    }
  });

  it("refuses SVG before any decoder runs (even when it is named .png)", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>',
    );
    expect(await rejection(svg)).toBe("unsupported_type");
  });

  it("refuses GIF and executables", async () => {
    expect(await rejection(await solid(40, 40).gif().toBuffer())).toBe("unsupported_type");
    expect(await rejection(Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)]))).toBe(
      "unsupported_type",
    );
  });

  it("refuses a polyglot whose signature disagrees with its content", async () => {
    // PNG magic followed by JPEG content: the decoder does not see a PNG.
    const jpeg = await solid(64, 64).jpeg().toBuffer();
    const polyglot = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      jpeg,
    ]);
    expect(["unsupported_type", "undecodable"]).toContain(await rejection(polyglot));
  });

  it("refuses a decompression bomb from its header, without decoding it", async () => {
    // A valid IHDR declaring 60000 × 60000 px with a tiny body.
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(60000, 0);
    ihdr.writeUInt32BE(60000, 4);
    ihdr.set([8, 6, 0, 0, 0], 8);
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    expect(["too_many_pixels", "undecodable"]).toContain(await rejection(bomb));
  });

  it("refuses images over 4096 px a side", async () => {
    expect(await rejection(await solid(4097, 64).png().toBuffer())).toBe("too_many_pixels");
  });

  it("refuses tiny and extreme-proportion images", async () => {
    expect(await rejection(await solid(20, 20).png().toBuffer())).toBe("too_small");
    expect(await rejection(await solid(900, 100).png().toBuffer())).toBe("bad_proportions");
  });

  it("refuses animated images", async () => {
    const frame = (background: string) =>
      sharp({ create: { width: 40, height: 80, channels: 4, background } })
        .png()
        .toBuffer();
    const animated = await sharp([await frame("#0f4c5c"), await frame("#126b67")], {
      join: { animated: true },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(2);
    expect(await rejection(animated)).toBe("animated");
  });

  it("refuses empty, truncated and oversized input", async () => {
    expect(await rejection(new Uint8Array())).toBe("empty");
    const png = await solid(64, 64).png().toBuffer();
    expect(await rejection(png.subarray(0, 40))).toBe("undecodable");
    const huge = new Uint8Array(LOGO_MAX_UPLOAD_BYTES + 1);
    huge.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(await rejection(huge)).toBe("too_large");
  });
});
