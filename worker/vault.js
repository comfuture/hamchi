import { taskPolicy } from "./task-models.js";
import { PoppyGrants } from "./poppy-grants.js";
import { createHmac } from "node:crypto";
import { Registry, itemId } from "./registry.js";
import { kinds } from "./connections.js";
import { windowSeconds } from "./device.js";
import { DurableObject } from "cloudflare:workers";
const utf = new TextEncoder();
export class Vault extends DurableObject {
  // The anonymous client never supplies a DO name or a key for another user.
  async playChallenge() {
    return this.ctx.storage.transaction(async (tx) => {
      if (await tx.get("play-enrolled")) return { registered: true };
      const pending = await tx.get("play-challenge");
      const now = Date.now();
      if (pending && pending.expires > now + 60000)
        return { challenge: pending.value };
      const value = crypto.randomUUID();
      await tx.put("play-challenge", { value, expires: now + 180000 });
      return { challenge: value };
    });
  }
  async claimPlayChallenge(value) {
    return this.ctx.storage.transaction(async (tx) => {
      const pending = await tx.get("play-challenge");
      if (!pending || pending.value !== value || pending.expires < Date.now())
        return false;
      await tx.delete("play-challenge");
      return true;
    });
  }
  async registerPlayKey() {
    await this.ctx.storage.put("play-enrolled", true);
  }

