import "./poppy-fixture.js"; // existing test-only cloudflare:workers shim

import test from "node:test";
import assert from "node:assert/strict";
import { chooseTaskPolicy, ensureTaskPolicy } from "./task-model.js";
import {
  taskModels,
  taskPolicy,
  defaultTaskPolicy,
  textModel,
} from "./task-models.js";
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
  for (const [complexity, model, effort] of [
    ["simple", taskModels.simple, "none"],
    ["moderate", taskModels.moderate, "medium"],
    ["complex", taskModels.complex, "xhigh"],
  ]) {
    const { env, calls } = gateway(JSON.stringify({ complexity, effort }));
    const selected = await chooseTaskPolicy(env, {
      message: "a complex goal",
      goal: "use prior results",
      instructions: "private preference",
      skill: { name: "secret" },
      binding: { kind: "api", origin: "secret", label: "private" },
    });
    assert.deepEqual(selected, { model, effort });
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
    assert.deepEqual(req.text.format.schema.properties.effort.enum, [
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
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
test("invalid or incompatible selection falls back to Terra low without paid retry", async () => {
  for (const reply of [
    "not json",
    '{"complexity":"gpt-6.3-astra","effort":"low"}',
    '{"complexity":"__proto__","effort":"low"}',
    '{"complexity":"complex","effort":"max"}',
    '{"complexity":"complex","effort":"none"}',
    '{"complexity":"moderate","effort":"xhigh"}',
    '{"complexity":"simple","effort":"high"}',
    '{"complexity":"complex","effort":"high","extra":true}',
    '{"complexity":"moderate"}',
    () => new Response("error", { status: 403 }),
  ]) {
    const { env, calls } = gateway(reply);
    assert.deepEqual(
      await chooseTaskPolicy(env, { message: "goal" }),
      defaultTaskPolicy,
    );
    assert.equal(calls.length, 1);
  }
  const { env, calls } = gateway('{"complexity":"complex","effort":"high"}');
  assert.deepEqual(
    await chooseTaskPolicy(env, {
      message: "request",
      binding: { kind: "poppy" },
    }),
    defaultTaskPolicy,
  );
  assert.deepEqual(await chooseTaskPolicy(env, {}), defaultTaskPolicy);
  assert.deepEqual(calls, []);
  assert.deepEqual(taskPolicy(taskModels.complex, "medium"), {
    model: taskModels.complex,
    effort: "medium",
  });
  assert.deepEqual(taskPolicy(taskModels.moderate, "low"), {
    model: taskModels.moderate,
    effort: "low",
  });
});
test("new job selects once; persisted model and effort authoritative; legacy jobs do not reclassify", async () => {
  const { env, calls } = gateway('{"complexity":"complex","effort":"high"}');
  const log = {
    id: "job",
    seq: 0,
    entries: [{ message: "difficult task", modelRouting: true }],
  };
  const frozen = { model: taskModels.moderate, effort: "medium" };
  const vault = {
    selectTaskPolicy: async (id, model, effort) => {
      assert.equal(id, "job");
      assert.equal(model, taskModels.complex);
      assert.equal(effort, "high");
      return frozen;
    },
  };
  assert.deepEqual(await ensureTaskPolicy(env, vault, log), frozen);
  assert.deepEqual(
    await ensureTaskPolicy(env, vault, { ...log, ...frozen, seq: 2 }),
    frozen,
  );
  assert.deepEqual(
    await ensureTaskPolicy(env, vault, {
      ...log,
      entries: [{ message: "legacy" }],
    }),
    defaultTaskPolicy,
  );
  assert.deepEqual(
    await ensureTaskPolicy(env, vault, { ...log, seq: 2 }),
    defaultTaskPolicy,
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
  for (const [model, effort] of [
    [taskModels.moderate, "medium"],
    [taskModels.complex, "xhigh"],
  ]) {
    assert.equal(
      (await decide(env, [first], true, false, model, effort)).message,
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
          effort,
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
          effort,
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
  assert.deepEqual(
    calls.map((c) => c.query.reasoning.effort),
    [...Array(3).fill("medium"), ...Array(3).fill("xhigh")],
  );
});
test("ordinary callers retain Terra and arbitrary provider model strings cannot be dispatched", async () => {
  const { env, calls } = gateway("{}");
  await respond(env, []);
  await jsonResponse(env, []);
  await respond(env, [], { model: "arbitrary-expensive-model" });
  await respond(env, [], {
    model: taskModels.moderate,
    reasoning: { effort: "none" },
  });
  assert.deepEqual(
    calls.map((c) => c.query.model),
    [textModel, textModel, textModel, textModel],
  );
});

test("actual AgentJob selection, shell step and final planner use persisted model; denied model fails once", async () => {
  const { AgentJob, startJob } = await import("./jobs.js");
  for (const [complexity, chosenEffort, denied] of [
    ["moderate", "medium", false],
    ["moderate", "medium", true],
    ["simple", "none", true],
    ["simple", "medium", true],
  ]) {
    let planCalls = 0;
    const { env, calls } = gateway((req) => {
      if (req.query.text.format.name === "task_complexity")
        return completion(JSON.stringify({ complexity, effort: chosenEffort }));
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
      effort,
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
        effort,
        seq: entries.length - 1,
        entries: entries.slice(after + 1),
      }),
      selectTaskPolicy: async (i, chosen, requestedEffort) => {
        assert.equal(i, id);
        model ??= chosen;
        effort ??= requestedEffort;
        return { model, effort };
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
    assert.equal(model, taskModels[complexity]);
    assert.equal(effort, chosenEffort);
    assert.ok(
      calls.slice(1).every((c) => c.query.reasoning.effort === chosenEffort),
    );
    assert.equal(status, denied ? "failed" : "complete");
    assert.deepEqual(
      calls.map((c) => c.query.model),
      denied
        ? [textModel, taskModels[complexity]]
        : [textModel, taskModels[complexity], taskModels[complexity]],
    );
    assert.equal(planCalls, denied ? 1 : 2);
    assert.equal(entries.at(-1).kind, denied ? "error" : "answer");
    assert.deepEqual(
      checkpoints,
      denied ? ["failed", true] : ["shell", "next", "finish", true],
    );
  }
});
