import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, voice, extractMemory, search, taskSearch } from "./ai.js";
function mockModel(answer) {
  return {
    AI: {
      gateway: (id) => ({
        run: async ([req], options) => {
          assert.equal(id, "default");
          assert.equal(req.endpoint, "responses");
          assert.equal(req.query.model, "gpt-6.1-terra");
          assert.equal(req.query.store, false);
          assert.equal(req.headers["cf-aig-byok-alias"], "default");
          assert.equal(req.headers["cf-aig-no-wholesale"], "true");
          assert.equal(options.extraHeaders["cf-aig-no-wholesale"], "true");
          const result = answer(req.query, options);
          if (result instanceof Response) return result;
          return Response.json({ status: "completed", ...result });
        },
      }),
    },
  };
}
function message(text) {
  return {
    output: [{ type: "message", content: [{ type: "output_text", text }] }],
  };
}
test("provider key failures and incomplete replies do not trigger fallback", async () => {
  for (const failure of [
    Response.json({ error: "private" }, { status: 400 }),
    { ...message("partial"), status: "incomplete" },
  ]) {
    let calls = 0;
    await assert.rejects(
      chat(
        mockModel(() => {
          calls++;
          return failure;
        }),
        { messages: [{ role: "user", content: "hi" }] },
      ),
      /OpenAI request failed|Incomplete response/,
    );
    assert.equal(calls, 1);
  }
});
test("offer search and browsing separately and prevent recursive browsing", async () => {
  const requests = [];
  const env = mockModel((input, options) => {
    requests.push({ input, options });
    return message("hello");
  });
  const body = {
    messages: [{ role: "system", content: "test" }],
  };
  await chat(env, body);
  await chat(env, { ...body, observation: "untrusted" });
  const { input, options } = requests[0];
  assert.deepEqual(
    input.tools.map((t) => t.name),
    ["public_search", "browse"],
  );
  assert.equal(input.input.at(-1).role, "user");
  assert.equal(options.gateway.collectLog, false);
  assert.equal(requests[1].input.tools, undefined);
});
const offer = { sdp: "v=0 offer" };
function liveEnv(sessions) {
  return {
    AI: {
      gateway: () => ({
        run: async ([req], options) => {
          assert.equal(req.endpoint, "live/sessions");
          assert.equal(req.headers["cf-aig-no-wholesale"], "true");
          assert.equal(req.headers["cf-aig-byok-alias"], "default");
          assert.equal(options.gateway.skipCache, true);
          assert.equal(req.query.session.model, "gpt-live-1.1");
          assert.equal(
            req.query.session.delegation.responses.model,
            "gpt-6.1-terra",
          );
          assert.deepEqual(req.query.transport, {
            type: "webrtc",
            sdp: offer.sdp,
          });
          sessions.push(req.query.session);
          return Response.json({
            session: { id: "hidden" },
            transport: { sdp: "v=0 answer" },
          });
        },
      }),
    },
  };
}
test("Live accepts signed SDP only and returns just the answer", async () => {
  const sessions = [];
  const env = liveEnv(sessions);
  for (const sdp of [undefined, "invalid", "v=0" + "x".repeat(24000)])
    await assert.rejects(voice(env, { sdp }));
  assert.deepEqual(
    await voice(env, { ...offer, model: "other", delegation: {} }),
    { sdp: "v=0 answer" },
  );
  assert.equal(sessions.length, 1);
  assert.match(sessions[0].input[0].content[0].text, /한 번만 인사/);
});
test("web research returns distinct sources without launching a browser", async () => {
  const citation = {
    type: "url_citation",
    title: "Paper",
    url: "https://example.org/paper",
  };
  const env = mockModel((req) => {
    if (req.tools[0].type === "function")
      return {
        output: [
          {
            type: "function_call",
            name: "public_search",
            arguments: JSON.stringify({ query: "research" }),
          },
        ],
      };
    assert.equal(req.tools[0].type, "web_search");
    assert.equal(req.max_tool_calls, 1);
    assert.equal(req.tools[0].search_context_size, "low");
    return {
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
    };
  });
  env.AI.websearch = async () =>
    Response.json(
      { error: { code: "web_search_payment_required" } },
      { status: 402 },
    );
  const data = await chat(env, {
    messages: [{ role: "user", content: "research" }],
  });
  assert.equal(data.mode, "search");
  assert.equal(data.sources.length, 1);
  assert.equal(data.task, undefined);
});
test("voice preset and instructions are scoped to each new session", async () => {
  const sessions = [];
  const env = liveEnv(sessions);
  await voice(env, offer);
  await voice(env, { ...offer, voice: "gleam", instructions: "존댓말로" });
  await voice(env, { ...offer, voice: "unknown" });
  assert.deepEqual(
    sessions.map((s) => s.audio.output.voice),
    ["noeul", "gleam", "noeul"],
  );
  for (const s of sessions) assert.match(s.instructions, /맞장구.*반존대/);
  assert.match(sessions[1].instructions, /우선해.\n존댓말로/);
  assert.doesNotMatch(sessions[2].instructions, /우선해.\n존댓말로/);
});
test("memory is data, extraction is bounded and tools are absent", async () => {
  const calls = [];
  const env = mockModel((input, options) => {
    calls.push({ input, options });
    return message(
      JSON.stringify({
        summary: "짧게",
        threads: [{ topic: "봄", decision: "서울숲", ignored: true }, {}],
      }),
    );
  });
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
  const { input: messages } = calls[1].input;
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
  const env = mockModel((req) => {
    calls.push(req.input);
    return {
      usage: { total_tokens: 258000 },
      ...message(
        JSON.stringify({
          steps: [],
          answer: "완료",
          summary: "결정",
          threads: [],
        }),
      ),
    };
  });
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
test("only capable calls receive Live backend function schemas", async () => {
  const sessions = [];
  const env = liveEnv(sessions);
  await voice(env, offer);
  assert.equal(sessions[0].delegation.responses.tools, undefined);
  await voice(env, { ...offer, tools: "agent-v1" });
  const session = sessions[1].delegation.responses;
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

test("Linkup is billed separately and citations can only select returned HTTPS pages", async () => {
  let summaries = 0;
  const env = mockModel((req) => {
    summaries++;
    assert.equal(req.tools, undefined);
    const input = JSON.parse(req.input[1].content);
    assert.equal(input.pages.length, 1);
    assert.equal(input.pages[0].description.length, 480);
    return message(
      JSON.stringify({
        answer: "근거",
        sources: [1, 1, 999, "https://invalid.example"],
      }),
    );
  });
  env.AI.websearch = async (request) => {
    assert.deepEqual(request, {
      provider: "linkup",
      gatewayId: "default",
      query: "달",
      limit: 5,
    });
    return Response.json({
      items: [
        "file:///tmp",
        "https://a:b@example.org/",
        "https://example.org/#one",
        "https://example.org/#two",
      ].map((url) => ({ url, title: "달", description: "x".repeat(8000) })),
    });
  };
  assert.deepEqual(await search(env, "달", { instructions: "private" }), {
    mode: "search",
    text: "근거",
    sources: [{ title: "달", url: "https://example.org/" }],
  });
  const step = await taskSearch(env, "달");
  assert.match(step.output, /https:\/\/example.org/);
  assert.equal(summaries, 1);
});
test("empty, failed or ungrounded searches do not trigger a second paid lookup", async () => {
  let calls = 0;
  const env = mockModel(() => {
    calls++;
    return message('{"answer":"unverified","sources":[42]}');
  });
  env.AI.websearch = async () => Response.json({ items: [] });
  assert.deepEqual((await search(env, "q")).sources, []);
  for (const status of [402, 429, 500]) {
    env.AI.websearch = async () => Response.json({}, { status });
    await assert.rejects(search(env, "q"), /Search unavailable/);
  }
  assert.equal(calls, 0);
  env.AI.websearch = async () =>
    Response.json({
      items: [{ url: "https://example.org", description: "page" }],
    });
  assert.doesNotMatch((await search(env, "q")).text, /unverified/);
  assert.equal(calls, 1);
});

test("route by public terms across agent chat, voice and tasks without rewriting or double billing", async () => {
  const requests = [];
  const env = mockModel((req) => {
    if (req.input[0].content.includes("workload")) {
      assert.match(req.input[0].content, /한글을 유지/);
      return message(
        JSON.stringify({
          workload: "single",
          steps: [{ type: "search", query: "Flutter 설치" }],
        }),
      );
    }
    return message(JSON.stringify({ answer: "근거", sources: [1] }));
  });
  env.AI.websearch = async (request) => {
    requests.push(request);
    return Response.json({
      items: [
        { title: "docs", url: "https://example.org/docs", description: "설치" },
      ],
    });
  };
  const agent = await chat(env, {
    agent: true,
    messages: [{ role: "user", content: "Flutter 설치를 검색해 줘" }],
  });
  assert.equal(agent.mode, "search");
  await chat(env, { tool: "public_search", query: " 서울시청 주소 " });
  await chat(env, {
    tool: "public_search",
    query: "Cloudflare Durable Objects",
    instructions: "한글로 답해 주세요",
  });
  await taskSearch(env, "달".normalize("NFD"));
  await taskSearch(env, "Moon rotation");
  assert.deepEqual(
    requests.map(({ provider, query }) => [provider, query]),
    [
      ["linkup", "Flutter 설치"],
      ["linkup", "서울시청 주소"],
      ["ceramic", "Cloudflare Durable Objects"],
      ["linkup", "달".normalize("NFD")],
      ["ceramic", "Moon rotation"],
    ],
  );
  for (const req of requests)
    assert.deepEqual(Object.keys(req).sort(), [
      "gatewayId",
      "limit",
      "provider",
      "query",
    ]);
});
