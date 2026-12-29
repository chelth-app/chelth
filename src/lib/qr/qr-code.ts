/**
 * Minimal, dependency-free QR Code encoder (ISO/IEC 18004), used for the
 * agency recruitment page link (P0-E9-4A.3). Generated locally: no applicant
 * or agency data ever leaves Chelth for an external QR service.
 *
 * Scope: byte mode, error-correction level M, versions 1–10 (up to 213 bytes,
 * ample for a URL), automatic mask selection. The construction follows the
 * standard closely (finder / timing / alignment patterns, BCH-coded format and
 * version information, Reed–Solomon over GF(256) with 0x11D, block
 * interleaving, zig-zag placement and the four penalty rules).
 */

/** Version → [total codewords, EC codewords per block, number of blocks] at level M. */
const VERSION_TABLE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [26, 10, 1],
  [44, 16, 1],
  [70, 26, 1],
  [100, 18, 2],
  [134, 24, 2],
  [172, 16, 4],
  [196, 18, 4],
  [242, 22, 4],
  [292, 22, 5],
  [346, 26, 5],
];

const ALIGNMENT_POSITIONS: readonly (readonly number[])[] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const MAX_VERSION = 10;
/** Format bits of error-correction level M. */
const ECL_M_FORMAT_BITS = 0;

export type QrMatrix = { size: number; modules: boolean[][]; version: number; mask: number };

// -----------------------------------------------------------------------------
// Reed–Solomon over GF(2^8)
// -----------------------------------------------------------------------------
function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

export function reedSolomonDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < result.length; j += 1) {
      result[j] = gfMultiply(result[j] ?? 0, root);
      if (j + 1 < result.length) result[j] = (result[j] ?? 0) ^ (result[j + 1] ?? 0);
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

export function reedSolomonRemainder(
  data: readonly number[],
  divisor: readonly number[],
): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    divisor.forEach((coefficient, index) => {
      result[index] = (result[index] ?? 0) ^ gfMultiply(coefficient, factor);
    });
  }
  return result;
}

// -----------------------------------------------------------------------------
// Data encoding
// -----------------------------------------------------------------------------
function dataCodewordCapacity(version: number): number {
  const [total, ecPerBlock, blocks] = VERSION_TABLE[version] ?? [0, 0, 0];
  return total - ecPerBlock * blocks;
}

function chooseVersion(byteLength: number): number {
  for (let version = 1; version <= MAX_VERSION; version += 1) {
    const countBits = version <= 9 ? 8 : 16;
    if (4 + countBits + byteLength * 8 <= dataCodewordCapacity(version) * 8) return version;
  }
  throw new RangeError("QR payload too long");
}

function encodeData(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);

  const capacityBits = dataCodewordCapacity(version) * 8;
  push(0, Math.min(4, capacityBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  }
  for (let pad = 0xec; codewords.length < dataCodewordCapacity(version); pad ^= 0xec ^ 0x11) {
    codewords.push(pad);
  }
  return codewords;
}

function addErrorCorrection(data: readonly number[], version: number): number[] {
  const [total, ecPerBlock, numBlocks] = VERSION_TABLE[version] ?? [0, 0, 0];
  const numShortBlocks = numBlocks - (total % numBlocks);
  const shortBlockLength = Math.floor(total / numBlocks);
  const divisor = reedSolomonDivisor(ecPerBlock);

  const blocks: number[][] = [];
  for (let i = 0, offset = 0; i < numBlocks; i += 1) {
    const length = shortBlockLength - ecPerBlock + (i < numShortBlocks ? 0 : 1);
    const block = data.slice(offset, offset + length);
    offset += length;
    const ecc = reedSolomonRemainder(block, divisor);
    if (i < numShortBlocks) block.push(0);
    blocks.push([...block, ...ecc]);
  }

  const result: number[] = [];
  const blockLength = blocks[0]?.length ?? 0;
  for (let i = 0; i < blockLength; i += 1) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLength - ecPerBlock || j >= numShortBlocks) result.push(block[i] ?? 0);
    });
  }
  return result;
}

