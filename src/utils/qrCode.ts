/**
 * 100% Local, Zero-Network ISO/IEC 18004 QR Code SVG Generator.
 *
 * - Supports UTF-8 Byte Mode, Error Correction Level M (15% recovery),
 *   Versions 1–10 (up to 213 UTF-8 bytes — plenty for any deep-link URL).
 * - Pure #000000 modules on pure #ffffff quiet zone (4 modules) with
 *   merged SVG <path> and shape-rendering="crispEdges" for reliable scanning
 *   on mobile screens (Light & Night Mode) and A4 black-and-white printouts.
 * - NEVER calls any external QR API or third-party service.
 */

interface VersionSpecM {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignments: number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level M) + Annex E alignment centers
const VERSION_SPECS_M: VersionSpecM[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignments: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignments: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignments: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignments: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignments: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignments: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignments: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignments: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignments: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignments: [6, 28, 50] }
];

// GF(256) exp/log tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

const gfMul = (a: number, b: number): number => {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
};

const buildRsGenerator = (degree: number): Uint8Array => {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
};

const computeRsRemainder = (data: Uint8Array, ecLen: number): Uint8Array => {
  const gen = buildRsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
};

const utf8Bytes = (text: string): Uint8Array => {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const encoded = unescape(encodeURIComponent(text));
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i += 1) {
    out[i] = encoded.charCodeAt(i) & 0xff;
  }
  return out;
};

const selectVersionM = (byteLen: number): VersionSpecM => {
  for (const spec of VERSION_SPECS_M) {
    const dataCapacityBytes = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const countBits = spec.version <= 9 ? 8 : 16;
    const totalBitsNeeded = 4 + countBits + byteLen * 8;
    if (totalBitsNeeded <= dataCapacityBytes * 8) {
      return spec;
    }
  }
  return VERSION_SPECS_M[VERSION_SPECS_M.length - 1];
};

const encodeCodewords = (bytes: Uint8Array, spec: VersionSpecM): Uint8Array => {
  const dataCapBytes = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const countBits = spec.version <= 9 ? 8 : 16;
  const maxBytes = Math.floor((dataCapBytes * 8 - 4 - countBits) / 8);
  const payload = bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode (0100)
  pushBits(0b0100, 4);
  // Character count indicator
  pushBits(payload.length, countBits);
  // Payload bytes
  for (let i = 0; i < payload.length; i += 1) {
    pushBits(payload[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const capBits = dataCapBytes * 8;
  const termLen = Math.min(4, capBits - bits.length);
  pushBits(0, termLen);
  // Byte-align with 0 bits
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  // Pack bits into data codewords
  const dataCodewords = new Uint8Array(dataCapBytes);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | (bits[i + j] || 0);
    }
    dataCodewords[byteIdx++] = b;
  }

  // Pad codewords alternating 0xEC, 0x11
  let padToggle = true;
  while (byteIdx < dataCapBytes) {
    dataCodewords[byteIdx++] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into RS blocks & compute EC codewords
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.g1Blocks; b += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g1Data);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
    offset += spec.g1Data;
  }
  for (let b = 0; b < spec.g2Blocks; b += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g2Data);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
    offset += spec.g2Data;
  }

  // Interleave data codewords, then EC codewords
  const result = new Uint8Array(spec.totalCodewords);
  let outIdx = 0;
  const maxDataBlockLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataBlockLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) {
        result[outIdx++] = dataBlocks[b][i];
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      result[outIdx++] = ecBlocks[b][i];
    }
  }
  return result;
};

const computeFormatBitsM = (maskPattern: number): number => {
  // ECC Level M indicator = 00
  const data = (0b00 << 3) | (maskPattern & 0x7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
};

const computeVersionBits = (version: number): number => {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1f25 << (i - 12);
    }
  }
  return (version << 12) | rem;
};

const applyMaskBit = (mask: number, r: number, c: number): boolean => {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
};

