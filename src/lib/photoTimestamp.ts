// Use camera time when available, otherwise fall back to the file name.

// "20260802_083757" or "20260802-083757" - the common camera default,
// date immediately followed by time. Captured with real HH:MM:SS.
const DATE_TIME_PATTERN = /(\d{4})-?(\d{2})-?(\d{2})[T _-](\d{2})[.:-]?(\d{2})[.:-]?(\d{2})/;

// "IMG-20250322-WA0015" - WhatsApp's naming. Only a date, no real time (the
// digits after WA are a message id, not a clock) - treated as noon that day
// so it's still useful for "different day" comparisons, just coarser.
const DATE_ONLY_PATTERN = /(?:^|[^0-9])(\d{4})(\d{2})(\d{2})(?:[^0-9]|$)/;

function toTimestamp(y: string, mo: string, d: string, h = '12', mi = '00', s = '00'): number | null {
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day, Number(h), Number(mi), Number(s));
  if (date.getMonth() !== month - 1 || date.getDate() !== day ||
      Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  return date.getTime();
}

// Only inspect the start of JPEG files. Follow the EXIF directory pointer
// to DateTimeOriginal, never the date the image was edited or exported.
export function extractJpegTimestamp(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let pos = 2; pos + 4 <= bytes.length && bytes[pos] === 0xff;) {
    const marker = bytes[pos + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const size = view.getUint16(pos + 2);
    if (size < 2) break;
    const start = pos + 4;
    pos += 2 + size;
    if (marker !== 0xe1 || size < 16 || start + 14 > bytes.length ||
        view.getUint32(start) !== 0x45786966 || view.getUint16(start + 4) !== 0) continue;

    const tiff = start + 6;
    const end = Math.min(pos, bytes.length);
    const order = view.getUint16(tiff);
    const le = order === 0x4949;
    if ((!le && order !== 0x4d4d) || view.getUint16(tiff + 2, le) !== 42) continue;

    function findOffset(dir: number, tag: number, type: number, count: number) {
      if (dir < tiff + 8 || dir + 2 > end) return null;
      const entries = view.getUint16(dir, le);
      for (let i = 0; i < entries; i++) {
        const entry = dir + 2 + 12 * i;
        if (entry + 12 > end) break;
        if (view.getUint16(entry, le) === tag && view.getUint16(entry + 2, le) === type &&
            view.getUint32(entry + 4, le) === count) {
          return tiff + view.getUint32(entry + 8, le);
        }
      }
      return null;
    }

    const exif = findOffset(tiff + view.getUint32(tiff + 4, le), 0x8769, 4, 1);
    if (exif === null) continue;
    const date = findOffset(exif, 0x9003, 2, 20);
    if (date === null || date + 20 > end) continue;
    const stamp = String.fromCharCode(...bytes.subarray(date, date + 19));
    const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(stamp);
    if (match) return toTimestamp(match[1], match[2], match[3], match[4], match[5], match[6]);
  }
  return null;
}

/** Parses a "when taken" guess (epoch ms) from a file name, or null if nothing recognizable was found. */
export function extractTimestampFromName(name: string): number | null {
  const dateTime = name.match(DATE_TIME_PATTERN);
  if (dateTime) {
    const [, y, mo, d, h, mi, s] = dateTime;
    const ts = toTimestamp(y, mo, d, h, mi, s);
    if (ts !== null) return ts;
  }
  const dateOnly = name.match(DATE_ONLY_PATTERN);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly;
    return toTimestamp(y, mo, d);
  }
  return null;
}
