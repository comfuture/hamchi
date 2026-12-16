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
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer fixture-token");
  }
  assert.equal(JSON.parse(requests[1][1].body).method, "initialize");
});
