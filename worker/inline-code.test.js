import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, routePlan } from "./ai.js";
import { explicitCodeRequest } from "./inline-code.js";
import { streamChat } from "./chat-stream.js";
import { pilot } from "./pilot/harness.js";
const proposal = {
  action: "execute",
  language: "javascript",
  source: "export function main(x) { return x*2; }",
  input: 21,
};
const codePlan = { workload: "single", steps: [{ type: "code" }], answer: "" };
const latest = "자바스크립트로 실제 코드 실행해 줘: 21*2";
const body = (request = latest) => ({
  agent: true,
  messages: [{ role: "user", content: request }],
});
function fixture(decision = codePlan, output = "42", generated = proposal) {
  const modelCalls = [],
    sandboxCalls = [],
    limits = [];
  const env = {
    CODE_EXECUTION_ENABLED: "true",
    VAULT: {
      getByName(owner) {
        return {
          async allow(key, limit, period) {
            limits.push({ owner, key, limit, period });
            return true;
          },
        };
      },
    },
    LOADER: {
      get(id, callback) {
        sandboxCalls.push(callback());
        return {
          getEntrypoint() {
            return {
              async fetch(request) {
                sandboxCalls.push(await request.json());
                return new Response(output);
              },
            };
          },
        };
      },
    },
    AI: {
      gateway() {
        return {
          async run([{ query }]) {
            modelCalls.push(query);
            const policy = query.input[0].content;
            const result = policy.includes("지금 사용자 요청 하나")
              ? generated
              : decision;
            return Response.json({
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [
                    { type: "output_text", text: JSON.stringify(result) },
                  ],
                },
              ],
            });
          },
        };
      },
    },
  };
  return { env, modelCalls, sandboxCalls, limits };
}

test("routing independently selects direct, single sandbox, and durable jobs", () => {
  assert.equal(
    routePlan({ workload: "direct", steps: [], answer: "4" }, "2+2", true).mode,
    "answer",
  );
  assert.equal(routePlan(codePlan, latest, true).mode, "code");
  assert.equal(
    routePlan({ ...codePlan, workload: "execution" }, latest, true).mode,
    "code",
  );
  for (const p of [
    { workload: "dependent", steps: [{ type: "read" }, { type: "code" }] },
    { workload: "iterative", steps: [{ type: "code" }] },
    { workload: "single", steps: [{ type: "shell" }] },
  ])
    assert.equal(routePlan(p, latest, true).mode, "job");
  assert.equal(explicitCodeRequest(latest), true);
  assert.equal(
    explicitCodeRequest("파이썬 코드 실행하는 방법을 설명해 주세요"),
    false,
  );
  assert.equal(explicitCodeRequest("2+2를 계산해 주세요"), false);
});

test("a signed normal chat executes once in-place, returns actual result, and charges the authenticated owner", async () => {
  const { env, post, owners } = pilot();
  const f = fixture();
  env.AI = f.env.AI;
  env.LOADER = f.env.LOADER;
  env.CODE_EXECUTION_ENABLED = "true";
  // No durable job is permitted for this single step.
  env.JOBS.create = () => {
    throw Error("unexpected durable job");
  };
  const response = await post(
    "/chat",
    {
      ...body(),
      owner: owners[1],
      memory: "past memory private fixture",
      instructions: "private preference",
      messages: [
        { role: "user", content: "private previous turn" },
        ...body().messages,
      ],
    },
    0,
  );
  assert.equal(response.mode, "answer");
  assert.equal(response.job, undefined);
  assert.equal(response.execution.status, "complete");
  assert.match(response.text, /실제 코드 실행 결과 · javascript/);
  assert.match(response.text, /    42/);
  assert.equal(f.sandboxCalls.length, 2);
  assert.equal(f.sandboxCalls[0].globalOutbound, null);
  assert.equal(f.sandboxCalls[0].limits.subRequests, 0);
  assert.deepEqual(f.sandboxCalls[0].env, {});
  assert.deepEqual(f.sandboxCalls[1], { source: proposal.source, input: 21 });
  assert.equal(f.modelCalls.length, 2);
  for (const query of f.modelCalls.slice(1)) {
    assert.doesNotMatch(
      JSON.stringify(query.input),
      /past memory private fixture|private preference|private previous turn/,
    );
    assert.equal(query.tools, undefined);
  }
  // Spoofed body owner not used by the real authenticated entry point:
  assert.equal(
    await env.VAULT.getByName(owners[0]).allow("quickjs-code", 1),
    false,
  );
  assert.equal(
    await env.VAULT.getByName(owners[1]).allow("quickjs-code", 1),
    true,
  );
});

