import puppeteer from "@cloudflare/puppeteer";
import { CredentialGate } from "./credential-form.js";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sources = {
  wiki: ["Wikipedia", "https://ko.wikipedia.org/w/index.php", "search"],
  github: ["GitHub", "https://github.com/search", "q"],
  npm: ["npm", "https://www.npmjs.com/search", "q"],
  web: ["DuckDuckGo", "https://duckduckgo.com/", "q"],
};
function home(site) {
  const [title, url, field] = sources[site] || sources.web;
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
 <style>*{box-sizing:border-box}body{margin:0;font:16px system-ui;color:#26223a;background:radial-gradient(ellipse at top,#e4dcff,transparent 68%),#faf9ff;text-align:center;padding:120px 26px}i{font-style:normal;color:#8261ea;font-size:40px}h1{letter-spacing:-1.6px;font-size:38px;margin:12px 0 30px}form{display:flex;background:white;box-shadow:0 10px 42px #5744a322;border-radius:30px;padding:6px;border:1px solid #ded9f8}input{width:0;flex:1;outline:none;border:none;font-size:18px;margin-left:14px}button{border:0;background:#7654e5;border-radius:100%;width:44px;height:44px;font-size:24px;color:white}p{color:#756c92;margin:26px;letter-spacing:2px;font-size:11px}</style>
 <i>✦</i><h1>${title}</h1><form action="${url}"><input name="${field}" autocomplete="off" placeholder="Search"><button>→</button></form><p>HAMCHI &nbsp; / &nbsp; CLOUD</p>`;
}
function secure(s) {
  const u = new URL(s);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !u.hostname.includes(".") ||
    /^(\d+\.){3}\d+$/.test(u.hostname)
  )
    throw Error("url");
  return u;
}
async function session(page, vault, m) {
  const { origin, hostname } = secure(page.url());
  if (m.origin !== origin) throw Error("changed");
  const context = page.browserContext();
  if (m.op === "saveSession") {
    const cookies = (await context.cookies()).filter(
      (c) => c.domain.replace(/^\./, "") === hostname && !c.partitionKey,
    );
    const storage = await page.evaluate(
      (o) => (location.origin === o ? Object.entries(localStorage) : null),
      origin,
    );
    if (!storage || (!cookies.length && !storage.length)) throw Error("empty");
    await vault.save("session", origin, hostname, { cookies, storage });
    return "이 사이트의 세션을 저장했어요.";
  }
  const item = await vault.read(m.id);
  if (!item || item.origin !== origin) throw Error("different site");
  if (item.kind === "value" || item.kind === "login") {
    if (item.kind === "value" && item.value?.purpose) throw Error("protected");
    const login = item.kind === "login";
    const password = login && m.field === "password";
    const fieldValue = login
      ? password
        ? item.value.secret
        : item.value.username
      : item.value;
    const ok = await page.evaluate(
      (o, value, password) => {
        const el = document.activeElement;
        if (
          location.origin !== o ||
          !(
            el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ) ||
          (password && el.type !== "password") ||
          el.readOnly ||
          el.disabled
        )
          return false;
        el.value = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      },
      origin,
      fieldValue,
      password,
    );
    if (!ok) throw Error("focus");
    return "선택한 칸에 입력했어요.";
  }
  if (item.kind !== "session") throw Error("not a browser credential");
  const cdp = await page.createCDPSession();
  try {
    for (const c of item.value.cookies) {
      const { name, value, path, httpOnly, sameSite, expires } = c;
      if (expires > 0 && expires < Date.now() / 1000) continue;
      await cdp.send("Network.setCookie", {
        name,
        value,
        url: origin,
        path,
        httpOnly,
        sameSite,
        secure: true,
        ...(expires > 0 ? { expires } : {}),
      });
    }
    await page.evaluate(
      (o, pairs) => {
        if (location.origin !== o) throw Error("origin");
        for (const [k, v] of pairs) localStorage.setItem(k, v);
      },
      origin,
      item.value.storage,
    );
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 16000 });
    return "세션을 복원했어요. 로그인 상태를 확인해 주세요.";
  } finally {
    await cdp.detach();
  }
}
export function browse(env, vault, ctx) {
  const [client, socket] = Object.values(new WebSocketPair());
  socket.accept();
  let browser,
    page,
    credentials,
    busy = false,
    ended = false,
    refresh,
    timer,
    background = false,
    lastFrame = 0,
    automatic = false;
  const send = (data) => {
    if (!ended) socket.send(JSON.stringify(data));
  };
  const close = async () => {
    if (ended) return;
    ended = true;
    clearInterval(refresh);
    clearTimeout(timer);
    socket.close(1000, "closed");
    if (browser) await browser.close().catch(() => {});
  };
  const frame = async () => {
    lastFrame = Date.now();
    const credential = await credentials.scan();
    const jpg = await page.screenshot({
      type: "jpeg",
      quality: 68,
      encoding: "base64",
    });
    const url = new URL(page.url());
    send({
      frame: jpg,
      url: url.protocol === "https:" ? url.origin : "",
      credential,
      privatePage: credentials.private,
    });
  };
  async function go(url) {
    send({ status: "페이지 여는 중" });
    await page.goto(secure(url).href, {
      waitUntil: "domcontentloaded",
      timeout: 18000,
    });
    await wait(550);
  }
  async function point(x, y, click = true) {
    send({ x, y, status: click ? "클릭" : "포인터 이동" });
    await page.mouse.move(x, y, { steps: 5 });
    if (automatic) await wait(210);
    if (click) {
      send({ x, y, click: true });
      await page.mouse.click(x, y);
      await wait(220);
    }
  }
  async function search(site, q, request) {
    if (q.startsWith("https://")) {
      if (secure(q).href !== page.url()) await go(q);
    } else if (site === "naver") {
      const host = new URL(page.url()).hostname;
      const input = [
        "www.naver.com",
        "m.naver.com",
        "search.naver.com",
      ].includes(host)
        ? await page.$("input#query:not([type=password])")
        : null;
      if (input && (await input.isVisible())) {
        send({ status: "네이버에서 검색 중" });
        await input.click({ clickCount: 3 });
        await page.keyboard.press("Backspace");
        await page.keyboard.type(q.slice(0, 160), { delay: 22 });
        await frame();
        await Promise.all([
          page
            .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 9000 })
            .catch(() => {}),
          page.keyboard.press("Enter"),
        ]);
        await wait(650);
      } else
        await go(
          "https://search.naver.com/search.naver?query=" +
            encodeURIComponent(q),
        );
    } else {
      if (page.url() !== "about:blank") await page.goto("about:blank");
      await page.setContent(home(site));
      await frame();
      await point(116, 280, false);
      const field = await page.$("input"),
        button = await page.$("button");
      const center = async (el) => {
        const b = await el.boundingBox();
        await point(b.x + b.width / 2, b.y + b.height / 2);
      };
      await center(field);
      send({ status: "검색어 입력 중" });
      const letters = Array.from(q).slice(0, 160);
      const step = Math.max(1, Math.ceil(letters.length / 6));
      for (let i = 0; i < letters.length; i += step) {
        await page.keyboard.type(letters.slice(i, i + step).join(""), {
          delay: 32,
        });
        await frame();
      }
      await frame();
      await Promise.all([
        page.waitForNavigation({
          waitUntil: "domcontentloaded",
          timeout: 18000,
        }),
        center(button),
      ]);
      await wait(850);
    }
    // Follow the best matching article on a Wikipedia search results page.
    if (
      site === "wiki" &&
      new URL(page.url()).hostname === "ko.wikipedia.org"
    ) {
      const link = await page.$(".mw-search-result-heading a");
      if (link) {
        await link.evaluate((a) => a.scrollIntoView({ block: "center" }));
        const box = await link.boundingBox();
        if (box) {
          await frame();
          await wait(450);
          await Promise.all([
            page
              .waitForNavigation({
                waitUntil: "domcontentloaded",
                timeout: 11000,
              })
              .catch(() => {}),
            point(box.x + box.width / 2, box.y + box.height / 2),
          ]);
          await wait(450);
        }
      }
    }
    await frame();
    if (credentials.private) {
      automatic = false;
      send({
        request,
        privateResult: true,
        status: credentials.pending ? "보안 입력 대기 중" : "보호된 브라우저",
      });
      return;
    }
    const observation = await page.evaluate(
      () =>
        document.title +
        "\n" +
        (document.querySelector("main") || document.body).innerText.slice(
          0,
          4500,
        ),
    );
    send({ request, observation, status: "검색 완료" });
    automatic = false;
  }
  async function run(m) {
    if (!browser) {
      send({ status: "브라우저 시작 중" });
      browser = await puppeteer.launch(env.BROWSER);
      if (ended) {
        await browser.close();
        return;
      }
      page = await browser.newPage();
      credentials = new CredentialGate(page, vault);
      await page.setViewport({
        width: 420,
        height: 600,
        deviceScaleFactor: 1.5,
        isMobile: false,
        hasTouch: false,
      });
      await page.setContent(home("web"));
      refresh = setInterval(async () => {
        if (
          !busy &&
          !ended &&
          (!background || Date.now() - lastFrame > 25000)
        ) {
          busy = true;
          try {
            if (background) {
              await page.title();
              lastFrame = Date.now();
            } else await frame();
          } catch {
          } finally {
            busy = false;
          }
        }
      }, 1400);
    }
    switch (m.op) {
      case "start":
        break;
      case "search":
        await search(m.site, m.query, m.request);
        return;
      case "go":
        await go(m.url);
        break;
      case "tap":
      case "move":
        await point(m.x, m.y, m.op === "tap");
        break;
      case "type":
        await page.keyboard.type(m.text.slice(0, 500), { delay: 18 });
        break;
      case "key":
        if (["Enter", "Tab", "Backspace", "Escape"].includes(m.key))
          await page.keyboard.press(m.key);
        break;
      case "scroll":
        await page.mouse.wheel({ deltaY: m.dy });
        break;
      case "back":
        await page.goBack({ waitUntil: "domcontentloaded" });
        break;
      case "reload":
        await page.reload({ waitUntil: "domcontentloaded" });
        break;
      case "credential":
      case "dismissCredential": {
        let state = "failed";
        try {
          state = await credentials.answer(m);
        } catch {
          // No CDP error, form content or exception details cross the socket.
        }
        send({ credentialResult: state, id: m.id });
        if (state === "submitted") await wait(500);
        break;
      }
      case "saveSession":
      case "fill":
        send({ notice: await session(page, vault, m) });
        break;
      default:
        throw Error("unknown");
    }
    await wait(160);
    await frame();
    send({ status: "연결됨" });
  }
  let queue = Promise.resolve();
  socket.addEventListener("message", (e) => {
    if (typeof e.data !== "string" || e.data.length > 56000) return;
    queue = queue.then(async () => {
      if (ended) return;
      while (busy && !ended) await wait(30);
      if (ended) return;
      busy = true;
      try {
        const m = JSON.parse(e.data);
        if (m.op === "background") {
          background = m.hidden === true;
          if (!background && page) await frame();
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(close, 15 * 60000);
        automatic = m.op === "search";
        if (["fill", "saveSession", "type"].includes(m.op) && credentials)
          credentials.private = true;
        await run(m);
      } catch (err) {
        send({
          error:
            err.message === "protected"
              ? "보안 입력 카드에서 선택해 주세요."
              : err.message === "focus"
                ? "먼저 입력할 칸을 탭해 주세요."
                : err.message === "empty"
                  ? "이 사이트에 저장할 세션이 없어요."
                  : "실행하지 못했어요. 주소와 연결 상태를 확인해 주세요.",
        });
      } finally {
        automatic = false;
        busy = false;
      }
    });
  });
  timer = setTimeout(close, 15 * 60000);
  socket.addEventListener("close", () => ctx.waitUntil(close()));
  socket.addEventListener("error", () => ctx.waitUntil(close()));
  return new Response(null, { status: 101, webSocket: client });
}

// A workflow never attaches to the user's interactive browser or restores cookies.
export async function readPublicPage(env, target) {
  const url = secure(target);
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      let allow = false;
      try {
        secure(req.url());
        allow = req.method() === "GET";
      } catch {}
      (allow ? req.continue() : req.abort()).catch(() => {});
    });
    const response = await page.goto(url.href, {
      waitUntil: "domcontentloaded",
      timeout: 20000,
    });
    await wait(650);
    const data = await page.evaluate(() => ({
      title: document.title.slice(0, 180),
      body: (document.querySelector("main") || document.body).innerText.slice(
        0,
        2700,
      ),
      links: [...document.links]
        .filter((a) => a.innerText.trim() && a.href.startsWith("https://"))
        .slice(0, 6)
        .map(
          (a) => a.innerText.trim().slice(0, 45) + " " + a.href.slice(0, 170),
        ),
    }));
    return {
      output: [
        page.url(),
        response?.status(),
        data.title,
        data.body,
        ...data.links,
      ]
        .join("\n")
        .slice(0, 4000),
      failed: !response?.ok(),
    };
  } finally {
    await browser.close().catch(() => {});
  }
}
