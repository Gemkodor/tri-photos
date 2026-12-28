import { File, FileMode } from 'expo-file-system';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { FACE_DETECT_SIZE, type HashWorkerHandle } from '../components/HashWorker';
import type { ImageFile } from './imageFiles';
import { extractJpegTimestamp, extractTimestampFromName } from './photoTimestamp';
import {
  computeHashBits,
  brightnessSignature,
  measureSharpness,
  decodePngToGrayscale,
  downsampleGrayscale,
} from './pixelAnalysis';

/** Plain hash grid size (17x16 -> 256 dHash bits, see duplicateGroups.ts's HASH_BITS). */
const HASH_GRID_WIDTH = 17;
const HASH_GRID_HEIGHT = 16;

export type HashedPhoto = {
  uri: string;
  name: string;
  /** Folder the file lives in, e.g. "Pictures/Vacances". */
  folderPath: string;
  /** Size in bytes of the file, used as a rough "which copy is better" hint. */
  sizeBytes: number | null;
  /** Original pixel dimensions, when available. */
  width: number | null;
  height: number | null;
  /** 256-bit dHash, as a string of '0'/'1' characters. */
  hash: string;
  /** Higher means sharper - only meaningful relative to other photos in the same group. */
  sharpness: number;
  /** True when sharpness was measured on a detected face rather than the whole photo. */
  facesFound: boolean;
  /** Camera time or a best-effort estimate from the name, in epoch ms. */
  capturedAt: number | null;
  /** Coarse colour histogram (see pixelAnalysis.ts) - lets similar-looking photos with different framing be grouped. Missing on analyses from before it existed. */
  colorSig?: string;
  brightnessSig?: string;
  modifiedAt?: number;
  faceCount?: number;
  faceCheckSkipped?: boolean;
};

export type HashPhotoResult = { photo: HashedPhoto | null; error: string | null };

export function albumPhoto(file: ImageFile): HashedPhoto {
  return {
    ...file, sizeBytes: null, width: null, height: null,
    hash: '', sharpness: 0, facesFound: false,
    capturedAt: extractTimestampFromName(file.name),
  };
}

// Read the granted document directly. Size alone is not a cache key (an
// edited file can still have exactly the same length).
function metadata(uri: string) {
  try {
    const info = new File(uri).info();
    if (info.exists && info.size && info.size > 0) {
      return { sizeBytes: info.size, modifiedAt: info.modificationTime || undefined };
    }
  } catch {
    // Older document providers can lack metadata.
  }
  return null;
}

function cameraTime(photo: ImageFile): number | null {
  if (!/\.jpe?g$/i.test(photo.name)) return null;
  try {
    const handle = new File(photo.uri).open(FileMode.ReadOnly);
    try {
      return extractJpegTimestamp(handle.readBytes(64 * 1024));
    } finally {
      handle.close();
    }
  } catch {
    return null;
  }
}

async function renderPreview(uri: string, needSharpness: boolean, scaled = true) {
  // On Android a full camera image can occupy tens of MB when decoded.
  // Request a bounded decode for the broad, multi-folder pass. For moments,
  // reuse one context to get both original dimensions and the face preview.
  const small = !needSharpness && scaled
    ? await Image.loadAsync(uri, { maxWidth: 384, maxHeight: 384 })
    : null;
  try {
    const context = ImageManipulator.manipulate(small ?? uri);
    try {
      let width: number | null = null;
      let height: number | null = null;
      if (needSharpness) {
        const original = await context.renderAsync();
        width = original.width;
        height = original.height;
        original.release();
      }
      const size = width && height
        ? (width > height ? { width: FACE_DETECT_SIZE } : { height: FACE_DETECT_SIZE })
        : { width: HASH_GRID_WIDTH * 6, height: HASH_GRID_HEIGHT * 6 };
      const rendered = await context.resize(size).renderAsync();
      try {
        const saved = await rendered.saveAsync({ format: SaveFormat.PNG, base64: true });
        try {
          if (!saved.base64) throw new Error('Miniature indisponible');
          return { base64: saved.base64, width, height };
        } finally {
          // saveAsync creates a cache file even with base64 enabled.
          await FileSystem.deleteAsync(saved.uri, { idempotent: true }).catch(() => {});
        }
      } finally {
        rendered.release();
      }
    } finally {
      context.release();
    }
  } finally {
    small?.release();
  }
}

export async function hashPhoto(
  photo: ImageFile,
  worker: HashWorkerHandle | null,
  cached?: HashedPhoto
): Promise<HashPhotoResult> {
  const info = metadata(photo.uri);
  if (!worker && info?.modifiedAt && cached?.uri === photo.uri && cached.modifiedAt === info.modifiedAt &&
      cached.sizeBytes === info.sizeBytes && cached.brightnessSig) {
    return { photo: cached, error: null };
  }

  let sizeBytes = info?.sizeBytes ?? null;
  try {
    let preview;
    try {
      // The image loader can keep a decoded bitmap for a URL. An existing
      // stale record means the document may have changed at the same URI.
      preview = await renderPreview(photo.uri, !!worker, !cached);
    } catch {
      // Some providers and animated formats cannot be decoded as a shared
      // image. Retry through the original file-based path only for those.
      if (!FileSystem.cacheDirectory) throw new Error('Stockage temporaire indisponible');
      const local = FileSystem.cacheDirectory + 'tri-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      try {
        await FileSystem.copyAsync({ from: photo.uri, to: local });
        const localInfo = await FileSystem.getInfoAsync(local);
        if (localInfo.exists) sizeBytes = localInfo.size;
        preview = await renderPreview(local, !!worker, false);
      } finally {
        await FileSystem.deleteAsync(local, { idempotent: true }).catch(() => {});
      }
    }
    if (!sizeBytes) {
      const fallback = await FileSystem.getInfoAsync(photo.uri).catch(() => null);
      if (fallback?.exists) sizeBytes = fallback.size || null;
    }
    const { base64, width, height } = preview;
    const faces = worker?.detectFace(base64);
    const decoded = decodePngToGrayscale(base64);
    const hash = computeHashBits(downsampleGrayscale(decoded, HASH_GRID_WIDTH, HASH_GRID_HEIGHT));
    const file = albumPhoto(photo);
    if (worker) file.capturedAt = cameraTime(photo) ?? file.capturedAt;
    const regions = await faces;
    const metrics = worker ? measureSharpness(decoded, regions ?? []) : null;
    return {
      photo: {
        ...file,
        width, height, sizeBytes, hash,
        modifiedAt: info?.modifiedAt,
        colorSig: decoded.colorSig,
        brightnessSig: worker ? undefined : brightnessSignature(decoded),
        faceCheckSkipped: worker && !regions ? true : undefined,
        ...metrics,
      },
      error: null,
    };
  } catch (e) {
    return { photo: null, error: e instanceof Error ? e.message : String(e) };
  }
}
