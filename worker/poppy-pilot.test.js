import assert from "node:assert/strict";
import { test } from "node:test";
import { poppyMcp } from "./poppy-mcp.js";
import { pilot } from "./pilot/harness.js";
import { discoverCompany } from "./poppy-discovery.js";
import { poppyTransport } from "./poppy-session.js";

const source = "shop.example";
async function setup(t) {
  const app = pilot(),
    { shop, post } = app;
  t.mock.method(globalThis, "fetch", shop.handle);
  const connections = (body, index) => post("/connections", body, index);
  const save = async (index = 0) => {
    const { confirmation } = await connections(
      { op: "poppy-preview", source },
      index,
    );
    assert.equal(
      (await connections({ op: "poppy-save", source, confirmation }, index))
        .status,
      "saved",
    );
  };
  await save();
  async function run(channel, request, index = 0) {
    const { job } = await post(
      "/chat",
      {
        agent: true,
        messages: [
          {
            role: "user",
            content: "@poppy:shop.example:" + channel + " " + request,
          },
        ],
      },
      index,
    );
    assert.ok(job);
    return post("/tasks", { op: "get", id: job }, index);
  }
  return { ...app, connections, save, run };
}

test("signed Worker endpoints recover a lost reply, verify public client keys, and isolate installations", async (t) => {
  const { run, shop, lookups, post, save, connections } = await setup(t);
  const first = await run("conversation", "영업시간");
  assert.match(JSON.stringify(first), /오전 9시/);
  assert.equal(shop.report().requests, 2);
  assert.equal(shop.report().turns, 1);
  assert.equal(new Set(shop.checks.map((c) => c.sid)).size, 1);
  const { job } = await post("/tasks", {
    op: "conversation",
    id: first.id,
    mode: "ask",
    topic: "배송비",
  });
  const next = await post("/tasks", { op: "get", id: job });
  assert.match(JSON.stringify(next), /3000원/);
  assert.doesNotMatch(JSON.stringify(next), /오전 9시/);
  assert.equal(shop.report().turns, 2);
  assert.equal(new Set(shop.checks.map((c) => c.sub)).size, 1);
  assert.deepEqual((await connections({ op: "suggest" }, 1)).companies, []);
  assert.deepEqual(
    (await post("/tasks", { op: "list", awaiting: [first.id] }, 1)).items,
    [],
  );
  await save(1);
  assert.match(JSON.stringify(await run("mcp", "사과 가격", 1)), /500원/);
  assert.notEqual(shop.checks[0].sub, shop.checks.at(-1).sub);
  assert.equal(lookups.length, 2);
});

test("metadata drift, refusal and the pilot switch stop dispatch while ordinary API probes still work", async (t) => {
  const { env, connections, shop, run, post } = await setup(t);
  shop.doc.organization.name = "Changed";
  await run("mcp", "사과 가격");
  assert.equal(shop.checks.length, 0);
  shop.doc.organization.name = "테스트 상점";
  shop.refuse = true;
  await run("mcp", "사과 가격");
  assert.deepEqual(
    shop.checks.map((c) => c.path),
    ["/tasks"],
  );
  shop.refuse = false;
  const { id } = await run("conversation", "영업시간");
  const count = shop.checks.length;
  delete env.POPPY_PILOT;
  assert.deepEqual((await connections({ op: "suggest" })).companies, []);
  assert.ok(!(await post("/tasks", { op: "get", id })).conversation);
  const direct = await post("/chat", {
    agent: true,
    messages: [{ role: "user", content: "@poppy:shop.example:mcp 사과 가격" }],
  });
  assert.equal(direct.mode, "answer");
  assert.match(direct.text, /사용할 수 없는/);
  const { items } = await connections({
    op: "save",
    kind: "api",
    label: "Existing",
    endpoint: "https://legacy.example/api",
    secret: "synthetic",
  });
  let verified = false;
  globalThis.fetch = async (url, { headers }) => {
    verified =
      url === "https://legacy.example/api" &&
      headers.Authorization === "Bearer synthetic" &&
      !headers["Poppy-Session"];
    return Response.json({});
  };
  assert.ok(
    (await connections({ op: "check", id: items[0].id })).ok && verified,
  );
  assert.equal(shop.checks.length, count);
  env.POPPY_PILOT = "enabled";
  assert.equal((await connections({ op: "suggest" })).companies.length, 2);
});

test("the same task can switch between advertised services with one Session and fresh proofs", async (t) => {
  const { env, shop, owners } = await setup(t);
  const company = await discoverCompany(source, shop.handle);
  const send = poppyTransport(
    env,
    env.VAULT.getByName(owners[0]),
    "cross-channel",
    company,
    shop.handle,
  );
  const result = await poppyMcp.run({
    env,
    company,
    request: "사과 가격",
    redact: (value) => value,
    send: (target, options) => send("mcp", target, options),
  });
  assert.match(result, /500원/);
  const body = JSON.stringify({
    id: crypto.randomUUID(),
    message: { author: { type: "agent" }, text: "영업시간" },
  });
  const ask = () =>
    send("conversation", company.conversations[0].endpoint, {
      method: "POST",
      body,
    });
  await assert.rejects(ask, /transport failed/);
  assert.equal((await ask()).status, 201);
  assert.equal(shop.report().proofs, 7);
  assert.equal(new Set(shop.checks.map((c) => c.sid)).size, 1);
  assert.equal(new Set(shop.checks.map((c) => c.sub)).size, 1);
});

test("Company verifier rejects replay and a corrupted session signature", async (t) => {
  const { env, shop, owners } = await setup(t);
  const company = await discoverCompany(source, shop.handle);
  let captured;
  const send = poppyTransport(
    env,
    env.VAULT.getByName(owners[0]),
    "verify",
    company,
    (url, init) => {
      captured = init;
      return shop.handle(url, init);
    },
  );
  await send("tasks", company.tasks);
  await assert.rejects(shop.handle(company.tasks, captured));
  const token = captured.headers.get("Poppy-Session");
  const parts = token.split(".");
  parts[2] = Buffer.alloc(64).toString("base64url");
  captured.headers.set("Poppy-Session", parts.join("."));
  await assert.rejects(shop.handle(company.tasks, captured), /invalid signature/);
  assert.equal(shop.report().proofs, 1);
});