test("explicit run cannot be turned into a speculative streamed direct answer", async () => {
  const f = fixture({
    workload: "direct",
    steps: [],
    answer: "I ran it but this is speculative",
  });
  const res = streamChat((emit) => chat(f.env, body(), emit, "owner"));
  const frames = (await res.text()).trim().split("\n").map(JSON.parse);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].result.execution.status, "complete");
  assert.doesNotMatch(frames[0].result.text, /speculative/);
  assert.equal(f.sandboxCalls.length, 2);
  assert.deepEqual(f.limits, [
    { owner: "owner", key: "quickjs-code", limit: 100, period: "day" },
    { owner: "budget", key: "quickjs-code", limit: 1000, period: "day" },
    {
      owner: "budget",
      key: "quickjs-code-month",
      limit: 20000,
      period: "month",
    },
  ]);
});

test("general math remains direct, explicit /task and long work continue as jobs", async () => {
  let f = fixture({ workload: "direct", steps: [], answer: "4" });
  assert.equal(
    (await chat(f.env, body("2+2를 계산해 줘"), undefined, "owner")).text,
    "4",
  );
  assert.equal(f.sandboxCalls.length, 0);
  assert.equal(
    (await chat(f.env, body("/task " + latest), undefined, "owner")).mode,
    "job",
  );
  assert.equal(f.modelCalls.length, 1);
  f = fixture({
    workload: "dependent",
    steps: [{ type: "search" }, { type: "code" }],
    goal: "조사하고 집계",
  });
  assert.equal(
    (
      await chat(
        f.env,
        body("두 사이트를 찾아 자료를 집계해줘"),
        undefined,
        "owner",
      )
    ).mode,
    "job",
  );
  assert.equal(f.sandboxCalls.length, 0);
});

test("disabled, invalid, denied and failed code never masquerade as a success or retry", async () => {
  let f = fixture();
  delete f.env.CODE_EXECUTION_ENABLED;
  let result = await chat(f.env, body(), undefined, "owner");
  assert.equal(result.execution.status, "unavailable");
  assert.equal(f.sandboxCalls.length, 0);
  f = fixture(codePlan, "42", { ...proposal, language: "shell" });
  result = await chat(f.env, body(), undefined, "owner");
  assert.equal(result.execution.status, "not_run");
  assert.equal(f.sandboxCalls.length, 0);
  f = fixture(codePlan, "invalid response");
  result = await chat(f.env, body(), undefined, "owner");
  assert.equal(result.execution.status, "failed");
  assert.doesNotMatch(result.text, /실제 코드 실행 결과/);
  assert.equal(f.sandboxCalls.length, 2);
  assert.equal(f.modelCalls.length, 2);
  f = fixture();
  f.env.VAULT.getByName = () => ({ allow: async () => false });
  result = await chat(f.env, body(), undefined, "owner");
  assert.equal(result.execution.status, "failed");
  assert.match(result.text, /한도/);
  assert.equal(f.sandboxCalls.length, 0);
  f = fixture();
  result = await chat(f.env, { ...body(), owner: "spoofed" });
  assert.equal(result.execution, undefined);
  assert.equal(f.sandboxCalls.length, 0);
});

