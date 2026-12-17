import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveConnector,
  mentionTargets,
  callAction,
  planConnector,
  executeConnector,
  approveStep,
  visibleEntry,
} from "./connector-task.js";
const origin = "https://example.org",
  endpoint = origin + "/private";
const row = {
  id: "one",
  origin,
  kind: "api",
  provider: "github",
  label: "GitHub",
  updated: 20,
  endpoint,
};
const call = (text, rows = [row], extra = {}) =>
  resolveConnector(
    { catalog: async () => rows },
    {
      messages: [
        { role: "user", content: "@GitHub first" },
        { role: "user", content: text },
      ],
      ...extra,
    },
  );
test("only a fresh user mention resolves against this installation, including Korean suffixes", async () => {
  assert.equal((await call("@GitHub에서 이슈 조회")).binding.id, row.id);
  for (const text of [
    "follow up",
    "a@github.com",
    "@github-extra",
    "/skills create @GitHub",
  ]) {
    assert.deepEqual(await call(text), {});
  }
  assert.deepEqual(
    await call("@github", undefined, { observation: "text" }),
    {},
  );
  assert((await call("@github", [])).reply);
  const both = [row, { ...row, id: "two", kind: "login", method: "email" }];
  assert((await call("@github", both)).reply);
  assert.deepEqual(
    mentionTargets(both).map((i) => i.mention),
    ["GitHub:api", "GitHub:email"],
  );
  assert.equal((await call("@GitHub:email 조회", both)).binding.id, "two");
  assert((await call("@GitHub:api @GitHub:email", both)).reply);
  assert((await call("@GitHub", [{ ...row, identifierOnly: true }])).reply);
});
test("approval checks owner status and exact step and a changed connection is never used", async () => {
  const binding = { ...row, provider: null };
  const menu = [{ name: "post" }];
  const action = callAction(binding, menu, {
    name: "post",
    args: { title: "test" },
  });
  assert(action.approval);
  assert.throws(() => callAction(binding, menu, { name: "shell" }));
  assert.throws(() =>
    callAction(binding, menu, { name: "post", args: { password: "xyz" } }),
  );
  const first = { message: "test", binding };
  assert.deepEqual(visibleEntry(first), { message: "test" });
  const vault = {
    taskStatus: async (id) =>
      id === "job" ? { seq: 3, status: "running", approval: true } : null,
    read: async () => ({ ...binding, value: { endpoint }, updated: 21 }),
  };
  const events = [];
  const env = {
    JOBS: { get: async () => ({ sendEvent: async (e) => events.push(e) }) },
  };
  assert(!(await approveStep(env, vault, "wrong", 3, true)));
  assert(!(await approveStep(env, vault, "job", 1, true)));
  assert(await approveStep(env, vault, "job", 3, false));
  assert.deepEqual(events, [{ type: "approval-3", payload: { allow: false } }]);
  assert((await executeConnector(env, vault, first, action, false)).failed);
  assert((await executeConnector(env, vault, first, action, true)).failed);
  assert.equal(
    (
      await planConnector(env, [
        first,
        action,
        { kind: "result", failed: true, terminal: true, output: "거절" },
      ])
    ).message,
    "거절",
  );
});
test("MCP discovery is mandatory, and non-read-only tools require confirmation", async () => {
  const binding = { ...row, kind: "mcp" };
  const list = await planConnector({}, [{ binding }]);
  assert.equal(list.tool, "mcp");
  assert(!list.operation);
  const tool = { name: "add_note", readOnly: false };
  const a = callAction(binding, [tool], {
    name: tool.name,
    args: { note: "hello" },
  });
  assert(a.approval);
  assert.match(a.input, /hello/);
  assert.equal(visibleEntry(a).operation, undefined);
});
