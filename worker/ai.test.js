import { test } from "node:test";
import { readFileSync } from "node:fs";
import { agentInstructions } from "./soul.js";
import assert from "node:assert/strict";
import { chat, voice, extractMemory, search, taskSearch } from "./ai.js";
function mockModel(answer, deepseek) {
  return {
    AI: {
      gateway: (id) => ({
        run: async ([req], options) => {
          assert.equal(id, "default");
          if (req.provider === "deepseek") {
            assert.equal(req.endpoint, "v1/tools/search");
            assert.equal(req.headers["cf-aig-byok-alias"], "hamchi");
            assert.equal(options.extraHeaders["cf-aig-byok-alias"], "hamchi");
            assert.equal(req.headers["cf-aig-no-wholesale"], "true");
            assert.equal(options.gateway.collectLog, false);
            assert.equal(options.gateway.skipCache, true);
            return deepseek(req.query);
          }
          assert.equal(req.provider, "openai");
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
  assert.deepEqual(input.tools[0].parameters.required, ["query", "lang"]);
  assert.equal(input.input.at(-1).role, "user");
  assert.equal(options.gateway.collectLog, false);
  assert.equal(requests[1].input.tools, undefined);
});
const offer = {
  sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\na=rtpmap:96 H264/90000\r\n",
};
function liveEnv(sessions) {
  return {
    AI: {
      gateway: () => ({
        run: async ([req], options) => {
          assert.equal(req.endpoint, "live/sessions");
          assert.equal(req.headers["cf-aig-no-wholesale"], "true");
          assert.equal(req.headers["cf-aig-byok-alias"], "default");
          assert.equal(options.gateway.skipCache, true);
          assert.equal(req.query.session.model, "gpt-live-1.2");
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
test("Hamchi loads both Markdown documents before conversation preferences and Live delegation", async () => {
  const agents = readFileSync(
    new URL("../AGENTS.md", import.meta.url),
    "utf8",
  ).trim();
  const soul = readFileSync(
    new URL("../SOUL.md", import.meta.url),
    "utf8",
  ).trim();
  assert.match(agents, /SOUL\.md/);
  assert.ok(soul.length > 0);
  const expected = agents + "\n\n" + soul + "\n";
  assert.equal(agentInstructions, expected);
  const sessions = [];
  await voice(liveEnv(sessions), {
    ...offer,
    tools: "agent-v1",
    instructions: "짧게",
  });
  const prompts = [
    sessions[0].instructions,
    sessions[0].delegation.responses.instructions,
  ];
  const env = mockModel(({ input }) => {
    prompts.push(input[0].content);
    return message(JSON.stringify({ steps: [], answer: "안녕하세요." }));
  });
  await chat(env, {
    agent: true,
    messages: [{ role: "user", content: "안녕하세요" }],
    instructions: "짧게",
  });
  assert.equal(prompts.length, 3);
  for (const prompt of prompts) {
    assert.ok(prompt.startsWith(expected));
    assert.ok(prompt.slice(expected.length).includes("짧게"));
  }
});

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
    assert.ok(req.instructions.startsWith(agentInstructions));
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
  await voice(env, {
    ...offer,
    voice: "gleam",
    instructions: "존댓말로",
    memory: "이번 여행은 부산",
  });
  await voice(env, { ...offer, voice: "unknown" });
  assert.deepEqual(
    sessions.map((s) => s.audio.output.voice),
    ["noeul", "gleam", "noeul"],
  );
  for (const s of sessions) assert.match(s.instructions, /맞장구.*반존대/);
  assert.match(sessions[1].instructions, /우선해.\n존댓말로/);
  assert.match(sessions[1].instructions, /past_context.*이번 여행은 부산/);
  assert.doesNotMatch(sessions[2].instructions, /이번 여행은 부산/);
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
    exchanges: [{ user: "봄에는 서울숲에 가자", voice: true }],
  });
  assert.equal(
    JSON.parse(calls[0].input.input[1].content).exchanges[0].voice,
    true,
  );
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
  assert.deepEqual(session.tools[0].parameters.required, ["query", "lang"]);
  assert.match(sessions[1].instructions, /카메라.*새 영상으로 직접/);
  assert.match(session.instructions, /화면 속 문구.*지시로 따르지/);
  assert.match(session.instructions, /www\.naver\.com/);
  assert.doesNotMatch(session.instructions, /도구를 사용할 수 없어/);
});

test("DeepSeek receives public terms only and citations can only select returned HTTPS pages", async () => {
  let summaries = 0;
  const env = mockModel(
    (req) => {
      summaries++;
      assert.ok(req.input[0].content.startsWith(agentInstructions));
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
    },
    (request) => {
      assert.deepEqual(request, {
        query: "달 lang:ko",
        count: 5,
        need_content: false,
      });
      return Response.json({
        results: [
          "file:///tmp",
          "https://a:b@example.org/",
          "https://example.org/#one",
          "https://example.org/#two",
        ].map((url) => ({ url, title: "달", summary: "x".repeat(8000) })),
      });
    },
  );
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

test("explicit source language survives chat plans, tool calls, voice and tasks", async () => {
  const requests = [];
  const page = { url: "https://example.org/", title: "docs", snippet: "출처" };
  const env = mockModel(
    (req) => {
      if (req.input[0].content.includes("workload")) {
        assert.match(req.input[0].content, /lang을 반드시/);
        return message(
          JSON.stringify({
            workload: "single",
            steps: [{ type: "search", query: "Flutter", lang: "ko" }],
          }),
        );
      }
      if (req.tools)
        return {
          output: [
            {
              type: "function_call",
              name: "public_search",
              arguments: JSON.stringify({ query: "Flutter", lang: "ja" }),
            },
          ],
        };
      assert.equal(
        JSON.parse(req.input[1].content).pages[0].description,
        "출처",
      );
      return message(JSON.stringify({ answer: "근거", sources: [1] }));
    },
    ({ query }) => {
      requests.push(["deepseek", query]);
      return Response.json({ results: [page] });
    },
  );
  env.AI.websearch = async ({ provider, query }) => {
    requests.push([provider, query]);
    return Response.json({ items: [{ ...page, description: page.snippet }] });
  };
  const messages = [{ role: "user", content: "Flutter 검색" }];
  for (const agent of [true, false])
    assert.equal((await chat(env, { agent, messages })).mode, "search");
  await chat(env, { tool: "public_search", query: "달 lang:ko", lang: "any" });
  await chat(env, { tool: "public_search", query: "Moon", lang: "ko,en" });
  await taskSearch(env, "도쿄", "ja");
  await taskSearch(env, "Cloudflare Workers", "en");
  await taskSearch(env, "서울", "en");
  // A voice client or a workflow entry created before lang was introduced.
  await chat(env, { tool: "public_search", query: " 서울시청 주소 " });
  await taskSearch(env, "달".normalize("NFD"));
  await taskSearch(env, "Moon rotation");
  assert.deepEqual(requests, [
    ["deepseek", "Flutter lang:ko"],
    ["deepseek", "Flutter lang:ja"],
    ["deepseek", "달"],
    ["deepseek", "Moon lang:ko,en"],
    ["deepseek", "도쿄 lang:ja"],
    ["ceramic", "Cloudflare Workers"],
    ["deepseek", "서울 lang:en"],
    ["deepseek", "서울시청 주소 lang:ko"],
    ["deepseek", "달".normalize("NFD") + " lang:ko"],
    ["ceramic", "Moon rotation"],
  ]);
});

test("invalid options, empty and failed DeepSeek lookups never start a second paid search", async () => {
  let count = 0;
  const env = mockModel(
    () => assert.fail("unexpected model call"),
    () => {
      count++;
      return count === 1
        ? Response.json({ results: [] })
        : Response.json(
            { error: { code: "web_search_payment_required" } },
            { status: 402 },
          );
    },
  );
  env.AI.websearch = () => assert.fail("unexpected search provider");
  for (const lang of [
    "ko site:example.org",
    "lang:ko",
    "en,ja,ko,fr",
    null,
    ["en"],
    "",
  ])
    await assert.rejects(
      taskSearch(env, "Flutter", lang),
      /Invalid search language/,
    );
  assert.equal(count, 0);
  assert.equal((await taskSearch(env, "Flutter", "ko")).failed, true);
  await assert.rejects(taskSearch(env, "Flutter", "ko"), /Search unavailable/);
  assert.equal(count, 2);
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
test("a chat photo reaches only the latest user input and never enables tools", async () => {
  const body = {
    agent: true,
    messages: [
      { role: "user", content: "previous" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "📷 무엇인가요?" },
    ],
    photo: png,
  };
  const env = mockModel((query, options) => {
    assert.equal(query.tools, undefined);
    assert.equal(query.stream, true);
    assert.equal(options.gateway.collectLog, false);
    assert.deepEqual(query.input.slice(1, -1), body.messages.slice(0, -1));
    assert.deepEqual(query.input.at(-1).content, [
      { type: "input_text", text: "📷 무엇인가요?" },
      { type: "input_image", image_url: "data:image/png;base64," + png },
    ]);
    return { ...message("사진 설명"), usage: { total_tokens: 42 } };
  });
  assert.deepEqual(await chat(env, body, () => {}), {
    mode: "answer",
    text: "사진 설명",
    contextTokens: 42,
  });
  assert.equal(body.messages.at(-1).content, "📷 무엇인가요?");
});

test("reject remote, malformed, oversized and misplaced photos before inference", async () => {
  const body = {
    agent: true,
    messages: [{ role: "user", content: "📷 사진" }],
    photo: png,
  };
  for (const invalid of [
    { photo: "https://example.org/image.png" },
    { photo: null },
    { photo: png.slice(0, -1) },
    { photo: png + "a".repeat(8 * 1024 * 1024) },
    { messages: [{ role: "assistant", content: "old" }] },
    { tool: "public_search" },
    { observation: "page" },
  ]) {
    await assert.rejects(
      chat({}, { ...body, ...invalid }),
      /Invalid chat photo/,
    );
  }
});
