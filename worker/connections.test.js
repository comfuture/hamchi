import assert from "node:assert/strict";
import { test } from "node:test";
import { connection, checkConnection } from "./connections.js";

test("require explicit account credentials, never a visit or anonymous cookie jar", () => {
  const input = {
    label: "demo",
    endpoint: "https://example.org/login",
    secret: "test-only",
  };
  for (const kind of ["value", "session", "login", "browser"])
    assert.throws(() => connection({ ...input, kind }));
  const [kind, origin, , value] = connection({
    ...input,
    kind: "login",
    username: "test",
  });
  assert.equal(kind, "login");
  assert.equal(origin, "https://example.org");
  assert.equal(value.username, "test");
  for (const endpoint of [
    "http://example.org",
    "https://example.org/?key=example",
    "https://user@example.org/",
  ])
    assert.throws(() => connection({ ...input, kind: "api", endpoint }));
});
test("API checks and MCP handshakes are explicit and scoped to the saved endpoint", async (t) => {
  const [kind, origin, , value] = connection({
    kind: "api",
    label: "test",
    endpoint: "https://example.org/me",
    secret: "fixture-token",
  });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    requests.push([url, opts]);
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: "2025-06-18" },
    });
  });
  assert.ok(await checkConnection({ kind, origin, value }));
  assert.ok(await checkConnection({ kind: "mcp", origin, value }));
  await assert.rejects(
    checkConnection({ kind, origin: "https://different.example", value }),
  );
  assert.equal(requests.length, 2);
  for (const [url, opts] of requests) {
    assert.equal(url, value.endpoint);
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.headers.Authorization, "Bearer fixture-token");
  }
  assert.equal(JSON.parse(requests[1][1].body).method, "initialize");
});
test("presets pin credentials to provider origins and unauthenticated services never get a token", async (t) => {
  const input = {
    kind: "api",
    endpoint: "https://openapi.naver.com/v1/nid/me",
    label: "네이버",
    provider: "naver",
    secret: "fixture-token",
  };
  assert.throws(() =>
    connection({ ...input, endpoint: "https://another.example/" }),
  );
  const [, origin, , value] = connection(input);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === input.endpoint) return Response.json({ resultcode: "024" });
    assert.equal(opts.headers.Authorization, undefined);
    return Response.json({ status: "ok" });
  });
  assert.equal(await checkConnection({ origin, kind: "api", value }), false);
  const [kind, host, , publicValue] = connection({
    kind: "api",
    anonymous: true,
    label: "docs",
    endpoint: "https://public.example/me",
    secret: "ignored",
  });
  assert.equal(publicValue.secret, undefined);
  assert.ok(await checkConnection({ kind, origin: host, value: publicValue }));
});

test("catalog login methods bind exactly to their origin and never store one-time codes", async () => {
  const { providers } = await import("./providers.js");
  for (const p of providers) {
    assert.ok(p.methods.length || p.note, p.id);
    for (const method of p.methods) {
      const username = {
        number: "12345678",
        tel: "010-1234-5678",
        email: "test@example.net",
        text: "test-user",
      }[method.format];
      const data = {
        provider: p.id,
        method: method.id,
        kind: "login",
        username,
        ...(method.password ? { secret: "fixture" } : {}),
      };
      const [, origin, label, value] = connection(data);
      assert.equal(origin, new URL(p.login).origin);
      assert.equal(value.endpoint, p.login);
      assert.equal(
        value.username,
        username.replace(method.format === "tel" ? /-/g : /^$/, ""),
      );
      assert(!label.includes(username));
      assert.throws(() => connection({ ...data, method: "unknown" }));
      assert.throws(() =>
        connection({ ...data, endpoint: "https://other.example/" }),
      );
      if (method.password)
        assert.throws(() => connection({ ...data, secret: "" }));
      else assert.throws(() => connection({ ...data, secret: "123456" }));
    }
  }
});
