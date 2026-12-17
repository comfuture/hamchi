import puppeteer from "@cloudflare/puppeteer";
import { readablePath } from "./connector-browser.js";
import { clean } from "./connector-http.js";
import { directEnabled } from "./poppy-callback.js";
import { https } from "./poppy-discovery.js";
import { dismissDialogs } from "./public-page.js";

const browserScope = "poppy:browser-sign-in";
const refused = "검토한 웹 조회만 지원해요. 기업 웹사이트를 열지 않았어요.";
const navigation = { waitUntil: "domcontentloaded", timeout: 12000 };

function requireJoin(ok) {
  if (!ok) throw Error("Browser join refused");
}

// One operator-reviewed GET per Company. Neither the prompt nor the page
// chooses a URL, a selector, an action, or an account.
function policy(env, company) {
  try {
    const value = JSON.parse(env.POPPY_BROWSER_READS)[company.domain];
    const { identifier, request, url, join = null, scopes = [] } = value;
    const target = https(url);
    if (
      !env.BROWSER ||
      identifier !== company.identifier ||
      target.host !== company.domain ||
      target.href !== url ||
      target.search ||
      typeof request !== "string" ||
      !request.trim() ||
      !Array.isArray(scopes) ||
      scopes.length > 32 ||
      new Set(scopes).size !== scopes.length ||
      !readablePath(target)
    )
      return;
    if (
      join &&
      (https(join).search || https(join).href !== join || join === url)
    )
      return;
    if (
      scopes.length &&
      (!join || !scopes.includes(browserScope) || !directEnabled(env))
    )
      return;
    return { request, url, join, scopes };
  } catch {}
}

// Runs only in the main frame's isolated world. Read back the same form
// after authorization, immediately before its native submission.
function verifiedForm(endpoint, expected) {
  if (
    location.href !== endpoint ||
    window !== window.top ||
    document.forms.length !== 1
  )
    return;
  const form = document.forms[0];
  const codes = document.querySelectorAll('[name="code"]');
  const input = codes[0];
  if (
    form.method !== "post" ||
    form.action !== endpoint ||
    form.target ||
    form.enctype !== "application/x-www-form-urlencoded" ||
    codes.length !== 1 ||
    !(input instanceof HTMLInputElement) ||
    input.form !== form ||
    input.type !== "hidden" ||
    !/^[A-Za-z0-9_-]{16,512}$/.test(input.value) ||
    new URLSearchParams(new FormData(form)).toString() !== "code=" + input.value
  )
    return;
  if (expected === undefined) return input.value;
  if (input.value !== expected) return;
  HTMLFormElement.prototype.submit.call(form);
  return true;
}

async function protect(page, plan, check) {
  const state = { phase: plan.join ? "form" : "read", failed: false };
  dismissDialogs(page, () => {
    state.failed = true;
  });
  await page.setBypassServiceWorker(true);
  await page.setCacheEnabled(false);
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  const home = new URL(plan.url).origin + "/";
  page.on("request", async (req) => {
    if (!req.isNavigationRequest() || req.frame() !== page.mainFrame())
      return req.abort().catch(() => {});
    try {
      const url = req.url(),
        method = req.method(),
        chain = req.redirectChain();
      requireJoin(!state.failed);
      if (state.phase === "form") {
        requireJoin(url === plan.join && method === "GET" && !chain.length);
        state.phase = "authorizing";
      } else if (state.phase === "submit") {
        requireJoin(
          url === plan.join &&
            method === "POST" &&
            !chain.length &&
            req.postData() === "code=" + state.code,
        );
        state.phase = "redirect";
      } else if (state.phase === "redirect") {
        requireJoin(
          chain.length === 1 &&
            chain[0].url() === plan.join &&
            [302, 303].includes(chain[0].response()?.status()) &&
            method === "GET" &&
            (url === plan.url || url === home) &&
            url !== plan.join,
        );
        state.phase = "landed";
      } else {
        requireJoin(
          state.phase === "read" &&
            method === "GET" &&
            url === plan.url &&
            !chain.length,
        );
        state.phase = "done";
      }
      await check();
      await req.continue();
    } catch {
      state.failed = true;
      await req.abort().catch(() => {});
    }
  });
  return state;
}

