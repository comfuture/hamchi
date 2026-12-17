// Standalone test Company. Only the public client metadata route is available
// to the verifier. No imports from Hamchi, access to env or private keys.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const host = "https://shop.example";
const client = "https://hamchi.personal.example/poppy/agent.json";
const parse = (part) => JSON.parse(Buffer.from(part, "base64url"));

async function verify(token, jwk, typ) {
  const parts = token.split(".");
  assert.equal(parts.length, 3);
  const [head, body, sig] = parts;
  const header = parse(head);
  assert.equal(header.alg, "ES256");
  assert.equal(header.typ, typ);
  const { crv, kty, x, y } = jwk;
  assert.ok(!jwk.d);
  const kid = createHash("sha256")
    .update(JSON.stringify({ crv, kty, x, y }))
    .digest("base64url");
  assert.equal(header.kid, kid);
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  assert.ok(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      Buffer.from(sig, "base64url"),
      Buffer.from(head + "." + body),
    ),
    "invalid signature",
  );
  const claims = parse(body);
  assert.equal(claims.iss, client);
  assert.ok(claims.iat <= Date.now() / 1000 && claims.jti);
  return claims;
}

export function company(lookup, identifier = host) {
  const doc = {
    protocol_version: "1.0",
    organization: { domain: "shop.example", name: "테스트 상점" },
    apis: [{ type: "mcp", url: host + "/mcp", description: "Catalog" }],
    agent: {
      protocols: [
        { type: "poppy", endpoint: host + "/ask", description: "고객 지원" },
      ],
    },
    tasks: { endpoint: host + "/tasks" },
  };
  const proofs = new Set(),
    receipts = new Map(),
    events = [],
    checks = [];
  let keys,
    descriptions = 0,
    interrupted = false;
  const hasOpenApi = () =>
    doc.apis.some(
      (a) => a.type === "openapi" && a.url === host + "/openapi.json",
    );
  const state = { doc, checks, refuse: false };
  async function handle(address, init) {
    const url = new URL(address);
    assert.equal(url.origin, host);
    const path = url.pathname;
    if (path === "/.well-known/poppy.json") return Response.json(doc);
    if (path === "/.well-known/oauth-protected-resource")
      return new Response(null, { status: 404 });
    if (path === "/openapi.json" && hasOpenApi()) {
      assert.equal(init?.method ?? "GET", "GET");
      assert.equal(url.search, "");
      const headers = new Headers(init?.headers);
      for (const name of ["Poppy-Session", "Authorization", "Cookie", "DPoP"])
        assert.ok(!headers.has(name));
      descriptions++;
      return Response.json({
        openapi: "3.1.0",
        info: { title: "Catalog", version: "1.0" },
        servers: [{ url: host + "/catalog" }],
        paths: {
          "/price": {
            get: {
              operationId: "get_price",
              responses: { 200: { description: "OK" } },
            },
          },
        },
      });
    }
    const { method, headers } = init;
    assert.equal(headers.get("Poppy-Version"), "1.0");
    assert.ok(!headers.has("authorization") && !headers.has("cookie"));
    const token = headers.get("Poppy-Session");
    const { iss } = parse(token.split(".")[1]);
    assert.equal(iss, client);
    if (!keys) {
      const metadata = await lookup(iss);
      assert.equal(metadata.client_id, iss);
      assert.equal(new URL(metadata.jwks_uri).origin, new URL(client).origin);
      keys = (await lookup(metadata.jwks_uri)).keys;
    }
    const delegation = parse(token.split(".")[0]).poppy_dlg;
    const { kid } = parse(delegation.split(".")[0]);
    const grant = await verify(
      delegation,
      keys.find((k) => k.kid === kid),
      "poppy-delegation+jwt",
    );
    assert.ok(grant.exp > Date.now() / 1000 && grant.exp - grant.iat <= 86400);
    const session = await verify(token, grant.cnf.jwk, "poppy-session+jwt");
    const { aud, htm, htu, sid, sub, jti, iat, ath } = session;
    assert.equal(aud, identifier);
    assert.equal(htm, method);
    assert.equal(htu, host + path);
    assert.ok(
      sid &&
        sub &&
        !ath &&
        iat >= grant.iat &&
        iat > Date.now() / 1000 - 60 &&
        !proofs.has(jti),
    );
    proofs.add(jti);
    checks.push({ path, sid, sub });
    if (state.refuse) return new Response(null, { status: 403 });
    if (path === "/tasks") return Response.json({});
    if (path === "/catalog/price" && hasOpenApi()) {
      assert.equal(method, "GET");
      assert.equal(url.search, "");
      assert.equal(init.body, undefined);
      return Response.json({ price: "700원", token: "pilot-openapi-secret" });
    }
    if (path === "/mcp") {
      if (method === "DELETE") return new Response(null, { status: 204 });
      const rpc = JSON.parse(init.body);
      const reply = (result) =>
        Response.json(
          { jsonrpc: "2.0", id: rpc.id, result },
          { headers: { "MCP-Session-Id": "mcp-local" } },
        );
      if (rpc.method === "initialize")
        return reply({
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "shop", version: "1" },
        });
      if (rpc.method === "notifications/initialized")
        return new Response(null, { status: 202 });
      if (rpc.method === "tools/list")
        return reply({
          tools: [
            {
              name: "get_price",
              inputSchema: { type: "object", properties: {} },
              annotations: { readOnlyHint: true },
            },
          ],
        });
      assert.equal(rpc.method, "tools/call");
      assert.deepEqual(rpc.params, { name: "get_price", arguments: {} });
      return reply({ content: [{ type: "text", text: "사과 500원" }] });
    }
    if (path === "/ask/thread/events") {
      const cursor = url.searchParams.get("cursor");
      const start = cursor ? events.findIndex((e) => e.id === cursor) + 1 : 0;
      assert.ok(!cursor || start);
      return Response.json({
        conversation_id: "thread",
        events: events.slice(start),
        cursor: events.at(-1).id,
        working: false,
        handoff: "none",
        responder: "agent",
        closed: false,
        has_more: false,
      });
    }
    assert.ok(path === "/ask" || path === "/ask/thread/messages");
    const { id, message } = JSON.parse(init.body);
    assert.equal(message.author.type, "agent");
    if (receipts.has(id))
      assert.deepEqual(receipts.get(id), [path, init.body, sub]);
    else {
      const first = path === "/ask";
      assert.equal(first, events.length === 0);
      assert.equal(message.as_of_cursor, events.at(-1)?.id);
      assert.ok(message.text.startsWith(first ? "영업시간" : "배송비"));
      receipts.set(id, [path, init.body, sub]);
      events.push({
        id: "event_" + events.length,
        type: "message",
        message: {
          id: "reply_" + events.length,
          role: "company",
          author: { type: "agent" },
          as_of_request: id,
          text: first ? "오전 9시부터 영업합니다." : "배송비는 3000원입니다.",
        },
      });
    }
    if (!interrupted) {
      interrupted = true;
      throw Error("simulated lost acknowledgement");
    }
    return Response.json(
      { conversation_id: "thread" },
      { status: path === "/ask" ? 201 : 202 },
    );
  }
  return Object.assign(state, {
    handle,
    report() {
      return {
        proofs: proofs.size,
        turns: receipts.size,
        requests: checks.filter((c) => c.path === "/ask").length,
        reads: checks.filter((c) => c.path === "/mcp").length,
        ...(hasOpenApi() && {
          descriptions,
          openapiReads: checks.filter((c) => c.path === "/catalog/price")
            .length,
        }),
      };
    },
  });
}
