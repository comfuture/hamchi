import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { diskReader, pythonDisk } from "./python-disk.js";

test("unaligned reads cross blocks and evict the least recently used block", () => {
  const reads = [];
  const disk = diskReader({ size: 35, chunk: 2 }, (i) => {
    reads.push(i);
    return Uint8Array.from([2 * i, 2 * i + 1].filter((x) => x < 35));
  });
  assert.deepEqual([...disk.read(1, 3)], [1, 2, 3]);
  disk.read(0, 32);
  disk.read(0, 1);
  disk.read(32, 3);
  assert.deepEqual(
    reads,
    Array.from({ length: 18 }, (_, i) => i),
  );
  assert.deepEqual([...disk.read(2, 1)], [2]);
  assert.equal(reads.at(-1), 1);
  assert.throws(() => disk.read(34, 2), RangeError);
  assert.throws(
    () => diskReader({ size: 3, chunk: 2 }, () => new Uint8Array(1)).read(0, 1),
    /Truncated/,
  );
});

test("verified groups survive an interrupted download and only stale groups reload", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query, ...args) {
      const stmt = db.prepare(query);
      if (!query.startsWith("SELECT")) return stmt.run(...args);
      const rows = stmt.all(...args);
      rows.one = () => rows[0];
      return rows;
    },
  };
  const parts = [
    [0, 1, 2, 3],
    [4, 5, 6],
  ].map((x) => new Uint8Array(x));
  const manifest = {
    chunk: 2,
    group: 2,
    size: 7,
    blocks: parts.map((b) => createHash("sha256").update(b).digest("hex")),
  };
  const requests = [];
  let bad = true;
  const assets = {
    async fetch(url) {
      const i = Number(/python-(\d+)/.exec(url)[1]);
      requests.push(i);
      return new Response(
        i === 1 && bad ? new Uint8Array([8, 9, 10]) : parts[i],
      );
    },
  };
  await assert.rejects(pythonDisk(assets, sql, manifest), /checksum/);
  bad = false;
  const disk = await pythonDisk(assets, sql, manifest);
  assert.deepEqual([...disk.read(3, 4)], [3, 4, 5, 6]);
  requests.length = 0;
  await pythonDisk(assets, sql, manifest);
  assert.deepEqual(requests, []);
  sql.exec("UPDATE python_blocks SET sha='old' WHERE i=1");
  await pythonDisk(assets, sql, manifest);
  assert.deepEqual(requests, [0]);
});
