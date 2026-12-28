const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const { encode } = require('fast-png');

// Load the actual TS modules with in-memory stand-ins for the Android
// document provider. These tests never open a real photo folder.
function load(name, imports = {}) {
  const source = readFileSync(require.resolve('../src/lib/' + name + '.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const resolve = (path) => imports[path] ?? require(path);
  new Function('require', 'exports', outputText)(resolve, exports);
  return exports;
}

const groups = load('duplicateGroups');
const pixels = load('pixelAnalysis');
const dates = load('photoTimestamp');
const threshold = groups.SORT_STEPS.duplicates.defaultThreshold;
const photo = (uri, extra) => ({
  uri, name: uri, folderPath: 'Janvier/Nous', sizeBytes: 5000000,
  sharpness: 0, hash: '10'.repeat(128), facesFound: false, capturedAt: null, ...extra,
});

function fixture() {
  const data = new Map();
  const files = new Map();
  const dirs = new Map();
  const storage = {
    async getItem(key) { return data.get(key) ?? null; },
    async setItem(key, value) { data.set(key, value); },
  };
  class File {
    constructor(uri) { this.uri = uri; }
    get size() { return files.get(this.uri)?.length ?? 0; }
    delete() { assert(files.delete(this.uri)); }
    get md5() { return files.get(this.uri)?.toString('hex') ?? null; }
    open() {
      let offset = 0;
      return {
        readBytes: (length) => {
          const bytes = files.get(this.uri).subarray(offset, offset + length);
          offset += bytes.length;
          return bytes;
        },
        writeBytes: (chunk) => files.set(this.uri, Buffer.concat([files.get(this.uri), chunk])),
        close() {},
      };
    }
  }
  const saf = {
    async readDirectoryAsync(path) {
      if (!dirs.has(path)) throw Error('unreadable');
      return dirs.get(path);
    },
    async createFileAsync(folder, name) {
      const uri = folder + '/' + name + '.jpg';
      assert(!files.has(uri));
      files.set(uri, Buffer.alloc(0));
      return uri;
    },
    async makeDirectoryAsync(parent, name) {
      const uri = parent + '/' + name;
      dirs.set(uri, []);
      return uri;
    },
  };
  const fs = {
    StorageAccessFramework: saf,
    documentDirectory: 'private/', cacheDirectory: 'cache/',
    async getInfoAsync(uri) { return { exists: files.has(uri), size: files.get(uri)?.length }; },
    async readAsStringAsync(uri) { return files.get(uri); },
    async writeAsStringAsync(uri, value) { files.set(uri, value); },
    async copyAsync({ from, to }) { files.set(to, files.get(from)); },
    async deleteAsync(path) { files.delete(path); },
    async makeDirectoryAsync() {},
  };
  const mocks = {
    'expo-file-system/legacy': fs,
    'expo-file-system': { File, FileMode: { ReadOnly: 'r', WriteOnly: 'w' } },
    '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
  };
  mocks['./photoTransfer'] = load('photoTransfer', mocks);
  const trash = mocks['./trash'] = load('trash', mocks);
  return { files, dirs, storage, trash, fs, mocks };
}

test('JPEG camera time supports both byte orders and falls back on truncated headers', () => {
  for (const le of [true, false]) {
    const bytes = Buffer.alloc(76);
    bytes.set([255, 216, 255, 225, 0, 72, 69, 120, 105, 102, 0, 0]);
    const tiff = new DataView(bytes.buffer, bytes.byteOffset + 12);
    tiff.setUint16(0, le ? 0x4949 : 0x4d4d);
    tiff.setUint16(2, 42, le);
    tiff.setUint32(4, 8, le);
    tiff.setUint16(8, 1, le);
    tiff.setUint16(10, 0x8769, le);
    tiff.setUint16(12, 4, le);
    tiff.setUint32(14, 1, le);
    tiff.setUint32(18, 26, le);
    tiff.setUint16(26, 1, le);
    tiff.setUint16(28, 0x9003, le);
    tiff.setUint16(30, 2, le);
    tiff.setUint32(32, 20, le);
    tiff.setUint32(36, 44, le);
    bytes.write('2026:03:26 15:04:59', 56);
    for (let i = 0; i < bytes.length; i++) {
      assert.equal(dates.extractJpegTimestamp(bytes.subarray(0, i)), null);
    }
    const time = new Date(2026, 2, 26, 15, 4, 59).getTime();
    assert.equal(dates.extractJpegTimestamp(bytes), time);
    assert.equal(dates.extractTimestampFromName('IMG_2026-03-26 15.04.59.jpg'), time);
    assert.equal(dates.extractTimestampFromName('IMG_20260231_150459.jpg'), null);
    tiff.setUint32(36, 0xffffffff, le);
    assert.equal(dates.extractJpegTimestamp(bytes), null);
  }
});

test('a reduced copy survives weak edge changes and keeps the larger file first across months', () => {
  const brightnessSig = '1c2a39558390a0ff'.repeat(8);
  const colorSig = '4f'.repeat(32);
  const small = photo('small', {
    sizeBytes: 180000, brightnessSig, colorSig, sharpness: 1000, capturedAt: 1,
  });
  const large = photo('large', {
    folderPath: 'Juin/Famille', hash: '01'.repeat(20) + '10'.repeat(108),
    colorSig, brightnessSig: '1d2b3a568491a1ff'.repeat(8), capturedAt: 15000000000, sharpness: 80,
  });
  const other = photo('different', { hash: '01'.repeat(128), brightnessSig, colorSig: 'f4'.repeat(32) });
  const found = groups.groupDuplicates([small, other, large], threshold);
  assert.deepEqual(found.map((g) => g.photos.map((p) => p.uri)), [['large', 'small']]);
  assert.equal(groups.groupIsSameFolder(found[0]), false);
  assert.equal(groups.groupDuplicates([large, small], 0).length, 0);
  assert.equal(groups.groupDuplicates([large, small], threshold, 1800000).length, 0);
});

test('PNG pipeline groups a synthetic image and its downscaled variant', () => {
  function render(width, height) {
    const data = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      const x = (i % width + 0.5) / width;
      const y = (Math.floor(i / width) + 0.5) / height;
      data.fill(125 + 50 * Math.cos(17 * x + 3 * y) + 60 * Math.sin(9 * y), 3 * i, 3 * i + 3);
    }
    const png = encode({ data, width, height, channels: 3, depth: 8 });
    const image = pixels.decodePngToGrayscale(Buffer.from(png).toString('base64'));
    return photo(String(width), {
      hash: pixels.computeHashBits(pixels.downsampleGrayscale(image, 17, 16)),
      brightnessSig: pixels.brightnessSignature(image), colorSig: image.colorSig,
    });
  }
  assert.equal(groups.groupDuplicates([render(204, 192), render(102, 96)], threshold).length, 1);
});

test('only unchanged files reuse measurements, full scans free previews and never delete originals', async () => {
  const { mocks, fs } = fixture();
  const input = { uri: 'original', name: 'portrait.jpg', folderPath: 'Janvier' };
  const metadata = { exists: true, size: 34567, modificationTime: 123 };
  let renders = 0;
  const removed = [];
  const png = encode({ width: 102, height: 96, channels: 3, data: new Uint8Array(102 * 96 * 3) });
  fs.deleteAsync = async (uri) => removed.push(uri);
  const image = {
    release() {}, width: 600, height: 400,
    async saveAsync() { return { uri: 'preview', base64: Buffer.from(png).toString('base64') }; },
  };
  const { hashPhoto } = load('perceptualHash', {
    ...mocks,
    'expo-file-system': { File: class { info() { return metadata; } } },
    'expo-image': { Image: { async loadAsync() { return image; } } },
    'expo-image-manipulator': {
      ImageManipulator: { manipulate() {
        return { resize() { return this; }, async renderAsync() { renders++; return image; }, release() {} };
      } },
      SaveFormat: { PNG: 'png' },
    },
    '../components/HashWorker': { FACE_DETECT_SIZE: 320 },
    './photoTimestamp': dates, './pixelAnalysis': pixels,
  });
  const { photo: original } = await hashPhoto(input, null);
  assert.equal(original.sizeBytes, 34567);
  assert.equal((await hashPhoto(input, null, original)).photo, original);
  assert.equal(renders, 1);
  metadata.modificationTime++;
  assert.notEqual((await hashPhoto(input, null, original)).photo, original);
  assert.equal(renders, 2);
  metadata.modificationTime = 123;
  metadata.size++;
  assert.notEqual((await hashPhoto(input, null, original)).photo, original);
  assert.equal(renders, 3);
  const { photo: portrait } = await hashPhoto(input, { detectFace: async () => null }, original);
  assert.equal(portrait.faceCheckSkipped, true);
  assert.equal(portrait.width, 600);
  assert.deepEqual(removed, ['preview', 'preview', 'preview', 'preview']);
});

test('two faces are scored separately, ignoring the background between them', () => {
  const gray = new Float64Array(80 * 32);
  const image = { gray, width: 80, height: 32 };
  const faces = [{ x: 0, y: 0, w: 26, h: 32 }, { x: 54, y: 0, w: 26, h: 32 }];
  for (let i = 0; i < gray.length; i++) gray[i] = i % 80 < 54 ? (i % 2) * 200 : 80;
  assert(pixels.measureSharpness(image, [faces[0]]).sharpness > 0);
  assert.equal(pixels.measureSharpness(image, faces).sharpness, 0);
  assert(pixels.measureSharpness(image, []).sharpness > 0);
  for (let i = 0; i < gray.length; i++) if (i % 80 >= 54) gray[i] = (i % 2) * 100;
  const sharp = pixels.measureSharpness(image, faces);
  assert.equal(sharp.faceCount, 2);
  assert(sharp.sharpness > 0);
  for (let i = 0; i < gray.length; i++) if (i % 80 >= 26 && i % 80 < 54) gray[i] = 45;
  assert.deepEqual(pixels.measureSharpness(image, faces), sharp);
});

test('the first photo in a manual moment can be blurry, face scores stay separate', () => {
  const a = photo('a', { sharpness: 50, facesFound: true });
  const b = photo('b', { sharpness: 5000 });
  const c = photo('c', { sharpness: 130, facesFound: true });
  const baseline = { face: 50, whole: 5000 };
  assert.equal(groups.isBlurryPhoto(a, { photos: [a, b] }, baseline), false);
  assert.equal(groups.isBlurryPhoto(a, { photos: [a, c] }, baseline), true);
  assert.equal(groups.isBlurryPhoto(a, { photos: [a] }, { ...baseline, face: 100 }), true);
});

test('scanning honours selected folders, reports inaccessible selections and excludes De côté', async () => {
  const { dirs, mocks } = fixture();
  const root = 'content://provider/tree/primary%3APhotos';
  const child = (path) => root + '/document/' + encodeURIComponent('primary:Photos/' + path);
  dirs.set(root, ['Janvier', 'Juin', 'Mai', 'De côté'].map(child));
  dirs.set(child('Janvier'), [child('Janvier/A.JPG'), child('Janvier/De côté')]);
  dirs.set(child('Juin'), [child('Juin/B.jpg')]);
  dirs.set(child('Janvier/De côté'), [child('Janvier/De côté/C.JPG')]);
  dirs.set(child('De côté'), [child('De côté/D.JPG')]);
  const skipped = [];
  const files = await load('imageFiles', mocks).scanFolderForImages(root, undefined,
    new Set(['Janvier', 'Mai', 'De côté'].map(child)), (name) => skipped.push(name));
  assert.deepEqual(files.map((p) => [p.folderPath, p.name]), [['Photos/Janvier', 'A.JPG']]);
  assert.deepEqual(skipped, ['Mai']);
});

test('restore uses the original root exactly once and preserves the bytes', async () => {
  const { trash, dirs, files } = fixture();
  const root = 'content://provider/tree/primary%3APhotos%2FMai';
  dirs.set(root, []);
  const bytes = Buffer.from('fake photograph');
  files.set('original', bytes);
  const entry = await trash.moveToTrash({
    uri: 'original', name: 'IMG.jpg', folderPath: 'Photos/Mai/Famille', rootUri: root,
  });
  assert.equal(files.has('original'), false);
  assert.deepEqual(files.get(entry.uri), bytes);
  assert.equal(await trash.restoreOne(entry.id, 'another root'), 'moved');
  assert.deepEqual(files.get(root + '/Famille/IMG.jpg'), bytes);
  assert.deepEqual(await trash.getTrashEntries(), []);
});

test('a corrupt copy or failed trash record never removes the original', async () => {
  for (const failure of ['copy', 'manifest']) {
    const { trash, storage, files, fs } = fixture();
    files.set('original', Buffer.from('abc'));
    if (failure === 'copy') fs.copyAsync = async ({ to }) => files.set(to, Buffer.from('xyz'));
    else storage.setItem = async () => { throw Error('full'); };
    await assert.rejects(trash.moveToTrash({ uri: 'original', name: 'photo.jpg', folderPath: 'Mai' }));
    assert.equal(files.get('original').toString(), 'abc');
  }
});

test('partial album copies identify just the successful files and keep sources', async (t) => {
  const warning = t.mock.method(console, 'warn', () => {});
  const { mocks, files } = fixture();
  files.set('ok', Buffer.from('pixels'));
  const result = await load('albumExport', mocks).copyPhotosToFolder([
    photo('ok', { name: 'image.jpg' }), photo('unreadable'),
  ], 'album');
  assert.deepEqual(result, { copiedCount: 1, failedCount: 1, copiedUris: ['ok'] });
  assert.equal(warning.mock.callCount(), 1);
  assert.deepEqual(files.get('album/image.jpg'), files.get('ok'));
});

test('2,400 files across 12 folders find all 1,200 pairs without mixing them', () => {
  let seed = 1269;
  const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const photos = [];
  for (let i = 0; i < 1200; i++) {
    const hash = Array.from({ length: 8 }, () => next().toString(2).padStart(32, '0')).join('');
    const brightnessSig = Array.from({ length: 16 }, () => next().toString(16).padStart(8, '0')).join('');
    const colorSig = brightnessSig.slice(0, 64);
    photos.push(photo('large' + i, { hash, brightnessSig, colorSig, folderPath: 'Nous/' + i % 6 }));
    photos.push(photo('small' + i, {
      hash: hash.slice(0, 224) + '1'.repeat(32), brightnessSig, colorSig,
      sizeBytes: 120000, folderPath: 'Famille/' + (i + 1) % 6,
    }));
  }
  const pairs = groups.groupDuplicates(photos, threshold);
  assert.equal(pairs.length, 1200);
  pairs.forEach((g, i) => assert.deepEqual(g.photos.map((p) => p.uri), ['large' + i, 'small' + i]));
});

test('De côté receives a verified copy in the original root and clears the private trash', async () => {
  const { trash, dirs, files } = fixture();
  dirs.set('may', ['may/De côté']);
  dirs.set('may/De côté', []);
  files.set('original', Buffer.from('keep these bytes'));
  const entry = await trash.moveToTrash({
    uri: 'original', name: 'IMG.jpg', folderPath: 'Mai', rootUri: 'may',
  });
  assert.deepEqual(await trash.moveAllToSetAside('june'), { movedCount: 1, missingCount: 0 });
  assert.equal(files.get('may/De côté/IMG.jpg').toString(), 'keep these bytes');
  assert.equal(files.has(entry.uri), false);
  assert.deepEqual(await trash.getTrashEntries(), []);
});

test('large analysis, manual ordering and choices survive reload and interrupted writes', async () => {
  const { mocks, fs } = fixture();
  const storage = load('analysisStorage', mocks);
  const photos = Array.from({ length: 4000 }, (_, i) => photo('x'.repeat(230) + i));
  const saved = {
    hashedPhotos: photos, folderUri: 'folder', mode: 'moments', similarityThreshold: 0,
    momentGroups: [{ id: 'm', title: 'Animaux', photos: [...photos].reverse() }],
    later: [photos[3].uri], kept: [photos[0].uri], album: [photos[0].uri], selected: [photos[2].uri],
  };
  await storage.saveAnalysis(saved);
  fs.writeAsStringAsync = async () => { throw Error('full'); };
  await assert.rejects(storage.saveAnalysis({ ...saved, hashedPhotos: [] }));
  const result = await storage.getSavedAnalysis();
  assert.deepEqual(result, saved);
  assert.equal(result.momentGroups[0].photos[0], result.hashedPhotos.at(-1));
});
