import test from "node:test";
import assert from "node:assert/strict";
import { database } from "./test-d1.js";
import { SkillLibrary, parseSkill, rawUrl, preview } from "./skills.js";
import { routeSkill, trackSkillRun } from "./skill-chat.js";
import { decide } from "./planner.js";
import { chat } from "./ai.js";
const document =
  '---\nname: travel-summary\ndescription: Summarize travel plans\nmetadata:\n  version: "1"\nallowed-tools: shell\n---\nCompare times and costs.';
const name = "travel-summary";
test("validate spec and block ambiguous, oversized and credential-bearing documents", () => {
  assert.equal(parseSkill(document, name).name, name);
  for (const s of ["X", "a--b", "-a", "a-", "x".repeat(65), "one two", "a_"])
    assert.throws(() => parseSkill(document.replace(name, s)));
  assert.throws(() => parseSkill(document, "another-folder"));
  for (const doc of [
    document.replace("Summarize travel plans", ""),
    document.replace('"1"', "1"),
    document + "\nBearer " + "x".repeat(24),
    document.replace("description:", "name: dup\ndescription:"),
  ])
    assert.throws(() => parseSkill(doc));
  assert.throws(() =>
    rawUrl("https://github.com.evil.test/owner/repo/blob/main/f/SKILL.md"),
  );
  assert.throws(() =>
    rawUrl(
      "https://raw.githubusercontent.com/owner/repo/main/f/SKILL.md?token=bad",
    ),
  );
});
test("external install previews immutable content without running any file", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(
      url,
      "https://raw.githubusercontent.com/org/repo/main/skills/travel-summary/SKILL.md",
    );
    assert.equal(opts.redirect, "manual");
    return new Response(document);
  });
  assert.equal(
    (
      await preview({
        source:
          "https://github.com/org/repo/blob/main/skills/travel-summary/SKILL.md",
      })
    ).document,
    document,
  );
});
test("separate owners, detect conflicts, restore versions, bind explicit connectors and track aggregate errors", async () => {
  const REGISTRY = database(),
    a = new SkillLibrary(REGISTRY, "a"),
    b = new SkillLibrary(REGISTRY, "b");
  await a.save({ document, enabled: false, connector: true });
  assert.equal((await b.list()).length, 0);
  assert.equal((await a.list())[0].document, undefined);
  await assert.rejects(a.save({ document }));
  const { selected } = await routeSkill({ REGISTRY }, "a", {
    messages: [{ content: "@travel-summary 부산" }],
  });
  assert.equal(selected.document, document);
  await trackSkillRun({ REGISTRY }, "a", "job", "complete", {
    count: 5,
    entries: [{ skill: selected }, { kind: "result", failed: true }],
  });
  assert.equal((await a.stats(name, 1)).errors, 1);
  await a.save({ document: document + "\nUse sources", name, revision: 1 });
  await assert.rejects(a.save({ document, name, revision: 1 }));
  assert.equal((await a.get(name, 1)).document, document);
  await a.manage({
    op: "toggle",
    name,
    revision: 2,
    enabled: false,
    connector: false,
  });
  assert.equal(
    (
      await routeSkill({ REGISTRY }, "a", {
        messages: [{ content: "@travel-summary 부산" }],
      })
    ).selected,
    undefined,
  );
  await a.manage({ op: "delete", name, revision: 2 });
  assert.equal((await a.stats(name, 1)).runs, 0);
  await assert.rejects(a.get(name, 1));
});
function model(output, inspect = () => {}) {
  return {
    AI: {
      gateway: () => ({
        run: async ([r]) => {
          inspect(r.query.input);
          return Response.json({
            status: "completed",
            output: [
              {
                content: [
                  { type: "output_text", text: JSON.stringify(output) },
                ],
              },
            ],
          });
        },
      }),
    },
  };
}
test("use approved skills in chat and tasks, generate reviewable improvements without overwriting", async () => {
  const REGISTRY = database(),
    lib = new SkillLibrary(REGISTRY, "o");
  await lib.save({ document });
  const messages = [{ role: "user", content: "여행 비교해 주세요" }];
  const { selected: skill } = await routeSkill(
    { REGISTRY, ...model({ op: "use", name }) },
    "o",
    { messages },
  );
  const inspect = (input) =>
    assert.ok(JSON.stringify(input).includes("Compare times and costs"));
  await chat(model({ steps: [], answer: "ok" }, inspect), {
    skill,
    messages,
    agent: true,
  });
  await decide(
    model({ tool: "finish", message: "ok" }, inspect),
    [{ skill, message: "test" }],
    true,
  );
  const draft = await lib.draft(
    model(
      { description: "Updated", instructions: "Apply verification." },
      inspect,
    ),
    { name, request: "검증 추가" },
  );
  assert.equal(draft.name, name);
  assert.equal((await lib.get(name)).document, document);
  const intent = await routeSkill({ REGISTRY }, "o", {
    messages: [{ content: "/skills improve travel-summary 출처 추가" }],
  });
  assert.equal(intent.reply.action.name, name);
});
test("adapt to recent errors, excluding raw tool data, and reset advice after recovery", async () => {
  const REGISTRY = database(),
    lib = new SkillLibrary(REGISTRY, "o");
  const skill = await lib.save({ document });
  const select = async () =>
    (
      await routeSkill({ REGISTRY }, "o", {
        messages: [{ content: "@" + name + " test" }],
      })
    ).selected;
  const record = (id, entries) =>
    trackSkillRun({ REGISTRY }, "o", id, "complete", {
      count: 1,
      entries: [{ skill }, ...entries],
    });
  await record("demo", [
    {
      kind: "result",
      failed: true,
      tool: "browser",
      output: "fixture-private",
    },
  ]);
  const applied = await select();
  assert.equal(applied.lessons.length, 1);
  assert.match(applied.lessons[0], /브라우저/);
  assert(!JSON.stringify(applied).includes("fixture-private"));
  assert.equal((await lib.stats(name, 1)).browserErrors, 1);
  assert.equal((await lib.get(name)).document, document);
  await new Promise((r) => setTimeout(r, 5));
  for (let i = 0; i < 5; i++) await record("ok" + i, []);
  assert.equal((await select()).lessons, undefined);
});
test("resolve exact inline skill mentions, skipping addresses and longer names", async () => {
  const REGISTRY = database(),
    library = new SkillLibrary(REGISTRY, "o");
  await library.save({ document, enabled: false, connector: true });
  const resolve = async (content) =>
    (await routeSkill({ REGISTRY }, "o", { messages: [{ content }] })).selected
      ?.name;
  assert.equal(await resolve("부산 일정 @travel-summary 작성"), name);
  assert.equal(await resolve("team@travel-summary 확인"), undefined);
  assert.equal(await resolve("기타 @travel-summary-more 확인"), undefined);
});
