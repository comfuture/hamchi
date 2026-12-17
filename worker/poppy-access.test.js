import assert from "node:assert/strict";
import { test } from "node:test";
import { checkJwt, issuer, setup } from "./pilot/issuer.js";
import { decode, get, jwksUri, verifySession } from "./poppy-fixture.js";
import { digest } from "./poppy-oauth.js";
import { serviceResource } from "./poppy-access.js";
const host = "https://hosted.example",
  mcp = host + "/tools",
  chat = host + "/help";
const scope = "orders:read";
const headers = {
  "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="orders:read"',
};
const need = () => new Response(null, { status: 401, headers });
const event = {
  type: "authorization",
  id: "consent_event",
  error: "insufficient_scope",
  scope,
};
const answer = {
  type: "message",
  id: "answer_event",
  message: {
    role: "company",
    author: { type: "agent" },
    text: "고객 배송비 0원",
  },
};
const page = (events) =>
  Response.json(
    {
      events,
      cursor: events.at(-1).id,
      conversation_id: "private_thread",
      working: false,
      handoff: "none",
      responder: "agent",
      closed: false,
      has_more: false,
    },
    { headers: events.includes(event) ? headers : {} },
  );
async function fixture(t, { dpop = true, mode = "session" } = {}) {
  const app = await setup(t, {
    dpop,
    configure(env, doc) {
      doc.apis[0].url = mcp;
      doc.agent.protocols[0].endpoint = chat;
      doc.agent.protocols[0].access = mode;
      const reads = JSON.parse(env.POPPY_MCP_READS);
      reads["shop.example"].url = mcp;
      env.POPPY_MCP_READS = JSON.stringify(reads);
      env.POPPY_ACCOUNT_READS = JSON.stringify(
        [mcp, chat].map((url) => ({ url, issuer, scopes: [scope] })),
      );
    },
  });
  const { post, state, env, start, finish } = app;
  const { keys } = await get(env, jwksUri);
  const sent = [],
    requests = [],
    seen = new Set(),
    metadata = [];
  state.service = async (url, init) => {
    if (url.startsWith(host + "/.well-known/")) {
      assert.ok(
        !new Headers(init.headers).has("Authorization") &&
          !new Headers(init.headers).has("Poppy-Session"),
      );
      assert.equal(init.redirect, "manual");
      metadata.push(url);
      return Response.json({
        resource:
          host + new URL(url).pathname.split("oauth-protected-resource")[1],
        authorization_servers: [issuer],
      });
    }
    const h = init.headers;
    const { session } = verifySession(h.get("Poppy-Session"), keys);
    assert.equal(session.aud, issuer);
    assert.equal(session.htu, url.split("?")[0]);
    assert.equal(session.htm, init.method);
    assert.ok(!seen.has(session.jti));
    seen.add(session.jti);
    const auth = h.get("Authorization");
    const resource = url === mcp ? mcp : chat;
    const body = init.body && JSON.parse(init.body);
    sent.push({ url, resource, auth, body, session });
    if (auth) {
      const token =
        "access-" + new URL(resource).pathname.slice(1) + "-" + state.serial;
      assert.equal(auth, (dpop ? "DPoP " : "Bearer ") + token);
      assert.equal(session.ath, digest(token));
      if (dpop) {
        const proof = h.get("DPoP"),
          key = decode(proof.split(".")[0]).jwk;
        assert.deepEqual(key, state.proof);
        const payload = checkJwt(proof, key);
        assert.equal(payload.htm, init.method);
        assert.equal(payload.htu, session.htu);
        assert.equal(payload.ath, session.ath);
        assert.ok(!seen.has(payload.jti));
        seen.add(payload.jti);
      } else assert.ok(!h.has("DPoP"));
    } else assert.equal(session.ath, undefined);
    if (resource === chat) {
      if (url === chat)
        return Response.json(
          { conversation_id: "private_thread" },
          { status: 201 },
        );
      if (!auth) return page([event]);
      if (mode === "session")
        assert.equal(new URL(url).searchParams.get("cursor"), event.id);
      else return page([answer]);
      return page([event, answer]);
    }
    if (!auth) return need();
    if (state.expireOnce) {
      state.expireOnce = false;
      return new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      });
    }
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const rpc = (result) =>
      Response.json(
        { jsonrpc: "2.0", id: body.id, result },
        { headers: { "MCP-Session-Id": "private_mcp" } },
      );
    if (body.method === "initialize")
      return rpc({ protocolVersion: "2025-06-18" });
    if (body.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (body.method === "tools/list")
      return rpc({
        tools: [
          {
            name: "get_price",
            inputSchema: { type: "object" },
            annotations: { readOnlyHint: true },
          },
        ],
      });
    assert.equal(body.method, "tools/call");
    return rpc({ content: [{ type: "text", text: "회원가 300원 " + auth }] });
  };
  state.tokenResponse = (params) => {
    requests.push(params.resource);
    if (params.grant_type === "refresh_token")
      assert.equal(params.scope, scope);
    if (state.tokenError)
      return Response.json({ error: state.tokenError }, { status: 400 });
    state.serial++;
    return Response.json({
      access_token:
        "access-" +
        (params.resource
          ? new URL(params.resource).pathname.slice(1)
          : "default") +
        "-" +
        state.serial,
      token_type: dpop ? "DPoP" : "Bearer",
      refresh_token: "private-refresh-" + state.serial,
      expires_in: 3600,
      scope: state.partial ? "orders:modify" : scope,
    });
  };
  const detail = (id) => post("/tasks", { op: "get", id });
  const run = async (channel) => {
    const { job } = await post("/chat", {
      agent: true,
      messages: [
        {
          role: "user",
          content:
            "@poppy:shop.example:" +
            channel +
            " " +
            (channel === "mcp" ? "사과 가격" : "배송비"),
        },
      ],
    });
    return detail(job);
  };
  const resume = async (item) => {
    assert.ok(item.authorization?.confirmation);
    const { job } = await post("/tasks", {
      op: "poppy-resume",
      id: item.id,
      confirmation: item.authorization.confirmation,
    });
    return detail(job);
  };
  return {
    ...app,
    run,
    detail,
    resume,
    login: async () => finish(await start()),
    sent,
    requests,
    metadata,
  };
}

