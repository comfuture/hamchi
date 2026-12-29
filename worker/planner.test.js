import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, routePlan } from "./ai.js";
import { decide } from "./planner.js";
import { agentInstructions } from "./soul.js";
const model = (content, inspect = () => {}) => ({
  AI: {
    gateway: () => ({
      run: async ([req]) => {
        assert.equal(req.query.model, "gpt-6.1-terra");
        assert.equal(req.headers["cf-aig-no-wholesale"], "true");
        inspect(req.query);
        return Response.json({
          status: "completed",
          output: [{ content: [{ type: "output_text", text: content }] }],
        });
      },
    }),
  },
});
test("explicit background requests take precedence over single-page browsing", async () => {
  const messages = [
    {
      role: "user",
      content: "백그라운드 작업으로 example.com을 열고 제목을 셸로 계산해 줘.",
    },
  ];
  assert.equal((await chat({}, { agent: true, messages })).mode, "job");
  assert.equal(
    (
      await chat(model('{"steps":[],"answer":"기능 안내"}'), {
        messages: [{ role: "user", content: "셸이 뭐예요?" }],
        agent: true,
      })
    ).mode,
    "answer",
  );
  assert.equal(
    (await chat(model("완료"), { messages, agent: true, observation: "page" }))
      .mode,
    "browser",
  );
});
test("planner validates actions and requires a grounded final response", async () => {
  const entries = [{ kind: "user", message: "hello" }];
  for (const tool of ["shell", "search", "browser"]) {
    const env = model(JSON.stringify({ tool, input: "abc", summary: "확인" }));
    assert.equal((await decide(env, entries, false)).tool, tool);
    await assert.rejects(decide(env, entries, true));
  }
  await assert.rejects(
    decide(model('{"tool":"vault","input":"secret"}'), entries, false),
  );
  await assert.rejects(decide(model('{"tool":"finish"}'), entries, true));
  assert.equal(
    (await decide(model('{"tool":"finish","message":"완료"}'), entries, true))
      .message,
    "완료",
  );
});
test("routing is based on the required actions, including dependent steps", () => {
  const classify = (...types) =>
    routePlan({ steps: types.map((type) => ({ type, query: "public" })) }).mode;
  assert.equal(classify("read"), "browser");
  assert.equal(classify("search"), "search");
  for (const sequence of [
    ["read", "shell"],
    ["search", "read"],
    ["read", "read"],
    ["repeat"],
    ["verify"],
    ["shell"],
  ])
    assert.equal(classify(...sequence), "job");
});
test("a collapsed browser step must still account for dependent work", () => {
  const single = { steps: [{ type: "read", query: "https://example.com" }] };
  assert.equal(
    routePlan(single, "사이트를 열고 제목을 알려줘").mode,
    "browser",
  );
  assert.equal(
    routePlan(single, "페이지에서 값을 읽고 총액을 계산해 줘").mode,
    "job",
  );
  assert.equal(
    routePlan({ ...single, workload: "dependent" }, "이 자료에 대입해 줘").mode,
    "job",
  );
  assert.equal(
    routePlan({ steps: [], answer: "4" }, "2 + 2를 계산해 줘").mode,
    "answer",
  );
});

test("task planner knows networked Python capabilities and per-command isolation", async () => {
  let prompt;
  await decide(
    model(
      JSON.stringify({ tool: "shell", input: "python3 -c 'print(42)'" }),
      (req) => {
        prompt = req.input[0].content;
        assert.equal(req.reasoning.effort, "low");
      },
    ),
    [{ message: "계산해 줘" }],
    false,
  );
  assert.ok(prompt.startsWith(agentInstructions));
  assert.match(prompt, /python3 -c/);
  assert.match(prompt, /uv run --no-project --with/);
  assert.match(prompt, /공개 웹 HTTP·HTTPS/);
  assert.match(prompt, /명령마다 파일이 초기화/);
});

