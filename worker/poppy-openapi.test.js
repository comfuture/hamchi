import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, source, issuer } from "./pilot/issuer.js";
import { get, jwksUri, verifySession } from "./poppy-fixture.js";
import { discoverCompany } from "./poppy-discovery.js";
import { poppyTransport } from "./poppy-session.js";

const description = "https://docs.example/description.json";
const server = "https://api.example/catalog";
const metadata =
  "https://api.example/.well-known/oauth-protected-resource/catalog";
const path = "/items/{sku}";
const scope = "orders:read";
const operationId = "get_price";
const review = {
  operationId,
  server,
  path,
  method: "GET",
  request: "가격 {sku} {count}",
  fields: { price: "가격", note: "안내" },
  parameters: {
    sku: { in: "path", type: "string" },
    count: { in: "query", type: "integer" },
  },
};
const doc = () => ({
  openapi: "3.1.1",
  info: { title: "Shop", version: "1" },
  servers: [{ url: server }],
  paths: {
    [path]: {
      parameters: [
        {
          in: "path",
          name: "sku",
          required: true,
          schema: { type: "string", maxLength: 10 },
        },
      ],
      get: {
        operationId,
        parameters: [
          {
            in: "query",
            name: "count",
            schema: { type: "integer", minimum: 1, maximum: 5 },
          },
        ],
        responses: { 200: { description: "ok" } },
      },
    },
  },
});
async function fixture(t) {
  const app = await setup(t, {
    configure(env, company) {
      company.apis.push({
        type: "openapi",
        description: "Prices",
        url: description,
      });
      env.POPPY_OPENAPI_READS = JSON.stringify({
        [source]: {
          identifier: issuer,
          url: description,
          operations: [review],
        },
      });
      env.POPPY_ACCOUNT_READS = JSON.stringify([
        { url: server, issuer, scopes: [scope] },
      ]);
    },
  });
  const { post, env, state, finish, start } = app;
  const { keys } = await get(env, jwksUri);
  const descriptions = [],
    calls = [],
    resources = [],
    tokens = [];
  const config = { doc: doc() };
  state.service = async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.equal(init.body, undefined);
    const headers = new Headers(init.headers);
    if ([metadata, description].includes(url)) {
      assert.deepEqual([...headers.keys()], ["accept"]);
      if (url === description) {
        descriptions.push(url);
        return config.document?.() ?? Response.json(config.doc);
      }
      resources.push(url);
      return (
        config.metadata?.() ??
        Response.json({ resource: server, authorization_servers: [issuer] })
      );
    }
    const { session } = verifySession(headers.get("Poppy-Session"), keys);
    assert.equal(session.aud, issuer);
    assert.equal(session.htu, url.split("?")[0]);
    assert.equal(session.htm, "GET");
    const auth = headers.get("Authorization");
    calls.push({ url, session, auth });
    if (config.private && !auth)
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate":
            'Bearer error="insufficient_scope", scope="orders:read"',
        },
      });
    if (auth) {
      assert.equal(auth, "DPoP private-access");
      assert.ok(headers.has("DPoP") && session.ath);
    }
    return (
      config.result?.() ??
      Response.json({
        price: "450원",
        token: "test-secret",
        more: { cookie: "cookie-secret" },
        note:
          "Bearer private-access " +
          session.sid +
          " https://other.example/leak",
      })
    );
  };
  state.tokenResponse = (params) => {
    tokens.push(params);
    return Response.json({
      access_token: "private-access",
      refresh_token: "private-refresh-" + ++state.serial,
      expires_in: 3600,
      token_type: "DPoP",
      scope,
    });
  };
  const detail = (id) => post("/tasks", { op: "get", id });
  const run = async (text = "가격 사과 2") => {
    const { job } = await post("/chat", {
      agent: true,
      messages: [
        { role: "user", content: "@poppy:shop.example:openapi " + text },
      ],
      url: "https://other.example",
      method: "POST",
      headers: { Authorization: "bad" },
      body: { purchase: true },
    });
    return detail(job);
  };
  const resume = async (item) => {
    const { job } = await post("/tasks", {
      op: "poppy-resume",
      id: item.id,
      confirmation: item.authorization.confirmation,
    });
    return detail(job);
  };
  return {
    ...app,
    descriptions,
    calls,
    resources,
    tokens,
    config,
    run,
    resume,
    login: async () => finish(await start()),
  };
}

test("3.0 and 3.1 use a public document and sign only the compiled GET with exact encoded parameters", async (t) => {
  const { run, config, calls, descriptions, env, vault } = await fixture(t);
  for (const version of ["3.0.3", "3.1.1"]) {
    config.doc.openapi = version;
    const result = await run();
    assert.match(
      result.entries.at(-1).message,
      /가격 · 450원\n안내 · \[보호됨\]/,
    );
    const call = calls.at(-1);
    assert.equal(
      call.url,
      server + "/items/" + encodeURIComponent("사과") + "?count=2",
    );
    assert.equal(call.auth, null);
    assert.doesNotMatch(
      JSON.stringify(result),
      /test-secret|cookie-secret|private-access|other.example/,
    );
    assert.ok(!JSON.stringify(result).includes(call.session.sid));
  }
  assert.equal(descriptions.length, 2);
  assert.equal(calls.length, 2);
  const company = await discoverCompany(source, fetch);
  const send = poppyTransport(env, vault, "unlisted", company, assert.fail);
  const target = calls[0].url;
  await assert.rejects(
    send("openapi", target, {
      route: { target, server, identifier: issuer, description },
    }),
    /Unlisted/,
  );
});

