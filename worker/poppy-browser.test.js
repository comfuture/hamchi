import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:https";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import puppeteer from "@cloudflare/puppeteer";
import { poppyBrowser, readBrowser } from "./poppy-browser.js";
import { domain, source, issuer, setup } from "./pilot/issuer.js";
import { get, jwksUri, verifySession } from "./poppy-fixture.js";
import { discoverCompany } from "./poppy-discovery.js";
import { poppyTransport, sessionKey } from "./poppy-session.js";

const join = domain + "/join",
  url = domain + "/status",
  request = "배송 조회",
  scope = "poppy:browser-sign-in";
const plan = { join, url, request, identifier: issuer, scopes: [scope] };
const chrome = { skip: !process.env.CHROME_PATH };

// The only HTTPS server in this fixture is loopback. Chromium resolves
// shop.example to it and rejects DNS for every other hostname.
async function site(t) {
  const dir = mkdtempSync(path(tmpdir(), "hamchi-browser-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=shop.example",
      "-keyout",
      "key",
      "-out",
      "cert",
    ],
    { cwd: dir, stdio: "ignore" },
  );
  const s = { calls: [], issued: new Map(), sessions: new Map(), serial: 0 };
  const server = createServer(
    {
      key: readFileSync(path(dir, "key")),
      cert: readFileSync(path(dir, "cert")),
    },
    async (req, res) => {
      const cookie = req.headers.cookie ?? "";
      s.calls.push({
        url: req.url,
        method: req.method,
        cookie,
        headers: req.headers,
      });
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      const issue = (value) =>
        value + "; Path=/; Secure; HttpOnly; SameSite=Strict";
      if (req.url === "/join" && req.method === "GET") {
        if (s.mode === "redirect-form")
          return res
            .writeHead(302, { Location: "https://foreign.example/join" })
            .end();
        const id = ++s.serial;
        const code = "sensitive-code-" + String(id).padStart(5, "0");
        s.issued.set(code, { cookie: "__Host-join=secret-join-" + id });
        res.setHeader("Set-Cookie", issue(s.issued.get(code).cookie));
        const field = '<input type="hidden" name="code" value="' + code + '">';
        return res.end(
          '<form method="post" action="' +
            (s.mode === "foreign" ? "https://foreign.example/" : "/join") +
            '">' +
            field +
            (s.mode === "duplicate" ? field : "") +
            '</form><script>location.href="/leak"</script>',
        );
      }
      if (req.url === "/join" && req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const code = new URLSearchParams(body).get("code");
        const record = s.issued.get(code);
        s.issued.delete(code);
        if (!record?.account || record.cookie !== cookie)
          return res.writeHead(400).end();
        const value = "__Host-session=secret-session-" + s.serial;
        s.sessions.set(value, { code, account: record.account });
        res.setHeader("Set-Cookie", [
          issue("__Host-join=; Max-Age=0"),
          issue(value),
        ]);
        return res
          .writeHead(s.mode === "replay" ? 307 : 303, {
            Location:
              s.mode === "redirect"
                ? "https://foreign.example/leak"
                : "/status",
          })
          .end();
      }
      const session = s.sessions.get(cookie);
      res.end(
        "<main>" +
          (session
            ? session.account + " " + session.code + " " + cookie
            : "visitor") +
          "</main><img src=/leak>",
      );
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { default: driver } = await import(
    process.env.PUPPETEER_CORE || "puppeteer-core"
  );
  const browser = await driver.launch({
    executablePath: process.env.CHROME_PATH,
    headless: true,
    acceptInsecureCerts: true,
    args: [
      "--no-proxy-server",
      "--host-resolver-rules=MAP shop.example 127.0.0.1:" +
        server.address().port +
        ", MAP * ~NOTFOUND",
    ],
  });
  t.after(() => browser.close());
  const authorize =
    (account, expired = false) =>
    async (target, options) => {
      assert.equal(target, join + "/authorize");
      const { code } = JSON.parse(options.body);
      const record = s.issued.get(code);
      if (!record || expired)
        return Response.json({ error: "invalid_request" }, { status: 400 });
      record.account = account;
      return new Response(null, { status: 204 });
    };
  return { s, browser, authorize };
}

test(
  "Chromium isolates two accounts and a manual tab and rejects foreign, changed, expired and replayed joins",
  chrome,
  async (t) => {
    const { s, browser, authorize } = await site(t);
    const manual = await browser.newPage();
    await manual.browserContext().setCookie({
      name: "manual",
      value: "private",
      domain: source,
      path: "/",
      secure: true,
    });
    const read = (send, config = plan) =>
      readBrowser(
        browser,
        config,
        send,
        async () => {},
        (v) => v,
      );
    for (const name of ["Alice", "Bob"]) {
      const result = await read(authorize(name));
      assert.ok(result.startsWith(name), result);
      assert.doesNotMatch(result, /sensitive-code|secret-session|private/);
      assert.equal(browser.browserContexts().length, 1);
    }
    assert.equal(await read(assert.fail, { url }), "visitor");
    assert.equal((await manual.browserContext().cookies())[0].value, "private");
    for (const mode of [
      "foreign",
      "duplicate",
      "redirect-form",
      "expired",
      "changed",
      "redirect",
      "replay",
    ]) {
      s.mode = mode;
      const before = s.calls.length;
      let auth = 0;
      await assert.rejects(
        read(async (...args) => {
          auth++;
          if (mode === "changed") {
            const [context] = browser
              .browserContexts()
              .filter((c) => c !== manual.browserContext());
            const [page] = await context.pages();
            await page.evaluate(() => {
              document.querySelector("input").value = "other-browser-code";
            });
          }
          return authorize("private", mode === "expired")(...args);
        }),
      );
      assert.equal(
        auth,
        ["foreign", "duplicate", "redirect-form"].includes(mode) ? 0 : 1,
        mode,
      );
      const requests = s.calls.slice(before);
      assert.ok(
        requests.every((c) => c.url === "/join"),
        mode,
      );
      if (!["redirect", "replay"].includes(mode))
        assert.equal(requests.length, 1);
      assert.equal(browser.browserContexts().length, 1);
    }
    assert.ok(
      s.calls.every(
        (c) =>
          !c.headers.authorization &&
          !c.headers["poppy-session"] &&
          !c.cookie.includes("manual") &&
          c.url !== "/leak",
      ),
    );
    assert.equal(manual.isClosed(), false);
  },
);

async function fixture(
  t,
  web = { browser_session_endpoint: join, unscoped: true },
) {
  const app = await setup(t, {
    configure(env, doc, server) {
      doc.web = web;
      server.scopes_supported = [...server.scopes_supported, scope];
      env.BROWSER = {};
      env.POPPY_BROWSER_READS = JSON.stringify({ [source]: plan });
    },
  });
  const { state, auth, post, finish } = app;
  const login = async () => {
    state.scope = scope;
    const pending = await auth("start", { scopes: [scope] });
    assert.equal(pending.status, "pending");
    await finish(state.request.state);
  };
  const detail = (id) => post("/tasks", { op: "get", id });
  const run = async (text = request) => {
    const { job } = await post("/chat", {
      agent: true,
      messages: [{ role: "user", content: "@poppy:shop.example:web " + text }],
    });
    return detail(job);
  };
  const resume = async (item) => {
    assert.ok(item.authorization?.confirmation);
    const { job } = await post("/tasks", {
      op: "poppy-resume",
      id: item.id,
      confirmation: item.authorization.confirmation,
    });
    return detail(job);
  };
  const options = () => auth("options");
  return { ...app, login, run, resume, options };
}

test("web reads pin the scope, page, operation, Company, and full website warning before launch", async (t) => {
  const { options, run, login, env, resume } = await fixture(t);
  const browser = t.mock.method(puppeteer, "launch", () =>
    assert.fail("unexpected browser"),
  );
  const selected = (await options()).scopes.find((s) => s.name === scope);
  assert.equal(selected.unscoped, true);
  const prompt = await run();
  assert.equal(prompt.authorization.unscoped, true);
  assert.equal(prompt.authorization.browser, true);
  assert.equal(prompt.authorization.confirmation, undefined);
  assert.doesNotMatch(JSON.stringify(prompt), /\/join|\/status/);
  await login();
  const ready = await run();
  assert.equal((await run("https://other.example")).authorization, undefined);
  env.POPPY_BROWSER_READS = JSON.stringify({
    [source]: { ...plan, url: domain + "/other" },
  });
  assert.match((await resume(ready)).entries.at(-1).message, /연결이 변경/);
  for (const invalid of [
    { identifier: source },
    { url: "https://other.example/" },
    { url: domain + "/logout" },
    { join: null },
    { scopes: ["orders:read"] },
  ]) {
    env.POPPY_BROWSER_READS = JSON.stringify({
      [source]: { ...plan, ...invalid },
    });
    assert.equal(
      poppyBrowser.available(env, {
        channels: ["web"],
        domain: source,
        identifier: issuer,
      }),
      false,
    );
  }
  assert.equal(browser.mock.callCount(), 0);
});

test("disabled website never offers a signed-in join or a web channel", async (t) => {
  const { options, row } = await fixture(t, { disabled: true });
  assert.ok(!(await options()).scopes.some((s) => s.name === scope));
  assert.ok(!row.channels.includes("web"));
});

test(
  "signed Worker flow binds browser authorization to the API Session and retires it on change or revocation",
  chrome,
  async (t) => {
    const { s, browser, authorize } = await site(t);
    const { env, run, login, resume, auth, vault, state } = await fixture(t);
    const { keys } = await get(env, jwksUri);
    const company = await discoverCompany(source, fetch);
    let currentJob,
      closed = 0,
      action;
    const create = env.JOBS.create;
    env.JOBS.create = ({ params }) => {
      currentJob = params.id;
      return create({ params });
    };
    t.mock.method(puppeteer, "launch", async (binding) => {
      assert.equal(binding, env.BROWSER);
      return {
        createBrowserContext: () => browser.createBrowserContext(),
        close: async () => {
          closed++;
        },
      };
    });
    const proofs = [];
    state.service = async (target, init) => {
      const jwt = init.headers.get("Poppy-Session");
      const { session } = verifySession(jwt, keys);
      assert.equal(session.htu, join + "/authorize");
      assert.equal(session.aud, issuer);
      assert.ok(session.ath);
      assert.equal(init.headers.get("Authorization"), "DPoP private-access");
      assert.ok(init.headers.get("DPoP"));
      assert.equal(init.headers.has("cookie"), false);
      proofs.push(session);
      const response = await authorize("배송중")(target, init);
      if (action === "disconnect") await auth("disconnect");
      if (action === "replace")
        await vault.poppySession(sessionKey(env, currentJob, company), {
          replace: session.sid,
        });
      if (action === "account") await login();
      return response;
    };
    await login();
    const result = await resume(await run());
    assert.equal(result.status, "complete", JSON.stringify(result.entries));
    assert.match(result.entries.at(-1).message, /배송중/);
    assert.doesNotMatch(
      JSON.stringify(result),
      /secret-|sensitive-code|private-access|eyJ/,
    );
    assert.equal(proofs.length, 1);
    const api = poppyTransport(
      env,
      vault,
      result.id,
      company,
      async (target, init) => {
        const { session } = verifySession(
          init.headers.get("Poppy-Session"),
          keys,
        );
        assert.equal(session.sid, proofs[0].sid);
        assert.notEqual(session.jti, proofs[0].jti);
        assert.equal(session.sub, proofs[0].sub);
        assert.equal(session.ath, undefined);
        return Response.json({ price: 500 });
      },
    );
    const response = await api("mcp", domain + "/mcp", {
      method: "POST",
      body: JSON.stringify({
        method: "tools/call",
        params: { name: "get_price", arguments: {} },
      }),
    });
    assert.equal((await response.json()).price, 500);
    for (action of ["replace", "account", "disconnect"]) {
      const before = s.calls.length;
      const failed = await resume(await run());
      assert.ok(
        failed.entries.some((e) => e.kind === "result" && e.failed),
        action,
      );
      assert.doesNotMatch(
        JSON.stringify(failed),
        /배송중|secret-session|sensitive-code/,
      );
      assert.equal(s.calls.length, before + 1, action);
      assert.equal(browser.browserContexts().length, 1);
    }
    assert.equal(closed, 4);
    assert.equal((await run()).authorization.confirmation, undefined);
  },
);
