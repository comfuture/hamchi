import { byok } from "./gateway.js";

export const searchLanguage =
  "검색할 때마다 lang을 반드시 별도 필드로 명시하세요. 답변 언어와 구분하여 사용자가 원하는 자료 언어를 우선하고, 지정이 없으면 주제와 출처에 맞춰 선택하세요. 한국어 ko, 영어 en, 일본어 ja 등 두 글자 언어 코드, 여러 언어는 ko,en처럼 쉼표로 구분(최대 3개), 언어 제한이 없으면 any입니다. 검색어는 자료 언어에 맞게 쓰고 lang: 연산자는 검색어에 넣지 마세요.";

async function deepseek(env, terms, lang) {
  const response = await byok(env, "deepseek", "hamchi", "v1/tools/search", {
    query: lang === "any" ? terms : terms + " lang:" + lang,
    count: 5,
    need_content: false,
  });
  if (!response.ok) throw Error("Search unavailable");
  const { results } = await response.json();
  if (!Array.isArray(results)) throw Error("Invalid search response");
  return results.map((page) => ({
    url: page?.url,
    title: page?.title,
    description: clean(page?.summary, 480) || page?.snippet,
  }));
}

async function ceramic(env, terms) {
  const response = await env.AI.websearch({
    gatewayId: "default",
    provider: "ceramic",
    query: terms,
    limit: 5,
  });
  if (response.status === 402) {
    const data = await response.json();
    if (data.error?.code === "web_search_payment_required") return null;
  }
  if (!response.ok) throw Error("Search unavailable");
  const { items } = await response.json();
  if (!Array.isArray(items)) throw Error("Invalid search response");
  return items;
}

// Forward public terms only. Older voice clients and saved tasks omit lang.
export async function lookup(env, query, lang) {
  const terms = query
    .slice(0, 800)
    .replace(/(^|\s)-?lang:\S*/gi, "$1")
    .trim();
  if (!terms) throw Error("Missing search query");
  const hangul = /\p{Script=Hangul}/u.test(terms);
  if (lang === undefined) lang = hangul ? "ko" : "en";
  if (
    typeof lang !== "string" ||
    !/^(?:any|[a-z]{2}(?:,[a-z]{2}){0,2})$/.test(lang)
  )
    throw Error("Invalid search language");
  // Ceramic ignores Hangul in mixed queries and has no language operator.
  const items =
    lang === "en" && !hangul
      ? await ceramic(env, terms)
      : await deepseek(env, terms, lang);
  if (items === null) return null;
  const pages = new Map();
  for (const page of items) {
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
