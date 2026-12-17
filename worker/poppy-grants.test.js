import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, scopes, issuer, callback } from "./pilot/issuer.js";
import { get, clientId, fetchAt } from "./poppy-fixture.js";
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
