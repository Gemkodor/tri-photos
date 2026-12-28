import { File } from 'expo-file-system';
import { copyToFolder, getOrCreateNamedFolder } from './photoTransfer';

/**
 * Moves each photo's bytes directly into `destFolderUri`, then deletes the
 * original document - a real reorganization (unlike the album's copy),
 * for when a photo turns out to be sitting in the wrong sub-folder. Each
 * photo is handled independently so one failure doesn't stop the rest.
 * Returns which ones actually moved (their old URI is now gone - the
 * caller needs to know exactly which, not just how many, to stop tracking
 * only those and leave any failure in place to retry).
 */
export async function movePhotosToFolder(
  photos: { uri: string; name: string }[],
  destFolderUri: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ movedUris: string[]; failedCount: number }> {
  const movedUris: string[] = [];
  let failedCount = 0;
  for (let i = 0; i < photos.length; i++) {
    const photo = photos[i];
    try {
      await copyToFolder(photo.uri, photo.name, destFolderUri);
      new File(photo.uri).delete();
      movedUris.push(photo.uri);
    } catch (error) {
      console.warn('Erreur déplacement photo', error);
      failedCount += 1;
    }
    onProgress?.(i + 1, photos.length);
  }
  return { movedUris, failedCount };
}

/** Same as `movePhotosToFolder`, but into a (created if needed) named sub-folder of `parentFolderUri`. */
export async function movePhotosToNewFolder(
  photos: { uri: string; name: string }[],
  parentFolderUri: string,
  folderName: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ movedUris: string[]; failedCount: number }> {
  const destFolderUri = await getOrCreateNamedFolder(parentFolderUri, folderName);
  return movePhotosToFolder(photos, destFolderUri, onProgress);
}
