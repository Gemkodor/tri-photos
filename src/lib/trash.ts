import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { copyToFolder, getOrCreateNamedFolder, verifyCopy } from './photoTransfer';
import { StorageAccessFramework } from 'expo-file-system/legacy';

const CORBEILLE_DIR = `${FileSystem.documentDirectory ?? ''}corbeille/`;
const MANIFEST_KEY = 'triPhotos.corbeilleManifest.v1';
/** Also used by imageFiles.ts to skip re-scanning this folder on future analyses. */
export const SET_ASIDE_FOLDER_NAME = 'De côté';
const SET_ASIDE_FOLDER_KEY_PREFIX = 'triPhotos.setAsideFolder.';

export type TrashEntry = {
  id: string;
  /** Local file:// URI where the photo now lives, inside the app's own storage. */
  uri: string;
  originalName: string;
  /** Folder the photo lived in before being jeté, e.g. "Pictures/Vacances" - used to restore it to the same place. */
  folderPath: string;
  movedAt: number;
  rootUri?: string;
};

async function readManifest(): Promise<TrashEntry[]> {
  const raw = await AsyncStorage.getItem(MANIFEST_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as TrashEntry[];
  } catch {
    return [];
  }
}

async function writeManifest(entries: TrashEntry[]): Promise<void> {
  await AsyncStorage.setItem(MANIFEST_KEY, JSON.stringify(entries));
}

export async function getTrashEntries(): Promise<TrashEntry[]> {
  return readManifest();
}

/**
 * Moves a photo out of the user's chosen folder and into the app's private
 * "corbeille" storage. This is a real move (verified against the native SAF
 * implementation): the bytes are copied into app storage and only then is
 * the original document deleted, so the duplicate disappears from the
 * source folder but is never destroyed - it just becomes reachable only
 * through the app's Corbeille screen until it's ranged into "De côté".
 */
export async function moveToTrash(photo: {
  uri: string;
  name: string;
  folderPath: string;
  rootUri?: string;
}): Promise<TrashEntry> {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const localUri = CORBEILLE_DIR + id + '.' + photo.name.split('.').pop();
  await FileSystem.makeDirectoryAsync(CORBEILLE_DIR, { intermediates: true });
  await FileSystem.copyAsync({ from: photo.uri, to: localUri });
  verifyCopy(photo.uri, localUri);

  const entry: TrashEntry = {
    id,
    uri: localUri,
    originalName: photo.name,
    rootUri: photo.rootUri,
    folderPath: photo.folderPath,
    movedAt: Date.now(),
  };
  const entries = await readManifest();
  entries.push(entry);
  // A full disk or failed manifest write must leave the visible source
  // intact. If removal fails there may be two copies, never zero.
  await writeManifest(entries);
  new File(photo.uri).delete();
  return entry;
}

// folderPath includes the full storage path, but the SAF grant already
// points at the selected root. Avoid Pictures/May/Pictures/May on restore.
export function relativeFolderPath(rootUri: string, path: string): string {
  const encoded = rootUri.split('/document/').pop()!.split('/tree/').pop()!;
  const root = decodeURIComponent(encoded).replace(/^[^:]*:/, '').replace(/\/+$/, '');
  if (root === path) return '';
  if (root && path.startsWith(root + '/')) return path.slice(root.length + 1);
  return path;
}

/**
 * Walks (creating as needed) each segment of `folderPath` under `rootUri`,
 * e.g. "Pictures/Vacances" -> rootUri/Pictures/Vacances, so a restored photo
 * can land back in the same sub-folder it was jeté from.
 */
async function getOrCreateSubfolder(rootUri: string, folderPath: string): Promise<string> {
  folderPath = relativeFolderPath(rootUri, folderPath);
  if (!folderPath) return rootUri;
  let currentUri = rootUri;
  for (const segment of folderPath.split('/').filter(Boolean)) {
    currentUri = await getOrCreateNamedFolder(currentUri, segment);
  }
  return currentUri;
}

/**
 * Finds (or creates) the "De côté" folder inside the user's granted folder
 * tree, and remembers it per-root so repeated set-asides reuse the same
 * folder instead of creating a new one each time.
 */
async function getSetAsideFolderUri(rootUri: string): Promise<string> {
  const cacheKey = `${SET_ASIDE_FOLDER_KEY_PREFIX}${rootUri}`;
  const cached = await AsyncStorage.getItem(cacheKey);
  if (cached) {
    try {
      await StorageAccessFramework.readDirectoryAsync(cached);
      return cached;
    } catch {
      // The cached folder no longer exists (e.g. deleted by the user) - recreate it below.
    }
  }
  const created = await getOrCreateNamedFolder(rootUri, SET_ASIDE_FOLDER_NAME);
  await AsyncStorage.setItem(cacheKey, created);
  return created;
}

/** Thrown instead of a generic error when the app's own copy of the photo is gone - nothing left to move or restore. */
class MissingSourceError extends Error {}

/**
 * Moves one corbeille entry's bytes into a real, user-visible folder, then
 * removes the app-private copy. Never deletes the photo itself - worst case
 * it just sits in that folder.
 */
async function relocateEntryToFolder(entry: TrashEntry, folderUri: string): Promise<void> {
  const info = await FileSystem.getInfoAsync(entry.uri);
  if (!info.exists) {
    throw new MissingSourceError();
  }
  await copyToFolder(entry.uri, entry.originalName, folderUri);
  await FileSystem.deleteAsync(entry.uri, { idempotent: true });
}

