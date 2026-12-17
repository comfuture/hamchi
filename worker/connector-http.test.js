import test from "node:test";
import assert from "node:assert/strict";
import { mcp, apiTool, safeRead } from "./connector-http.js";
const secret = "fixture-private-token",
  origin = "https://service.example";
const item = { origin, value: { secret, endpoint: origin + "/v1" } };
test("API reads real data at the pinned endpoint with protected auth and bounded query", async () => {
  const transport = async (url, opts) => {
    assert.equal(url, origin + "/v1?q=%EC%84%9C%EC%9A%B8");
    assert.equal(opts.headers.Authorization, "Bearer " + secret);
    assert.equal(opts.redirect, "manual");
    return Response.json({ data: "서울", token: "never", echo: secret });
  };
  const r = await apiTool(
    item,
    { name: "get", args: { q: "서울" } },
    transport,
  );
  assert.match(r.output, /서울/);
  assert.doesNotMatch(r.output, /never|fixture-private/);
  await assert.rejects(
    apiTool(item, { name: "post", args: {} }, transport),
    /operation/,
  );
  await assert.rejects(
    apiTool(item, { name: "get", args: { _method: "delete" } }, transport),
    /parameter/,
  );
  const created = await apiTool(
    item,
    { name: "post", approved: true, args: { title: "demo" } },
    async (url, opts) => {
      assert.equal(url, item.value.endpoint);
      assert.equal(opts.method, "POST");
      assert.equal(JSON.parse(opts.body).title, "demo");
      return new Response(null, { status: 204 });
    },
  );
  assert.match(created.output, /204/);
  const gh = await apiTool(
    { ...item, value: { ...item.value, provider: "github" } },
    { name: "repositories", args: { per_page: 2 } },
    async (url) => {
      assert.equal(url, origin + "/user/repos?per_page=2");
      return Response.json([{ full_name: "me/repo" }]);
    },
  );
  assert.match(gh.output, /me\/repo/);
});
test("MCP negotiates a session, follows pagination, handles fragmented SSE and closed sessions", async () => {
  const order = [];
  const transport = async (url, opts) => {
    assert.equal(opts.headers.Authorization, "Bearer " + secret);
    assert.equal(opts.redirect, "manual");
    if (opts.method === "DELETE") {
      order.push("close");
      return new Response(null, { status: 204 });
    }
    const { id, params, method } = JSON.parse(opts.body);
    order.push(method);
    if (method === "initialize")
      return Response.json(
        { id, result: { protocolVersion: "2025-06-18" } },
        { headers: { "Mcp-Session-Id": "session-fixture" } },
      );
    assert.equal(opts.headers["MCP-Session-Id"], "session-fixture");
    assert.equal(opts.headers["MCP-Protocol-Version"], "2025-06-18");
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (method === "tools/list")
      return Response.json({
        id,
        result: params.cursor
          ? {
              tools: [
                {
                  name: "list_files",
                  inputSchema: { type: "object" },
                  annotations: { readOnlyHint: true },
                },
              ],
            }
          : { tools: [], nextCursor: "two" },
      });
    assert.equal(params.name, "list_files");
    assert.equal(params.arguments.limit, 1);
    const data =
      "event: message\r\ndata: " +
      JSON.stringify({
        id,
        result: {
          content: [
            { type: "text", text: "abc.txt session-fixture " + secret },
          ],
        },
      }) +
      "\r\n\r\n";
    return new Response(
      new ReadableStream({
        start(c) {
          for (const a of [data.slice(0, 14), data.slice(14)])
            c.enqueue(new TextEncoder().encode(a));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const list = await mcp(item, null, transport);
  assert(safeRead(list.menu[0]));
  assert(!safeRead({ name: "delete_files", readOnly: true }));
  assert(!safeRead({ name: "list_files" }));
  const result = await mcp(
    item,
    { name: "list_files", args: { limit: 1 } },
    transport,
  );
  assert.match(result.output, /abc.txt/);
  assert.doesNotMatch(result.output, /session-fixture|fixture-private/);
  assert.deepEqual(order.slice(-6), [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/list",
    "tools/call",
    "close",
  ]);
});
