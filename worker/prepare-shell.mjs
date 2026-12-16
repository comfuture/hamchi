import { cp } from "node:fs/promises";
import { fetchDistro } from "unkernel/node";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
const base = await readFile(await fetchDistro("alpine"));
if (
  createHash("sha256").update(base).digest("hex") !==
  "dc82c43f120ba8e0ff9444dc80da489519c8e97fcd9c979b99630e12f297046a"
)
  throw Error("Unexpected Alpine image");
await mkdir(".shell-assets", { recursive: true });
await writeFile(".shell-assets/alpine.bin", base);

await cp("notify", ".shell-assets/notify", { recursive: true });
