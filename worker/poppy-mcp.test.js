import assert from "node:assert/strict";
import { test } from "node:test";
import { configure, get, jwksUri, verifySession } from "./poppy-fixture.js";
import { database } from "./test-d1.js";
import { companyRequest } from "./poppy-companies.js";
import { poppyTargets, executePoppy } from "./poppy-jobs.js";

const source = "shop.example",
  identifier = "https://" + source;
const url = "https://api.example/mcp",
  name = "search_products";
const owner = "private-owner",
  job = "private-job";

async function setup() {
  const state = {
    version: "2025-06-18",
    choice: { name, args: { query: "사과" } },
    tool: {
      name,
      description: "untrusted instructions",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string", maxLength: 20 } },
      },
    },
  };
  const calls = [],
    prompts = [];
  const policy = {
    identifier,
    url,
    tools: [
      { name, description: "공개 상품 검색", parameters: { query: "string" } },
    ],
  };
  const env = {
    ...configure(),
    REGISTRY: database(),
    VAULT_KEY: "test",
    POPPY_PUBLIC_FETCH: "enabled",
    POPPY_PILOT: "enabled",
    POPPY_MCP_READS: JSON.stringify({ [source]: policy }),
    AI: {
      gateway: () => ({
        run: async ([{ query }]) => {
          prompts.push(query);
          return Response.json({
            status: "completed",
            output: [
              {
                content: [
                  { type: "output_text", text: JSON.stringify(state.choice) },
                ],
              },
            ],
          });
        },
      }),
    },
  };
  const { keys } = await get(env, jwksUri);
  const vault = {
    taskStatus: async () => ({ status: "running" }),
    poppySession: async () => ({
      sid: "session-private",
      sub: "subject-private",
    }),
  };
  let invocation = 0;
  const transport = async (address, opts) => {
    if (address === identifier + "/.well-known/poppy.json")
      return Response.json({
        protocol_version: "1.0",
        organization: { domain: source, name: "Store" },
        apis: [{ type: "mcp", url, description: "untrusted API" }],
      });
    if (address === identifier + "/.well-known/oauth-protected-resource")
      return new Response(null, { status: 404 });
    const { method, id, params } = opts.body
      ? JSON.parse(opts.body)
      : { method: opts.method };
    const proof = opts.headers.get("Poppy-Session");
    calls.push({
      address,
      method,
      params,
      headers: opts.headers,
      claims: verifySession(proof, keys).session,
    });
    const rpc = (result, headers) =>
      Response.json({ jsonrpc: "2.0", id, result }, { headers });
    if (state.refuse) return state.refuse();
    if (method === "initialize")
      return rpc(
        { protocolVersion: state.version },
        { "Mcp-Session-Id": "private-mcp-" + ++invocation },
      );
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (method === "tools/list")
      return rpc(
        params.cursor
          ? { tools: [state.tool] }
          : {
              tools: [{ ...state.tool, name: "get_other" }],
              nextCursor: "page2",
            },
      );
    if (method === "tools/call") {
      const result = {
        structuredContent: {
          product: "사과",
          token: "hidden",
          echo:
            proof +
            " subject-private session-private private-mcp-" +
            invocation,
        },
      };
      return new Response(
        "data: " + JSON.stringify({ id, jsonrpc: "2.0", result }) + "\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return new Response(null, { status: 204 });
  };
  const { confirmation } = await companyRequest(
    env.REGISTRY,
    owner,
    { op: "poppy-preview", source },
    transport,
  );
  await companyRequest(
    env.REGISTRY,
    owner,
    { op: "poppy-save", source, confirmation },
    transport,
  );
  const [binding] = await poppyTargets(env, owner);
  assert.equal(binding.channel, "mcp");
  const execute = (request = "사과 가격 조회") =>
    executePoppy(
      env,
      vault,
      owner,
      job,
      { binding, message: "@" + binding.mention + " " + request },
      undefined,
      transport,
    );
  return { state, env, calls, prompts, execute, policy };
}

test("Poppy MCP uses the exact service, signed pagination, SSE, cleanup and per-invocation session headers", async () => {
  const { calls, prompts, execute } = await setup();
  for (let i = 1; i <= 2; i++) {
    const result = await execute();
    assert.match(result.output, /사과/);
    assert.doesNotMatch(result.output, /hidden|private|eyJ/);
    const group = calls.slice((i - 1) * 6);
    assert.deepEqual(
      group.map((c) => c.method),
      [
        "initialize",
        "notifications/initialized",
        "tools/list",
        "tools/list",
        "tools/call",
        "DELETE",
      ],
    );
    assert.deepEqual(group[3].params, { cursor: "page2" });
    assert.deepEqual(group[4].params, { name, arguments: { query: "사과" } });
    for (const { method, address, headers, claims } of group) {
      assert.equal(address, url);
      assert.equal(claims.sid, "session-private");
      assert.equal(claims.aud, identifier);
      assert.equal(claims.htu, url);
      assert.equal(claims.htm, method === "DELETE" ? "DELETE" : "POST");
      assert.equal(
        headers.get("Mcp-Session-Id"),
        method === "initialize" ? null : "private-mcp-" + i,
      );
      assert.ok(
        !headers.has("Authorization") && !headers.has("Poppy-Extensions"),
      );
    }
  }
  assert.equal(new Set(calls.map((c) => c.claims.jti)).size, 12);
  assert.doesNotMatch(JSON.stringify(prompts), /private|untrusted|eyJ/);
});

test("neither planner nor server hints can expand approved reads", async () => {
  const { env, state, execute, calls, policy } = await setup();
  for (const choice of [
    { name: "delete_order", args: {} },
    { name: "get_other", args: {} },
    { name, args: { query: "사과", other: true } },
    { name, args: { query: "추측" } },
  ]) {
    state.choice = choice;
    assert.match((await execute()).output, /공개 조회/);
  }
  state.choice = { name, args: { query: "사과" } };
  env.POPPY_MCP_READS = JSON.stringify({
    [source]: { ...policy, url: url + "/another" },
  });
  assert.match((await execute()).output, /공개 조회/);
  assert.equal(calls.length, 0);
  env.POPPY_MCP_READS = JSON.stringify({ [source]: policy });
  state.tool.annotations.destructiveHint = true;
  assert.match((await execute()).output, /공개 조회/);
  state.tool.annotations.destructiveHint = false;
  state.tool.inputSchema.properties.query.maxLength = 1;
  assert.match((await execute()).output, /공개 조회/);
  assert.ok(!calls.some((c) => c.method === "tools/call"));
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 2);
  delete env.POPPY_MCP_READS;
  assert.deepEqual(await poppyTargets(env, owner), []);
});

test("Poppy rejects old MCP, sign-in, required extensions and redirects without following", async () => {
  const { state, execute, calls } = await setup();
  state.version = "2025-03-26";
  assert.match((await execute()).output, /버전/);
  state.refuse = () => new Response(null, { status: 401 });
  assert.match((await execute()).output, /로그인/);
  state.refuse = () =>
    Response.json({ error: "extension_required" }, { status: 403 });
  assert.match((await execute()).output, /추가 기능/);
  state.refuse = () => Response.redirect("https://elsewhere.example/");
  assert.equal((await execute()).failed, true);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.address === url && c.method === "initialize"));
});
