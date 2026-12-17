import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./test-d1.js";
import { Registry, itemId } from "./registry.js";
import { companyRequest, listCompanies } from "./poppy-companies.js";

const source = "shop.example";
const preview = { op: "poppy-preview", source };
function save({ confirmation, id }) {
  return { op: "poppy-save", source, confirmation, id };
}

function fixture() {
  const db = database();
  const calls = [];
  const doc = {
    protocol_version: "1.0",
    organization: { domain: source, name: "테스트 상점" },
    apis: [
      {
        type: "mcp",
        description: "lookup",
        url: "https://api.example/lookup?test=omit",
      },
    ],
  };
  const transport = async (url, opts) => {
    calls.push(url);
    assert.equal(opts.credentials, "omit");
    assert.deepEqual(opts.headers, { Accept: "application/json" });
    if (url === "https://" + source + "/.well-known/poppy.json")
      return Response.redirect(
        "https://" + doc.organization.domain + "/.well-known/poppy.json",
      );
    if (
      url ===
      "https://" + doc.organization.domain + "/.well-known/poppy.json"
    )
      return Response.json(doc);
    if (
      url ===
      "https://" +
        doc.organization.domain +
        "/.well-known/oauth-protected-resource"
    )
      return new Response(null, { status: 404 });
    throw Error("unexpected URL");
  };
  doc.organization.domain = "store.example";
  return {
    db,
    doc,
    calls,
    request: (body, owner = "one") =>
      companyRequest(db, owner, body, transport),
  };
}

test("confirmation revalidates the source and never creates a credential or executable mention", async () => {
  const { db, request, calls } = fixture();
  const registry = new Registry(db, "one", new Map());
  const legacyId = await itemId("api", "https://shop.example", "shop");
  await db
    .prepare(
      "INSERT INTO connectors(owner,id,kind,label,endpoint,credential_ref,updated) VALUES(?,?,?,?,?,?,?)",
    )
    .bind(
      "one",
      legacyId,
      "api",
      "shop",
      "https://shop.example",
      "encrypted-ref",
      1,
    )
    .run();
  const original = await registry.row(legacyId);
  const first = await request(preview);
  assert.equal(first.status, "preview");
  assert.equal(first.company.domain, "store.example");
  assert.deepEqual(first.company.channels, ["mcp"]);
  assert.deepEqual(first.company.hosts, ["api.example"]);
  assert.deepEqual(await listCompanies(db, "one"), []);
  assert.equal(
    (
      await request({
        ...save(first),
        owner: "two",
        company: { name: "forged" },
      })
    ).status,
    "saved",
  );
  assert.equal(calls.length, 6);
  const [row] = await listCompanies(db, "one");
  assert.equal(row.name, "테스트 상점");
  assert(!JSON.stringify(row).includes("omit"));
  assert.equal((await request({ ...preview, id: row.id })).status, "current");
  assert.equal((await request(save(first), "two")).status, "changed");
  assert.deepEqual(await listCompanies(db, "two"), []);
  assert.equal(
    (await request({ ...preview, id: row.id }, "two")).status,
    "stale",
  );
  await request({ op: "poppy-delete", id: row.id }, "two");
  assert.deepEqual(await listCompanies(db, "one"), [row]);
  await request({ op: "poppy-delete", id: row.id });
  assert.deepEqual(await listCompanies(db, "one"), []);
  assert.deepEqual(await registry.row(legacyId), original);
  assert.deepEqual(
    (await registry.list()).map((r) => r.id),
    [legacyId],
  );
});

test("reject changed destinations even on the same host and replace identity only after reconfirmation", async () => {
  const { db, request, doc } = fixture();
  const first = await request(preview);
  doc.apis[0].url = "https://api.example/new";
  const changed = await request(save(first));
  assert.equal(changed.status, "changed");
  assert.deepEqual(await listCompanies(db, "one"), []);
  assert.equal((await request(save(changed))).status, "saved");
  const [old] = await listCompanies(db, "one");
  doc.organization.domain = "new.example";
  const update = await request({ ...preview, id: old.id });
  assert.equal(update.previous.identifier, "https://store.example");
  assert.equal(update.company.identifier, "https://new.example");
  assert.deepEqual(await listCompanies(db, "one"), [old]);
  assert.equal((await request(save(update))).status, "saved");
  const [next] = await listCompanies(db, "one");
  assert.notEqual(next.id, old.id);
  assert.equal((await request(save(update))).status, "stale");
  doc.organization.name = "Updated";
  const late = await request({ ...preview, id: next.id });
  await request({ op: "poppy-delete", id: next.id });
  assert.equal((await request(save(late))).status, "stale");
  assert.deepEqual(await listCompanies(db, "one"), []);
});

test("unavailable, unsupported and invalid discovery results are distinct and never overwrite a saved Company", async () => {
  const { db, request } = fixture();
  await request(save(await request(preview)));
  const saved = await listCompanies(db, "one");
  for (const [expected, fetch] of [
    [
      "unavailable",
      () => {
        throw Error("offline");
      },
    ],
    ["unavailable", () => new Response(null, { status: 503 })],
    ["unsupported", () => new Response(null, { status: 404 })],
    ["unsupported", () => Response.json({ protocol_version: "2.0" })],
    ["invalid", () => new Response("not json")],
  ])
    assert.deepEqual(await companyRequest(db, "one", preview, fetch), {
      status: expected,
    });
  assert.deepEqual(await listCompanies(db, "one"), saved);
});
