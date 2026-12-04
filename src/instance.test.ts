import { afterAll, describe, expect, test } from "bun:test";

import { createSandbox, withSql, type UpJson } from "./cli.test-utils.ts";

const sandbox = createSandbox();

afterAll(() => sandbox.cleanup());

type StatusJson = { id: string; running: boolean; port: number; rssBytes: number; diskBytes: number; current: boolean }[];

describe("one server per worktree", () => {
  test("two worktrees get two servers on different ports, with contrib extensions", async () => {
    const repo = sandbox.repo("app");
    const feature = sandbox.worktree(repo, "app-feature");
    const [main, other] = await Promise.all([sandbox.json<UpJson>(repo, ["up"]), sandbox.json<UpJson>(feature, ["up"])]);

    expect(main.state).toBe("created");
    expect(other.state).toBe("created");
    expect(main.port).not.toBe(other.port);
    expect(main.id).not.toBe(other.id);

    const versions = await Promise.all(
      [main.url, other.url].map((url) =>
        withSql(url, async (sql) => {
          await sql`create extension pg_trgm`;
          await sql`create extension btree_gin`;
          const [row] = await sql`select similarity('postgres', 'postgress') > 0.5 as similar, current_setting('TimeZone') as zone, current_setting('server_version_num')::int / 10000 as major`;

          return row;
        }),
      ),
    );

    expect(versions).toEqual([
      { similar: true, zone: "UTC", major: 17 },
      { similar: true, zone: "UTC", major: 17 },
    ]);

    const status = await sandbox.json<StatusJson>(repo, ["status"]);

    const ours = status.filter((row) => row.id === main.id || row.id === other.id);

    expect(ours.map((row) => row.running)).toEqual([true, true]);
    expect(status.find((row) => row.current)?.id).toBe(main.id);
    expect(ours.every((row) => row.rssBytes > 0 && row.diskBytes > 0)).toBe(true);
  });

  test("up is safe when called at the same time: one creates, the others find it running", async () => {
    const repo = sandbox.repo("concurrent");
    const runs = await Promise.all([1, 2, 3].map(() => sandbox.json<UpJson>(repo, ["up"])));

    expect(new Set(runs.map((run) => run.url)).size).toBe(1);
    expect(runs.map((run) => run.state).toSorted()).toEqual(["created", "running", "running"]);
  });

  test("down stops the server and up starts it again with the data kept", async () => {
    const feature = sandbox.repo("restart");
    const { url } = await sandbox.json<UpJson>(feature, ["up"]);

    await withSql(url, (sql) => sql`create table kept (id int); insert into kept values (42)`.simple());
    const stopped = await sandbox.json<{ stopped: boolean }>(feature, ["down"]);

    expect(stopped.stopped).toBe(true);
    const again = await sandbox.json<UpJson>(feature, ["up"]);

    expect(again.state).toBe("started");
    expect(again.url).toBe(url);
    expect(await withSql(url, async (sql) => (await sql`select id from kept`)[0])).toEqual({ id: 42 });
  });

  test("the server listens on 127.0.0.1 only, even after ALTER SYSTEM asks for every address", async () => {
    const repo = sandbox.repo("listen");
    const { url } = await sandbox.json<UpJson>(repo, ["up"]);

    await withSql(url, (sql) => sql`alter system set listen_addresses = '*'`.simple());
    await sandbox.json(repo, ["down"]);
    const again = await sandbox.json<UpJson>(repo, ["up"]);

    expect(await withSql(again.url, async (sql) => (await sql`select current_setting('listen_addresses') as listen`)[0])).toEqual({ listen: "127.0.0.1" });
  });

  test("advisory locks block across connections, as on any Postgres", async () => {
    const repo = sandbox.repo("locks");
    const { url } = await sandbox.json<UpJson>(repo, ["up"]);

    await withSql(url, (first) =>
      withSql(url, async (second) => {
        await first`select pg_advisory_lock(7)`;
        expect((await second`select pg_try_advisory_lock(7) as got`)[0]).toEqual({ got: false });
        const waiting = second`select pg_advisory_lock(7)`.then(() => "acquired");

        await first`select pg_advisory_unlock(7)`;
        expect(await waiting).toBe("acquired");
        await second`select pg_advisory_unlock(7)`;
      }),
    );
  });

  test("env prints shell exports and dotenv lines for the same URL", async () => {
    const repo = sandbox.repo("env");
    const { url } = await sandbox.json<UpJson>(repo, ["up"]);
    const exports = await sandbox.run(repo, ["env"]);
    const dotenv = await sandbox.run(repo, ["env", "--dotenv", "--name", "TEST_DATABASE_URL"]);

    expect(exports.stdout).toContain(`export DATABASE_URL='${url}'`);
    expect(dotenv.stdout).toContain(`TEST_DATABASE_URL=${url}\n`);
    expect(dotenv.stdout).not.toContain("export");
  });

  test("exec runs a command with DATABASE_URL set and passes its exit code on", async () => {
    const repo = sandbox.repo("exec");
    const { url } = await sandbox.json<UpJson>(repo, ["up"]);
    const printed = await sandbox.run(repo, ["exec", "--", "sh", "-c", 'echo "$DATABASE_URL"; exit 3']);

    expect(printed.code).toBe(3);
    expect(printed.stdout.trim()).toBe(url);
  });
});

describe("Postgres 18", () => {
  test("a worktree whose pgwt.toml asks for 18 runs 18", async () => {
    const repo = sandbox.repo("app18");

    await Bun.write(`${repo}/pgwt.toml`, 'version = "18"\ndatabase = "app"\n');
    const up = await sandbox.json<UpJson>(repo, ["up"]);

    expect(up.version).toStartWith("18.");
    expect(up.url).toEndWith("/app");

    const row = await withSql(up.url, async (sql) => {
      await sql`create extension pg_trgm`;

      return (await sql`select current_setting('server_version_num')::int / 10000 as major, current_database() as db`)[0];
    });

    expect(row).toEqual({ major: 18, db: "app" });
  });

  test("switching a worktree to another major refuses to start until reset", async () => {
    const repo = sandbox.repo("upgrade");
    const first = await sandbox.json<UpJson>(repo, ["up"]);

    expect(first.version).toStartWith("17.");
    await sandbox.run(repo, ["down"]);
    await Bun.write(`${repo}/pgwt.toml`, 'version = "18"\n');
    const refused = await sandbox.run(repo, ["up", "--json"]);

    expect(refused.code).toBe(7);
    expect(JSON.parse(refused.stdout)).toMatchObject({ code: "major_version_mismatch", error: expect.stringContaining("Run pgwt reset to start over on 18") });
    const reset = await sandbox.json<UpJson>(repo, ["reset"]);

    expect(reset.version).toStartWith("18.");
    expect(reset.port).toBe(first.port);
  });
});