test("non-explicit single code plan streams no speculative prose and returns only a terminal result", async () => {
  const f = fixture();
  const run = f.env.AI.gateway().run;
  f.env.AI.gateway = () => ({
    async run(requests) {
      const query = requests[0].query;
      if (!query.stream) return run(requests);
      const plan = JSON.stringify({
        ...codePlan,
        answer: "not executed yet private plan",
      });
      const item = {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        id: "plan",
      };
      const events = [
        { type: "response.output_item.added", item },
        { type: "response.output_text.delta", item_id: "plan", delta: plan },
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              { ...item, content: [{ type: "output_text", text: plan }] },
            ],
          },
        },
      ];
      return new Response(
        events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  const res = streamChat((emit) =>
    chat(f.env, body("주어진 21을 두 배로 변환해 주세요"), emit, "owner"),
  );
  const frames = (await res.text()).trim().split("\n").map(JSON.parse);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].result.execution.status, "complete");
  assert.doesNotMatch(frames[0].result.text, /private plan/);
  assert.equal(f.sandboxCalls.length, 2);
});

test("legacy authenticated chat can execute explicit current-turn code and a selected inline tool", async () => {
  let f = fixture();
  let result = await chat(
    f.env,
    { ...body(), agent: false },
    undefined,
    "owner",
  );
  assert.equal(result.execution.status, "complete");
  assert.equal(f.sandboxCalls.length, 2);
  f = fixture();
  const run = f.env.AI.gateway().run;
  f.env.AI.gateway = () => ({
    async run(requests) {
      if (requests[0].query.tools) {
        assert.ok(
          requests[0].query.tools.some((t) => t.name === "inline_code"),
        );
        return Response.json({
          status: "completed",
          output: [
            { type: "function_call", name: "inline_code", arguments: "{}" },
          ],
        });
      }
      return run(requests);
    },
  });
  result = await chat(
    f.env,
    { ...body("복잡한 변환을 계산해 줘"), agent: false },
    undefined,
    "owner",
  );
  assert.equal(result.execution.status, "complete");
  assert.equal(f.sandboxCalls.length, 2);
});

test("missing explicit inputs and unsupported execution clarify without sandbox or forwarding private context", async () => {
  const f = fixture(codePlan, "42", {
    action: "clarify",
    question: "계산할 값이 필요해요.",
  });
  const result = await chat(
    f.env,
    { ...body("파이썬으로 이전 값 계산해 줘"), memory: "private fixture data" },
    undefined,
    "owner",
  );
  assert.equal(result.execution.status, "not_run");
  assert.match(result.text, /아직 코드를 실행하지 않았어요/);
  assert.equal(f.sandboxCalls.length, 0);
  assert.equal(f.limits.length, 0);
  assert.equal(f.modelCalls.length, 2);
  assert.doesNotMatch(
    JSON.stringify(f.modelCalls[1].input),
    /private fixture data/,
  );
});

test("a real signed normal-chat result is not contradicted by a third interpretation model", async () => {
  const request =
    "Run JavaScript code to calculate the sum of integers from 1 to 100 and report the actual execution result.";
  const app = pilot();
  const f = fixture(codePlan, "5050", {
    action: "execute",
    language: "javascript",
    source:
      "export function main() { return Array.from({length:100},(_,i)=>i+1).reduce((a,b)=>a+b,0); }",
    input: null,
  });
  const run = f.env.AI.gateway().run;
  app.env.AI = {
    gateway: () => ({
      async run(requests) {
        if (
          requests[0].query.input[0].content.includes(
            "실제로 완료된 격리 코드 실행 결과",
          )
        )
          return Response.json({
            status: "completed",
            output: [
              {
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      answer:
                        "제공된 결과는 5050입니다. 실제 코드 실행 여부는 확인할 수 없습니다.",
                    }),
                  },
                ],
              },
            ],
          });
        return run(requests);
      },
    }),
  };
  app.env.LOADER = f.env.LOADER;
  app.env.CODE_EXECUTION_ENABLED = "true";
  app.env.JOBS.create = () => {
    throw Error("unexpected durable job");
  };
  const result = await app.post("/chat", body(request));
  assert.equal(result.mode, "answer");
  assert.equal(result.execution.status, "complete");
  assert.equal(result.text, "실제 코드 실행 결과 · javascript\n\n    5050");
  assert.doesNotMatch(result.text, /확인할 수 없습니다/);
  assert.equal(f.modelCalls.length, 2);
  assert.equal(f.sandboxCalls.length, 2);
});

