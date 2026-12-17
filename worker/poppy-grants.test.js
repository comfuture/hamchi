import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify, createHash } from "node:crypto";
import { pilot } from "./pilot/harness.js";
import { clientId, origin, fetchAt, get, decode } from "./poppy-fixture.js";

const source = "shop.example",
  domain = "https://" + source,
  issuer = "https://login.example/tenant",
  callback = origin + "/poppy/callback";
const scopes = ["orders:read", "orders:modify"];
function checkJwt(jwt, jwk) {
  const [a, b, c] = jwt.split(".");
  assert.equal(decode(a).alg, "ES256");
  assert.ok(
    !jwk.d &&
      verify(
        "sha256",
        Buffer.from(a + "." + b),
        {
          key: createPublicKey({ key: jwk, format: "jwk" }),
          dsaEncoding: "ieee-p1363",
        },
        Buffer.from(c, "base64url"),
      ),
  );
  return decode(b);
}

async function setup(t, { par = true, dpop = true, disabled = false } = {}) {
  const { env, post, shop, owners } = pilot(issuer);
  env.POPPY_DIRECT = "enabled";
  const meta = await get(env, clientId);
  assert.deepEqual(meta.redirect_uris, [callback]);
  const [key] = (await get(env, meta.jwks_uri)).keys;
  const server = {
    issuer,
    protected_resources: [domain],
    grant_types_supported: ["authorization_code", "refresh_token"],
    scopes_supported: scopes,
    authorization_endpoint: issuer + "/authorize",
    token_endpoint: issuer + "/token",
    revocation_endpoint: issuer + "/revoke",
    ...(par && {
      require_pushed_authorization_requests: true,
      pushed_authorization_request_endpoint: issuer + "/par",
    }),
    ...(dpop && { dpop_signing_alg_values_supported: ["ES256"] }),
  };
  shop.doc.auth = {
    disabled,
    scopes: { "orders:read": "구매 내역" },
    scope_hints: {
      "orders:read": { changes: "none", personal_data: true },
      "orders:modify": { changes: "unknown", personal_data: false },
    },
  };
  const events = [],
    errors = [],
    state = { server, revoked: [], nonce: false, serial: 0, tokenCalls: 0 };
  const ids = new Set();
  function fresh(claims) {
    assert.ok(claims.jti && !ids.has(claims.jti));
    ids.add(claims.jti);
  }
  t.after(() => assert.deepEqual(errors, []));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    try {
      if (url === domain + "/.well-known/poppy.json")
        return Response.json(shop.doc);
      if (url === domain + "/.well-known/oauth-protected-resource")
        return Response.json({
          resource: domain,
          authorization_servers: [issuer],
        });
      if (
        url ===
        "https://login.example/.well-known/oauth-authorization-server/tenant"
      )
        return Response.json(server);
      if (url.startsWith(domain + "/")) return shop.handle(url, init);
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.equal(init.method, "POST");
      assert.ok(!new Headers(init.headers).has("Poppy-Session"));
      const params = Object.fromEntries(new URLSearchParams(init.body));
      const assertion = checkJwt(params.client_assertion, key);
      fresh(assertion);
      assert.equal(assertion.iss, clientId);
      assert.equal(assertion.sub, clientId);
      assert.equal(assertion.aud, issuer);
      assert.ok(
        assertion.exp > assertion.iat && assertion.exp - assertion.iat <= 300,
      );
      assert.equal(params.client_id, clientId);
      assert.equal(
        params.client_assertion_type,
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      );
      events.push(url);
      if (url === server.pushed_authorization_request_endpoint) {
        state.request = params;
        return Response.json(
          { request_uri: "urn:example:pushed", expires_in: 60 },
          { status: 201 },
        );
      }
      if (url === server.revocation_endpoint) {
        assert.equal(params.token_type_hint, "refresh_token");
        state.revoked.push(params.token);
        return new Response("", { status: state.failRevoke ? 503 : 200 });
      }
      assert.equal(url, server.token_endpoint);
      state.tokenCalls++;
      if (dpop) {
        const proof = init.headers.DPoP;
        const header = decode(proof.split(".")[0]);
        const claims = checkJwt(proof, header.jwk);
        assert.equal(header.typ, "dpop+jwt");
        fresh(claims);
        assert.equal(claims.htm, "POST");
        assert.equal(claims.htu, url);
        if (params.grant_type === "refresh_token" || claims.nonce)
          assert.deepEqual(header.jwk, state.proof);
        state.proof = header.jwk;
        if (state.nonce && !claims.nonce) {
          return Response.json(
            { error: "use_dpop_nonce" },
            { status: 400, headers: { "DPoP-Nonce": "fresh-challenge" } },
          );
        }
        if (state.nonce) assert.equal(claims.nonce, "fresh-challenge");
        state.nonce = false;
      } else assert.ok(!init.headers.DPoP);
      if (params.grant_type === "authorization_code") {
        assert.equal(params.code, "one-time-private");
        assert.equal(params.redirect_uri, callback);
        assert.equal(
          createHash("sha256").update(params.code_verifier).digest("base64url"),
          state.request.code_challenge,
        );
      } else {
        assert.equal(params.grant_type, "refresh_token");
        assert.equal(params.refresh_token, "private-refresh-" + state.serial);
      }
      if (state.invalid)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (state.redirect)
        return Response.redirect("https://other.example/leak");
      return Response.json({
        access_token: "private-access",
        token_type: dpop ? "DPoP" : "Bearer",
        refresh_token: "private-refresh-" + ++state.serial,
        expires_in: state.ttl ?? 1,
        scope: state.scope ?? "orders:read",
      });
    } catch (e) {
      errors.push(e);
      throw e;
    }
  });
  const connect = (body, index) => post("/connections", body, index);
  const { confirmation } = await connect({ op: "poppy-preview", source });
  await connect({ op: "poppy-save", source, confirmation });
  const [row] = (await connect({ op: "list" })).companies;
  const { id } = row;
  const auth = (action, more = {}, index = 0) =>
    connect({ id, op: "poppy-auth-" + action, ...more }, index);
  const start = async () => {
    const result = await auth("start", { scopes });
    assert.equal(result.status, "pending");
    const u = new URL(result.url);
    assert.equal(u.origin + u.pathname, server.authorization_endpoint);
    if (par) {
      assert.deepEqual(Object.fromEntries(u.searchParams), {
        client_id: clientId,
        request_uri: "urn:example:pushed",
      });
    } else state.request = Object.fromEntries(u.searchParams);
    const req = state.request;
    assert.equal(req.prompt, "consent");
    assert.equal(req.redirect_uri, callback);
    assert.equal(req.scope, scopes.join(" "));
    assert.equal(req.code_challenge_method, "S256");
    assert.ok(
      !req.resource && !req.code_verifier && !req.state.includes(owners[0]),
    );
    return req.state;
  };
  const finish = async (state, params = { code: "one-time-private" }) => {
    const url =
      callback + "?" + new URLSearchParams({ iss: issuer, state, ...params });
    const response = await fetchAt(env, url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(
      await response.text(),
      "햄치로 돌아가 로그인 상태를 확인해 주세요.",
    );
  };
  const vault = env.VAULT.getByName(owners[0]);
  const refresh = () => vault.grants.refresh(owners[0], id);
  return {
    env,
    auth,
    connect,
    start,
    finish,
    id,
    row,
    state,
    events,
    refresh,
    owners,
    vault,
    post,
  };
}

