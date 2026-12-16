import { directBackend } from "unkernel/node";
import { webNetwork } from "./shell-network.js";
import { pythonDisk } from "./python-disk.js";
import { DurableObject } from "cloudflare:workers";
import { BaseDisk, createKernel } from "unkernel/web";
import kernel from "unkernel/unkernel.wasm";

// unkernel/web expects a location even when the distro is supplied in memory.
if (!("location" in globalThis))
  Object.defineProperty(globalThis, "location", {
    value: new URL("https://unkernel.invalid/"),
  });

// As in computerplease, workerd cannot finish an Atomics.waitAsync outside
// its original request. The kernel's own timeout handles these wakes.
const wait = Atomics.waitAsync;
if (wait)
  Atomics.waitAsync = (...args) => {
    const next = wait.apply(Atomics, args);
    if (next.async)
      next.value = next.value.then((value) => {
        try {
          crypto.getRandomValues(new Uint8Array(1));
          return value;
        } catch {
          return new Promise(() => {});
        }
      });
    return next;
  };

// One running kernel per JS thread. Never share a guest between DOs.
let lease;
const pythonEnv = {
  UV_NO_BUILD: "1",
  UV_CONCURRENT_DOWNLOADS: "2",
  UV_HTTP_RETRIES: "1",
  UV_PYTHON_DOWNLOADS: "never",
  UV_LINK_MODE: "copy",
  UV_CONCURRENT_INSTALLS: "1",
  UV_NO_PROGRESS: "1",
  PYTHONDONTWRITEBYTECODE: "1",
};
async function boot(assets, storage) {
  if (lease && Date.now() - lease.tick < 8000) throw Error("busy");
  const token = { tick: Date.now() };
  lease = token;
  const heartbeat = setInterval(() => {
    token.tick = Date.now();
  }, 500);
  function release() {
    clearInterval(heartbeat);
    if (lease === token) lease = null;
  }
  try {
    const file = await assets.fetch("https://assets.internal/alpine.bin");
    if (!file.ok) throw Error("image");
    const base = new Uint8Array(await file.arrayBuffer());
    await storage.setAlarm(Date.now() + 7 * 86400000);
    const tools = await pythonDisk(assets, storage.sql);
    const vm = await createKernel({
      kernel,
      jit: false,
      memoryMiB: 64,
      zram: true,
      memoryFallbackMiB: [],
      distro: new BaseDisk({
        size: base.length,
        read: (pos, len) => base.subarray(pos, pos + len),
      }),
      disks: [new BaseDisk(tools)],
      net: webNetwork(directBackend()),
    });
    vm.exited.then(release, release);
    try {
      const mounted = await vm.exec(
        "/bin/sh",
        [
          "-c",
          "mkdir -p /mnt && mount -t erofs -o ro,nosuid,nodev /dev/wdb /mnt && mount -t overlay -o ro,nosuid,nodev,lowerdir=/mnt:/usr overlay /usr",
        ],
        { user: "root", signal: AbortSignal.timeout(10000) },
      );
      if (mounted.exitCode !== 0) throw Error("Python mount failed");
      return vm;
    } catch (error) {
      await vm.stop();
      throw error;
    }
  } catch (e) {
    release();
    throw e;
  }
}

export class InstantShell extends DurableObject {
  sessions = new Set();
  guest = null;
  stopping = Promise.resolve();
  async alarm() {
    // A new session may have rescheduled the alarm as it was delivered.
    if (
      this.sessions.size ||
      this.automated ||
      (await this.ctx.storage.getAlarm())
    )
      return;
    this.ctx.storage.sql.exec("DROP TABLE IF EXISTS python_blocks");
  }

  // Automation gets an empty, disconnected guest, never a manual PTY's disk.
  async command(script) {
    if (this.sessions.size || this.automated) return { busy: true };
    this.automated = true;
    let vm;
    try {
      await this.stopping;
      if (!(await this.env.VAULT.getByName("budget").allow("/shell", 60)))
        return { failed: true, output: "셸 일일 한도에 도달했어요." };
      vm = await boot(this.env.SHELL_ASSETS, this.ctx.storage);
      const result = await vm.exec("/bin/sh", ["-c", script], {
        user: "user",
        env: pythonEnv,
        signal: AbortSignal.timeout(45000),
        maxBuffer: 32768,
      });
      return {
        output: (
          "exit " +
          (result.exitCode ?? result.signal) +
          "\n" +
          result.stdout +
          result.stderr
        ).slice(0, 4000),
      };
    } catch (e) {
      if (e.message === "busy") return { busy: true };
      return { output: "셸 실행 실패 또는 시간·출력 한도 초과", failed: true };
    } finally {
      try {
        if (vm) await vm.stop();
      } finally {
        this.automated = false;
      }
    }
  }
  fetch() {
    if (this.automated) return new Response(null, { status: 423 });
    // Reserve synchronously, before the first await (including cold boot).
    if (this.sessions.size >= 2) return new Response(null, { status: 409 });
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    this.sessions.add(ws);
    this.ctx.waitUntil(this.run(ws));
    return new Response(null, { status: 101, webSocket: client });
  }
  async run(ws) {
    let child,
      closed = false,
      received = 0,
      sent = 0,
      last = Date.now();
    const start = last;
    const send = (msg) => {
      if (!closed) ws.send(JSON.stringify(msg));
    };
    const close = (reason) => {
      if (closed) return;
      closed = true;
      try {
        ws.close(1000, reason);
      } catch {}
      if (child) this.ctx.waitUntil(child.close().catch(() => {}));
    };
    const timer = setInterval(() => {
      if (Date.now() - last > 300000 || Date.now() - start > 1200000)
        close("timeout");
    }, 5000);
    ws.addEventListener("close", () => close("closed"));
    ws.addEventListener("error", () => close("error"));
    ws.addEventListener("message", ({ data }) => {
      if (!child || closed) return;
      if (
        typeof data !== "string" ||
        data.length > 16384 ||
        (received += data.length) > 1000000
      )
        return close("limit");
      try {
        const m = JSON.parse(data);
        if (typeof m.input === "string") {
          last = Date.now();
          child.write(m.input).catch(() => close("write"));
        } else if (Number.isInteger(m.cols) && Number.isInteger(m.rows)) {
          child.resize(
            Math.min(200, Math.max(10, m.cols)),
            Math.min(90, Math.max(4, m.rows)),
          );
        }
      } catch {
        close("invalid");
      }
    });
    try {
      await this.stopping;
      const vm = await (this.guest ??= boot(
        this.env.SHELL_ASSETS,
        this.ctx.storage,
      ));
      if (closed) return;
      child = await vm.spawn("/bin/sh", ["-l"], {
        user: "user",
        env: pythonEnv,
        pty: true,
        term: "xterm-256color",
        cols: 44,
        rows: 26,
      });
      if (closed) {
        await child.close();
        return;
      }
      child.ended.catch(() => close("exit"));
      send({ ready: true });
      const decoder = new TextDecoder();
      for await (const bytes of child.output) {
        if (closed) break;
        if ((sent += bytes.length) > 4000000) {
          close("limit");
          break;
        }
        send({ output: decoder.decode(bytes, { stream: true }) });
      }
    } catch (e) {
      try {
        send({ error: e.message === "busy" ? "busy" : "boot" });
      } catch {}
    } finally {
      clearInterval(timer);
      close("exit");
      this.sessions.delete(ws);
      if (!this.sessions.size && this.guest) {
        const guest = this.guest;
        this.guest = null;
        this.stopping = guest.then((vm) => vm.stop()).catch(() => {});
        await this.stopping;
      }
    }
  }
}
