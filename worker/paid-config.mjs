// Run before deploying an explicitly opted-in Paid environment. Generated
// file stays alongside the base config so all relative paths remain valid.
import { readFile, writeFile } from "node:fs/promises";
import { paidOverlay } from "./paid-overlay.js";
const file = new URL("wrangler.jsonc", import.meta.url);
const base = await readFile(file, "utf8");
await writeFile(
  new URL("wrangler.paid.generated.jsonc", import.meta.url),
  paidOverlay(base),
);
