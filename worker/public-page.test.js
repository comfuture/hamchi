import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readPage, dismissDialogs, secure } from "./public-page.js";

const url = "https://example.org/";
function fakePage(navigate) {
  const page = new EventEmitter();
  const frame = {};
  const req = {
    url: () => url,
    method: () => "GET",
    resourceType: () => "document",
    isNavigationRequest: () => true,
    frame: () => frame,
  };
  return Object.assign(page, {
    mainFrame: () => frame,
    setRequestInterception: async (enabled) => assert.equal(enabled, true),
    goto: async () => navigate(page, req),
    url: () => url,
    evaluate: async () => ({ title: "자료", body: "확인한 본문", links: [] }),
  });
}
function timeout() {
  throw Object.assign(new Error("private url"), { name: "TimeoutError" });
}

test("slow resources preserve the main document only after an HTTP success", async () => {
  for (const status of [200, 403, 0]) {
    const page = fakePage((p, req) => {
      if (status)
        p.emit("response", {
          request: () => req,
          status: () => status,
          ok: () => status === 200,
        });
      p.emit("response", {
        request: () => ({ ...req, frame: () => ({}) }),
        ok: () => true,
      });
      timeout();
    });
    const result = await readPage(page, url);
    assert.equal(result.failed, status !== 200);
    assert.match(
      result.output,
      status === 200
        ? /일부만.*\n자료\n확인한 본문/
        : status === 403
          ? /HTTP 403/
          : /초과/,
    );
    assert.doesNotMatch(result.output, /private url/);
  }
});
test("a site alert followed by a POST is dismissed without submitting or leaking text", async () => {
  let closed = false,
    aborted = false;
  const page = fakePage((p, req) => {
    p.emit("dialog", {
      message: () => "private",
      dismiss: async () => {
        closed = true;
      },
    });
    p.emit("request", {
      ...req,
      method: () => "POST",
      abort: async () => {
        aborted = true;
      },
    });
    timeout();
  });
  const r = await readPage(page, url);
  assert.ok(closed && aborted && r.failed);
  assert.match(r.output, /폼 제출/);
  assert.doesNotMatch(r.output, /private/);
  for (const value of [
    "http://example.com",
    "https://user:pass@example.org/",
    "https://127.0.0.1",
    "https://localhost",
    "https://example.org:8080",
  ])
    assert.throws(() => secure(value));
});
test(
  "Chromium dialogs never accept confirmations or block reading",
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
      let notices = 0;
      dismissDialogs(page, () => notices++);
      await page.setContent(
        '<script>alert("test");document.write(confirm("confirm")?"accepted":"dismissed")</script>',
        { timeout: 3500 },
      );
      assert.equal(
        await page.evaluate(() => document.body.innerText),
        "dismissed",
      );
      assert.equal(notices, 2);
    } finally {
      await browser.close();
    }
  },
);
