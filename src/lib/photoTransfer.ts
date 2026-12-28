import { File, FileMode } from 'expo-file-system';
import { StorageAccessFramework } from 'expo-file-system/legacy';

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  gif: 'image/gif',
};

function splitNameAndExtension(name: string): { base: string; mime: string } {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return { base: name, mime: 'application/octet-stream' };
  const extension = name.slice(dot + 1).toLowerCase();
  return { base: name.slice(0, dot), mime: MIME_TYPES[extension] ?? 'application/octet-stream' };
}

/**
 * Extracts a display name from a SAF document URI - same logic as
 * imageFiles.ts/trash.ts, duplicated locally to avoid a circular import.
 */
function getEntryDisplayName(uri: string): string {
  try {
    const decoded = decodeURIComponent(uri);
    const lastSegment = decoded.split('/').pop() ?? decoded;
    const afterColon = lastSegment.includes(':')
      ? lastSegment.slice(lastSegment.lastIndexOf(':') + 1)
      : lastSegment;
    return afterColon.split('/').pop() ?? afterColon;
  } catch {
    return uri;
  }
}

/**
 * Finds a direct child folder of `parentUri` named `name`, creating it if it
 * doesn't exist yet - so creating an album twice with the same name adds to
 * it instead of failing.
 */
export async function getOrCreateNamedFolder(parentUri: string, name: string): Promise<string> {
  const entries = await StorageAccessFramework.readDirectoryAsync(parentUri);
  for (const entryUri of entries) {
    if (getEntryDisplayName(entryUri) !== name) continue;
    try {
      await StorageAccessFramework.readDirectoryAsync(entryUri);
      return entryUri;
    } catch {
      // Same-named file, not a folder - keep looking / fall through to create below.
    }
  }
  return StorageAccessFramework.makeDirectoryAsync(parentUri, name);
}

// Stream into a newly created document. Never overwrite another month's
// IMG_0001.jpg or remove a source before the complete copy is readable.
export function verifyCopy(from: string, to: string) {
  const original = new File(from);
  const copy = new File(to);
  const checksum = original.md5;
  const size = original.size;
  if (!checksum || !size || size !== copy.size || checksum !== copy.md5) {
    throw new Error('Impossible de vérifier la copie');
  }
}

export async function copyToFolder(sourceUri: string, name: string, folderUri: string) {
  const { base, mime } = splitNameAndExtension(name);
  const input = new File(sourceUri).open(FileMode.ReadOnly);
  let destination: string;
  try {
    destination = await StorageAccessFramework.createFileAsync(folderUri, base, mime);
    if (destination === sourceUri) throw new Error('Emplacement identique');
    const output = new File(destination).open(FileMode.WriteOnly);
    try {
      while (true) {
        const bytes = input.readBytes(512 * 1024);
        if (!bytes.length) break;
        output.writeBytes(bytes);
      }
    } finally {
      output.close();
    }
  } finally {
    input.close();
  }
  verifyCopy(sourceUri, destination);
}
