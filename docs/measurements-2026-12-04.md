# pgwt measurements, 4 Dec 2026

Raw output of `bun tools/bench.ts dist/pgwt-darwin-arm64` (pgwt 0.1.0, Postgres 17.12.0), twice, on the same Mac as the Docker benchmark ([`benchmark-2026-12-04.md`](benchmark-2026-12-04.md)). Other agents were working on the machine both times; the 1-minute load average is in each header. Run A predates two script fixes: its `footprint` parser read 0 and its copy comparison used `fs.cpSync`, which clones on APFS, so those rows are left out. The internal disk was 93–94% full.

## Run A

Measured 2026-12-04T15:38:45.261Z on Apple M3 Pro (11 cores), Darwin 27.2.0, 5 rounds, 1-minute load 17–21

| What | Median | n | Spread | How |
|---|---:|---:|---|---|
| Download and unpack Postgres 17 (once per version), then initdb once | 12218 ms | 1 | 12218–12218 ms | `pgwt install 17` with an empty cache |
| First `up` on a machine: initdb, then start | 1396 ms | 1 | 1396–1396 ms | `pgwt up`, binaries cached, no base yet |
| New worktree: clone the cached initdb, start | 175 ms | 5 | 130–192 ms | `pgwt up` in a new git repo |
| Warm start: data exists, server stopped | 118 ms | 5 | 110–125 ms | `pgwt up` after `pgwt down` |
| `url` while the server runs | 65 ms | 5 | 52–76 ms | `pgwt url` |
| Stop | 56 ms | 5 | 53–71 ms | `pgwt down` (SIGINT, fast shutdown) |
| Build a 2M-row template (initdb clone, seed, stop) | 18288 ms | 1 | 18288–18288 ms | `pgwt template build big -- psql -c …` |
| Reset from that template (435 MB): stop, clone, start | 162 ms | 5 | 140–163 ms | `pgwt reset --from big` |
| Clone the 435 MB template's data folder | 8 ms | 5 | 7–10 ms | `cloneDir()` (one `clonefile(2)` on macOS) |
| Idle RAM, 1 server (RSS of the postmaster and its children) | 17.8 MB | 1 | 17.8 | `pgwt status` RSS, 15 s after start |
| Idle RAM, 5 servers (sum) | 97.8 MB | 1 | 97.8 | same, 5 worktrees |
| Disk per new worktree, as `du` counts it (a clone shares these blocks) | 38.7 MB | 1 | 38.7 | `pgwt status` (du -sk of the instance) |
| Postgres binaries on disk, per version | 297.8 MB | 1 | 297.8 | du -sk ~/.cache/pgwt/<version> |
| pgwt binary | 84.6 MB | 1 | 84.6 | the compiled executable |

## Run B

Measured 2026-12-04T15:41:37.765Z on Apple M3 Pro (11 cores), Darwin 27.2.0, 5 rounds, 1-minute load 33–67

| What | Median | n | Spread | How |
|---|---:|---:|---|---|
| Download and unpack Postgres 17 (once per version), then initdb once | 14110 ms | 1 | 14110–14110 ms | `pgwt install 17` with an empty cache |
| First `up` on a machine: initdb, then start | 1753 ms | 1 | 1753–1753 ms | `pgwt up`, binaries cached, no base yet |
| New worktree: clone the cached initdb, start | 243 ms | 5 | 214–495 ms | `pgwt up` in a new git repo |
| Warm start: data exists, server stopped | 198 ms | 5 | 146–240 ms | `pgwt up` after `pgwt down` |
| `url` while the server runs | 97 ms | 5 | 65–205 ms | `pgwt url` |
| Stop | 82 ms | 5 | 65–118 ms | `pgwt down` (SIGINT, fast shutdown) |
| Build a 2M-row template (initdb clone, seed, stop) | 32015 ms | 1 | 32015–32015 ms | `pgwt template build big -- psql -c …` |
| Reset from that template (435 MB): stop, clone, start | 337 ms | 5 | 207–409 ms | `pgwt reset --from big` |
| Clone the 435 MB template's data folder | 9 ms | 5 | 8–10 ms | `cloneDir()` (one `clonefile(2)` on macOS) |
| For comparison: `cp -c -R` (clones file by file) | 363 ms | 3 | 315–659 ms | `cp -c -R` |
| For comparison: `cp -R` (copies the bytes) | 1324 ms | 3 | 1249–1428 ms | `cp -R` |
| Idle RAM, 1 server (RSS of the postmaster and its children) | 17.6 MB | 1 | 17.6 | `pgwt status` RSS, 15 s after start |
| Idle RAM, 5 servers (sum) | 87.7 MB | 1 | 87.7 | same, 5 worktrees |
| Idle RAM, 1 server (phys_footprint, what Activity Monitor shows) | 15.3 MB | 1 | 15.3 | `footprint -p` per process |
| Idle RAM, 5 servers (phys_footprint sum) | 76.6 MB | 1 | 76.6 | same, 5 worktrees |
| The idle watcher (one per machine while any server runs) | 29.0 MB | 1 | 29.0 | RSS of `pgwt watch`, 5 s after start |
| Disk per new worktree, as `du` counts it (a clone shares these blocks) | 38.7 MB | 1 | 38.7 | `pgwt status` (du -sk of the instance) |
| Postgres binaries on disk, per version | 298.5 MB | 1 | 298.5 | du -sk ~/.cache/pgwt/<version> |
| pgwt binary | 84.7 MB | 1 | 84.7 | the compiled executable |
