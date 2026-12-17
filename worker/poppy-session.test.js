import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { discoverCompany } from "./poppy-discovery.js";
import { poppyTransport } from "./poppy-session.js";
import {
  configure,
  get,
  jwksUri,
  Vault,
  verifySession,
} from "./poppy-fixture.js";

const shop = "https://shop.example";
const mcp = "https://hosted.example/mcp";
const chats = "https://hosted.example/chats";
const tasks = shop + "/tasks";
const issuer = shop + "/auth";
const post = { method: "POST", body: '{"test":1}' };
const doc = {
  protocol_version: "1.0",
  organization: { name: "Shop", domain: "shop.example" },
  apis: [
    { type: "mcp", url: mcp, description: "Catalog" },
    { type: "openapi", url: shop + "/spec", description: "API" },
  ],
  agent: {
    protocols: [{ type: "poppy", endpoint: chats, description: "Help" }],
  },
  web: { browser_session_endpoint: shop + "/browser" },
  tasks: { endpoint: tasks },
};
const status = (error) => Response.json({ error }, { status: 400 });
const redirect = (location) =>
  new Response(null, { status: 302, headers: { location } });
function discovery(document = doc, auth = issuer) {
  return async (url) => {
    if (url === shop + "/.well-known/poppy.json")
      return Response.json(document);
    if (url === shop + "/.well-known/oauth-protected-resource")
      return Response.json({ resource: shop, authorization_servers: [auth] });
    assert.equal(
      url,
      shop + "/.well-known/oauth-authorization-server" + new URL(auth).pathname,
    );
    return Response.json({
      issuer: auth,
      protected_resources: [shop],
      grant_types_supported: ["refresh_token", "authorization_code"],
      authorization_endpoint: shop + "/sign-in",
      token_endpoint: shop + "/token",
      revocation_endpoint: shop + "/revoke",
    });
  };
}
const company = await discoverCompany("shop.example", discovery());

function storage() {
  const rows = new Map();
  const tx = { get: (k) => rows.get(k), put: (k, v) => rows.set(k, v) };
  let queue = Promise.resolve();
  return {
    rows,
    transaction(work) {
      const next = queue.then(() => work(tx));
      queue = next.catch(() => {});
      return next;
    },
  };
}

function fixture(respond = () => new Response("ok")) {
  const env = { ...configure(), VAULT_KEY: crypto.randomUUID() };
  const stores = new Map(),
    calls = [];
  function open(job = "job1", descriptor = company, id = "alice") {
    if (!stores.has(id)) stores.set(id, storage());
    const vault = new Vault({ id, storage: stores.get(id) }, env);
    return poppyTransport(env, vault, job, descriptor, async (url, init) => {
      calls.push({ url, ...init });
      return respond(url, init, calls.length);
    });
  }
  return { env, stores, calls, open };
}

async function verify(env, call, aud = issuer) {
  const { keys } = await get(env, jwksUri);
  const { url, headers, method, credentials } = call;
  assert.equal(credentials, "omit");
  assert.equal(call.redirect, "manual");
  assert.equal(headers.get("Poppy-Version"), "1.0");
  const { session } = verifySession(headers.get("Poppy-Session"), keys);
  const target = new URL(url);
  assert.equal(session.aud, aud);
  assert.equal(session.htm, method, "wrong method");
  assert.equal(session.htu, target.origin + target.pathname, "wrong URL");
  assert.equal(session.agent_id, undefined);
  assert.match(session.sid, /^[\w-]{1,256}$/);
  assert.ok(session.sub && session.jti);
  assert.ok(Math.abs(session.iat - Date.now() / 1000) < 60);
  const auth = headers.get("Authorization");
  if (auth)
    assert.equal(
      session.ath,
      createHash("sha256").update(auth.slice(7)).digest("base64url"),
    );
  else assert.ok(!("ath" in session));
  return session;
}