test("task planning keeps the chosen source language in the action and history", async () => {
  const action = await decide(
    model('{"tool":"search","input":"Tokyo","lang":"ja"}', (req) => {
      assert.match(req.input[0].content, /lang을 반드시/);
      assert.equal(JSON.parse(req.input[1].content).history[0].lang, "ko");
    }),
    [{ message: "추가 조사" }, { tool: "search", input: "도쿄", lang: "ko" }],
    false,
  );
  assert.equal(action.lang, "ja");
});

test("progress text cannot corrupt a structured action after a failed tool", async () => {
  for (const phase of ["final_answer", undefined]) {
    const env = model("");
    const part = (text) => ({ type: "output_text", text });
    env.AI.gateway = () => ({
      run: async () =>
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              phase: "commentary",
              content: [part("공식 자료에서 확인하겠습니다.")],
            },
            { type: "reasoning", content: [] },
            {
              type: "message",
              phase,
              content: [
                part('{"tool":"shell",'),
                part('"input":"python3 -V"}'),
              ],
            },
          ],
        }),
    });
    const action = await decide(
      env,
      [
        { message: "전기요금 비교" },
        { kind: "tool", tool: "browser", input: "https://example.com" },
        { kind: "result", tool: "browser", failed: true, output: "시간 초과" },
      ],
      false,
    );
    assert.equal(action.tool, "shell");
    assert.equal(action.input, "python3 -V");
  }
});

test("after repeated failures the planner keeps evidence and reserves a final answer", async () => {
  const entries = [
    { message: "자료로 계산" },
    { kind: "result", tool: "search", output: "x".repeat(560) + "원문 수치" },
    ...Array.from({ length: 7 }, () => [
      { kind: "tool", tool: "browser", input: "https://example.org" },
      { kind: "result", tool: "browser", failed: true, output: "시간 초과" },
    ]).flat(),
  ];
  for (const final of [false, true]) {
    const response = model(
      '{"tool":"finish","input":"","lang":"","summary":"","message":"부분 합계"}',
      (req) => {
        const fmt = req.text.format;
        assert.equal(fmt.type, "json_schema");
        assert.equal(fmt.strict, true);
        assert.deepEqual(
          fmt.schema.required,
          Object.keys(fmt.schema.properties),
        );
        if (final)
          assert.deepEqual(fmt.schema.properties.tool.enum, ["finish"]);
        else assert.match(req.input[0].content, /최근 세 단계/);
        const ctx = JSON.parse(req.input[1].content);
        assert.match(ctx.history[0].output, /원문 수치/);
        assert.equal(ctx.remainingSteps, 16);
      },
    );
    assert.equal((await decide(response, entries, final)).message, "부분 합계");
  }
  await assert.rejects(decide(model("private text"), entries, false), {
    message: "Invalid task response format",
  });
});
test("replans a duplicate without search and charges every query to the step limit", async () => {
  const entries = [
    { message: "비교" },
    { kind: "tool", tool: "search", input: "train", lang: "en" },
    { kind: "result", tool: "search", output: "ok" },
  ];
  const env = model(JSON.stringify(entries[1]));
  const first = env.AI.gateway();
  const finish = model('{"tool":"finish","message":"완료"}', (req) =>
    assert.ok(!req.text.format.schema.properties.tool.enum.includes("search")),
  ).AI.gateway();
  let calls = 0;
  env.AI.gateway = () => (calls++ ? finish : first);
  assert.equal((await decide(env, entries, false)).tool, "finish");
  assert.equal(calls, 2);
  const end = model('{"tool":"finish","message":"완료"}', (req) =>
    assert.deepEqual(req.text.format.schema.properties.tool.enum, ["finish"]),
  );
  await decide(
    end,
    [
      ...entries,
      ...Array(19).fill({ kind: "result", tool: "shell" }),
      { kind: "result", tool: "search", searchCount: 4 },
    ],
    false,
  );
});
test("chat and durable tasks use bounded, device-specific Markdown tables", async () => {
  for (const [value, expected] of [
    [2, 2],
    [3, 3],
    [4, 4],
    ["unsafe", 3],
    [undefined, 3],
  ]) {
    const inspect = ({ input }) => {
      assert.ok(input[0].content.includes("최대 " + expected + "열"));
      assert.ok(!input[0].content.includes("unsafe"));
    };
    await decide(
      model('{"tool":"finish","message":"완료"}', inspect),
      [{ message: "비교", tableColumns: value }],
      true,
    );
    await chat(model('{"steps":[],"answer":"결과"}', inspect), {
      agent: true,
      messages: [{ role: "user", content: "비교" }],
      tableColumns: value,
    });
  }
});

