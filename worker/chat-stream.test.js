import { test } from "node:test";
import assert from "node:assert/strict";
import { readResponseEvents, streamChat } from "./chat-stream.js";

function events(values) {
  const bytes = new TextEncoder().encode(
    values
      .map(
        (v) =>
          "event: " + v.type + "\r\ndata: " + JSON.stringify(v) + "\r\n\r\n",
      )
      .join(""),
  );
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7)
          c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  );
}
const item = (id, phase = "final_answer") => ({
  type: "response.output_item.added",
  item: { type: "message", role: "assistant", id, phase },
});
const delta = (item_id, delta) => ({
  type: "response.output_text.delta",
  item_id,
  delta,
});
const done = {
  type: "response.completed",
  response: { status: "completed", usage: { total_tokens: 93 } },
};
test("stream only the direct answer across split UTF-8, escapes, surrogate pairs and model phases", async () => {
  const parts = [];
  const res = await readResponseEvents(
    events([
      item("plan", "commentary"),
      delta("plan", "private"),
      item("reply"),
      delta(
        "reply",
        '{"workload":"direct","steps":[],"goal":"private","answer":"**안녕**\\',
      ),
      delta("reply", "n\\ud83d"),
      delta("reply", '\\udc39 \\"테스트\\""}'),
      done,
    ]),
    "plan",
    (s) => parts.push(s),
  );
  assert.equal(parts.join(""), '**안녕**\n🐹 "테스트"');
  assert.ok(parts.length >= 2);
  assert.deepEqual(res, done.response);
});
test("tool parameters and job descriptions cannot stream as answers", async () => {
  const parts = [];
  for (const plan of [
    { workload: "execution", steps: [], answer: "no" },
    { workload: "direct", steps: [{ answer: "private" }], answer: "no" },
    {
      workload: "single",
      steps: [{ query: '"answer":"private"' }],
      answer: "no",
    },
  ]) {
    await readResponseEvents(
      events([item("reply"), delta("reply", JSON.stringify(plan)), done]),
      "plan",
      (s) => parts.push(s),
    );
  }
  assert.deepEqual(parts, []);
  await assert.rejects(
    readResponseEvents(
      events([item("reply"), delta("reply", "partial")]),
      "text",
      () => {},
    ),
    /Incomplete/,
  );
});
test("emit NDJSON before completion and never expose internal exceptions", async () => {
  let finish;
  const response = streamChat(async (emit) => {
    emit("햄");
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.deepEqual(JSON.parse((await reader.read()).value), { delta: "햄" });
  finish({ text: "햄치", contextTokens: 123 });
  assert.deepEqual(JSON.parse((await reader.read()).value), {
    result: { text: "햄치", contextTokens: 123 },
  });
  assert.equal((await reader.read()).done, true);
  const error = streamChat(async () => {
    throw Error("private");
  });
  assert.deepEqual(await error.json(), { error: true });
});
