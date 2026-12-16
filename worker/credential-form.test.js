import { test } from "node:test";
import { CredentialGate } from "./credential-form.js";
import assert from "node:assert/strict";
// Set CHROME_PATH and install puppeteer-core@24 locally to run the Chromium fixture.
test(
  "consent is bound to a form and origin; logins continue in the same browser",
  { skip: !process.env.CHROME_PATH },
  async () => {
    const { default: puppeteer } = await import(
      process.env.PUPPETEER_CORE || "puppeteer-core"
    );
    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH,
      headless: true,
    });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      let html = "",
        posts = 0;
      const user = "fake-user",
        secret = "demo-only-7#";
      const login =
        '<form method=post action="/auth"><input name=username><input name=password type=password><button>로그인</button></form>';
      page.on("request", async (r) => {
        if (r.url().endsWith("/auth") && r.method() === "POST") {
          const data = new URLSearchParams(r.postData());
          assert.equal(data.get("username"), user);
          assert.equal(data.get("password"), secret);
          posts++;
          return r.respond({
            status: 200,
            body: "<h1>private</h1>",
            headers: { "Set-Cookie": "auth=ok; Secure; HttpOnly; Path=/" },
            contentType: "text/html",
          });
        }
        if (r.url().endsWith("/next")) {
          assert.match(r.headers().cookie, /auth=ok/);
          return r.respond({
            body: "<p>signed in</p>",
            contentType: "text/html",
          });
        }
        await r.respond({
          status: 200,
          body: html,
          contentType: "text/html; charset=utf-8",
        });
      });
      const replies = new Map();
      const vault = {
        list: async () =>
          [...replies.values()].map(({ id, label, kind, origin, value }) => ({
            id,
            label,
            kind,
            origin,
            purpose: value.purpose,
          })),
        save: async (kind, origin, label, value) => {
          const id = crypto.randomUUID();
          replies.set(id, { id, kind, origin, label, value });
          return id;
        },
        read: async (id) => replies.get(id),
      };
      const gate = new CredentialGate(page, vault);
      async function load(markup, host = "vault.test") {
        html = markup;
        await page.goto("https://" + host + "/login", {
          waitUntil: "domcontentloaded",
        });
        return gate.scan();
      }
      let p = await load(login);
      assert.equal(p.kind, "login");
      assert.equal(p.submit, true);
      assert.equal((await gate.scan()).id, p.id);
      await page.evaluate(() =>
        document
          .querySelector("input")
          .replaceWith(document.querySelector("input").cloneNode()),
      );
      await assert.rejects(gate.answer({ ...p, username: user, secret }));
      assert.equal(replies.size, 0);
      p = await gate.scan();
      await Promise.all([
        page.waitForNavigation({ timeout: 4000 }),
        gate
          .answer({ ...p, username: user, secret })
          .then((s) => assert.equal(s, "submitted")),
      ]);
      await page.goto("https://vault.test/next");
      assert.match(await page.content(), /signed in/);
      p = await load(login);
      assert.equal(p.choices.length, 1);
      assert(!JSON.stringify(p).includes(user));
      await Promise.all([
        page.waitForNavigation({ timeout: 4000 }),
        gate.answer({ ...p, saved: p.choices[0].id }),
      ]);
      assert.equal(posts, 2);
      const other = await load(login, "elsewhere.test");
      assert.equal(other.choices.length, 0);
      await assert.rejects(gate.answer({ ...other, saved: p.choices[0].id }));
      for (const markup of [
        login.replace("post", "get"),
        login.replace("/auth", "https://other.test/"),
        login.replace("<button", "<button formmethod=get"),
        login.replace(
          "type=password",
          "type=password autocomplete=new-password",
        ),
        "<input type=password autocomplete=one-time-code>",
      ])
        assert.equal(await load(markup), null);
      p = await load("<input name=api_key>");
      assert.equal(p.kind, "token");
      assert.equal(await gate.answer({ ...p, secret }), "filled");
      assert.equal(await gate.scan(), null);
      assert(
        await page.evaluate(
          (v) =>
            document.querySelector("input").value === v &&
            getComputedStyle(document.querySelector("input"))
              .webkitTextSecurity === "disc",
          secret,
        ),
      );
      assert.equal((await load("<input name=api_key>")).choices.length, 1);
      assert.equal((await load("<input type=password>")).choices.length, 0);
    } finally {
      await browser.close();
    }
  },
);

test("credentials never cross origins or credential types on reuse", async () => {
  const p = {
    origin: "https://vault.test",
    id: "approved",
    kind: "login",
    choices: [{ id: "a" }],
  };
  let read = 0;
  const gate = new CredentialGate(null, {
    read: async () => {
      read++;
      return {
        origin: "https://other.test",
        kind: "login",
        value: { secret: "never" },
      };
    },
  });
  gate.pending = p;
  gate.evaluate = async (op) => {
    assert.equal(op, "check");
    return true;
  };
  await assert.rejects(gate.answer({ ...p, saved: "b" }));
  await assert.rejects(
    gate.answer({ ...p, origin: "https://other.test", saved: "a" }),
  );
  assert.equal(read, 0);
  await assert.rejects(gate.answer({ ...p, saved: "a" }));
  assert.equal(read, 1);
  assert.equal(
    await gate.answer({ ...p, op: "dismissCredential" }),
    "dismissed",
  );
  await assert.rejects(gate.answer({ ...p, saved: "a" }));
});
