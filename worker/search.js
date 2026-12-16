// Choose by the public query only. Never forward chat history or preferences.
// Ceramic can reject Hangul-only queries and ignore Hangul in mixed searches.
export const searchLanguage =
  "한국어로 요청한 공개 웹 검색은 핵심어에 한글을 유지하세요. 영어 자료를 요청하면 영어 검색어를 쓰세요.";
export async function lookup(env, query) {
  const terms = query.trim().slice(0, 800);
  const response = await env.AI.websearch({
    gatewayId: "default",
    provider: /\p{Script=Hangul}/u.test(terms) ? "linkup" : "ceramic",
    query: terms,
    limit: 5,
  });
  if (response.status === 402) {
    const data = await response.json();
    if (data.error?.code === "web_search_payment_required") return null;
  }
  if (!response.ok) throw Error("Search unavailable");
  const { items } = await response.json();
  const pages = new Map();
  for (const page of items ?? []) {
    if (
      typeof page?.url !== "string" ||
      page.url.length > 1024 ||
      !URL.canParse(page.url)
    )
      continue;
    const url = new URL(page.url);
    if (url.protocol !== "https:" || url.username || url.password) continue;
    url.hash = "";
    if (pages.has(url.href)) continue;
    const description = clean(page.description, 480);
    if (!description) continue;
    pages.set(url.href, {
      url: url.href,
      title: clean(page.title, 120) || url.host,
      description,
    });
    if (pages.size === 5) break;
  }
  return [...pages.values()];
}

function clean(value, n) {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, n)
    : "";
}

// The workflow planner reads this directly, avoiding a separate summary call.
export function evidence(pages) {
  return pages
    .map(({ title, url, description }) => [title, url, description].join("\n"))
    .join("\n\n")
    .slice(0, 4000);
}
