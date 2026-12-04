import { describe, expect, test } from "bun:test";

import { makeZip } from "./zip.test-utils.ts";
import { readZipEntry, zipEntries } from "./zip.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);

describe("zip", () => {
  test("lists entries and reads a deflated one by suffix", () => {
    const archive = makeZip({ "META-INF/MANIFEST.MF": bytes("Manifest-Version: 1.0\n"), "postgres-linux-x86_64.txz": bytes("payload ".repeat(100)) });

    expect(zipEntries(archive).map((entry) => entry.name)).toEqual(["META-INF/MANIFEST.MF", "postgres-linux-x86_64.txz"]);
    expect(text(readZipEntry(archive, ".txz"))).toBe("payload ".repeat(100));
  });

  test("reads a stored entry", () => {
    expect(text(readZipEntry(makeZip({ "a.txz": bytes("plain") }, false), ".txz"))).toBe("plain");
  });

  test("fails clearly on a missing entry or a file that isn't a zip", () => {
    expect(() => readZipEntry(makeZip({ "a.txt": bytes("x") }), ".txz")).toThrow("no file ending in .txz");
    expect(() => zipEntries(bytes("not a zip at all, just some text that is long enough"))).toThrow("Not a zip file");
  });
});
