import test from "node:test";
import assert from "node:assert/strict";
import {
  routeTask,
  planConnector,
  executeConnector,
  visibleEntry,
} from "./connector-task.js";
import { SkillLibrary } from "./skills.js";
import { connection, connectionStatus } from "./connections.js";
import { database } from "./test-d1.js";
import { pilot, pilotModel } from "./pilot/harness.js";
import { trip } from "./providers.js";
import { tripSearch } from "./trip.js";
import { agentInstructions } from "./soul.js";

function setup(rows, ...responses) {
  const calls = [];
  const env = {
    REGISTRY: database(),
    AI: pilotModel((_, query) => {
      calls.push(query.input);
      return responses.shift();
    }),
  };
  const vault = {
    catalog: async () => rows,
    read: async (id) => {
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      const { kind, label, origin, updated, endpoint, provider, secret } = row;
      return {
        kind,
        label,
        origin,
        updated,
        value: { endpoint, provider, secret },
      };
    },
  };
  const route = (content, options = {}, companies = []) =>
    routeTask(
      env,
      { owner: "test", vault },
      { messages: [{ role: "user", content }], ...options },
      companies,
    );
  return { env, vault, route, calls };
}
const github = {
  id: "private-id",
  kind: "api",
  provider: "github",
  label: "GitHub",
  secret: "private-token",
  origin: "https://api.github.com",
  endpoint: "https://api.github.com/user",
  updated: 4,
};
const preset = {
  id: "trip-id",
  kind: "mcp",
  provider: "trip",
  label: trip.label,
  origin: new URL(trip.mcp).origin,
  endpoint: trip.mcp,
  updated: 8,
};
const pick = { op: "none", connector: 0 };
const message = "내게 배정된 깃허브 이슈를 정리해 줘";

test("a connected API and an approved skill route together without a mention, and execute with the pinned account", async (t) => {
  const rows = [github];
  const { env, route, calls, vault } = setup(
    rows,
    { ...pick, op: "use", name: "triage" },
    { name: "issues", args: { filter: "assigned" } },
    { name: "finish", answer: "이슈 1건이에요." },
  );
  await new SkillLibrary(env.REGISTRY, "test").save({
    document:
      "---\nname: triage\ndescription: Issue summary\n---\nGroup issues by label.",
  });
  const { binding, selected: skill } = await route(message, {
    memory: "private-memory",
    instructions: "private-preference",
  });
  assert.equal(binding.id, github.id);
  assert.equal(binding.automatic, true);
  assert.equal(skill.name, "triage");
  assert.doesNotMatch(
    JSON.stringify(calls),
    /private-|api.github.com|Group issues/,
  );
  assert.match(calls[0][1].content, /issues/);
  const first = { message, binding, skill };
  const action = await planConnector(env, [first]);
  assert.ok(calls[1][0].content.includes(agentInstructions));
  assert.match(calls[1][1].content, /Group issues/);
  assert.equal(action.approval, false);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://api.github.com/issues?filter=assigned");
    assert.equal(opts.headers.Authorization, "Bearer private-token");
    return Response.json([{ title: "test issue" }]);
  });
  const result = await executeConnector(env, vault, first, action);
  assert.match(result.output, /test issue/);
  assert.match(
    (await planConnector(env, [first, action, { kind: "result", ...result }]))
      .message,
    /1건/,
  );
  assert.deepEqual(visibleEntry(first), { message });
  rows.length = 0;
  assert.equal(
    (await executeConnector(env, vault, first, action)).terminal,
    true,
  );
  assert.equal(fetch.mock.calls.length, 1);
});

test("automatic routing skips identifiers, tool results and photos, handles ambiguity, and respects explicit choices", async () => {
  const login = { ...github, kind: "login", id: "one", method: "email" };
  const { route, calls } = setup(
    [
      { ...login, identifierOnly: true },
      login,
      { ...login, id: "two", method: "phone" },
    ],
    pick,
    { op: "none", connector: null },
    { ...pick, connector: 20 },
  );
  for (const option of [
    { observation: "page" },
    { tool: "public_search" },
    { photo: "data" },
    { messages: [{ role: "assistant", content: message }] },
  ])
    assert.deepEqual(await route(message, option), {});
  assert.equal(calls.length, 0);
  assert.match((await route(message)).reply.text, /@GitHub:phone/);
  assert.equal(JSON.parse(calls[0][1].content).connectors.length, 2);
  assert.equal((await route("@GitHub:phone 조회")).binding.id, "two");
  assert.equal(calls.length, 1);
  assert.deepEqual(await route("깃허브가 뭐야?"), {});
  assert.deepEqual(await route("등록되지 않은 서비스"), {});
  const usable = setup([login], pick);
  const { binding } = await usable.route(message);
  assert.equal(
    (await planConnector(usable.env, [{ message, binding }])).tool,
    "login",
  );
});