test("mandatory PAR, S256, exact issuer even for denial, single use and installation isolation", async (t) => {
  const {
    start,
    finish,
    auth,
    connect,
    env,
    id,
    state,
    events,
    post,
    owners,
    vault,
  } = await setup(t);
  const options = await auth("options");
  assert.equal(options.authorizationHost, "login.example");
  assert.deepEqual(
    options.scopes.map((s) => s.changes),
    ["none", "irreversible"],
  );
  assert.equal(
    (await auth("start", { scopes: ["unknown"] })).status,
    "unavailable",
  );
  assert.equal(events.length, 0);
  const s = await start();
  assert.equal((await auth("status", {}, 1)).status, "stale");
  assert.equal((await auth("cancel", {}, 1)).status, "stale");
  assert.equal(
    (await connect({ op: "poppy-delete", id })).status,
    "disconnect-required",
  );
  await finish(s, { iss: issuer + "/", error: "access_denied" });
  await finish(s, { iss: issuer + "/", code: "one-time-private" });
  await finish(s.slice(0, -5) + "zzz");
  assert.equal((await auth("status")).status, "pending");
  state.nonce = true;
  await finish(s);
  await finish(s);
  assert.equal(state.tokenCalls, 2);
  assert.deepEqual(await auth("status"), {
    status: "connected",
    granted: ["orders:read"],
    pendingRevocation: false,
  });
  const [saved] = (await connect({ op: "list" })).companies;
  assert.deepEqual(saved.grant.granted, ["orders:read"]);
  const stored = await vault.ctx.storage.list({ prefix: "poppy:grant:" });
  assert.equal(stored.size, 1);
  assert.deepEqual(Object.keys([...stored.values()][0]).sort(), [
    "cipher",
    "iv",
  ]);
  const { results } = await env.REGISTRY.prepare(
    "SELECT * FROM poppy_companies WHERE owner=?",
  )
    .bind(owners[0])
    .all();
  assert.doesNotMatch(
    JSON.stringify([results, saved]),
    /one-time-private|private-refresh|private-access|code_verifier|client_assertion/,
  );
  assert.equal((await fetchAt(env, callback, "POST")).status, 405);
  assert.equal(
    (await fetchAt(env, "https://wrong.example/poppy/callback")).status,
    404,
  );
  // No account token is sent to the signed-out adapter after login.
  const { job } = await post("/chat", {
    agent: true,
    messages: [{ role: "user", content: "@poppy:shop.example:mcp 사과 가격" }],
  });
  assert.match(
    JSON.stringify(await post("/tasks", { op: "get", id: job })),
    /500원/,
  );
});