  async consumeNonce(nonce, timestamp, requirePlay = false) {
    // Check the time again inside the transaction so concurrent deliveries,
    // including requests routed through different edges, can only succeed once.
    return this.ctx.storage.transaction(async (tx) => {
      if (requirePlay && !(await tx.get("play-enrolled"))) return false;
      const entries = (await tx.get("used-nonces")) || [];
      const now = Math.floor(Date.now() / 1000);
      if (Math.abs(now - timestamp) > windowSeconds) return false;
      const active = entries.filter(([, expires]) => expires >= now);
      if (active.length >= 1024 || active.some(([n]) => n === nonce))
        return false;
      active.push([nonce, timestamp + windowSeconds]);
      await tx.put("used-nonces", active);
      return true;
    });
  }
  async key() {
    const root = await crypto.subtle.importKey(
      "raw",
      utf.encode(this.env.VAULT_KEY),
      "HKDF",
      false,
      ["deriveKey"],
    );
    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: utf.encode(this.ctx.id.toString()),
        info: utf.encode("hamchi/v1"),
      },
      root,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }
  get registry() {
    return (this._registry ??= new Registry(
      this.env.REGISTRY,
      this.ctx.id.toString(),
      this.ctx.storage,
      () => this.key(),
    ));
  }
  async rememberReads(id, updated, reads) {
    return this.registry.run(async () => {
      const row = await this.registry.row(id);
      if (row?.kind === "mcp" && row.updated === updated)
        await this.registry.rememberReads(id, updated, reads);
    });
  }
  async catalog(forTasks = false) {
    return this.registry.run(async () => {
      await this.registry.migrate();
      return this.registry.list(forTasks);
    });
  }
  async save(kind, origin, label, value) {
    const name = label.trim().slice(0, 48);
    if (
      !name ||
      !origin.startsWith("https://") ||
      new URL(origin).origin !== origin
    )
      throw Error("origin");
    // A built-in MCP must not replace a custom endpoint with the same label.
    const id = await itemId(
      kind === "mcp" && value.provider ? "preset:mcp" : kind,
      origin,
      name,
    );
    if (kinds.includes(kind))
      return this.registry.run(async () => {
        await this.registry.migrate();
        return this.registry.upsert(id, { kind, origin, label: name, value });
      });
    const data = utf.encode(
      JSON.stringify({ origin, kind, label: name, value }),
    );
    if (data.length > 95000) throw Error("size");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf.encode(id) },
      await this.key(),
      data,
    );
    await this.ctx.storage.put(id, { iv, cipher });
    return id;
  }
  async read(id) {
    if (typeof id !== "string" || !/^item:[a-f0-9]{64}$/.test(id)) return null;
    return this.registry.run(async () => {
      await this.registry.migrate();
      return this.registry.read(id);
    });
  }
  async list() {
    return this.registry.run(async () => {
      await this.registry.migrate();
      const rows = await this.ctx.storage.list({ prefix: "item:" });
      const values = await Promise.all(
        [...rows.keys()].map(async (id) => {
          const { label, kind, origin, value } = await this.registry.legacy(id);
          return {
            id,
            label,
            kind,
            origin,
            ...(kind === "value" && value?.purpose
              ? { purpose: value.purpose }
              : {}),
          };
        }),
      );
      return [
        ...values,
        ...(await this.registry.list()).filter((r) => r.kind === "login"),
      ];
    });
  }
  async remove(id) {
    if (typeof id !== "string" || !/^item:[a-f0-9]{64}$/.test(id)) return false;
    return this.registry.run(async () => {
      await this.registry.migrate();
      return this.registry.remove(id);
    });
  }
  // A separate namespace, with one authenticated ciphertext per log event.
  async taskEvent(
    id,
    seq,
    event,
    status = "running",
    scheduled = false,
    expectedSeq = null,
  ) {
    const head = "task:" + id;
    const name = "log:" + id + ":" + String(seq).padStart(3, "0");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const time = Date.now();
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf.encode(name) },
      await this.key(),
      utf.encode(JSON.stringify({ ...event, time })),
    );
    return this.ctx.storage.transaction(async (tx) => {
      const prior = await tx.get(head);
      if (
        expectedSeq !== null &&
        (prior?.status !== "running" || prior.seq !== expectedSeq)
      )
        return false;
      if (scheduled && prior) return true;
      if (scheduled) {
        const today = new Date().toISOString().slice(0, 10);
        const k = "usage:new_job";
        let u = await tx.get(k);
        if (u?.day !== today) u = { day: today, count: 0 };
        const scheduledKey = "usage:scheduled_job";
        let scheduledUsage = await tx.get(scheduledKey);
        if (scheduledUsage?.day !== today)
          scheduledUsage = { day: today, count: 0 };
        if (u.count >= 10 || scheduledUsage.count >= 5) return false;
        await tx.put(scheduledKey, {
          ...scheduledUsage,
          count: scheduledUsage.count + 1,
        });
        await tx.put(k, { ...u, count: u.count + 1 });
      }
      if ((!prior && seq !== 0) || (prior && prior.status !== "running"))
        return false;
      if (prior && seq <= prior.seq) return true;
      await tx.put(name, { iv, cipher });
      await tx.put(head, {
        id,
        status,
        seq,
        time: prior?.time ?? time,
        updated: time,
        tool: event.tool || null,
        kind: event.kind,
        approval: event.approval === true,
        ...(prior?.model ? taskPolicy(prior.model, prior.effort ?? "low") : {}),
        count:
          (prior?.count ?? 0) +
          (event.kind === "tool" ? 1 + (event.parallel?.length ?? 0) : 0),
      });
      return true;
    });
  }
  async reserveScheduledJob(id, event) {
    return this.taskEvent(
      id,
      0,
      { ...event, modelRouting: true },
      "running",
      true,
    );
  }
  async failScheduledLaunch(id) {
    return this.taskEvent(
      id,
      999,
      {
        kind: "error",
        message: "예약된 작업을 시작하지 못했어요. 나중에 다시 시도해 주세요.",
      },
      "failed",
      false,
      0,
    );
  }
  async scheduledPlayAllowed() {
    return Boolean(
      this.env.PLAY_INTEGRITY_SERVICE_ACCOUNT &&
      (await this.ctx.storage.get("play-enrolled")),
    );
  }
  async task(id, after = -1) {
    const meta = await this.ctx.storage.get("task:" + id);
    if (!meta) return null;
    const prefix = "log:" + id + ":";
    const rows = await this.ctx.storage.list({
      prefix,
      start: prefix + String(after + 1).padStart(3, "0"),
      end: prefix + String(meta.seq + 1).padStart(3, "0"),
    });
    const key = await this.key();
    const entries = await Promise.all(
      [...rows].map(async ([name, { iv, cipher }]) => {
        const bytes = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: utf.encode(name) },
          key,
          cipher,
        );
        return JSON.parse(new TextDecoder().decode(bytes));
      }),
    );
    return { ...meta, entries };
  }
  // Clear the approval flag atomically before sending a mutation. A
  // restarted workflow must not dispatch it again after an uncertain result.
  async consumeApproval(id, seq) {
    const key = "task:" + id;
    return this.ctx.storage.transaction(async (tx) => {
      const head = await tx.get(key);
      if (!head?.approval || head.seq !== seq || head.status !== "running")
        return false;
      await tx.put(key, { ...head, approval: false });
      return true;
    });
  }
  // Model identity is non-sensitive job metadata; task content remains encrypted.
  // Freeze once while the untouched job is still running; cancel and progress
  // races cannot resurrect a finished task or reroute an existing plan.
  async selectTaskPolicy(id, model, effort) {
    const key = "task:" + id;
    return this.ctx.storage.transaction(async (tx) => {
      const head = await tx.get(key);
      if (!head || head.status !== "running") return null;
      if (head.model || head.seq !== 0)
        return taskPolicy(head.model, head.effort ?? "low");
      const selected = taskPolicy(model, effort);
      await tx.put(key, { ...head, ...selected });
      return selected;
    });
  }
  async taskStatus(id) {
    return (await this.ctx.storage.get("task:" + id)) ?? null;
  }
  async taskIndex(awaiting = []) {
    const rows = await this.ctx.storage.list({ prefix: "task:" });
    const items = [...rows.values()]
      .sort((a, b) => b.time - a.time)
      .slice(0, 100);
    // Only read the last encrypted event for requested tasks in this installation.
    const wanted = new Set(awaiting);
    await Promise.all(
      items.map(async (item) => {
        if (item.status !== "complete" || !wanted.has(item.id)) return;
        const log = await this.task(item.id, item.seq - 1);
        const answer = log?.entries[0];
        if (answer?.kind === "answer") item.answer = answer.message;
      }),
    );
    return items;
  }
  get grants() {
    return (this._grants ??= new PoppyGrants(this));
  }
  poppyAccount(owner, id) {
    return this.grants.run(() => this.grants.account(owner, id));
  }
  poppyAccess(owner, id, request) {
    return this.grants.refresh(owner, id, request);
  }
  async claimPoppyResume(id) {
    return this.ctx.storage.transaction(async (tx) => {
      const key = "task:" + id;
      const head = await tx.get(key);
      if (head?.status !== "complete" || head.resumed) return false;
      await tx.put(key, { ...head, resumed: true });
      return true;
    });
  }
  poppyConnections(owner, body) {
    return this.grants.run(() =>
      body.op === "list"
        ? this.grants.list(owner)
        : this.grants.manage(owner, body),
    );
  }
  poppyReturn(owner, id, reply) {
    return this.grants.run(() => this.grants.finish(owner, id, reply));
  }
  // Only the Worker calls this RPC. One active Session per job. A Company
  // subject and its cooldown survive across jobs in this installation.
  async poppySession({ identifier, job, binding, version }, update = {}) {
    if (!this.env.VAULT_KEY || !identifier || !job || !binding || !version)
      throw Error("Missing Poppy binding");
    const key = await this.key();
    const subjectKey =
      "poppy:user:" +
      createHmac("sha256", this.env.VAULT_KEY)
        .update(JSON.stringify([this.ctx.id.toString(), identifier]))
        .digest("hex");
    const sessionKey = "poppy:job:" + job;
    return this.ctx.storage.transaction(async (tx) => {
      async function read(name) {
        const row = await tx.get(name);
        if (!row) return null;
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: row.iv, additionalData: utf.encode(name) },
          key,
          row.cipher,
        );
        return JSON.parse(new TextDecoder().decode(plain));
      }
      async function write(name, value) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipher = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: utf.encode(name) },
          key,
          utf.encode(JSON.stringify(value)),
        );
        await tx.put(name, { iv, cipher });
      }

      let session = await read(sessionKey);
      if (session && session.binding !== binding)
        throw Error("Poppy binding changed");
      let user = await read(subjectKey);
      if (!user) {
        user = { sub: crypto.randomUUID(), retryAt: 0 };
        await write(subjectKey, user);
      }
      if (update.retryAt > user.retryAt) {
        user.retryAt = update.retryAt;
        await write(subjectKey, user);
      }
      if (user.retryAt > Date.now()) return { retryAt: user.retryAt };
      // Concurrent responses for an ended Session replace its ID only once.
      if (!session || session.sid === update.replace) {
        session = { binding, version, sid: crypto.randomUUID() };
        await write(sessionKey, session);
      }
      if (session.version !== version) throw Error("Poppy version changed");
      return { sub: user.sub, sid: session.sid };
    });
  }
  // An encrypted, owner-local cursor lives independently of job answers.
  // Check and advance the revision atomically before dispatching each turn.
  async conversation(root) {
    const name = "poppy:conversation:" + root;
    const row = await this.ctx.storage.get(name);
    if (!row) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: row.iv, additionalData: utf.encode(name) },
      await this.key(),
      row.cipher,
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async saveConversation(root, state) {
    const name = "poppy:conversation:" + root;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf.encode(name) },
      await this.key(),
      utf.encode(JSON.stringify(state)),
    );
    return this.ctx.storage.transaction(async (tx) => {
      const prior = await tx.get(name);
      if ((prior?.revision ?? 0) + 1 !== state.revision) return false;
      await tx.put(name, { iv, cipher, revision: state.revision });
      return true;
    });
  }
  async setMessagingId(fid) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const version = crypto.randomUUID();
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf.encode("fcm:" + version) },
      await this.key(),
      utf.encode(fid),
    );
    await this.ctx.storage.put("fcm", { iv, cipher, version });
  }
  async messagingId() {
    const row = await this.ctx.storage.get("fcm");
    if (!row) return null;
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: row.iv,
        additionalData: utf.encode("fcm:" + row.version),
      },
      await this.key(),
      row.cipher,
    );
    return {
      fid: new TextDecoder().decode(plain),
      version: row.version,
    };
  }
  async removeMessagingId(version) {
    return this.ctx.storage.transaction(async (tx) => {
      if (version && (await tx.get("fcm"))?.version !== version) return;
      await tx.delete("fcm");
    });
  }
  async allow(action, limit, period = "day") {
    const today = new Date()
      .toISOString()
      .slice(0, period === "month" ? 7 : 10);
    const k = "usage:" + action;
    return this.ctx.storage.transaction(async (tx) => {
      let u = await tx.get(k);
      if (u?.day !== today) u = { day: today, count: 0 };
      if (u.count >= limit) return false;
      await tx.put(k, { ...u, count: u.count + 1 });
      return true;
    });
  }
}