async function join(page, plan, state, send, check, secrets) {
  const endpoint = plan.join;
  const form = await page.goto(endpoint, navigation);
  requireJoin(
    !state.failed &&
      form?.status() === 200 &&
      form.url() === endpoint &&
      /^text\/html\b/i.test(form.headers()["content-type"]) &&
      /\bno-store\b/i.test(form.headers()["cache-control"]),
  );
  const world = page.mainFrame().isolatedRealm();
  const code = await world.evaluate(verifiedForm, endpoint);
  const cookies = await page.browserContext().cookies();
  requireJoin(code && cookies.length === 1);
  const initial = cookies[0];
  requireJoin(
    initial.secure &&
      initial.value &&
      initial.domain === new URL(endpoint).hostname &&
      ["Strict", "Lax"].includes(initial.sameSite),
  );
  secrets.push(code, initial.value);
  const result = await send(endpoint.replace(/\/$/, "") + "/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  await result.body?.cancel();
  if (result.status === 403) throw Error("insufficient_scope");
  requireJoin(result.status === 204 && !state.failed);
  await check();
  state.code = code;
  state.phase = "submit";
  const [landing] = await Promise.all([
    page.waitForNavigation(navigation),
    world.evaluate(verifiedForm, endpoint, code).then(requireJoin),
  ]);
  requireJoin(!state.failed && state.phase === "landed" && landing?.ok());
  const joined = await page.browserContext().cookies();
  requireJoin(
    !joined.some((c) => c.name === initial.name && c.value === initial.value),
  );
  const target = https(plan.url);
  requireJoin(
    joined.some(
      (c) =>
        c.secure &&
        c.value &&
        c.value !== initial.value &&
        (c.domain === target.hostname ||
          (c.domain.startsWith(".") &&
            ("." + target.hostname).endsWith(c.domain))) &&
        (target.pathname === c.path ||
          target.pathname.startsWith(c.path.replace(/\/$/, "") + "/")),
    ),
  );
  secrets.push(...joined.map((c) => c.value));
  return landing;
}

export async function readBrowser(browser, plan, send, check, redact) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const state = await protect(page, plan, check);
    const secrets = [];
    let response;
    if (plan.join)
      response = await join(page, plan, state, send, check, secrets);
    if (response?.url() !== plan.url) {
      state.phase = "read";
      response = await page.goto(plan.url, navigation);
    }
    await check();
    requireJoin(
      !state.failed &&
        response?.ok() &&
        page.url() === plan.url &&
        /^text\/html\b/i.test(response.headers()["content-type"]),
    );
    const text = await page
      .mainFrame()
      .isolatedRealm()
      .evaluate(() => {
        const main = document.querySelector("main") ?? document.body;
        return main.innerText.slice(0, 8192);
      });
    secrets.push(...(await context.cookies()).map((c) => c.value));
    await check();
    requireJoin(!state.failed && page.url() === plan.url);
    const safe = redact(clean(text, secrets))
      .replace(/https?:\S+/gi, "")
      .replace(/[\[\]<>*_`~]/g, " ")
      .trim();
    return safe.slice(0, 2700) || "페이지에 표시할 내용이 없어요.";
  } finally {
    await context.close();
  }
}

async function run({
  env,
  company,
  request,
  send,
  checkBrowser,
  redact,
  approved,
  pause,
}) {
  const plan = policy(env, company);
  if (
    !plan ||
    company.web.disabled ||
    plan.join !== company.web.browser_session_endpoint ||
    request !== plan.request
  )
    return refused;
  if (plan.scopes.length) {
    if (
      !company.auth.direct ||
      !plan.scopes.every(
        (s) =>
          company.auth.scopes_supported.includes(s) &&
          (s === browserScope ||
            company.auth.scope_hints[s]?.changes === "none"),
      )
    )
      return refused;
    const need = {
      browser: true,
      unscoped: company.web.unscoped,
      endpoint: company.identifier,
      ...plan,
    };
    if (!approved) {
      pause(need);
      return "웹 조회에 기업 로그인이 필요해요. 작업 기록에서 권한을 확인해 주세요.";
    }
    if (
      !Object.entries(need).every(
        ([k, v]) => JSON.stringify(v) === JSON.stringify(approved[k]),
      )
    )
      throw Error("blocked");
  } else if (approved) throw Error("blocked");
  if (!(await env.VAULT.getByName("budget").allow("/browse", 35)))
    return "브라우저 일일 한도에 도달했어요.";
  await checkBrowser();
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    return await readBrowser(browser, plan, send, checkBrowser, redact);
  } finally {
    await browser.close();
  }
}

export const poppyBrowser = {
  channel: "web",
  available: (env, row) => row.channels.includes("web") && !!policy(env, row),
  run,
};