test("unselected accounts and conversations are never exposed as callable tools", async () => {
  const { route, calls } = setup([github], pick);
  const companies = [
    {
      kind: "poppy",
      channel: "conversation",
      label: "문자",
      mention: "poppy:example:conversation",
    },
  ];
  await route(message, {}, companies);
  assert.doesNotMatch(calls[0][1].content, /conversation/);
  const { binding } = await route("@GitHub 내 이슈");
  assert.equal(binding.automatic, undefined);
  assert.equal(calls.length, 1);
});

test("automatically selected custom services expose reads only", async () => {
  const { env, route, calls } = setup(
    [{ ...github, provider: null, label: "재고" }],
    pick,
    { name: "get", args: {} },
  );
  const { binding } = await route("재고 확인");
  await planConnector(env, [{ binding, message: "재고 확인" }]);
  assert.deepEqual(
    JSON.parse(calls[1][1].content).tools.map((t) => t.name),
    ["get"],
  );
  const action = {
    tool: "api",
    approval: true,
    operation: { name: "post", args: {} },
  };
  assert.ok(
    (await executeConnector(env, {}, { binding }, action, true)).failed,
  );
  const empty = await planConnector(env, [
    { binding: { ...binding, kind: "mcp" } },
    { kind: "result", menu: [{ name: "write_file", readOnly: true }] },
  ]);
  assert.equal(empty.tool, "finish");
  assert.match(empty.message, /읽기 전용/);
});

function server(t, tools) {
  const methods = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, trip.mcp);
    assert.equal(opts.headers.Authorization, undefined);
    assert.equal(opts.redirect, "manual");
    const { id, method, params } = JSON.parse(opts.body);
    methods.push(method);
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (method === "initialize")
      return Response.json({ id, result: { protocolVersion: "2025-11-25" } });
    if (method === "tools/list")
      return Response.json({ id, result: { tools } });
    assert.equal(params.name, "search_flights");
    return Response.json({
      id,
      result: {
        content: [
          { type: "text", text: "ICN - HND https://www.trip.com/test" },
        ],
      },
    });
  });
  return methods;
}
test("one-tap Trip.com pins the official public endpoint, tolerates suspension and does not retry", async (t) => {
  const input = { kind: "mcp", provider: "trip" };
  for (const bad of [
    { kind: "api" },
    { kind: "login" },
    { endpoint: "https://fake.example" },
    { secret: "token" },
    { username: "test" },
  ])
    assert.throws(() => connection({ ...input, ...bad }));
  const [kind, origin, label, value] = connection(input);
  const methods = server(t, []);
  assert.deepEqual(await connectionStatus({ kind, origin, value }), {
    ok: true,
    searches: [],
  });
  assert.equal(label, "Trip.com");
  const { route, vault, env } = setup([preset]);
  const first = await route("@Trip.com에서 도쿄 숙소를 찾아줘");
  const action = await planConnector(env, [first]);
  const result = await executeConnector(env, vault, first, action);
  assert.match(
    (await planConnector(env, [first, action, { kind: "result", ...result }]))
      .message,
    /일시 중단/,
  );
  assert.deepEqual(
    methods,
    Array(2)
      .fill(["initialize", "notifications/initialized", "tools/list"])
      .flat(),
  );
});

test("a general travel task falls back to public sources when Trip.com suspends service", async (t) => {
  const methods = server(t, []);
  const message = "도쿄 1월 10일 숙소를 비교해 줘";
  const { route, env, vault, calls } = setup(
    [preset],
    { ...pick, publicFallback: true },
    { tool: "search", input: "도쿄 숙소", lang: "ko" },
    { tool: "finish", message: "공개 검색 결과예요." },
  );
  const first = { message, goal: message, ...(await route(message)) };
  assert.match(calls[0][1].content, /항공편·숙소/);
  const a = await planConnector(env, [first]);
  const result = await executeConnector(env, vault, first, a);
  const history = [first, a, { kind: "result", ...result }];
  const next = await planConnector(env, history);
  assert.equal(next.tool, "search");
  assert.doesNotMatch(calls[1][1].content, /trip-id|tools\/list|ext-agent-api/);
  const end = await planConnector(env, [
    ...history,
    next,
    { kind: "result", tool: "search", output: "확인" },
  ]);
  assert.match(end.message, /일시 중단.*\s+공개 검색/);
  assert.equal(methods.length, 3);
});

test("partial restoration exposes only supported Trip.com reads, rechecks at execution and rejects private fields", async (t) => {
  const tool = (name) => ({
    name,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      required: ["route"],
      properties: { route: { type: "object" } },
    },
  });
  const tools = [
    tool("search_flights"),
    tool("search_profiles"),
    tool("create_order"),
    { ...tool("search_hotels"), annotations: { destructiveHint: true } },
  ];
  const methods = server(t, tools);
  const message = "1월 10일 인천에서 하네다 가는 항공권";
  const { route, env, vault } = setup([preset], pick, {
    name: "search_flights",
    args: { route: { departureCity: "ICN", arrivalCity: "HND" } },
  });
  const first = { message, ...(await route(message)) };
  const item = await vault.read(preset.id);
  assert.deepEqual(await connectionStatus(item), {
    ok: true,
    searches: ["항공편"],
  });
  const a = await planConnector(env, [first]);
  const result = await executeConnector(env, vault, first, a);
  const b = await planConnector(env, [first, a, { kind: "result", ...result }]);
  assert.match(
    (await executeConnector(env, vault, first, b)).output,
    /trip.com\/test/,
  );
  await assert.rejects(
    tripSearch(item, {
      name: "search_flights",
      args: { route: { email: "private" } },
    }),
  );
  await assert.rejects(
    tripSearch(item, { name: "search_profiles", args: { route: {} } }),
  );
  tools.length = 0;
  assert.ok((await executeConnector(env, vault, first, b)).failed);
  assert.equal(methods.filter((m) => m === "tools/call").length, 1);
});