test("no PAR or DPoP, denial, cancellation, expiry and response redirects preserve a previous grant", async (t) => {
  const { auth, start, finish, state } = await setup(t, {
    par: false,
    dpop: false,
  });
  await finish(await start());
  const earlier = await start();
  await auth("cancel");
  await finish(earlier);
  assert.equal(state.tokenCalls, 1);
  await finish(await start(), { error: "access_denied" });
  assert.equal((await auth("status")).status, "denied");
  const late = await start();
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 601000);
  await finish(late);
  assert.equal((await auth("status")).status, "expired");
  clock.mock.restore();
  state.redirect = true;
  await finish(await start());
  assert.equal(state.tokenCalls, 2);
  assert.deepEqual((await auth("status")).granted, ["orders:read"]);
});

test("concurrent refresh rotates once with the original DPoP key and invalid_grant clears access", async (t) => {
  const { start, finish, refresh, auth, state } = await setup(t);
  await finish(await start());
  state.ttl = 3600;
  const results = await Promise.all([refresh(), refresh()]);
  assert.equal(state.tokenCalls, 2);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].type, "dpop");
  assert.ok(!results[0].refresh);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 3601000);
  state.invalid = true;
  assert.equal(await refresh(), null);
  assert.equal(await refresh(), null);
  assert.equal((await auth("status")).status, "expired");
  assert.equal(state.tokenCalls, 3);
});

test("revoke every held refresh token, persist failures and immediately block local access", async (t) => {
  const { auth, start, finish, state, refresh, connect, id } = await setup(t);
  await finish(await start());
  state.failRevoke = true;
  await finish(await start());
  assert.deepEqual(state.revoked, ["private-refresh-1"]);
  assert.equal((await auth("status")).pendingRevocation, true);
  const removed = await auth("disconnect");
  assert.deepEqual(removed.granted, []);
  assert.equal(removed.pendingRevocation, true);
  assert.equal(await refresh(), null);
  assert.deepEqual(state.revoked.slice(-2), [
    "private-refresh-1",
    "private-refresh-2",
  ]);
  assert.equal(
    (await connect({ op: "poppy-delete", id })).status,
    "disconnect-required",
  );
  state.failRevoke = false;
  assert.equal((await auth("retry")).pendingRevocation, false);
  assert.equal((await connect({ op: "poppy-delete", id })).status, "deleted");
});

test("reject excess scopes, retry old revocation without signing out the new account", async (t) => {
  const { auth, state, start, finish } = await setup(t);
  await finish(await start());
  state.scope = "orders:read unrelated";
  state.failRevoke = true;
  await finish(await start());
  assert.deepEqual((await auth("status")).granted, ["orders:read"]);
  assert.equal((await auth("status")).status, "failed");
  state.failRevoke = false;
  assert.equal((await auth("retry")).pendingRevocation, false);
  assert.deepEqual(state.revoked, ["private-refresh-2", "private-refresh-2"]);
  assert.deepEqual((await auth("status")).granted, ["orders:read"]);
});

test("disabled sign-in and disabled client configuration never launch", async (t) => {
  const { auth, events, env } = await setup(t, { disabled: true });
  assert.equal((await auth("start", { scopes })).status, "unavailable");
  delete env.POPPY_DIRECT;
  assert.deepEqual((await get(env, clientId)).redirect_uris, []);
  assert.equal((await fetchAt(env, callback)).status, 404);
  assert.equal(events.length, 0);
});

test("metadata changes block start or exchange, including PAR endpoint changes", async (t) => {
  const { auth, state, start, finish } = await setup(t);
  const s = await start();
  state.server.token_endpoint = issuer + "/other";
  await finish(s);
  assert.equal((await auth("status")).status, "failed");
  assert.equal(state.tokenCalls, 0);
  assert.equal((await auth("start", { scopes })).status, "stale");
});
