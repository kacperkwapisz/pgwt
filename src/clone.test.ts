import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { cloneDir } from "./clone.ts";

const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pgwt-clone-")));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("cloneDir", () => {
  test("copies a tree with its contents and modes, as cheaply as the filesystem allows", () => {
    const source = path.join(scratch, "source");

    mkdirSync(path.join(source, "base", "1"), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(source, "base", "1", "1259"), "relation");
    writeFileSync(path.join(source, "PG_VERSION"), "17\n");
    const target = path.join(scratch, "target");
    const method = cloneDir(source, target);

    expect(process.platform === "darwin" ? ["clonefile", "copy"] : ["reflink", "copy"]).toContain(method);
    expect(readFileSync(path.join(target, "base", "1", "1259"), "utf8")).toBe("relation");
    expect(statSync(path.join(target, "base")).mode % 0o1000).toBe(0o700);
    writeFileSync(path.join(target, "PG_VERSION"), "18\n");
    expect(readFileSync(path.join(source, "PG_VERSION"), "utf8")).toBe("17\n");
  });

  test.if(process.platform === "darwin")("on APFS one clonefile call clones the directory", () => {
    const source = path.join(scratch, "apfs");

    mkdirSync(source);
    writeFileSync(path.join(source, "f"), "x");
    expect(cloneDir(source, path.join(scratch, "apfs-clone"))).toBe("clonefile");
  });
});