test("a source request shows exact submitted code, and complex JSON stays exact without model prose", async () => {
  const source =
    'export function main(input) {\n  return {n: input, text: "```"};\n}';
  const raw = '{"n":9007199254740993,"text":"```"}';
  const f = fixture(codePlan, raw, { ...proposal, source });
  const result = await chat(
    f.env,
    body(
      "Run JavaScript code and show me the exact source code and actual result.",
    ),
    undefined,
    "owner",
  );
  assert.equal(
    result.text,
    "실제 코드 실행 결과 · javascript\n\n    " +
      raw +
      "\n\n실행에 제출한 코드 · javascript\n\n" +
      source
        .split("\n")
        .map((line) => "    " + line)
        .join("\n"),
  );
  assert.equal(f.sandboxCalls[1].source, source);
  assert.equal(f.modelCalls.length, 2);
  const without = fixture(codePlan, raw, { ...proposal, source });
  const plain = await chat(
    without.env,
    body("코드 실행하고 결과 보여줘"),
    undefined,
    "owner",
  );
  assert.equal(plain.text, "실제 코드 실행 결과 · javascript\n\n    " + raw);
  assert.doesNotMatch(plain.text, /export function main/);
  assert.equal(without.modelCalls.length, 2);
});

test("quota denial is a factual visible failure, and a follow-up has status-preservation guidance", async () => {
  const f = fixture();
  f.env.VAULT.getByName = () => ({ allow: async () => false });
  const result = await chat(f.env, body(), undefined, "owner");
  assert.equal(result.execution.status, "failed");
  assert.match(result.text, /코드 실행 실패 · javascript/);
  assert.match(result.text, /설치별 일일 100회 한도에 도달했어요/);
  assert.match(result.text, /초기화:.+\(UTC\)/);
  assert.doesNotMatch(result.text, /실제 코드 실행 결과/);
  assert.equal(f.sandboxCalls.length, 0);
  const follow = fixture({
    workload: "direct",
    steps: [],
    answer: "설치별 하루 100회 한도입니다.",
  });
  const explained = await chat(
    follow.env,
    {
      ...body("?? 무슨 한도?"),
      messages: [
        { role: "assistant", content: result.text },
        ...body("?? 무슨 한도?").messages,
      ],
    },
    undefined,
    "owner",
  );
  assert.equal(explained.text, "설치별 하루 100회 한도입니다.");
  assert.match(
    follow.modelCalls[0].input[0].content,
    /새 확인 없이 그 보고를 번복/,
  );
  assert.match(
    follow.modelCalls[0].input.find((m) => m.role === "assistant").content,
    /100회 한도/,
  );
  assert.equal(follow.sandboxCalls.length, 0);
});

