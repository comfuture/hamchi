import { execFileSync } from "node:child_process";
import image from "./python-image.json" with { type: "json" };
import { fetchDistro } from "unkernel/node";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, readdir, unlink } from "node:fs/promises";
const base = await readFile(await fetchDistro("alpine"));
if (
  createHash("sha256").update(base).digest("hex") !==
  "dc82c43f120ba8e0ff9444dc80da489519c8e97fcd9c979b99630e12f297046a"
)
  throw Error("Unexpected Alpine image");
await mkdir(".shell-assets", { recursive: true });
await writeFile(".shell-assets/alpine.bin", base);

// Keep binary assets out of Git. A warm deploy needs no Docker or apk access.
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pathFor = (i) => ".shell-assets/python-" + i + ".bin";
const groupBytes = image.chunk * image.group;
let cached = true;
for (const [i, digest] of image.blocks.entries()) {
  const bytes = await readFile(pathFor(i)).catch(() => null);
  if (!bytes || hash(bytes) !== digest) {
    cached = false;
    break;
  }
}
if (!cached) {
  const disk = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--platform",
      "linux/arm64",
      "-i",
      "alpine@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf",
      "sh",
      "-s",
    ],
    {
      input: await readFile("build-python.sh"),
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  if (hash(disk) !== image.sha256 || disk.length !== image.size)
    throw Error("Unexpected Python disk. Check the pinned Alpine packages.");
  for (const [i, digest] of image.blocks.entries()) {
    const bytes = disk.subarray(i * groupBytes, (i + 1) * groupBytes);
    if (hash(bytes) !== digest) throw Error("Invalid Python disk manifest");
    await writeFile(pathFor(i), bytes);
  }
}
for (const file of await readdir(".shell-assets")) {
  const match = /^python-(\d+)\.bin$/.exec(file);
  if (match && Number(match[1]) >= image.blocks.length)
    await unlink(".shell-assets/" + file);
}
