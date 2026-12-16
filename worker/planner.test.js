import { test } from "node:test";
import assert from "node:assert/strict";
import { chat } from "./ai.js";
import { decide } from "./planner.js";
const model = (content) => ({
  AI: { run: async () => ({ choices: [{ message: { content } }] }) },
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
      await chat(model("기능 안내"), {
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
