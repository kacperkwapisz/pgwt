import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { cacheRoot, dataRoot, findWorktree, folderId, shortHash, slugify, socketDirFor } from "./paths.ts";

const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pgwt-paths-")));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });

describe("slugify", () => {
  test.each([
    ["My App", "my-app"],
    ["perier-atlas-sa-next-16-5", "perier-atlas-sa-next"],
    ["___", "root"],
    ["Zażółć", "za"],
  ])("%p → %p", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe("ids", () => {
  test("a folder's id is its slug and a hash of its full path, so two `app` folders differ", () => {
    expect(folderId("/a/app")).toMatch(/^app-[0-9a-f]{8}$/u);
    expect(folderId("/a/app")).not.toBe(folderId("/b/app"));
    expect(shortHash("x")).toBe(shortHash("x"));
  });
});

describe("roots", () => {
  test("the data root follows PGWT_DATA_DIR, then XDG_DATA_HOME, then ~/.local/share", () => {
    expect(dataRoot({ HOME: "/h" })).toBe("/h/.local/share/pgwt");
    expect(dataRoot({ HOME: "/h", XDG_DATA_HOME: "/x" })).toBe("/x/pgwt");
    expect(dataRoot({ HOME: "/h", XDG_DATA_HOME: "/x", PGWT_DATA_DIR: "/p" })).toBe("/p");
  });

  test("the cache root follows PGWT_CACHE_DIR, then XDG_CACHE_HOME, then ~/.cache", () => {
    expect(cacheRoot({ HOME: "/h" })).toBe("/h/.cache/pgwt");
    expect(cacheRoot({ HOME: "/h", XDG_CACHE_HOME: "/x" })).toBe("/x/pgwt");
    expect(cacheRoot({ HOME: "/h", PGWT_CACHE_DIR: "/p" })).toBe("/p");
  });
});

describe("findWorktree", () => {
  test("worktrees of one repository get their own ids and share the repository id", () => {
    const repo = path.join(scratch, "repo");

    mkdirSync(path.join(repo, "src"), { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "commit", "-q", "--allow-empty", "-m", "init");
    git(repo, "worktree", "add", "-q", path.join(scratch, "repo-feature"));
    const main = findWorktree(path.join(repo, "src"));
    const feature = findWorktree(path.join(scratch, "repo-feature"));

    expect(main).toMatchObject({ root: repo, repoRoot: repo, git: true });
    expect(feature).toMatchObject({ root: path.join(scratch, "repo-feature"), repoRoot: repo, git: true });
    expect(feature.id).not.toBe(main.id);
    expect(feature.repoId).toBe(main.repoId);
  });

  test("outside git, the folder itself is the worktree", () => {
    const plain = path.join(scratch, "plain");

    mkdirSync(plain);
    expect(findWorktree(plain)).toMatchObject({ root: plain, repoRoot: plain, git: false, id: folderId(plain) });
  });
});

describe("socketDirFor", () => {
  test("keeps the folder while the socket path fits, else turns the socket off", () => {
    expect(socketDirFor("/short", 55_000)).toBe("/short/socket");
    expect(socketDirFor(`/${"x".repeat(120)}`, 55_000)).toBe("");
  });
});
