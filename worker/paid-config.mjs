// Run before deploying an explicitly opted-in Paid environment. Generated
// file stays alongside the base config so all relative paths remain valid.
import { readFile, writeFile } from "node:fs/promises";
const file = new URL("wrangler.jsonc", import.meta.url);
const base = await readFile(file, "utf8");
if (/["']worker_loaders["']\s*:|["']vars["']\s*:/.test(base))
  throw Error("Review paid config overlay against changed base config");
await writeFile(
  new URL("wrangler.paid.generated.jsonc", import.meta.url),
  base.replace(
    "{",
    '{\n  "worker_loaders": [{"binding":"LOADER"}],\n  "vars": {"CODE_EXECUTION_ENABLED":"true"},',
  ),
);