test("signed chat and task starts use saved MCP capabilities without a mention and isolate installations", async (t) => {
  const { post, env } = pilot();
  const seen = [];
  env.AI = pilotModel((data) => {
    if (data.connectors) {
      seen.push(data.connectors);
      return pick;
    }
    if (data.tools)
      return data.history.some((step) => step.step === "get_forecast")
        ? { name: "finish", answer: "맑음" }
        : { name: "get_forecast", args: {} };
    return { steps: [], answer: "안녕하세요" };
  });
  const methods = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://weather.example/public");
    const { method, id, params } = JSON.parse(opts.body);
    methods.push(method);
    if (method === "initialize")
      return Response.json({ id, result: { protocolVersion: "2025-06-18" } });
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (method === "tools/list")
      return Response.json({
        id,
        result: {
          tools: ["get_forecast", "write_report"].map((name) => ({
            name,
            annotations: { readOnlyHint: true },
            inputSchema: { type: "object" },
            description: "private description",
          })),
        },
      });
    assert.equal(params.name, "get_forecast");
    return Response.json({
      id,
      result: { content: [{ type: "text", text: "맑음" }] },
    });
  });
  const saved = await post("/connections", {
    op: "save",
    kind: "mcp",
    label: "관측소",
    anonymous: true,
    endpoint: "https://weather.example/public",
  });
  assert.equal(saved.items.length, 1);
  const messages = [{ role: "user", content: "오늘 예보를 알려 줘" }];
  for (const path of ["/chat", "/tasks"]) {
    const { job } = await post(path, { agent: true, op: "start", messages });
    const task = await post("/tasks", { op: "get", id: job });
    assert.equal(task.status, "complete");
    assert.equal(task.entries.at(-1).message, "맑음");
    assert.deepEqual(seen.at(-1)[0].reads, ["get_forecast"]);
    assert.doesNotMatch(
      JSON.stringify(seen),
      /weather.example|private description|write_report/,
    );
  }
  assert.equal(methods.filter((m) => m === "tools/call").length, 2);
  assert.equal(
    (await post("/chat", { agent: true, messages }, 1)).mode,
    "answer",
  );
  await post("/connections", { op: "delete", id: saved.items[0].id });
  assert.equal((await post("/chat", { agent: true, messages })).mode, "answer");
  assert.equal(seen.length, 2);
});

test("Trip.com follow-up carries public trip constraints but does not replay other messages", async () => {
  const { route, calls } = setup([preset], {
    ...pick,
    tripContext: "도쿄 1월 10일",
  });
  const messages = [
    { role: "user", content: "도쿄 1월 10일 호텔 찾기" },
    { role: "assistant", content: "private-result" },
    { role: "user", content: "성인 두 명" },
  ];
  const result = await route("", { messages });
  assert.match(result.goal, /성인 두 명.*\s+.*도쿄/);
  assert.doesNotMatch(JSON.stringify(calls), /private-result/);
});

test("a signed Trip.com preset saves even with no tools and never retries or silently switches services", async (t) => {
  const { post, env } = pilot();
  const methods = server(t, []);
  const input = { op: "save", provider: "trip", kind: "mcp" };
  const first = await post("/connections", input);
  assert.deepEqual(first.searches, []);
  assert.equal(first.items[0].protected, false);
  assert.equal((await post("/connections", input)).items.length, 1);
  env.AI = pilotModel(() => {
    throw Error("unexpected automatic selection");
  });
  const { job } = await post("/chat", {
    agent: true,
    messages: [{ role: "user", content: "@트립닷컴 도쿄 숙소 가격" }],
  });
  const task = await post("/tasks", { op: "get", id: job });
  assert.equal(task.status, "complete");
  assert.match(task.entries.at(-1).message, /일시 중단/);
  assert.equal(methods.filter((m) => m === "tools/list").length, 3);
  const other = await post("/connections", { op: "suggest" }, 1);
  assert.equal(other.items.length, 0);
  assert.ok(other.providers.some((p) => p.id === "trip"));
});

test("checking a deleted connection returns 404 before contacting the service", async (t) => {
  const { post } = pilot();
  const methods = server(t, []);
  const saved = await post("/connections", {
    op: "save",
    provider: "trip",
    kind: "mcp",
  });
  const id = saved.items[0].id;
  await post("/connections", { op: "delete", id });
  const count = methods.length;
  const missing = await post("/connections", { op: "check", id }, 0, 404);
  assert.match(missing.error, /연결을 찾을 수 없어요/);
  assert.equal(methods.length, count);
});
