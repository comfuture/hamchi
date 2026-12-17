import assert from "node:assert/strict";
import { test } from "node:test";
import {
  configure,
  get,
  jwksUri,
  verifySession,
  Vault,
} from "./poppy-fixture.js";
import { database } from "./test-d1.js";
import { companyRequest } from "./poppy-companies.js";
import { poppyTargets, executePoppy } from "./poppy-jobs.js";

const { jobRequest, startJob, AgentJob } = await import("./jobs.js");
const owner = "installation-private";
const source = "shop.example",
  endpoint = "https://support.example/chats",
  id = "private-thread";
const accepted = (status = 201) =>
  Response.json({ conversation_id: id }, { status });
const message = (eventId, text) => ({
  id: eventId,
  type: "message",
  message: {
    role: "company",
    id: "message-" + eventId,
    author: { type: "agent" },
    text,
  },
});
const page = (events, opts = {}) =>
  Response.json({
    conversation_id: id,
    events,
    cursor: events.at(-1)?.id ?? null,
    working: false,
    closed: false,
    handoff: "none",
    responder: "agent",
    has_more: false,
    ...opts,
  });
async function setup(handle) {
  const env = {
    ...configure(),
    REGISTRY: database(),
    VAULT_KEY: crypto.randomUUID(),
    POPPY_PUBLIC_FETCH: "enabled",
    POPPY_PILOT: "enabled",
    JOBS: { create: async () => {} },
  };
  const { keys } = await get(env, jwksUri);
  const rows = new Map();
  const storage = {
    get: (key) => rows.get(key),
    put: (k, v) => rows.set(k, v),
    list: ({ prefix, start = "", end = "~" }) =>
      new Map(
        [...rows]
          .filter(
            ([key]) => key.startsWith(prefix) && key >= start && key < end,
          )
          .sort(),
      ),
    transaction: (fn) => fn(storage),
  };
  const fresh = () => new Vault({ id: owner, storage }, env);
  env.VAULT = { getByName: fresh };
  const calls = [];
  const transport = async (url, init) => {
    if (url === "https://" + source + "/.well-known/poppy.json")
      return Response.json({
        organization: { domain: source, name: "Shop" },
        protocol_version: "1.0",
        agent: {
          protocols: [{ type: "poppy", endpoint, description: "Help" }],
        },
      });
    if (url === "https://" + source + "/.well-known/oauth-protected-resource")
      return new Response(null, { status: 404 });
    const session = verifySession(
      init.headers.get("Poppy-Session"),
      keys,
    ).session;
    calls.push({ url, ...init, session });
    return handle(url, init, calls.length);
  };
  const preview = await companyRequest(
    env.REGISTRY,
    owner,
    { op: "poppy-preview", source },
    transport,
  );
  await companyRequest(
    env.REGISTRY,
    owner,
    { op: "poppy-save", source, confirmation: preview.confirmation },
    transport,
  );
  const [binding] = await poppyTargets(env, owner);
  const access = { owner, vault: fresh() };
  const start = async (text = "영업시간 알려 주세요") =>
    (
      await startJob(
        env,
        access,
        {
          messages: [
            { role: "user", content: "private history" },
            { role: "user", content: "@" + binding.mention + " " + text },
          ],
        },
        null,
        binding,
      )
    ).job;
  const tasks = (id, body = { op: "get" }) =>
    jobRequest(env, access, { id, ...body });
  const execute = async (job) =>
    executePoppy(
      env,
      fresh(),
      owner,
      job,
      (await fresh().task(job)).entries[0],
      undefined,
      transport,
    );
  return { env, rows, fresh, transport, calls, start, tasks, execute };
}

test("lost first response, paged replies, new Session follow-up, cursor expiry and explicit close via AgentJob", async (t) => {
  const { env, transport, calls, start, tasks, rows } = await setup(
    (url, init, n) => {
      if (n === 1) throw Error("lost response");
      if (n === 2) return accepted();
      if (n === 3)
        return page([message("priv-evt1", "9시")], {
          has_more: true,
          closed: true,
        });
      if (n === 4)
        return page([
          { type: "future", id: "priv-evt2" },
          message("priv-evt3", "18시까지"),
        ]);
      if (n === 5) return accepted(202);
      if (n === 6)
        return Response.json({ error: "cursor_expired" }, { status: 410 });
      if (n === 7)
        return page([
          message("priv-evt1", "9시"),
          message("priv-evt4", "무료 배송"),
        ]);
      if (n === 8) return accepted(202);
      return page([{ id: "priv-evt5", type: "state" }], { closed: true });
    },
  );
  t.mock.method(globalThis, "fetch", transport);
  const run = async (id) => {
    const workflow = Object.assign(Object.create(AgentJob.prototype), { env });
    const checkpoints = [];
    await workflow.run(
      { payload: { owner, id } },
      {
        do: async (_n, opts, fn) => {
          const value = await (fn ?? opts)();
          checkpoints.push(value);
          return value;
        },
      },
    );
    assert.deepEqual(checkpoints, ["poppy", "next", "finish", true]);
    return tasks(id);
  };
  const initial = await start();
  const first = await run(initial);
  assert.match(first.entries.at(-1).message, /9시.*18시까지/s);
  assert.ok(first.conversation.topics.includes("배송비"));
  assert.equal(calls[0].url, endpoint);
  assert.equal(calls[0].body, calls[1].body);
  assert.notEqual(calls[0].session.jti, calls[1].session.jti);
  assert.doesNotMatch(calls[0].body, /private|@poppy/);
  assert.deepEqual(JSON.parse(calls[0].body).message.author, { type: "agent" });
  assert.doesNotMatch(
    JSON.stringify(first),
    /priv-evt|private-thread|installation-private|eyJ/,
  );
  assert.deepEqual(
    Object.keys(rows.get("poppy:conversation:" + initial)).sort(),
    ["cipher", "iv", "revision"],
  );
  assert.equal(
    await tasks(initial, { op: "conversation", mode: "ask", topic: "구매" }),
    null,
  );
  const next = await tasks(initial, {
    op: "conversation",
    mode: "ask",
    topic: "배송비",
  });
  const second = await run(next.job);
  assert.equal(second.entries.at(-1).message, "기업 AI · 무료 배송");
  assert.equal((await tasks(initial)).conversation, undefined);
  assert.equal(calls[4].url, endpoint + "/" + id + "/messages");
  assert.equal(JSON.parse(calls[4].body).message.as_of_cursor, "priv-evt3");
  assert.notEqual(JSON.parse(calls[4].body).id, JSON.parse(calls[0].body).id);
  assert.notEqual(calls[4].session.sid, calls[0].session.sid);
  assert.equal(calls[4].session.sub, calls[0].session.sub);
  assert.match(calls[5].url, /cursor=priv-evt3/);
  assert.doesNotMatch(calls[6].url, /cursor=/);
  const close = await tasks(next.job, { op: "conversation", mode: "close" });
  const final = await run(close.job);
  assert.match(final.entries.at(-1).message, /종료됐어요/);
  assert.equal(final.conversation, undefined);
  assert.equal(calls[7].url, endpoint + "/" + id + "/close");
  assert.deepEqual(Object.keys(JSON.parse(calls[7].body)), ["id"]);
});

