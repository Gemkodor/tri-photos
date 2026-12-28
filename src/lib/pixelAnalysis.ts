import { decode } from 'fast-png';

/**
 * All the pixel-level math previously done in a hidden WebView's <canvas>
 * (see HashWorker.tsx's history) - moved to plain JS so it survives Android
 * pausing that WebView's own JavaScript the moment the screen locks or the
 * app is backgrounded (a WebView-specific behavior a foreground service
 * can't prevent). Nothing here touches any View, GL surface, or native
 * module tied to the screen being visible - just decoding bytes already
 * produced by expo-image-manipulator (a native, non-WebView resize) and
 * doing arithmetic on the result, so it keeps running under the existing
 * foreground service the same way any other background JS work would.
 */

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_VALUES = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i++) BASE64_VALUES[BASE64_CHARS.charCodeAt(i)] = i;

/** No `atob`/Buffer assumed available - written out so this has zero platform dependency. */
export function base64ToUint8Array(base64: string): Uint8Array {
  const bytes = new Uint8Array(Math.floor((base64.length * 6) / 8));
  let bitBuffer = 0;
  let bitCount = 0;
  let byteIndex = 0;
  for (let i = 0; i < base64.length; i++) {
    const code = base64.charCodeAt(i);
    if (code >= 128) continue;
    const value = BASE64_VALUES[code];
    if (value < 0) continue;
    bitBuffer = (bitBuffer << 6) | value;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes[byteIndex++] = (bitBuffer >> bitCount) & 0xff;
    }
  }
  return bytes.subarray(0, byteIndex);
}

export type DecodedImage = {
  width: number;
  height: number;
  /** Grayscale, one value (0-255) per pixel, row-major - same weights as the old canvas code. */
  gray: Float64Array;
  /** 64 hex chars: a coarse RGB colour histogram (see computeColorSignature). Only for 3+ channel images. */
  colorSig?: string;
};

const HEX = '0123456789abcdef';

/** Decodes a base64 PNG (as produced by expo-image-manipulator) straight to a grayscale pixel array. */
export function decodePngToGrayscale(base64Png: string): DecodedImage {
  const bytes = base64ToUint8Array(base64Png);
  const png = decode(bytes);
  const { width, height, data, channels } = png;
  const gray = new Float64Array(width * height);
  const depthScale = png.depth === 16 ? 255 / 65535 : 1;
  const bins = channels >= 3 ? new Uint32Array(64) : null;
  for (let i = 0; i < width * height; i++) {
    const base = i * channels;
    if (channels >= 3) {
      const r = data[base] * depthScale;
      const g = data[base + 1] * depthScale;
      const b = data[base + 2] * depthScale;
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      // 4 levels per channel -> 64 colour bins
      (bins as Uint32Array)[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)]++;
    } else {
      gray[i] = data[base] * depthScale;
    }
  }
  return { width, height, gray, colorSig: bins ? colorSignature(bins, width * height) : undefined };
}

/**
 * A photo's overall colour make-up as 64 hex characters (one 4-bit value per
 * colour bin: the square root of that bin's share of the image). The
 * shape-based hash can't tell that a close-up of a hand, a face and a full-
 * length shot of the same baby belong together - but they share the same
 * skin tones, clothes and room, and a colour histogram doesn't care how the
 * picture is framed. Comparing two of these (see colorSimilarity in
 * duplicateGroups.ts) is a cosine similarity of the square-rooted shares,
 * i.e. the Bhattacharyya coefficient.
 */
function colorSignature(bins: Uint32Array, pixelCount: number): string {
  let sig = '';
  for (let i = 0; i < 64; i++) {
    const v = Math.min(15, Math.round(Math.sqrt(bins[i] / pixelCount) * 15));
    sig += HEX[v];
  }
  return sig;
}

/**
 * Area-averaged downsample of a grayscale image to `dstW`x`dstH` - a plain-JS
 * stand-in for the smoothing a canvas drawImage() resize used to do for the
 * dHash, so the resulting bits stay as stable across recompression as before
 * (a naive nearest-neighbor pick would be noisier).
 */
export function downsampleGrayscale(
  image: DecodedImage,
  dstW: number,
  dstH: number
): Float64Array {
  const { width: srcW, height: srcH, gray } = image;
  const out = new Float64Array(dstW * dstH);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const y0 = Math.floor(y * yRatio);
    const y1 = Math.max(y0 + 1, Math.min(srcH, Math.floor((y + 1) * yRatio)));
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.floor(x * xRatio);
      const x1 = Math.max(x0 + 1, Math.min(srcW, Math.floor((x + 1) * xRatio)));
      let sum = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          sum += gray[sy * srcW + sx];
          count++;
        }
      }
      out[y * dstW + x] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

/**
 * Difference-hash (dHash) over a 17x16 grayscale grid - identical algorithm
 * to the previous canvas version, see duplicateGroups.ts's HASH_BITS (256)
 * doc comment for why this size was chosen.
 */
export function computeHashBits(hashGray: Float64Array): string {
  let bits = '';
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      bits += hashGray[y * 17 + x] < hashGray[y * 17 + x + 1] ? '1' : '0';
    }
  }
  return bits;
}

// Flat areas produce unstable dHash bits after JPEG compression. Keep the
// actual local brightness too, so near-ties don't hide a resized copy.
export function brightnessSignature(image: DecodedImage): string {
  const grid = downsampleGrayscale(image, 8, 8);
  let signature = '';
  for (const value of grid) {
    const v = Math.round(value);
    signature += HEX[v >> 4] + HEX[v & 15];
  }
  return signature;
}

/**
 * Variance of the Laplacian restricted to a sub-rectangle - same blur-
 * detection math as before, optionally zoomed into a detected face's box.
 * Falls back to the whole image if the given rectangle is degenerate.
 */
export function computeSharpnessInRegion(
  image: DecodedImage,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): number {
  const { width, height, gray } = image;
  let x0 = Math.max(1, Math.ceil(rx) + 1);
  let y0 = Math.max(1, Math.ceil(ry) + 1);
  let x1 = Math.min(width - 2, Math.floor(rx + rw) - 2);
  let y1 = Math.min(height - 2, Math.floor(ry + rh) - 2);
  if (x1 <= x0 || y1 <= y0) {
    x0 = 1;
    y0 = 1;
    x1 = width - 2;
    y1 = height - 2;
  }

  let sum = 0;
  let squares = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      const value = gray[i - 1] + gray[i + 1] + gray[i - width] + gray[i + width] - 4 * gray[i];
      sum += value;
      squares += value * value;
      count++;
    }
  }
  return count ? Math.max(0, squares / count - (sum / count) ** 2) : 0;
}

export type FaceRegion = { x: number; y: number; w: number; h: number };

export function measureSharpness(image: DecodedImage, regions: FaceRegion[]) {
  // Measure each face separately, inside its box. A detailed background
  // between two people should never compensate for an out-of-focus face.
  const scores = regions
    .filter(({ x, y, w, h }) =>
      w >= 12 && h >= 12 && x >= 0 && y >= 0 && x + w <= image.width && y + h <= image.height
    )
    .map(({ x, y, w, h }) =>
      computeSharpnessInRegion(image, x + w * 0.15, y + h * 0.15, w * 0.7, h * 0.65)
    );
  return {
    facesFound: scores.length > 0,
    faceCount: scores.length,
    sharpness: scores.length
      ? Math.min(...scores)
      : computeSharpnessInRegion(image, 0, 0, image.width, image.height),
  };
}
