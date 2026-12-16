import manifest from "./python-image.json" with { type: "json" };

// Only the immutable /usr image enters SQLite. Never cache a guest's writes.
export async function pythonDisk(assets, sql, image = manifest) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS python_blocks (i INTEGER PRIMARY KEY, sha TEXT NOT NULL, data BLOB NOT NULL)",
  );
  const count = Math.ceil(image.size / image.chunk);
  sql.exec("DELETE FROM python_blocks WHERE i >= ?", count);
  const cached = new Map(
    [...sql.exec("SELECT i,sha FROM python_blocks")].map(({ i, sha }) => [
      i,
      sha,
    ]),
  );
  // Bound in-flight asset buffers. Save verified blocks as they arrive so an
  // interrupted first boot only has to retry missing blocks.
  let next = 0;
  async function fill() {
    while (next < image.blocks.length) {
      const i = next++;
      const expected = image.blocks[i];
      const first = i * image.group;
      const end = Math.min(first + image.group, count);
      let complete = true;
      for (let j = first; j < end; j++)
        if (cached.get(j) !== expected) complete = false;
      if (complete) continue;
      const res = await assets.fetch(
        "https://assets.internal/python-" + i + ".bin",
      );
      if (!res.ok) throw Error("Python asset unavailable");
      const bytes = await res.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const hex = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join(
        "",
      );
      if (hex !== expected) throw Error("Python asset checksum mismatch");
      // One 4 MiB transfer, smaller rows for random reads in the VM.
      for (let j = first; j < end; j++) {
        const offset = (j - first) * image.chunk;
        sql.exec(
          "INSERT OR REPLACE INTO python_blocks VALUES (?, ?, ?)",
          j,
          expected,
          bytes.slice(offset, offset + image.chunk),
        );
      }
    }
  }
  // Finish outstanding writes before a failed boot can release its lease.
  const results = await Promise.allSettled([fill(), fill()]);
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
  return diskReader(
    image,
    (i) =>
      new Uint8Array(
        sql.exec("SELECT data FROM python_blocks WHERE i=?", i).one().data,
      ),
  );
}

// Kernel reads may span blocks. Retain at most 8 MiB outside the 64 MiB VM.
export function diskReader({ size, chunk }, load) {
  const recent = new Map();
  return {
    size,
    read(pos, n) {
      if (pos < 0 || n < 0 || pos + n > size)
        throw RangeError("Invalid disk range");
      const result = new Uint8Array(n);
      for (let offset = 0; offset < n;) {
        const at = pos + offset,
          i = Math.floor(at / chunk),
          start = at % chunk;
        let bytes = recent.get(i);
        if (bytes) recent.delete(i);
        else {
          bytes = load(i);
          if (bytes.length !== Math.min(chunk, size - i * chunk))
            throw Error("Truncated disk block");
          if (recent.size >= 16) recent.delete(recent.keys().next().value);
        }
        recent.set(i, bytes);
        const count = Math.min(n - offset, bytes.length - start);
        result.set(bytes.subarray(start, start + count), offset);
        offset += count;
      }
      return result;
    },
  };
}