/**
 * Relocates corbeille entries using `resolveFolderUri` to decide each one's
 * destination (either the fixed "De côté" folder, or a restore's per-entry
 * original sub-folder). Entries that fail to move for a fixable reason
 * (permissions, a busy file...) stay in the corbeille rather than being
 * dropped, so a partial failure never loses a photo - but an entry whose own
 * app-private copy has genuinely disappeared (e.g. the app's storage was
 * cleared while it was sitting there) can never succeed no matter how many
 * times it's retried, so it's dropped instead of staying stuck forever;
 * `missingCount` reports how many so the caller can say so honestly rather
 * than a generic "try again". `filterId` limits this to a single entry.
 */
async function relocateAll(
  resolveFolderUri: (entry: TrashEntry) => Promise<string>,
  filterId?: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ movedCount: number; missingCount: number }> {
  const entries = await readManifest();
  const toMove = filterId ? entries.filter((e) => e.id === filterId) : entries;
  const untouched = filterId ? entries.filter((e) => e.id !== filterId) : [];

  const remaining: TrashEntry[] = [...untouched];
  let movedCount = 0;
  let missingCount = 0;
  for (let i = 0; i < toMove.length; i++) {
    const entry = toMove[i];
    try {
      const folderUri = await resolveFolderUri(entry);
      await relocateEntryToFolder(entry, folderUri);
      movedCount += 1;
    } catch (e) {
      if (e instanceof MissingSourceError) {
        missingCount += 1;
      } else {
        remaining.push(entry);
      }
    }
    onProgress?.(i + 1, toMove.length);
  }
  await writeManifest(remaining);
  return { movedCount, missingCount };
}

/**
 * Moves a single corbeille photo into "De côté". Returns false (leaving the
 * entry in the corbeille) if the move failed for a fixable reason, or 'missing'
 * if the app's own copy was already gone (the entry was dropped, nothing to retry).
 */
export async function moveOneToSetAside(
  entryId: string,
  rootUri: string
): Promise<'moved' | 'missing' | 'failed'> {
  const { movedCount, missingCount } = await relocateAll(
    (entry) => getSetAsideFolderUri(entry.rootUri ?? rootUri), entryId
  );
  if (movedCount > 0) return 'moved';
  if (missingCount > 0) return 'missing';
  return 'failed';
}

/** Moves every corbeille photo into "De côté". */
export async function moveAllToSetAside(
  rootUri: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ movedCount: number; missingCount: number }> {
  const folders = new Map<string, Promise<string>>();
  return relocateAll((entry) => {
    const root = entry.rootUri ?? rootUri;
    if (!folders.has(root)) folders.set(root, getSetAsideFolderUri(root));
    return folders.get(root)!;
  }, undefined, onProgress);
}

/**
 * Puts a single corbeille photo back into the exact sub-folder it was jeté
 * from (recreating that sub-folder if it no longer exists). Returns 'missing'
 * if the app's own copy was already gone (the entry was dropped, nothing to retry).
 */
export async function restoreOne(
  entryId: string,
  rootUri: string
): Promise<'moved' | 'missing' | 'failed'> {
  const { movedCount, missingCount } = await relocateAll(
    (entry) => getOrCreateSubfolder(entry.rootUri ?? rootUri, entry.folderPath),
    entryId
  );
  if (movedCount > 0) return 'moved';
  if (missingCount > 0) return 'missing';
  return 'failed';
}

/**
 * Puts every corbeille photo back into its original sub-folder. Entries
 * sharing the same sub-folder reuse the same lookup instead of repeating it.
 */
export async function restoreAll(
  rootUri: string,
  onProgress?: (current: number, total: number) => void
): Promise<{ movedCount: number; missingCount: number }> {
  const folderCache = new Map<string, Promise<string>>();
  function resolve(entry: TrashEntry): Promise<string> {
    const key = JSON.stringify([entry.rootUri ?? rootUri, entry.folderPath]);
    let cached = folderCache.get(key);
    if (!cached) {
      cached = getOrCreateSubfolder(entry.rootUri ?? rootUri, entry.folderPath);
      folderCache.set(key, cached);
    }
    return cached;
  }
  return relocateAll(resolve, undefined, onProgress);
}

const REMINDER_MIN_COUNT = 5;
const REMINDER_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Photos in the corbeille still take up space on the phone until they're
 * ranged into "De côté" - this nudges the user once it's built up a bit and
 * sat there a while, rather than nagging as soon as a single photo lands in it.
 */
export function getTrashReminder(entries: TrashEntry[]): string | null {
  if (entries.length < REMINDER_MIN_COUNT) return null;
  const oldestMovedAt = Math.min(...entries.map((e) => e.movedAt));
  if (Date.now() - oldestMovedAt < REMINDER_MIN_AGE_MS) return null;
  return `${entries.length} photos attendent dans la corbeille depuis plus d'une semaine. Pense à les ranger dans "De côté" pour pouvoir les vérifier toi-même.`;
}

const LAST_FOLDER_KEY = 'triPhotos.lastFolderUri.v1';

export async function getLastFolderUri(): Promise<string | null> {
  return AsyncStorage.getItem(LAST_FOLDER_KEY);
}

export async function setLastFolderUri(uri: string): Promise<void> {
  await AsyncStorage.setItem(LAST_FOLDER_KEY, uri);
}
