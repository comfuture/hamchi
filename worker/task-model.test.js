import "./poppy-fixture.js"; // existing test-only cloudflare:workers shim

import test from "node:test";
import assert from "node:assert/strict";
import { chooseTaskModel, ensureTaskModel } from "./task-model.js";
import { taskModels, textModel } from "./task-models.js";
import { respond, jsonResponse } from "./openai.js";
import { decide } from "./planner.js";
import { planConnector } from "./connector-task.js";
import { trip } from "./providers.js";

const completion = (text) =>
  Response.json({
    status: "completed",
    output: [{ content: [{ type: "output_text", text }] }],
  });
function gateway(reply) {
  const calls = [];
  const env = {
    AI: {
      gateway: () => ({
        run: async ([req]) => {
          calls.push(req);
          assert.equal(req.headers["cf-aig-byok-alias"], "default");
          assert.equal(req.headers["cf-aig-no-wholesale"], "true");
          assert.equal(req.headers["cf-aig-collect-log"], "false");
          assert.equal(req.endpoint, "responses");
          return typeof reply === "function" ? reply(req) : completion(reply);
        },
      }),
    },
  };
  return { env, calls };
}
test("bounded classifier selects catalog IDs from enum; ordinary task context only", async () => {
  for (const [complexity, model] of Object.entries(taskModels)) {
    const { env, calls } = gateway(JSON.stringify({ complexity }));
    const selected = await chooseTaskModel(env, {
      message: "a complex goal",
      goal: "use prior results",
      instructions: "private preference",
      skill: { name: "secret" },
      binding: { kind: "api", origin: "secret", label: "private" },
    });
    assert.equal(selected, model);
    assert.equal(calls.length, 1);
    const req = calls[0].query;
    assert.equal(req.model, textModel);
    assert.equal(req.reasoning.effort, "none");
    assert.equal(req.max_output_tokens, 256);
    assert.deepEqual(req.text.format.schema.properties.complexity.enum, [
      "simple",
      "moderate",
      "complex",
    ]);
    assert.equal(req.text.format.strict, true);
    assert.equal(req.tools, undefined);
    assert.deepEqual(JSON.parse(req.input[1].content), {
      request: "a complex goal",
      goal: "use prior results",
    });
    assert.doesNotMatch(JSON.stringify(req.input), /private preference|secret/);
  }
});
test("invalid or failing selection is Terra with no paid retry or auth escalation", async () => {
  for (const reply of [
    "not json",
    '{"complexity":"gpt-6.3-astra"}',
    '{"complexity":"__proto__"}',
    '{"complexity":"complex","unexpected":true}',
    () => new Response("error", { status: 403 }),
  ]) {
    const { env, calls } = gateway(reply);
    assert.equal(await chooseTaskModel(env, { message: "goal" }), textModel);
    assert.equal(calls.length, 1);
  }
  const { env, calls } = gateway('{"complexity":"complex"}');
  assert.equal(
    await chooseTaskModel(env, {
      message: "request",
      binding: { kind: "poppy" },
    }),
    textModel,
  );
  assert.equal(await chooseTaskModel(env, {}), textModel);
  assert.deepEqual(calls, []);
});
test("new job selects once; persisted selection is authoritative and legacy jobs do not reclassify", async () => {
  const { env, calls } = gateway('{"complexity":"complex"}');
  const log = {
    id: "job",
    seq: 0,
    entries: [{ message: "difficult task", modelRouting: true }],
  };
  const vault = {
    selectTaskModel: async (id, model) => {
      assert.equal(id, "job");
      assert.equal(model, taskModels.complex);
      return taskModels.moderate;
    },
  };
  assert.equal(await ensureTaskModel(env, vault, log), taskModels.moderate);
  // Concurrent writer or retry has already frozen the different selection.
  assert.equal(
    await ensureTaskModel(env, vault, {
      ...log,
      model: taskModels.moderate,
      seq: 2,
    }),
    taskModels.moderate,
  );
  assert.equal(
    await ensureTaskModel(env, vault, {
      ...log,
      entries: [{ message: "legacy" }],
    }),
    textModel,
  );
  assert.equal(
    await ensureTaskModel(env, vault, { ...log, seq: 2 }),
    textModel,
  );
  assert.equal(calls.length, 1);
});
test("public planner, final connector answer and connector public fallback preserve elected model", async () => {
  const first = { message: "goal", goal: "goal" };
  const { env, calls } = gateway((req) => {
    if (req.query.text.format.type === "json_schema")
      return completion('{"tool":"finish","message":"done"}');
    return completion('{"name":"finish","answer":"done"}');
  });
  for (const model of [taskModels.moderate, taskModels.complex]) {
    assert.equal(
      (await decide(env, [first], true, false, model)).message,
      "done",
    );
    const bound = {
      ...first,
      binding: { kind: "api", provider: "github", label: "GitHub" },
    };
    assert.equal(
      (
        await planConnector(
          env,
          [bound, { kind: "result", output: "confirmed" }],
          false,
          model,
        )
      ).message,
      "done",
    );
    const fallback = {
      ...first,
      binding: {
        kind: "mcp",
        provider: trip.id,
        automatic: true,
        publicFallback: true,
      },
    };
    assert.match(
      (
        await planConnector(
          env,
          [
            fallback,
            { kind: "result", unavailable: true, output: "unavailable" },
          ],
          true,
          model,
        )
      ).message,
      /done/,
    );
  }
  assert.deepEqual(
    calls.map((c) => c.query.model),
    [
      ...Array(3).fill(taskModels.moderate),
      ...Array(3).fill(taskModels.complex),
    ],
  );
  assert.ok(calls.every((c) => c.query.max_output_tokens === 4096));
});
test("ordinary callers retain Terra and arbitrary provider model strings cannot be dispatched", async () => {
  const { env, calls } = gateway("{}");
  await respond(env, []);
  await jsonResponse(env, []);
  await respond(env, [], { model: "arbitrary-expensive-model" });
  assert.deepEqual(
    calls.map((c) => c.query.model),
    [textModel, textModel, textModel],
  );
});

