import test from "node:test";
import assert from "node:assert/strict";
import { Registry, itemId } from "./registry.js";
import { database } from "./test-d1.js";
test("legacy IDs survive migration and only credential ciphertext stays in each vault", async () => {
  const db = database(),
    store = new Map();
  store.put = store.set.bind(store);
  store.list = ({ prefix }) =>
    new Map([...store].filter(([k]) => k.startsWith(prefix)));
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const r = new Registry(db, "first", store, () => key);
  const entry = {
    kind: "login",
    label: "demo",
    origin: "https://example.org",
    value: {
      endpoint: "https://example.org/login",
      username: "private-user",
      secret: "private-password",
    },
  };
  const id = await itemId(entry.kind, entry.origin, entry.label);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(id) },
    key,
    new TextEncoder().encode(JSON.stringify(entry)),
  );
  store.set(id, { iv, cipher });
  await r.migrate();
  await r.migrate();
  assert(!store.has(id));
  assert.equal((await r.read(id)).value.username, entry.value.username);
  assert.equal((await r.list()).length, 1);
  const row = await r.row(id);
  assert(!JSON.stringify(row).includes("private-"));
  assert.deepEqual(
    Object.keys(
      await r.decrypt(
        row.credential_ref,
        store.get(row.credential_ref),
        JSON.stringify([row.credential_ref, id, row.kind, row.endpoint]),
      ),
    ),
    ["username", "secret"],
  );
  const other = new Registry(db, "second", new Map(), () => key);
  assert.equal(await other.read(id), null);
  assert.deepEqual(await other.list(), []);
  await r.upsert(id, entry);
  assert(!store.has(row.credential_ref));
  await db
    .prepare("UPDATE connectors SET endpoint=? WHERE owner=?")
    .bind("https://other.test", "first")
    .run();
  await assert.rejects(r.read(id));
  await r.remove(id);
  assert.equal(store.size, 1);
  await r.upsert(id, {
    ...entry,
    kind: "mcp",
    value: { endpoint: entry.origin + "/mcp" },
  });
  assert.equal((await r.row(id)).credential_ref, null);
  assert.equal(store.size, 1);
});

test("passwordless identifiers are sealed and not offered for password submission", async () => {
  const store = new Map();
  store.put = store.set.bind(store);
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const registry = new Registry(database(), "first", store, () => key);
  const id = await itemId("login", "https://linear.app", "Linear");
  await registry.upsert(id, {
    kind: "login",
    origin: "https://linear.app",
    label: "Linear",
    value: {
      method: "email-code",
      username: "fixture@example.org",
      endpoint: "https://linear.app/login",
      provider: "linear",
    },
  });
  const listed = await registry.list();
  assert.equal(listed[0].identifierOnly, true);
  assert(!JSON.stringify(await registry.row(id)).includes("fixture"));
  assert.deepEqual(
    (await registry.read(id)).value.username,
    "fixture@example.org",
  );
  assert.equal((await registry.read(id)).value.secret, undefined);
});
