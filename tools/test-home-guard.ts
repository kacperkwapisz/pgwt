import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = realpathSync(os.tmpdir());
const homes = [...new Set([os.homedir(), process.env.HOME ?? ""])];
const outside = homes.filter((home) => path.dirname(home) !== temp || !path.basename(home).startsWith("test-home-"));

if (outside.length > 0) {
  throw new Error(`These tests need a temporary HOME, and HOME is ${outside.join(" and ")}. Run them with \`bun run test\` (tools/temp-home.ts makes one), e.g. \`bun run test src/file.test.ts\`.`);
}