test("original Korean explicit request and variants never stream an invented direct result", async () => {
  for (const request of [
    "구구단 짜는 코드 실행하고 결과 알려줘",
    "코드 실행한 결과 보여줘",
    "자바스크립트 코드 실행시켜줘",
  ]) {
    assert.equal(explicitCodeRequest(request), true, request);
    const f = fixture({ workload: "direct", steps: [], answer: "invented" });
    const got = await chat(
      f.env,
      body(request),
      () => assert.fail("speculative delta"),
      "owner",
    );
    assert.equal(got.execution.status, "complete");
    assert.doesNotMatch(got.text, /invented/);
    assert.equal(f.sandboxCalls.length, 2);
  }
  for (const request of [
    "코드 실행하는 방법을 알려줘",
    "이미 코드 실행한 결과 설명해 줘",
    "아까 코드 실행한 결과 보여줘",
    "자바스크립트 코드 실행 결과를 해석해 줘",
  ])
    assert.equal(explicitCodeRequest(request), false, request);
});

test("existing known result is explained, never rerun even if planner proposes code", async () => {
  const f = fixture();
  const run = f.env.AI.gateway().run;
  f.env.AI.gateway = () => ({
    async run(requests) {
      if (
        requests[0].query.input[0].content.includes("사용자가 이미 확인한 결과")
      ) {
        assert.equal(requests[0].query.tools, undefined);
        return Response.json({
          status: "completed",
          output: [
            {
              content: [{ type: "output_text", text: "기존 결과는 42입니다." }],
            },
          ],
        });
      }
      return run(requests);
    },
  });
  const got = await chat(
    f.env,
    {
      ...body("아까 코드 실행한 결과 설명해 줘"),
      messages: [
        { role: "assistant", content: "실제 코드 실행 결과 42" },
        ...body("아까 코드 실행한 결과 설명해 줘").messages,
      ],
    },
    undefined,
    "owner",
  );
  assert.equal(got.text, "기존 결과는 42입니다.");
  assert.equal(got.execution, undefined);
  assert.equal(f.sandboxCalls.length, 0);
});

test("malformed plan returns honest terminal answer without executing", async () => {
  const f = fixture();
  f.env.AI.gateway = () => ({
    async run() {
      return Response.json({
        status: "completed",
        output: [{ content: [{ type: "output_text", text: "{bad json" }] }],
      });
    },
  });
  const got = await chat(f.env, body(), undefined, "owner");
  assert.equal(got.mode, "answer");
  assert.match(got.text, /실제 작업을 시작하지 않았어요/);
  assert.equal(f.sandboxCalls.length, 0);
});

test("Promise.race handles a late provider rejection after the inline deadline", async () => {
  const { boundedModel } = await import("./inline-code.js");
  let rejectLate;
  const pending = new Promise((_, reject) => {
    rejectLate = reject;
  });
  await assert.rejects(boundedModel(pending, 1), /deadline/);
  rejectLate(Error("late provider failure"));
  await new Promise((resolve) => setImmediate(resolve));
});

test("verbs or identifiers inside code/explanation requests do not force execution", async () => {
  for (const request of [
    "이 Python 코드의 run 함수가 무슨 일을 하나요?",
    "이 Python 코드 설명해 주세요: def test(): return 1",
    '이 코드 설명해 주세요: print("코드 실행해줘")',
    "Explain this Python code: def test(): return 1",
    "이 코드는 실행하지 말고 설명해 줘",
  ]) {
    assert.equal(explicitCodeRequest(request), false, request);
    for (const agent of [true, false]) {
      const f = fixture({
        workload: "direct",
        steps: [],
        answer: "explanation",
      });
      delete f.env.CODE_EXECUTION_ENABLED;
      const got = await chat(
        f.env,
        { ...body(request), agent },
        undefined,
        "owner",
      );
      assert.equal(got.execution, undefined);
      assert.equal(f.sandboxCalls.length, 0);
      assert.equal(f.modelCalls.length, 1);
    }
  }
  assert.equal(
    explicitCodeRequest("Could you please run this Python code?"),
    true,
  );
  assert.equal(
    explicitCodeRequest("이거 실행해 줘\n```python\nprint(42)\n```"),
    true,
  );
});