// -----------------------------------------------------------------------------
// Matrix construction
// -----------------------------------------------------------------------------
class Builder {
  readonly size: number;
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];

  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () =>
      new Array<boolean>(this.size).fill(false),
    );
    this.isFunction = Array.from({ length: this.size }, () =>
      new Array<boolean>(this.size).fill(false),
    );
  }

  setFunction(x: number, y: number, dark: boolean) {
    const row = this.modules[y];
    const flags = this.isFunction[y];
    if (!row || !flags) return;
    row[x] = dark;
    flags[x] = true;
  }

  drawFunctionPatterns() {
    for (let i = 0; i < this.size; i += 1) {
      this.setFunction(6, i, i % 2 === 0);
      this.setFunction(i, 6, i % 2 === 0);
    }
    this.drawFinder(3, 3);
    this.drawFinder(this.size - 4, 3);
    this.drawFinder(3, this.size - 4);

    const positions = ALIGNMENT_POSITIONS[this.version] ?? [];
    const last = positions.length - 1;
    positions.forEach((x, i) => {
      positions.forEach((y, j) => {
        const corner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
        if (!corner) this.drawAlignment(x, y);
      });
    });

    this.drawFormatBits(0);
    this.drawVersion();
  }

  drawFinder(x: number, y: number) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < this.size && yy >= 0 && yy < this.size) {
          this.setFunction(xx, yy, distance !== 2 && distance !== 4);
        }
      }
    }
  }

  drawAlignment(x: number, y: number) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        this.setFunction(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  drawFormatBits(mask: number) {
    const data = (ECL_M_FORMAT_BITS << 3) | mask;
    let remainder = data;
    for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) !== 0;

    for (let i = 0; i <= 5; i += 1) this.setFunction(8, i, bit(i));
    this.setFunction(8, 7, bit(6));
    this.setFunction(8, 8, bit(7));
    this.setFunction(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) this.setFunction(14 - i, 8, bit(i));

    for (let i = 0; i < 8; i += 1) this.setFunction(this.size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) this.setFunction(8, this.size - 15 + i, bit(i));
    this.setFunction(8, this.size - 8, true);
  }

  drawVersion() {
    if (this.version < 7) return;
    let remainder = this.version;
    for (let i = 0; i < 12; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = (this.version << 12) | remainder;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.setFunction(a, b, dark);
      this.setFunction(b, a, dark);
    }
  }

  drawCodewords(codewords: readonly number[]) {
    let index = 0;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vertical = 0; vertical < this.size; vertical += 1) {
        for (let j = 0; j < 2; j += 1) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? this.size - 1 - vertical : vertical;
          const row = this.modules[y];
          if (row && !this.isFunction[y]?.[x] && index < codewords.length * 8) {
            row[x] = (((codewords[index >>> 3] ?? 0) >>> (7 - (index & 7))) & 1) !== 0;
            index += 1;
          }
        }
      }
    }
  }

  applyMask(mask: number) {
    for (let y = 0; y < this.size; y += 1) {
      for (let x = 0; x < this.size; x += 1) {
        if (this.isFunction[y]?.[x]) continue;
        let invert: boolean;
        switch (mask) {
          case 0:
            invert = (x + y) % 2 === 0;
            break;
          case 1:
            invert = y % 2 === 0;
            break;
          case 2:
            invert = x % 3 === 0;
            break;
          case 3:
            invert = (x + y) % 3 === 0;
            break;
          case 4:
            invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
            break;
          case 5:
            invert = ((x * y) % 2) + ((x * y) % 3) === 0;
            break;
          case 6:
            invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
            break;
          default:
            invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
        }
        const row = this.modules[y];
        if (row && invert) row[x] = !row[x];
      }
    }
  }

  penalty(): number {
    const size = this.size;
    const at = (x: number, y: number) => this.modules[y]?.[x] ?? false;
    let score = 0;

    // N1: runs of five or more same-colour modules in a row / column.
    for (let pass = 0; pass < 2; pass += 1) {
      for (let a = 0; a < size; a += 1) {
        let run = 1;
        for (let b = 1; b < size; b += 1) {
          const same = pass === 0 ? at(b, a) === at(b - 1, a) : at(a, b) === at(a, b - 1);
          if (same) {
            run += 1;
          } else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
    }

    // N2: 2×2 blocks of one colour.
    for (let y = 0; y < size - 1; y += 1) {
      for (let x = 0; x < size - 1; x += 1) {
        const colour = at(x, y);
        if (colour === at(x + 1, y) && colour === at(x, y + 1) && colour === at(x + 1, y + 1)) {
          score += 3;
        }
      }
    }

    // N3: finder-like 1:1:3:1:1 patterns with four light modules on a side.
    const pattern = [true, false, true, true, true, false, true];
    const matches = (get: (i: number) => boolean, start: number) => {
      if (!pattern.every((dark, i) => get(start + i) === dark)) return false;
      const lightRun = (from: number) =>
        [0, 1, 2, 3].every((i) => {
          const position = from + i;
          return position < 0 || position >= size || !get(position);
        });
      return lightRun(start - 4) || lightRun(start + 7);
    };
    for (let a = 0; a < size; a += 1) {
      for (let start = 0; start + 7 <= size; start += 1) {
        if (matches((i) => at(i, a), start)) score += 40;
        if (matches((i) => at(a, i), start)) score += 40;
      }
    }

    // N4: dark/light balance.
    let dark = 0;
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (at(x, y)) dark += 1;
    const total = size * size;
    const deviation = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    score += Math.max(0, deviation) * 10;
    return score;
  }
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const codewords = addErrorCorrection(encodeData(bytes, version), version);

  let best: QrMatrix | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const builder = new Builder(version);
    builder.drawFunctionPatterns();
    builder.drawCodewords(codewords);
    builder.applyMask(mask);
    builder.drawFormatBits(mask);
    const score = builder.penalty();
    if (score < bestScore) {
      bestScore = score;
      best = { size: builder.size, modules: builder.modules, version, mask };
    }
  }
  if (!best) throw new Error("QR encoding failed");
  return best;
}

/** One SVG path for every dark module, with the standard 4-module quiet zone. */
export function qrSvgPath(matrix: QrMatrix, quietZone = 4): string {
  const parts: string[] = [];
  matrix.modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) parts.push(`M${x + quietZone} ${y + quietZone}h1v1h-1z`);
    });
  });
  return parts.join("");
}

export function qrSvg(text: string, options: { quietZone?: number; title?: string } = {}): string {
  const quietZone = options.quietZone ?? 4;
  const matrix = encodeQr(text);
  const dimension = matrix.size + quietZone * 2;
  const title = options.title
    ? `<title>${options.title.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</title>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dimension} ${dimension}" shape-rendering="crispEdges">${title}<rect width="${dimension}" height="${dimension}" fill="#ffffff"/><path fill="#0c1e46" d="${qrSvgPath(matrix, quietZone)}"/></svg>`;
}
