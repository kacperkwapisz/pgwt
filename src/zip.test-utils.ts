import { deflateRawSync } from "node:zlib";

/** A zip archive of `files` (name → contents), deflated or stored, the way a `.jar` is built. */
export function makeZip(files: Record<string, Uint8Array>, deflate = true) {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const [name, contents] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = deflate ? new Uint8Array(deflateRawSync(contents)) : contents;
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const localView = new DataView(local.buffer);

    localView.setUint32(0, 0x04_03_4B_50, true);
    localView.setUint16(8, deflate ? 8 : 0, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, contents.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);

    centralView.setUint32(0, 0x02_01_4B_50, true);
    centralView.setUint16(10, deflate ? 8 : 0, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, contents.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);

  endView.setUint32(0, 0x06_05_4B_50, true);
  endView.setUint16(8, centrals.length, true);
  endView.setUint16(10, centrals.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);

  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}
