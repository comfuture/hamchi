// Each query consumes its own tool slot and daily allowance, even in a batch.
export const parallelism = 4;
const searchLimit = 8;

function key({ input, lang }) {
  return [
    lang,
    input.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim(),
  ].join(":");
}
export function searchBudget(history, remaining) {
  const prior = history
    .filter((e) => e.tool === "search" && e.input)
    .flatMap((e) => [e, ...(e.parallel ?? [])]);
  const seen = new Set(prior.map(key));
  const left = Math.max(0, Math.min(searchLimit - prior.length, remaining));
  return {
    left,
    select(action) {
      const queries = [];
      for (const q of [action, ...(action.parallel ?? [])]) {
        if (queries.length >= Math.min(left, parallelism)) break;
        const input = q.input?.trim().slice(0, 800);
        if (!input) continue;
        const query = { input, lang: q.lang };
        if (seen.has(key(query))) continue;
        seen.add(key(query));
        queries.push(query);
      }
      return queries;
    },
  };
}

export async function runSearches(action, search) {
  const queries = [action, ...(action.parallel ?? [])];
  const results = await Promise.all(
    queries.map(async ({ input, lang }) => {
      try {
        return await search(input, lang);
      } catch {
        return {
          failed: true,
          output: "검색 서비스에서 결과를 받지 못했어요.",
        };
      }
    }),
  );
  if (results.length === 1) return results[0];
  return {
    searchCount: results.length,
    failed: results.every((r) => r.failed),
    output: results
      .map((r, i) =>
        [
          `[${i + 1} · ${r.failed ? "결과 없음" : "검색"}] ${queries[i].input}`,
          r.output,
        ].join("\n"),
      )
      .join("\n\n"),
  };
}
