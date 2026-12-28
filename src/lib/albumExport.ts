import { copyToFolder, getOrCreateNamedFolder } from './photoTransfer';

/**
 * Copies each photo's bytes directly into `destFolderUri`. Always a copy,
 * never a move - the originals are read-only here, nothing is deleted or
 * altered, so this can never lose a photo the way moving could.
 */
export async function copyPhotosToFolder(
  photos: { uri: string; name: string }[],
  destFolderUri: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ copiedCount: number; failedCount: number; copiedUris: string[] }> {
  const copiedUris: string[] = [];
  let failedCount = 0;
  for (let i = 0; i < photos.length; i++) {
    const photo = photos[i];
    try {
      await copyToFolder(photo.uri, photo.name, destFolderUri);
      copiedUris.push(photo.uri);
    } catch (error) {
      console.warn('Erreur copie album', error);
      failedCount += 1;
    }
    onProgress?.(i + 1, photos.length);
  }
  return { copiedCount: copiedUris.length, failedCount, copiedUris };
}

/**
 * Copies each photo's bytes into a (created if needed) sub-folder of
 * `parentFolderUri` named `folderName`.
 */
export async function copyPhotosToNewFolder(
  photos: { uri: string; name: string }[],
  parentFolderUri: string,
  folderName: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ copiedCount: number; failedCount: number; copiedUris: string[] }> {
  const destFolderUri = await getOrCreateNamedFolder(parentFolderUri, folderName);
  return copyPhotosToFolder(photos, destFolderUri, onProgress);
}
