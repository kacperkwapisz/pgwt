import { inflateRawSync } from "node:zlib";

import { PgwtError } from "./errors.ts";

const END_OF_CENTRAL_DIRECTORY = 0x06_05_4B_50;
const CENTRAL_FILE_HEADER = 0x02_01_4B_50;
const LOCAL_FILE_HEADER = 0x04_03_4B_50;
const STORED = 0;
const DEFLATED = 8;

function findEndOfCentralDirectory(view: DataView) {
  const lowest = Math.max(0, view.byteLength - 22 - 65_535);

  for (let offset = view.byteLength - 22; offset >= lowest; offset -= 1) {
    if (view.getUint32(offset, true) === END_OF_CENTRAL_DIRECTORY) return offset;
  }

  throw new PgwtError("download_failed", "Not a zip file: no end of central directory record");
}

/** The names of the files in a zip archive (a `.jar` is one). */
export function zipEntries(archive: Uint8Array) {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const end = findEndOfCentralDirectory(view);
  const count = view.getUint16(end + 10, true);
  const decoder = new TextDecoder();
  const entries: { name: string; method: number; compressedSize: number; localOffset: number }[] = [];
  let offset = view.getUint32(end + 16, true);

  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(offset, true) !== CENTRAL_FILE_HEADER) throw new PgwtError("download_failed", "Broken zip: bad central directory entry");
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);

    entries.push({
      name: decoder.decode(archive.subarray(offset + 46, offset + 46 + nameLength)),
      method: view.getUint16(offset + 10, true),
      compressedSize: view.getUint32(offset + 20, true),
      localOffset: view.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/** The contents of the first file in a zip archive whose name ends with `suffix`. */
export function readZipEntry(archive: Uint8Array, suffix: string) {
  const entry = zipEntries(archive).find((candidate) => candidate.name.endsWith(suffix));

  if (!entry) throw new PgwtError("download_failed", `The archive has no file ending in ${suffix}`);
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);

  if (view.getUint32(entry.localOffset, true) !== LOCAL_FILE_HEADER) throw new PgwtError("download_failed", "Broken zip: bad local file header");
  const start = entry.localOffset + 30 + view.getUint16(entry.localOffset + 26, true) + view.getUint16(entry.localOffset + 28, true);
  const data = archive.subarray(start, start + entry.compressedSize);

  if (entry.method === STORED) return data;

  if (entry.method === DEFLATED) return new Uint8Array(inflateRawSync(data));

  throw new PgwtError("download_failed", `Unsupported zip compression method ${entry.method}`);
}