test("duplicate event and challenge prompt once, restart resumes the cursor with no second POST, MCP pins its own audience", async (t) => {
  const { run, detail, resume, login, sent, metadata, requests, state, auth } =
    await fixture(t);
  const first = await run("conversation");
  assert.deepEqual(first.authorization?.scopes, [scope]);
  assert.equal(first.authorization.confirmation, undefined);
  assert.doesNotMatch(
    JSON.stringify(first),
    /private_thread|consent_event|poppyNeed|hosted.example/,
  );
  await login();
  const ready = await detail(first.id);
  const resumed = await resume(ready);
  assert.match(JSON.stringify(resumed), /고객 배송비/);
  assert.equal(resumed.authorization, undefined);
  assert.equal((await detail(first.id)).authorization, undefined);
  assert.equal(sent.filter((c) => c.url === chat).length, 1);
  assert.equal(sent.filter((c) => c.resource === chat && c.auth).length, 1);
  const lookup = await run("mcp");
  state.expireOnce = true;
  const result = await resume(lookup);
  assert.match(JSON.stringify(result), /회원가 300원/);
  assert.doesNotMatch(
    JSON.stringify(result),
    /access-tools|private_mcp|poppyNeed|binding/,
  );
  assert.deepEqual(requests, [undefined, chat, mcp, mcp]);
  assert.deepEqual(metadata, [
    host + "/.well-known/oauth-protected-resource/help",
    host + "/.well-known/oauth-protected-resource/tools",
  ]);
  assert.equal(sent.filter((c) => c.body?.method === "tools/call").length, 1);
  await auth("disconnect");
  assert.deepEqual((await auth("status")).granted, []);
});

