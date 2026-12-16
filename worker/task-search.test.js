import { test } from "node:test";
import assert from "node:assert/strict";
import { searchBudget, runSearches } from "./task-search.js";

const q = (input, lang = "ko") => ({ input, lang });
const batch = {
  tool: "search",
  ...q("KTX 요금"),
  parallel: [q("공항 철도"), q("air", "en"), q("버스")],
};

test("deduplicates across and within batches without losing language or overspending", () => {
  const next = {
    ...q("ktx   요금"),
    parallel: [
      q("ＡＩＲ", "en"),
      q("버스", "ja"),
      q("버스", "ja"),
      q("b"),
      q("c"),
    ],
  };
  assert.deepEqual(searchBudget([batch], 2).select(next), [
    q("버스", "ja"),
    q("b"),
  ]);
  assert.equal(searchBudget([batch, batch], 12).left, 0);
  assert.equal(searchBudget([], 24).select(next).length, 4);
});
test("starts independent searches together and keeps partial results in query order", async () => {
  const pending = [];
  const work = runSearches(
    batch,
    (input, lang) =>
      new Promise((resolve, reject) =>
        pending.push({ input, lang, resolve, reject }),
      ),
  );
  assert.equal(pending.length, 4);
  assert.equal(pending[2].lang, "en");
  pending[3].resolve({ output: "four" });
  pending[1].reject(Error("private error"));
  pending[2].resolve({ output: "three" });
  pending[0].resolve({ output: "one" });
  const result = await work;
  assert.equal(result.searchCount, 4);
  assert.equal(result.failed, false);
  assert.match(result.output, /one.*결과 없음.*three.*four/s);
  assert.doesNotMatch(result.output, /private/);
  assert.equal(
    (await runSearches(batch, async () => ({ failed: true, output: "limit" })))
      .failed,
    true,
  );
});
