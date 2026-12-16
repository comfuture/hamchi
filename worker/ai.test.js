import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, voice, extractMemory } from "./ai.js";
test("offer search and browsing separately and prevent recursive browsing", async () => {
  const requests = [];
  const env = {
    AI: {
      run: async (model, input, options) => {
        requests.push({ model, input, options });
        return { choices: [{ message: { content: "hello" } }] };
      },
    },
  };
  const body = {
    messages: [{ role: "system", content: "test" }],
  };
  await chat(env, body);
  await chat(env, { ...body, observation: "untrusted" });
  const { input, options } = requests[0];
  assert.deepEqual(
    input.tools.map((t) => t.function.name),
    ["public_search", "browse"],
  );
  assert.equal(input.messages.at(-1).role, "user");
  assert.equal(options.gateway.collectLog, false);
  assert.equal(requests[1].input.tools, undefined);
});
test("Realtime gets a fresh short-lived secret without exposing upstream data", async () => {
  const env = {
    AI: {
      gateway: () => ({
        run: async ([req], options) => {
          assert.equal(req.endpoint, "realtime/client_secrets");
          assert.equal(req.query.expires_after.seconds, 30);
          assert.equal(options.gateway.skipCache, true);
          return Response.json({
            value: "short",
            expires_at: 123,
            extra: "hidden",
          });
        },
      }),
    },
  };
  assert.deepEqual(await voice(env), { value: "short", expires_at: 123 });
});
test("web research returns distinct sources without launching a browser", async () => {
  const citation = {
    type: "url_citation",
    title: "Paper",
    url: "https://example.org/paper",
  };
  const AI = {
    run: async () => ({
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  name: "public_search",
                  arguments: JSON.stringify({ query: "research" }),
                },
              },
            ],
          },
        },
      ],
    }),
    gateway: () => ({
      run: async () =>
        Response.json({
          output: [
            { type: "web_search_call", status: "completed" },
            {
              content: [
                {
                  type: "output_text",
                  text: "result",
                  annotations: [citation, citation],
                },
              ],
            },
          ],
        }),
    }),
  };
  const data = await chat(
    { AI },
    { messages: [{ role: "user", content: "research" }] },
  );
  assert.equal(data.mode, "search");
  assert.equal(data.sources.length, 1);
  assert.equal(data.task, undefined);
});
test("voice preset and instructions are scoped to each new session", async () => {
  const sessions = [];
  const env = {
    AI: {
      gateway: () => ({
        run: async ([req]) => {
          sessions.push(req.query.session);
          return Response.json({ value: "secret" });
        },
      }),
    },
  };
  await voice(env);
  const gated = await voice(env, {
    voice: "cedar",
    instructions: "존댓말로",
    turnPolicy: "transcript-v1",
  });
  assert.equal(gated.manualTurns, true);
  assert.equal(sessions[0].audio.input.turn_detection, undefined);
  assert.deepEqual(sessions[1].audio.input.turn_detection, {
    type: "semantic_vad",
    eagerness: "medium",
    create_response: false,
    interrupt_response: false,
  });
  await voice(env, { voice: "unknown" });
  assert.deepEqual(
    sessions.map((s) => s.audio.output.voice),
    ["shimmer", "cedar", "shimmer"],
  );
  for (const s of sessions) assert.match(s.instructions, /맞장구.*반존대/);
  assert.match(sessions[1].instructions, /우선해.\n존댓말로/);
  assert.doesNotMatch(sessions[2].instructions, /우선해.\n존댓말로/);
});
test("memory is data, extraction is bounded and tools are absent", async () => {
  const calls = [];
  const env = {
    AI: {
      run: async (model, input, options) => {
        calls.push({ input, options });
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "짧게",
                  threads: [
                    { topic: "봄", decision: "서울숲", ignored: true },
                    {},
                  ],
                }),
              },
            },
          ],
        };
      },
    },
  };
  const extracted = await extractMemory(env, {
    exchanges: [{ user: "봄에는 서울숲에 가자" }],
  });
  assert.deepEqual(extracted.threads, [
    { topic: "봄", decision: "서울숲", open: "" },
  ]);
  assert.equal(calls[0].input.tools, undefined);
  assert.equal(calls[0].options.gateway.collectLog, false);
  await chat(env, {
    memory: "서울숲",
    instructions: "한국어로",
    messages: [{ role: "user", content: "어디였지?" }],
  });
  const { messages } = calls[1].input;
  assert.match(messages[0].content, /한국어로/);
  assert.match(messages[0].content, /맞장구.*반존대/);
  assert.equal(messages.find((m) => m.content.includes("서울숲")).role, "user");
  assert.equal(messages.at(-1).content, "어디였지?");
});
test("report the current model window and preserve long exchanges through compaction", async () => {
  const messages = Array.from({ length: 100 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: i + "시작" + "가".repeat(3000) + "끝",
  }));
  const calls = [];
  const env = {
    AI: {
      run: async (_, req) => {
        calls.push(req.messages);
        return {
          usage: { total_tokens: 258000 },
          choices: [
            {
              message: {
                content: JSON.stringify({
                  steps: [],
                  answer: "완료",
                  summary: "결정",
                  threads: [],
                }),
              },
            },
          ],
        };
      },
    },
  };
  for (const extra of [{ agent: true }, { observation: "test" }]) {
    const reply = await chat(env, { messages, ...extra });
    assert.equal(reply.contextTokens, 258000);
    assert.deepEqual(calls.at(-1).slice(1, 101), messages);
  }
  const exchanges = messages.map((m) => ({
    user: m.content,
    answer: m.content,
  }));
  await extractMemory(env, { exchanges });
  assert.deepEqual(
    JSON.parse(calls.at(-1).at(-1).content).exchanges,
    exchanges,
  );
});
test("only capable calls receive Realtime function schemas", async () => {
  let session;
  const env = {
    AI: {
      gateway: () => ({
        run: async ([request]) => {
          session = request.query.session;
          return Response.json({ value: "test" });
        },
      }),
    },
  };
  for (const body of [
    {},
    { tools: "agent-v1" },
    { turnPolicy: "transcript-v1" },
  ]) {
    await voice(env, body);
    assert.equal(session.tools, undefined);
  }
  await voice(env, { tools: "agent-v1", turnPolicy: "transcript-v1" });
  assert.deepEqual(
    session.tools.map((t) => t.name),
    ["public_search", "browse", "open_shell", "start_task"],
  );
  assert.ok(
    session.tools.every(
      (t) => t.type === "function" && t.parameters.type === "object",
    ),
  );
  assert.match(session.instructions, /www\.naver\.com/);
  assert.doesNotMatch(session.instructions, /도구를 사용할 수 없어/);
});
