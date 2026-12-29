import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "jsonc-parser";
import { paidOverlay } from "./paid-overlay.js";

test("paid overlay parses comments/trailing commas and preserves config", async () => {
  const base = await readFile(
    new URL("./wrangler.jsonc", import.meta.url),
    "utf8",
  );
  const withComment = '// setup {not the root}, "vars": comment only\n' + base;
  const expected = parse(base);
  const json = JSON.parse(paidOverlay(withComment));
  assert.deepEqual(json, {
    ...expected,
    worker_loaders: [{ binding: "LOADER" }],
    vars: { CODE_EXECUTION_ENABLED: "true" },
  });
  assert.deepEqual(parse(withComment), expected);
});

test("paid overlay fails closed on malformed config or existing bindings", () => {
  for (const text of [
    "{",
    "[]",
    "null",
    '{"vars":{}}',
    '{"worker_loaders":[]}',
    '{"v\\u0061rs":{}}',
  ]) {
    assert.throws(() => paidOverlay(text));
  }
});