test("code action is offered only with the opt-in Loader and suppressed after failure", async () => {
  const entries = [{ kind: "user", message: "calculate" }];
  const output = JSON.stringify({
    tool: "code",
    input: JSON.stringify({
      language: "typescript",
      source: "export function main(x:number){return x*2}",
      input: 21,
    }),
    summary: "계산",
  });
  const env = model(output);
  env.CODE_EXECUTION_ENABLED = "true";
  await assert.rejects(decide(env, entries, false), /invalid action/);
  env.LOADER = { load() {} };
  const action = await decide(env, entries, false);
  assert.equal(action.tool, "code");
  assert.equal(action.language, "typescript");
  await assert.rejects(
    decide(
      env,
      [
        ...entries,
        { kind: "result", tool: "code", failed: true, output: "limit" },
      ],
      false,
    ),
    /invalid action/,
  );
  env.CODE_EXECUTION_ENABLED = "false";
  await assert.rejects(decide(env, entries, false), /invalid action/);
});

test("code failure requires a real independent shell action rather than invented retry", async () => {
  const entries = [
    { message: "구구단 실행" },
    { kind: "tool", tool: "code", input: '{"language":"javascript"}' },
    {
      kind: "result",
      tool: "code",
      failed: true,
      output: "diagnostic: fetch/unknown",
    },
  ];
  let inspected = false;
  const env = model(
    '{"tool":"shell","input":"python3 -c \'print(2*2)\'","summary":"계산 검증"}',
    (req) => {
      inspected = true;
      assert.deepEqual(req.text.format.schema.properties.tool.enum, [
        "shell",
        "finish",
      ]);
      assert.match(req.input[0].content, /실제 실행해 검증/);
      assert.match(req.input[0].content, /Python만 요청한 경우 Python/);
      assert.match(req.input[0].content, /실행 결과 전에는 성공했다고 말하지/);
    },
  );
  const action = await decide(env, entries, false);
  assert.equal(action.tool, "shell");
  assert.ok(inspected);
  assert.match(
    (
      await decide(
        model('{"tool":"finish","message":"재시도 성공"}'),
        entries,
        false,
      )
    ).message,
    /대체 실행도 확인되지 않았습니다/,
  );
  const last = await decide(
    model('{"tool":"finish","message":"실행 실패"}', (req) => {
      assert.deepEqual(req.text.format.schema.properties.tool.enum, ["finish"]);
      assert.match(req.input[0].content, /성공한 결과로만 실제 실행/);
    }),
    entries,
    true,
  );
  assert.match(last.message, /대체 실행도 확인되지 않았습니다/);
});

test("failed shell fallback cannot be claimed as success; only actual exit 0 verifies", async () => {
  const base = [
    { message: "Python으로만 계산" },
    { kind: "result", tool: "code", failed: true, output: "error" },
  ];
  for (const result of [
    { failed: true, output: "limit" },
    { output: "exit 1\nerror" },
  ]) {
    const env = model('{"tool":"finish","message":"재시도 성공"}', (req) =>
      assert.deepEqual(req.text.format.schema.properties.tool.enum, ["finish"]),
    );
    const response = await decide(
      env,
      [...base, { kind: "result", tool: "shell", ...result }],
      false,
    );
    assert.match(response.message, /대체 실행도 확인되지 않았습니다/);
  }
  const response = await decide(
    model('{"tool":"finish","message":"Python 셸로 42를 확인했습니다."}'),
    [...base, { kind: "result", tool: "shell", output: "exit 0\n42\n" }],
    false,
  );
  assert.equal(response.message, "Python 셸로 42를 확인했습니다.");
});
