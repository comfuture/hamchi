import { browse } from "./browser.js";
import { chat, voice } from "./ai.js";
import { owner } from "./vault.js";
export { Vault } from "./vault.js";
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const limits = { "/browse": 35, "/vault": 400, "/chat": 150, "/voice": 8 };
export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    const id = await owner(req);
    if (!id) return reply({}, 401);
    if (!Object.hasOwn(limits, path)) return reply({}, 404);
    const vault = env.VAULT.getByName(id);
    if (!(await env.VAULT.getByName("budget").allow(path, limits[path])))
      return reply({ error: "오늘 사용할 수 있는 횟수를 다 썼어요." }, 429);
    try {
      if (path === "/browse" && req.headers.get("upgrade") === "websocket")
        return browse(env, vault, ctx);
      if (req.method !== "POST") return reply({}, 405);
      const raw = await req.text();
      if (raw.length > 48000) return reply({}, 413);
      const body = JSON.parse(raw);
      if (path === "/voice") return reply(await voice(env));
      if (path === "/chat") return reply(await chat(env, body));
      if (path === "/vault") {
        if (body.op === "delete") await vault.remove(body.id);
        else if (
          body.op === "save" &&
          typeof body.value === "string" &&
          body.value.length > 0
        )
          await vault.save("value", body.origin, body.label, body.value);
        else if (body.op !== "list") return reply({}, 400);
        return reply({ items: await vault.list() });
      }
      return reply({}, 404);
    } catch {
      return reply(
        { error: "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요." },
        502,
      );
    }
  },
};