test("restart between event pages uses saved cursor and never repeats accepted POSTs or events", async () => {
  const { calls, start, execute, fresh } = await setup((_u, _init, n) => {
    if (n === 1) return accepted();
    if (n === 2) return page([message("evt-A", "하나")], { has_more: true });
    if (n === 3) return new Response("invalid");
    return page([message("evt-A", "하나"), message("evt-B", "둘")]);
  });
  const job = await start();
  assert.ok((await execute(job)).failed);
  assert.equal((await fresh().conversation(job)).cursor, "evt-A");
  const result = await execute(job);
  assert.equal(result.output, "기업 AI · 하나\n\n기업 AI · 둘");
  assert.match(calls.at(-1).url, /cursor=evt-A/);
  assert.deepEqual(await execute(job), result);
  assert.equal(calls.length, 4);
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
});

test("no transaction, credentials, account access, user intervention or extension fallback", async () => {
  for (const [response, explanation] of [
    [() => page([{ id: "evt-auth", type: "authorization" }]), /로그인/],
    [() => page([{ id: "evt-human", type: "user_requested" }]), /직접 대화/],
    [
      () => Response.json({ error: "extension_required" }, { status: 403 }),
      /추가 기능/,
    ],
    [() => new Response(null, { status: 401 }), /로그인/],
  ]) {
    const { calls, start, execute } = await setup((_u, _i, n) =>
      n === 1 ? accepted() : response(),
    );
    for (const text of [
      "환불해 줘",
      "예",
      "배송비 알려주고 주문해 줘",
      "Bearer secret",
    ]) {
      await execute(await start(text));
      assert.equal(calls.length, 0);
    }
    const job = await start();
    assert.match((await execute(job)).output, explanation);
    await execute(job);
    assert.equal(calls.length, 2);
  }
});

test("bounded polling, cancellation and the wrong installation never continue a turn", async () => {
  const { env, calls, start, execute, fresh, transport } = await setup(
    (_u, _i, n) => (n === 1 ? accepted() : page([], { working: true })),
  );
  const job = await start();
  const first = (await fresh().task(job)).entries[0];
  assert.ok(
    (
      await executePoppy(
        env,
        fresh(),
        "other",
        job,
        first,
        undefined,
        transport,
      )
    ).failed,
  );
  assert.equal(calls.length, 0);
  assert.match((await execute(job)).output, /다시 확인/);
  assert.equal(calls.length, 7);
  const cancelled = await start();
  await fresh().taskEvent(cancelled, 999, { kind: "stop" }, "cancelled");
  assert.ok((await execute(cancelled)).failed);
  assert.equal(calls.length, 7);
});

test("unknown Company roles and authors default to agent, and signed-in-only channels stop before POST", async () => {
  const { start, execute } = await setup((_url, _init, n) =>
    n === 1
      ? accepted()
      : page([
          {
            type: "message",
            id: "evt-1",
            message: {
              role: "future",
              author: { type: "future" },
              text: "알림",
            },
          },
          {
            type: "message",
            id: "evt-2",
            message: { role: "user", author: { type: "human" }, text: "무시" },
          },
          {
            type: "message",
            id: "evt-3",
            message: {
              role: "company",
              author: { type: "human" },
              text: "안내",
            },
          },
        ]),
  );
  assert.equal(
    (await execute(await start())).output,
    "기업 AI · 알림\n\n기업 상담원 · 안내",
  );
  const { conversation } = await import("./poppy-conversation.js");
  const response = await conversation.run({
    company: { conversations: [{ access: "signed_in" }] },
    thread: { binding: {} },
    send: assert.fail,
  });
  assert.match(response, /로그인/);
});
