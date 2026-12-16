import { DurableObject } from "cloudflare:workers";
const utf = new TextEncoder();
export async function owner(req) {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(
    req.headers.get("Authorization") || "",
  );
  if (!match) return null;
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf.encode(match[1]))),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
export class Vault extends DurableObject {
  // The anonymous client never supplies a DO name or a key for another user.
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
        const { label, kind, origin } = await this.read(id);
        return { id, label, kind, origin };
      }),
    );
  }
  async remove(id) {
    if (typeof id === "string" && id.startsWith("item:"))
      return this.ctx.storage.delete(id);
    return false;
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
