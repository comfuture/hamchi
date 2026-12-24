import { kinds } from "./connections.js";
const utf = new TextEncoder();

export async function itemId(kind, origin, label) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    utf.encode(JSON.stringify([kind, origin, label])),
  );
  return (
    "item:" +
    Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}

// Serialize mutations inside the installation's Durable Object. Neither the
// tenant nor the credential reference can be supplied in a client request.
export class Registry {
  constructor(db, owner, storage, key) {
    this.db = db;
    this.owner = owner;
    this.storage = storage;
    this.key = key;
    this.queue = Promise.resolve();
  }
  run(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
  sql(query, ...args) {
    return this.db.prepare(query).bind(this.owner, ...args);
  }
  row(id) {
    return this.sql(
      "SELECT * FROM connectors WHERE owner=? AND id=?",
      id,
    ).first();
  }
  async decrypt(key, row, aad = key) {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: row.iv, additionalData: utf.encode(aad) },
      await this.key(),
      row.cipher,
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async legacy(id) {
    const row = await this.storage.get(id);
    return row ? this.decrypt(id, row) : null;
  }
  async migrate() {
    const pending = await this.storage.get("registry:pending");
    if (pending) {
      const row = await this.row(pending.id);
      for (const ref of pending.refs)
        if (row?.credential_ref !== ref) await this.storage.delete(ref);
      await this.storage.delete("registry:pending");
    }
    if (await this.storage.get("registry:v1")) return;
    const rows = await this.storage.list({ prefix: "item:" });
    for (const [id, row] of rows) {
      const entry = await this.decrypt(id, row);
      if (!kinds.includes(entry.kind)) continue;
      if (!(await this.row(id))) await this.upsert(id, entry);
      // Check the round trip before retiring the legacy ciphertext. If a
      // previous migration was interrupted, never overwrite the newer row.
      const restored = await this.read(id);
      if (!restored?.value.secret) throw Error("migration incomplete");
      await this.storage.delete(id);
    }
    await this.storage.put("registry:v1", true);
  }
  async upsert(id, { kind, origin, label, value }) {
    const { endpoint, username, secret, provider, method } = value;
    if (!kinds.includes(kind) || new URL(endpoint).origin !== origin)
      throw Error("origin");
    const previous = await this.row(id);
    const ref = secret || username ? "credential:" + crypto.randomUUID() : null;
    await this.storage.put("registry:pending", {
      id,
      refs: [ref, previous?.credential_ref].filter(Boolean),
    });
    if (ref) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          additionalData: utf.encode(JSON.stringify([ref, id, kind, endpoint])),
        },
        await this.key(),
        utf.encode(JSON.stringify({ username, secret })),
      );
      await this.storage.put(ref, { iv, cipher });
    }
    // Retain ciphertext until D1 acknowledges its replacement, including on
    // ambiguous network errors. Reconcile unused references on the next write.
    const updated = Math.max(Date.now(), (previous?.updated ?? 0) + 1);
    await this.sql(
      "INSERT OR REPLACE INTO connectors(owner,id,kind,label,endpoint,provider,auth_method,credential_ref,updated) VALUES (?,?,?,?,?,?,?,?,?)",
      id,
      kind,
      label,
      endpoint,
      provider ?? null,
      method ?? null,
      ref,
      updated,
    ).run();
    if (kind === "mcp" && value.reads)
      await this.rememberReads(id, updated, value.reads);
    if (previous?.credential_ref)
      await this.storage.delete(previous.credential_ref);
    await this.storage.delete("registry:pending");
    return id;
  }
  // Hints for selection only. A call always discovers the live schema again.
  async rememberReads(id, updated, reads) {
    await this.storage.put("reads:" + id, { updated, reads });
  }
  async list(forTasks = false) {
    const { results } = await this.sql(
      "SELECT id,kind,label,provider,updated,auth_method AS method,endpoint,credential_ref IS NOT NULL AS protected FROM connectors WHERE owner=? ORDER BY updated DESC",
    ).all();
    if (forTasks) {
      const rows = results
        .slice(0, 40)
        .filter((row) => row.kind === "mcp" && !row.provider);
      if (rows.length) {
        const hints = await this.storage.get(
          rows.map((row) => "reads:" + row.id),
        );
        for (const row of rows) {
          const hint = hints.get("reads:" + row.id);
          if (hint?.updated === row.updated) row.reads = hint.reads;
        }
      }
    }
    return results.map((row) => ({
      ...row,
      origin: new URL(row.endpoint).origin,
      protected: !!row.protected,
      identifierOnly: row.method?.endsWith("-code") ?? false,
    }));
  }
  async read(id) {
    const row = await this.row(id);
    if (!row) return this.legacy(id);
    const { endpoint, kind, label, provider, credential_ref: ref } = row;
    const credentials = ref
      ? await this.decrypt(
          ref,
          await this.storage.get(ref),
          JSON.stringify([ref, id, kind, endpoint]),
        )
      : {};
    return {
      updated: row.updated,
      origin: new URL(endpoint).origin,
      kind,
      label,
      value: { endpoint, provider, method: row.auth_method, ...credentials },
    };
  }
  async remove(id) {
    const row = await this.row(id);
    if (!row) return this.storage.delete(id);
    await this.storage.put("registry:pending", {
      id,
      refs: [row.credential_ref].filter(Boolean),
    });
    await this.sql("DELETE FROM connectors WHERE owner=? AND id=?", id).run();
    if (row.credential_ref) await this.storage.delete(row.credential_ref);
    if (row.kind === "mcp") await this.storage.delete("reads:" + id);
    await this.storage.delete("registry:pending");
    return true;
  }
}