test("a different approval invalidates a stale decision and a revoked grant cannot reach a resource", async (t) => {
  const { login, run, detail, resume, sent, auth, post, state } = await fixture(
    t,
    { dpop: false },
  );
  await login();
  const first = await run("mcp");
  await login();
  const changed = await detail(first.id);
  assert.notEqual(
    first.authorization.confirmation,
    changed.authorization.confirmation,
  );
  await assert.rejects(
    post("/tasks", {
      op: "poppy-resume",
      id: first.id,
      confirmation: first.authorization.confirmation,
    }),
  );
  state.tokenError = "invalid_grant";
  const result = await resume(changed);
  assert.match(JSON.stringify(result), /만료/);
  assert.equal(sent.filter((c) => c.auth).length, 0);
  assert.equal((await auth("status")).status, "expired");
});

test("invalid_target is distinct from insufficient scope and never falls back to the default account", async (t) => {
  const { login, run, resume, state, sent } = await fixture(t);
  await login();
  for (const [error, text] of [
    ["invalid_target", /허용하지/],
    ["invalid_scope", /부족/],
  ]) {
    state.tokenError = error;
    const result = await resume(await run("mcp"));
    assert.match(JSON.stringify(result), text);
  }
  assert.ok(sent.every((r) => !r.auth));
});

test("Bearer proof and resource metadata rules for an endpoint with no separate audience", async (t) => {
  const { login, run, resume, sent } = await fixture(t, { dpop: false });
  await login();
  assert.match(JSON.stringify(await resume(await run("mcp"))), /회원가/);
  assert.ok(sent.some((r) => r.auth?.startsWith("Bearer ")));
  const absent = () => new Response(null, { status: 404 });
  assert.equal(
    await serviceResource(
      { domain: "shop.example" },
      "conversation",
      chat,
      absent,
    ),
    undefined,
  );
  await assert.rejects(
    serviceResource({ identifier: issuer }, "mcp", mcp, () =>
      Response.json({ resource: chat, authorization_servers: [issuer] }),
    ),
    /invalid_target/,
  );
});

test("a signed-in-only conversation waits before creating, and switching accounts blocks the old thread", async (t) => {
  const { run, login, resume, detail, post, sent, auth } = await fixture(t, {
    mode: "signed_in",
  });
  const paused = await run("conversation");
  assert.equal(sent.length, 0);
  await login();
  const completed = await resume(await detail(paused.id));
  assert.match(JSON.stringify(completed), /고객 배송비/);
  assert.equal(sent.filter((c) => c.url === chat).length, 1);
  const previous = sent[0].session.sid;
  await auth("disconnect");
  assert.equal((await detail(completed.id)).authorization.blocked, true);
  await login();
  await assert.rejects(
    post("/tasks", {
      op: "conversation",
      id: completed.id,
      mode: "ask",
      topic: "배송비",
    }),
  );
  const next = await resume(await run("conversation"));
  assert.match(JSON.stringify(next), /고객 배송비/);
  assert.notEqual(sent.at(-1).session.sid, previous);
});

test("a paused request cannot use an unreviewed or withdrawn scope, even after the user has approved another", async (t) => {
  const { run, login, env, sent } = await fixture(t);
  await login();
  env.POPPY_ACCOUNT_READS = JSON.stringify([
    { issuer, url: mcp, scopes: ["orders:modify"] },
  ]);
  const request = await run("mcp");
  assert.equal(request.authorization, undefined);
  assert.ok(sent.every((row) => !row.auth));
});

test("partial consent cannot authorize a missing scope and a paused decision is single-use", async (t) => {
  const { run, state, login, sent, detail, resume, post } = await fixture(t);
  state.partial = true;
  await login();
  const first = await run("mcp");
  assert.deepEqual(first.authorization.company.grant.granted, [
    "orders:modify",
  ]);
  assert.ok(!first.authorization.confirmation);
  assert.ok(!sent.some((r) => r.auth));
  state.partial = false;
  await login();
  const ready = await detail(first.id);
  await resume(ready);
  await assert.rejects(
    post("/tasks", {
      op: "poppy-resume",
      id: first.id,
      confirmation: ready.authorization.confirmation,
    }),
  );
  assert.equal(sent.filter((c) => c.body?.method === "tools/call").length, 1);
});
