import {
  generateKeyPairSync,
  createHash,
  randomBytes,
  sign,
} from "node:crypto";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
const req = createRequire(process.cwd() + "/package.json");
const WS = req("ws");
const keys = Array.from({ length: 2 }, () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    privateKey,
    key: publicKey
      .export({ format: "der", type: "spki" })
      .subarray(-65)
      .toString("base64"),
  };
});
const cfg = JSON.parse(
  readFileSync("wrangler.jsonc", "utf8").replace(/,(\s*[}\]])/g, "$1"),
);
delete cfg.ai;
delete cfg.browser;
delete cfg.build;
cfg.vars = {
  DEVICE_ALLOWLIST: JSON.stringify(
    Object.fromEntries(
      keys.map(({ key }, i) => [key, String(i + 1).repeat(64)]),
    ),
  ),
};
writeFileSync(".dev.vars.check.json", JSON.stringify(cfg));
const host = "127.0.0.1:8989";
// Do not share the daily budget or cached disk with other test runs.
const state = mkdtempSync(join(tmpdir(), "hamchi-shell-"));
const command = spawn(
  "node_modules/.bin/wrangler",
  [
    "dev",
    "--local",
    "--persist-to",
    state,
    "--config",
    ".dev.vars.check.json",
    "--port",
    "8989",
    "--inspector-port",
    "9899",
    "--show-interactive-dev-session=false",
  ],
  { stdio: "inherit", detached: true },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clients = [];
function open(index, cmd) {
  const { privateKey, key } = keys[index],
    time = String(Math.floor(Date.now() / 1000)),
    nonce = randomBytes(18).toString("base64url");
  const payload = [
    "hamchi-v1",
    host,
    "GET",
    "/shell",
    createHash("sha256").update("").digest("hex"),
    time,
    nonce,
    key,
  ].join("\n");
  const client = new WS("ws://" + host + "/shell", {
    headers: {
      "X-Hamchi-Key": key,
      "X-Hamchi-Time": time,
      "X-Hamchi-Nonce": nonce,
      "X-Hamchi-Signature": sign(
        "sha256",
        Buffer.from(payload),
        privateKey,
      ).toString("base64"),
    },
  });
  clients.push(client);
  let output = "";
  client.on("message", (raw) => {
    const msg = JSON.parse(raw);
    if (msg.ready) {
      console.log("ready", index);
      client.send(JSON.stringify({ input: cmd + "\n" }));
    }
    if (msg.output) {
      output += msg.output;
      console.log("recv", index, JSON.stringify(msg.output.slice(0, 130)));
      if (
        output.includes("uid=") &&
        (index === 0 ||
          (output.includes("\r\nfresh\r\n") &&
            output.includes("2024-02-29") &&
            output.includes("STATUS0")))
      )
        client.ok = true;
    }
    if (msg.error) console.log("error message", msg.error);
  });
  client.on("error", (e) => {
    client.issue = e.message;
    console.log("socket error", e.message);
  });
  client.on("close", (code, s) => console.log("close", code, s.toString()));
  return client;
}
try {
  const deadline = Date.now() + 90000;
  while (true) {
    try {
      await fetch("http://" + host, { signal: AbortSignal.timeout(15000) });
      break;
    } catch {
      if (command.exitCode !== null || Date.now() >= deadline)
        throw Error("Local shell Worker did not start");
      await sleep(350);
    }
  }
  for (let i = 0; i < 3; i++) open(0, "echo hi >/tmp/sample; id; uname -s");
  for (let i = 0; i < 80 && clients.filter((c) => c.ok).length < 2; i++)
    await sleep(500);
  if (
    clients.filter((c) => c.ok).length !== 2 ||
    clients.filter((c) => c.issue?.includes("409")).length !== 1
  )
    throw Error("expected 2+1");
  for (const client of clients) client.close();
  await sleep(1700);
  const next = open(
    1,
    "id; test ! -e /tmp/sample && echo fresh; python3 --version && uv --version && curl --version && uv venv --offline /tmp/env && /tmp/env/bin/python -c 'from datetime import date,timedelta;print(date(2024,3,1)-timedelta(days=1))'; echo STATUS$?",
  );
  for (let i = 0; i < 80 && !next.ok; i++) await sleep(500);
  await sleep(500);
  if (!next.ok) throw Error("next user");
  console.log("PASSED");
} finally {
  for (const c of clients) c.close();
  try {
    process.kill(-command.pid, "SIGTERM");
  } catch {}
  unlinkSync(".dev.vars.check.json");
  rmSync(state, { recursive: true, force: true, maxRetries: 3 });
}