test("a reviewed operation cannot change server, security scheme, method, path or reference targets", async (t) => {
  const { run, config, calls, descriptions } = await fixture(t);
  for (const change of [
    (d) => (d.openapi = "3.2.0"),
    (d) => d.servers.push({ url: "https://other.example" }),
    (d) => (d.servers[0].url = "https://api.example/other"),
    (d) => (d.servers[0].variables = { zone: {} }),
    (d) => (d.paths[path].get.servers = [{ url: server }]),
    (d) => (d.paths[path].get.requestBody = {}),
    (d) => (d.paths[path].get.operationId = "delete_price"),
    (d) =>
      (d.paths[path].get.parameters[0].schema = {
        $ref: "https://other.example/schema",
      }),
    (d) =>
      (d.components = {
        securitySchemes: {
          key: { type: "apiKey", in: "header", name: "API-Key" },
        },
      }),
    (d) => (d.paths["/items/사과"] = { get: { operationId: "other" } }),
  ]) {
    config.doc = doc();
    change(config.doc);
    assert.match((await run()).entries.at(-1).message, /검토한 OpenAPI/);
  }
  assert.equal(calls.length, 0);
  assert.equal(descriptions.length, 10);
});

test("reject invalid argument types and unsupported constraints without dispatch or channel fallback", async (t) => {
  const { run, config, calls, descriptions, env } = await fixture(t);
  for (const text of [
    "구매 사과 2",
    "가격 사과 1&pay=1",
    "가격 ../other 2",
    "가격 x 3 추가",
    "가격 https://a.com 2",
  ])
    assert.match((await run(text)).entries.at(-1).message, /검토한 OpenAPI/);
  assert.equal(descriptions.length, 0);
  await run("가격 사과 6");
  await run("가격 사과 two");
  config.doc.paths[path].get.parameters[0].schema.pattern = ".*";
  await run();
  config.doc = doc();
  config.doc.paths[path].parameters[0].in = "header";
  await run();
  env.POPPY_OPENAPI_READS = JSON.stringify({
    [source]: {
      identifier: issuer,
      url: "https://docs.example/not-listed",
      operations: [review],
    },
  });
  await run();
  assert.equal(calls.length, 0);
  assert.equal(descriptions.length, 4);
});

test("refuse redirects, excessive nesting, oversized descriptions and oversized or malformed results", async (t) => {
  const { run, config, calls } = await fixture(t);
  const big = "x".repeat(256 * 1024);
  const redirect = () => Response.redirect("https://other.example/leak");
  config.document = redirect;
  await run();
  config.document = () => Response.json({ ...doc(), extra: big });
  await run();
  config.document = () =>
    Response.json({
      ...doc(),
      extra: Array.from({ length: 30 }).reduce((o) => ({ o }), {}),
    });
  await run();
  assert.equal(calls.length, 0);
  delete config.document;
  config.result = redirect;
  assert.ok((await run()).entries.find((e) => e.failed));
  for (const result of [
    () => Response.json({ data: big }),
    () => new Response("not JSON"),
  ]) {
    config.result = result;
    assert.match((await run()).entries.at(-1).message, /응답을 확인/);
  }
  config.result = () => Response.json({ note: "y".repeat(9999) });
  assert.equal((await run()).entries.at(-1).message.length, 6000);
  assert.equal(calls.length, 4);
});

test("consent pins the operation, freshly loaded document and token audience to the server, never the description", async (t) => {
  const { run, resume, config, login, resources, tokens, calls, descriptions } =
    await fixture(t);
  config.private = true;
  config.doc.components = {
    securitySchemes: { account: { type: "http", scheme: "bearer" } },
  };
  config.doc.security = [{ account: [] }];
  await login();
  const prompt = await run();
  assert.deepEqual(prompt.authorization.scopes, [scope]);
  assert.equal(calls[0].auth, null);
  const result = await resume(prompt);
  assert.match(result.entries.at(-1).message, /450원/);
  assert.equal(descriptions.length, 2);
  assert.deepEqual(resources, [metadata]);
  assert.equal(tokens.at(-1).resource, server);
  assert.equal(tokens.at(-1).scope, scope);
  assert.equal(calls[1].url, calls[0].url);
  assert.doesNotMatch(JSON.stringify(result), /private-access|test-secret/);
  const stale = await run();
  config.doc.info.version = "2";
  assert.match((await resume(stale)).entries.at(-1).message, /검토한 OpenAPI/);
  for (const value of [
    { resource: "https://api.example/sibling" },
    { resource: server, authorization_servers: ["https://other.example"] },
  ]) {
    config.metadata = () => Response.json(value);
    assert.match(
      (await resume(await run())).entries.at(-1).message,
      /허용하지/,
    );
  }
  assert.equal(calls.filter((c) => c.auth).length, 1);
  assert.equal(tokens.length, 2);
});