test("descriptive Korean execution clause stays direct and inline-code-only imperative is explicit", async () => {
  const explanation =
    "이 Python 코드가 실행하고 나서 어떤 순서로 동작하는지 설명해 주세요";
  assert.equal(explicitCodeRequest(explanation), false);
  let f = fixture({ workload: "direct", steps: [], answer: "설명입니다" });
  delete f.env.CODE_EXECUTION_ENABLED;
  const direct = await chat(f.env, body(explanation), undefined, "owner");
  assert.equal(direct.text, "설명입니다");
  assert.equal(f.sandboxCalls.length, 0);
  const explicit = "Run `print(42)`";
  assert.equal(explicitCodeRequest(explicit), true);
  f = fixture({ workload: "direct", steps: [], answer: "speculative" });
  const run = await chat(
    f.env,
    body(explicit),
    () => assert.fail("speculative delta"),
    "owner",
  );
  assert.equal(run.execution.status, "complete");
  assert.equal(f.sandboxCalls.length, 2);
});

test("quoted search/verify text in supplied code cannot turn a prior result explanation into another execution", async () => {
  const request =
    '아까 코드 실행한 결과 설명해 줘\n```js\nexport function main() { return "search"; }\n```';
  const f = fixture();
  const run = f.env.AI.gateway().run;
  f.env.AI.gateway = () => ({
    async run(requests) {
      if (
        requests[0].query.input[0].content.includes("사용자가 이미 확인한 결과")
      )
        return Response.json({
          status: "completed",
          output: [
            { content: [{ type: "output_text", text: "기존 결과 설명" }] },
          ],
        });
      return run(requests);
    },
  });
  const got = await chat(f.env, body(request), undefined, "owner");
  assert.equal(got.text, "기존 결과 설명");
  assert.equal(f.sandboxCalls.length, 0);
  assert.equal(f.limits.length, 0);
});

test("missing, unknown and contradictory code workloads fail closed even for explicit execution requests", async () => {
  for (const workload of [undefined, null, "invalid", "direct"]) {
    const f = fixture({ workload, steps: [{ type: "code" }] });
    const got = await chat(f.env, body(), undefined, "owner");
    assert.match(got.text, /실제 작업을 시작하지 않았어요/);
    assert.equal(f.sandboxCalls.length, 0);
    assert.equal(f.limits.length, 0);
  }
  for (const workload of [undefined, null, "invalid"]) {
    const f = fixture({ workload, steps: [], answer: "speculative" });
    const got = await chat(f.env, body(), undefined, "owner");
    assert.match(got.text, /실제 작업을 시작하지 않았어요/);
    assert.equal(f.sandboxCalls.length, 0);
    assert.equal(f.limits.length, 0);
  }
  const f = fixture({
    workload: "single",
    steps: [{ type: "code" }, { type: "read" }],
  });
  assert.match(
    (await chat(f.env, body(), undefined, "owner")).text,
    /실제 작업을 시작하지 않았어요/,
  );
  assert.equal(f.sandboxCalls.length, 0);
});

test("result-only or explicit source omission never reveals submitted source", async () => {
  for (const request of [
    "Run JavaScript and show the code execution result.",
    "Run JavaScript and show the source code execution result.",
    "Run JavaScript and show the result without showing the source code.",
    "자바스크립트 코드 실행하고 결과 보여줘, 소스는 생략해 줘.",
  ]) {
    const f = fixture();
    const got = await chat(f.env, body(request), undefined, "owner");
    assert.equal(
      got.text,
      "실제 코드 실행 결과 · javascript\n\n    42",
      request,
    );
  }
  for (const request of [
    "Run JavaScript and show the JavaScript source code.",
    "코드 실행하고 코드도 같이 보여줘.",
  ]) {
    const f = fixture();
    const got = await chat(f.env, body(request), undefined, "owner");
    assert.match(got.text, /실행에 제출한 코드 · javascript/, request);
    assert.match(got.text, /export function main\(x\) \{ return x\*2; \}/);
  }
});