test("concurrent jobs, restarts, owner and Company separation, binding changes and key rotation", async () => {
  const { open, env, calls, stores } = fixture();
  await Promise.all([
    open()("tasks", tasks),
    open()("tasks", tasks),
    open("job2")("tasks", tasks),
    open("job1", company, "bob")("tasks", tasks),
  ]);
  const sessions = await Promise.all(calls.map((c) => verify(env, c)));
  assert.equal(new Set(sessions.map((s) => s.sub)).size, 2);
  assert.equal(new Set(sessions.map((s) => s.sid)).size, 3);
  assert.equal(new Set(sessions.map((s) => s.jti)).size, 4);
  const next = await discoverCompany(
    "shop.example",
    discovery(doc, shop + "/different"),
  );
  await assert.rejects(open("job1", next)("mcp", mcp, post), /binding changed/);
  const changed = structuredClone(company);
  changed.apis[0].url = mcp + "/updated";
  await assert.rejects(
    open("job1", changed)("mcp", mcp + "/updated", post),
    /binding changed/,
  );
  await open()("mcp", mcp, post);
  const original = await verify(env, calls.at(-1));
  assert.equal(sessions.filter((s) => s.sid === original.sid).length, 2);
  await open("job3", next)("mcp", mcp, post);
  const other = await verify(env, calls.at(-1), next.identifier);
  assert.notEqual(original.sub, other.sub);
  assert.notEqual(original.sid, other.sid);
  Object.assign(env, configure());
  await open("job1", { ...company, name: "Renamed" })("mcp", mcp, post);
  const renewed = await verify(env, calls.at(-1));
  assert.equal(original.sub, renewed.sub);
  assert.equal(original.sid, renewed.sid);
  for (const [k, v] of stores.get("alice").rows) {
    assert.ok(!k.includes("shop"));
    assert.deepEqual(Object.keys(v).sort(), ["cipher", "iv"]);
  }
});

test("sign the actual URL and method with a fresh bound proof and only intended headers", async () => {
  const { open, env, calls } = fixture();
  const send = open();
  const headers = {
    cookie: "bad",
    authorization: "bad",
    "X-Hamchi-Key": "private",
    "Poppy-Session": "fake",
    "Mcp-Session-Id": "mcp-id",
  };
  await send("mcp", mcp, {
    ...post,
    headers,
    access: { token: "granted", identifier: issuer, resource: mcp },
  });
  await send("conversation", chats + "/abc/events?cursor=next&wait=2#ignored", {
    headers,
  });
  await send("browser-authorize", shop + "/browser/authorize", post);
  await send("conversation", chats + "/abc/messages", post);
  const proofs = await Promise.all(calls.map((c) => verify(env, c)));
  assert.equal(new Set(proofs.map((s) => s.sid)).size, 1);
  assert.equal(new Set(proofs.map((s) => s.jti)).size, 4);
  assert.equal(calls[0].headers.get("Authorization"), "Bearer granted");
  assert.equal(calls[0].headers.get("mcp-session-id"), "mcp-id");
  assert.equal(calls[1].url, chats + "/abc/events?cursor=next&wait=2");
  assert.equal(calls[1].headers.has("mcp-session-id"), false);
  assert.equal(calls[1].headers.has("Authorization"), false);
  for (const { headers } of calls) {
    assert.equal(headers.has("x-hamchi-key"), false);
    assert.equal(headers.has("cookie"), false);
  }
  await assert.rejects(
    verify(env, { ...calls[0], method: "GET" }),
    /wrong method/,
  );
  await assert.rejects(
    verify(env, { ...calls[0], url: mcp + "/other" }),
    /wrong URL/,
  );
});

test("unlisted routes, metadata, OAuth and API descriptions never get proofs", async () => {
  const { open, calls } = fixture();
  const descriptor = await discoverCompany(
    "shop.example",
    discovery({ ...doc, supported_versions: { 0.3: shop + "/legacy" } }),
  );
  const send = open("job", descriptor);
  const access = { identifier: issuer, resource: mcp, token: "grant" };
  for (const [kind, url, options] of [
    ["mcp", mcp + "?x"],
    ["mcp", chats],
    ["conversation", chats + "/id/messages"],
    ["conversation", chats + "/id/events", post],
    ["conversation", chats + "/id/other", post],
    ["conversation", chats, { ...post, access }],
    [
      "mcp",
      mcp,
      { ...post, access: { ...access, identifier: "https://another.example" } },
    ],
    ["tasks", tasks, { access }],
    ["page", shop, { access }],
    ["page", "https://www.shop.example"],
    ["page", "http://shop.example"],
    ...[
      "/spec?x",
      "/legacy",
      "/.well-known/poppy.json",
      "/.well-known/oauth-protected-resource",
      "/%74oken",
      "/revoke",
      "/sign-in",
      "/browser",
      "/tasks",
    ].map((p) => ["page", shop + p]),
  ])
    await assert.rejects(send(kind, url, options));
  assert.equal(calls.length, 0);
});

