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
  async save(kind, origin, label, value) {
    const name = label.trim().slice(0, 48);
    if (
      !name ||
      !origin.startsWith("https://") ||
      new URL(origin).origin !== origin
    )
      throw Error("origin");
    const ident = utf.encode(JSON.stringify([kind, origin, name]));
    const hash = await crypto.subtle.digest("SHA-256", ident);
    const id =
      "item:" +
      Array.from(new Uint8Array(hash), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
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
    if (!id?.startsWith("item:")) return null;
    const row = await this.ctx.storage.get(id);
    if (!row) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: row.iv, additionalData: utf.encode(id) },
      await this.key(),
      row.cipher,
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async list() {
    const rows = await this.ctx.storage.list({ prefix: "item:" });
    return Promise.all(
      [...rows.keys()].map(async (id) => {
        const { label, kind, origin, value } = await this.read(id);
        return {
          id,
          label,
          kind,
          origin,
          ...(kind === "login" ? { endpoint: value.endpoint } : {}),
          ...(kind === "value" && value?.purpose
            ? { purpose: value.purpose }
            : {}),
        };
      }),
    );
  }
  async remove(id) {
    if (typeof id === "string" && id.startsWith("item:"))
      return this.ctx.storage.delete(id);
    return false;
  }
  // A separate namespace, with one authenticated ciphertext per log event.
  async taskEvent(id, seq, event, status = "running") {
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
        count:
          (prior?.count ?? 0) +
          (event.kind === "tool" ? 1 + (event.parallel?.length ?? 0) : 0),
      });
      return true;
    });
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
  async allow(action, limit) {
    const today = new Date().toISOString().slice(0, 10);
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
