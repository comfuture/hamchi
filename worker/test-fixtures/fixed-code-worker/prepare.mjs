import { copyFile } from "node:fs/promises";
await copyFile(
  new URL(import.meta.resolve("@jitl/quickjs-wasmfile-release-sync/wasm")),
  new URL("./quickjs.wasm", import.meta.url),
);
