import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import { transformSync } from "amaro";

const typescriptPlugins = ["/node_modules/oxlint-plugin-anti-slop/"];

registerHooks({
  load(url, context, nextLoad) {
    const isPluginSource = url.startsWith("file:") && url.endsWith(".ts") && typescriptPlugins.some((segment) => url.includes(segment));

    if (!isPluginSource) return nextLoad(url, context);
    const filename = fileURLToPath(url);
    const { code } = transformSync(readFileSync(filename, "utf8"), { filename, mode: "strip-only" });

    return { format: "module", shortCircuit: true, source: code };
  },
});