test("stop resource redirects, re-sign website hops, leave the Company without secrets", async () => {
  const { open, calls, env } = fixture((url, init, n) =>
    n === 1
      ? redirect("/two")
      : n === 2
        ? redirect("https://other.example/")
        : new Response(),
  );
  await open()("page", shop + "/one");
  const one = await verify(env, calls[0]),
    two = await verify(env, calls[1]);
  assert.equal(one.sid, two.sid);
  assert.notEqual(one.jti, two.jti);
  assert.equal(calls.length, 3);
  assert.deepEqual([...calls[2].headers], []);
  const blocked = fixture(() => redirect(mcp));
  await assert.rejects(
    blocked.open()("mcp", mcp, {
      ...post,
      access: { token: "secret", identifier: issuer, resource: mcp },
    }),
    /redirect refused/,
  );
  assert.equal(blocked.calls.length, 1);
});

test("replace an ended Session once and stop invalid or repeated failures", async () => {
  const { open, calls, env } = fixture(() => status("session_ended"));
  await assert.rejects(open()("conversation", chats, post), /session_ended/);
  assert.equal(calls.length, 2);
  const a = await verify(env, calls[0]),
    b = await verify(env, calls[1]);
  assert.notEqual(a.sid, b.sid);
  assert.equal(a.sub, b.sub);
  assert.equal(calls[0].body, calls[1].body);
  const bad = fixture(() => status("invalid_session"));
  await assert.rejects(bad.open()("tasks", tasks), /invalid_session/);
  assert.equal(bad.calls.length, 1);
});

test("uncached rediscovery can replace the Session once for a new compatible version only", async () => {
  for (const version of ["1.1", "1.0", "2.0", "changed"]) {
    const updated =
      version === "changed"
        ? {
            ...doc,
            protocol_version: "1.1",
            tasks: { endpoint: shop + "/other" },
          }
        : { ...doc, protocol_version: version };
    const { open, calls, env } = fixture((url, init) =>
      url === tasks ? status("version_unsupported") : discovery(updated)(url),
    );
    await assert.rejects(
      open()("tasks", tasks),
      /version_unsupported|unsupported version|binding changed/,
    );
    const sent = calls.filter((c) => c.url === tasks);
    assert.equal(sent.length, version === "1.1" ? 2 : 1);
    for (const call of calls.filter((c) => c.url !== tasks)) {
      assert.equal(call.cache, "no-store");
      assert.deepEqual(call.headers, { Accept: "application/json" });
    }
    if (sent.length === 2) {
      const first = await verify(env, sent[0]),
        second = await verify(env, sent[1]);
      assert.notEqual(first.sid, second.sid);
      assert.equal(first.sub, second.sub);
    }
  }
});

test("Retry-After persists across new jobs and restarts without sleeping or replaying a POST", async (t) => {
  const now = 1800000000000;
  t.mock.timers.enable({ apis: ["Date"], now });
  for (const header of ["3", new Date(now + 3000).toUTCString()]) {
    t.mock.timers.setTime(now);
    const { open, calls } = fixture((url, init, n) =>
      n === 1
        ? new Response(null, {
            status: 429,
            headers: { "Retry-After": header },
          })
        : new Response(),
    );
    await assert.rejects(open()("mcp", mcp, post), { retryAt: now + 3000 });
    t.mock.timers.setTime(now + 2999);
    await assert.rejects(open("new-job")("mcp", mcp, post), {
      retryAt: now + 3000,
    });
    assert.equal(calls.length, 1);
    t.mock.timers.setTime(now + 3000);
    await open()("mcp", mcp, post);
    assert.equal(calls.length, 2);
  }
});

test("concurrent session_ended errors replace once and retain unrelated channel errors", async () => {
  let unblock;
  const pair = new Promise((resolve) => {
    unblock = resolve;
  });
  const { open, calls, env } = fixture(async (url, init, n) => {
    if (n === 1) await pair;
    if (n === 2) unblock();
    if (n <= 2) return status("session_ended");
    return Response.json(
      { error: "invalid_request", reason: "channel-specific" },
      { status: 400 },
    );
  });
  const results = await Promise.all([
    open()("tasks", tasks),
    open()("tasks", tasks),
  ]);
  assert.equal(calls.length, 4);
  const [a, b, c, d] = await Promise.all(
    calls.map((call) => verify(env, call)),
  );
  assert.equal(a.sid, b.sid);
  assert.notEqual(a.sid, c.sid);
  assert.equal(c.sid, d.sid);
  for (const result of results)
    assert.equal((await result.json()).reason, "channel-specific");
});
