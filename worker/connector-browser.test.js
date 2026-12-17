import test from "node:test";
import assert from "node:assert/strict";
import { authenticatedPages, permitRequest } from "./connector-browser.js";

test(
  "Chromium signs in once at the pinned host, follows an authenticated link and withholds credentials",
  { skip: !process.env.CHROME_PATH },
  async () => {
    const { default: puppeteer } = await import(
      process.env.PUPPETEER_CORE || "puppeteer-core"
    );
    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH,
      headless: true,
    });
    const origin = "https://fixture.example",
      username = "user-private",
      secret = "demo-private-password";
    const item = {
      origin,
      value: { username, secret, endpoint: origin + "/" },
    };
    try {
      const state = { phase: "open" },
        page = await browser.newPage();
      let submits = 0,
        reads = 0,
        script = false,
        foreign = false,
        otp = false;
      await page.setRequestInterception(true);
      page.on("request", async (r) => {
        if (!permitRequest(r, origin, state.phase)) return r.abort();
        const send = (body, headers) =>
          r.respond({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body,
            headers,
          });
        if (r.url() === origin + "/")
          return send(
            '<a href="https://other.example/login">로그인</a><a href="/login">로그인</a>',
          );
        if (script && r.url() === origin + "/login")
          return send(
            `<main><input name=username><input type=password name=password><button type=button onclick="const f=document.createElement('form');f.action='/auth';f.method='post';document.body.appendChild(f);f.append(...document.querySelectorAll('input'));f.submit()">로그인</button></main>`,
          );
        if (r.url() === origin + "/login")
          return send(
            '<form method=post action="' +
              (foreign ? "https://other.example" : "") +
              '/auth"><input name=username><input type=password name=password><button>로그인</button></form>',
          );
        if (r.url() === origin + "/auth") {
          const body = new URLSearchParams(r.postData());
          assert.equal(body.get("username"), username);
          assert.equal(body.get("password"), secret);
          submits++;
          return send(
            otp
              ? '<input autocomplete="one-time-code">'
              : '<button>로그아웃</button><a href="/orders">주문 내역</a><a href="/delete">삭제</a><a href="https://other.example/">주소</a>',
            { "Set-Cookie": "login=yes; Secure; HttpOnly; Path=/" },
          );
        }
        if (r.url() === origin + "/orders") {
          assert.match(r.headers().cookie, /login=yes/);
          reads++;
          return send("<main>주문 3건 " + username + " " + secret + "</main>");
        }
        return r.abort();
      });
      const run = async () => {
        state.phase = "open";
        return authenticatedPages(
          page,
          item,
          state,
          "주문 조회",
          async (q, data, links) => {
            assert.deepEqual(links, ["주문 내역"]);
            return 0;
          },
        );
      };
      const result = await run();
      assert.match(result.output, /주문 3건/);
      assert(
        !result.output.includes(secret) && !result.output.includes(username),
      );
      assert.equal(reads, 1);
      otp = true;
      assert((await run()).failed);
      foreign = true;
      assert((await run()).failed);
      assert.equal(submits, 2);
      script = true;
      foreign = false;
      otp = false;
      item.value.provider = "korail";
      assert.match((await run()).output, /주문 3건/);
      assert.equal(submits, 3);
    } finally {
      await browser.close();
    }
  },
);