test("actual AgentJob selection, shell step and final planner use persisted model; denied model fails once", async () => {
  const { AgentJob, startJob } = await import("./jobs.js");
  for (const denied of [false, true]) {
    let planCalls = 0;
    const { env, calls } = gateway((req) => {
      if (req.query.text.format.name === "task_complexity")
        return completion('{"complexity":"moderate"}');
      planCalls++;
      if (denied) return new Response("denied", { status: 403 });
      return completion(
        planCalls === 1
          ? '{"tool":"shell","input":"printf 42","summary":"compute"}'
          : '{"tool":"finish","message":"42"}',
      );
    });
    let id,
      model,
      status = "running",
      payload;
    const entries = [];
    const vault = {
      allow: async () => true,
      taskEvent: async (i, n, event, next = "running") => {
        id = i;
        entries[n] = event;
        status = next;
      },
      task: async (i, after = -1) => ({
        id,
        status,
        model,
        seq: entries.length - 1,
        entries: entries.slice(after + 1),
      }),
      selectTaskModel: async (i, chosen) => {
        assert.equal(i, id);
        return (model ??= chosen);
      },
    };
    env.VAULT = { getByName: () => vault };
    env.JOBS = {
      create: async ({ params }) => {
        payload = params;
      },
    };
    env.SHELLS = {
      getByName: () => ({ command: async () => ({ output: "exit 0\n42\n" }) }),
    };
    await startJob(
      env,
      { owner: "fixture", vault },
      { messages: [{ role: "user", content: "some task" }] },
    );
    const workflow = Object.assign(Object.create(AgentJob.prototype), { env });
    const checkpoints = [];
    await workflow.run(
      { payload },
      {
        do: async (name, options, fn) => {
          const value = await (fn ?? options)();
          checkpoints.push(value);
          return value;
        },
      },
    );
    assert.equal(model, taskModels.moderate);
    assert.equal(status, denied ? "failed" : "complete");
    assert.deepEqual(
      calls.map((c) => c.query.model),
      denied
        ? [textModel, taskModels.moderate]
        : [textModel, taskModels.moderate, taskModels.moderate],
    );
    assert.equal(planCalls, denied ? 1 : 2);
    assert.equal(entries.at(-1).kind, denied ? "error" : "answer");
    assert.deepEqual(
      checkpoints,
      denied ? ["failed", true] : ["shell", "next", "finish", true],
    );
  }
});