const evaluatePenalty = (grid: boolean[][]): number => {
  const n = grid.length;
  let penalty = 0;

  // Rule 1: runs of >= 5 same-color modules in rows and columns
  for (let r = 0; r < n; r += 1) {
    let runColor = grid[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (grid[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = grid[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (grid[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const matchFinderPattern = (seq: boolean[]): number => {
    let hits = 0;
    for (let i = 0; i <= seq.length - 11; i += 1) {
      const p1 =
        seq[i] &&
        !seq[i + 1] &&
        seq[i + 2] &&
        seq[i + 3] &&
        seq[i + 4] &&
        !seq[i + 5] &&
        seq[i + 6] &&
        !seq[i + 7] &&
        !seq[i + 8] &&
        !seq[i + 9] &&
        !seq[i + 10];
      const p2 =
        !seq[i] &&
        !seq[i + 1] &&
        !seq[i + 2] &&
        !seq[i + 3] &&
        seq[i + 4] &&
        !seq[i + 5] &&
        seq[i + 6] &&
        seq[i + 7] &&
        seq[i + 8] &&
        !seq[i + 9] &&
        seq[i + 10];
      if (p1 || p2) hits += 40;
    }
    return hits;
  };
  for (let r = 0; r < n; r += 1) {
    penalty += matchFinderPattern(grid[r]);
  }
  const colArr = new Array<boolean>(n);
  for (let c = 0; c < n; c += 1) {
    for (let r = 0; r < n; r += 1) colArr[r] = grid[r][c];
    penalty += matchFinderPattern(colArr);
  }

  // Rule 4: balance of dark modules
  let darkCount = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (grid[r][c]) darkCount += 1;
    }
  }
  const pct = (darkCount * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
};

/**
 * Generates an ISO/IEC 18004 standard QR matrix (`boolean[size][size]`, true = black module).
 */
export const generateQrMatrix = (text: string): boolean[][] => {
  const bytes = utf8Bytes(String(text || ''));
  const spec = selectVersionM(bytes.length);
  const codewords = encodeCodewords(bytes, spec);
  const size = spec.version * 4 + 17;

  const baseGrid: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseGrid[r][c] = dark;
    isFunc[r][c] = true;
  };

  // 1) Finder patterns + 1-module white separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inInner));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 2) Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // 3) Alignment patterns
  const centers = spec.alignments;
  for (const rCenter of centers) {
    for (const cCenter of centers) {
      // Skip overlaps with the three finder patterns
      if (
        (rCenter <= 8 && cCenter <= 8) ||
        (rCenter <= 8 && cCenter >= size - 9) ||
        (rCenter >= size - 9 && cCenter <= 8)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(rCenter + dr, cCenter + dc, dist !== 1);
        }
      }
    }
  }

  // 4) Reserve format info areas & fixed dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunc(size - 1 - i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // 5) Version info (Versions >= 7)
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const dark = Boolean((vBits >>> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // 6) Place interleaved data + EC bitstream in zigzag strips
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = rightCol - dx;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          dark = Boolean((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1);
          bitIndex += 1;
        }
        baseGrid[r][c] = dark;
      }
    }
    upward = !upward;
  }

  const writeFormat = (grid: boolean[][], maskPattern: number) => {
    const fBits = computeFormatBitsM(maskPattern);
    // Copy 1 (around top-left)
    for (let i = 0; i <= 5; i += 1) {
      grid[8][i] = Boolean((fBits >>> (14 - i)) & 1);
    }
    grid[8][7] = Boolean((fBits >>> 8) & 1);
    grid[8][8] = Boolean((fBits >>> 7) & 1);
    grid[7][8] = Boolean((fBits >>> 6) & 1);
    for (let i = 9; i < 15; i += 1) {
      grid[14 - i][8] = Boolean((fBits >>> (14 - i)) & 1);
    }
    // Copy 2 (bottom-left & top-right)
    for (let i = 0; i < 7; i += 1) {
      grid[size - 1 - i][8] = Boolean((fBits >>> (14 - i)) & 1);
    }
    for (let i = 7; i < 15; i += 1) {
      grid[8][size - 15 + i] = Boolean((fBits >>> (14 - i)) & 1);
    }
  };

  // 7) Evaluate all 8 mask patterns and pick lowest penalty
  let bestGrid: boolean[][] = baseGrid;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate: boolean[][] = Array.from({ length: size }, (_, r) =>
      Array.from({ length: size }, (_, c) =>
        isFunc[r][c] ? baseGrid[r][c] : baseGrid[r][c] !== applyMaskBit(mask, r, c)
      )
    );
    writeFormat(candidate, mask);
    const score = evaluatePenalty(candidate);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
};

/**
 * Builds a department-aware, permission-gated deep-link URL for a garment model.
 * Defaults to `unified_cards` for backwards compatibility.
 */
export const buildModelQrUrl = (
  modelId: number | string,
  targetTab: string = 'unified_cards'
): string => {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const cleanTab = encodeURIComponent(String(targetTab || 'unified_cards').trim() || 'unified_cards');
  const cleanId = encodeURIComponent(String(modelId ?? '').trim());
  return `${origin}/?tab=${cleanTab}&model_id=${cleanId}`;
};

/**
 * Generates crisp pure black-on-white SVG markup (`#000000` on `#ffffff` with 4-module quiet zone),
 * safe for React rendering and standalone A4 HTML print windows. Zero external network calls.
 */
export const generateQrSvgMarkup = (text: string, size = 128): string => {
  const matrix = generateQrMatrix(text);
  const quiet = 4;
  const dim = matrix.length + quiet * 2;
  const px = Math.max(32, Math.round(Number(size) || 128));

  // Merge contiguous horizontal dark runs into a single <path> for crisp edges and compact SVG
  const pathParts: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r];
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < row.length && row[c]) c += 1;
      const run = c - start;
      pathParts.push(`M${start + quiet},${r + quiet}h${run}v1h-${run}z`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QR Code" style="display:block;background:#ffffff;"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${pathParts.join('')}" fill="#000000"/></svg>`;
};
