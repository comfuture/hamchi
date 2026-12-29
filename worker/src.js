import { poppyTargets } from "./poppy-jobs.js";
import { callbackPath, poppyIdentity } from "./poppy-identity.js";
import { handleCallback } from "./poppy-callback.js";
import { routeTask, mentionTargets } from "./connector-task.js";
import { SkillLibrary } from "./skills.js";
import { selectSkill } from "./skill-chat.js";
import { providers } from "./providers.js";
import { streamChat } from "./chat-stream.js";
import { enroll } from "./integrity.js";
import { registerDevice } from "./fcm.js";
import { connection, connectionStatus, kinds } from "./connections.js";
import { browse } from "./browser.js";
import { chat, voice, extractMemory } from "./ai.js";
import { authenticate, bodyLimit } from "./device.js";
import { jobRequest, startJob } from "./jobs.js";
import { scheduleRequest, isScheduleChat } from "./schedule-chat.js";
export { ScheduleOwner } from "./schedules.js";
export { AgentJob } from "./jobs.js";
export { InstantShell } from "./shell.js";
export { Vault } from "./vault.js";
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const limits = {
  "/browse": 35,
  "/shell": 60,
  "/tasks": 12000,
  "/schedule": 120,
  "/skills": 120,
  "/connections": 120,
  "/vault": 400,
  "/chat": 150,
  "/voice": 20,
  "/memory": 48,
  "/messaging": 120,
};
async function routeRequest(env, access, body) {
  if (body.observation) {
    if (body.skillName)
      body.skill = await selectSkill(
        new SkillLibrary(env.REGISTRY, access.owner),
        body.skillName,
      );
    return null;
  }
  const route = await routeTask(
    env,
    access,
    body,
    await poppyTargets(env, access.owner),
  );
  if (route.reply) return route.reply;
  body.skill = route.selected;
  if (!route.binding) return null;
  const result = await startJob(env, access, body, route.goal, route.binding);
  if (body.skill) result.skillName = body.skill.name;
  return result;
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === callbackPath) return handleCallback(req, url, env);
    const identity = await poppyIdentity(req, env, url);
    if (identity) return identity;
    if (path === "/enroll") {
      if (req.method !== "POST") return reply({}, 405);
      if (Number(req.headers.get("content-length")) > 24000)
        return reply({}, 413);
      const { success } = await env.ENROLL_LIMIT.limit({
        key: req.headers.get("CF-Connecting-IP") || "unknown",
      });
      if (!success) return reply({}, 429);
      try {
        const result = await enroll(req, env);
        return result ? reply(result) : reply({}, 403);
      } catch (e) {
        const reason = [
          "Google authorization failed",
          "Missing access token",
          "Integrity decoder unavailable",
        ].includes(e?.message)
          ? e.message
          : e?.name;
        console.warn("Play enrollment unavailable", reason);
        return reply({}, 503);
      }
    }
    if (!Object.hasOwn(limits, path)) return reply({}, 404);
    const socket = path === "/browse" || path === "/shell";
    if (
      socket
        ? req.method !== "GET" ||
          req.headers.get("upgrade")?.toLowerCase() !== "websocket"
        : req.method !== "POST"
    )
      return reply({}, 405);
    if (Number(req.headers.get("content-length")) > bodyLimit(path))
      return reply({}, 413);
    const access = await authenticate(req, env).catch(() => null);
    if (!access)
      return reply({ error: "등록된 기기만 사용할 수 있어요." }, 403);
    const { vault, raw } = access;
    try {
      // Typing in one installation must not consume the shared write/check budget.
      const connect = path === "/connections" ? JSON.parse(raw) : null;
      const permitted =
        connect?.op === "suggest"
          ? await vault.allow("connection_suggestions", limits[path])
          : await env.VAULT.getByName("budget").allow(path, limits[path]);
      if (!permitted)
        return reply({ error: "오늘 사용할 수 있는 횟수를 다 썼어요." }, 429);

      if (path === "/shell")
        return env.SHELLS.getByName(access.owner).fetch(
          "https://shell.internal/",
          { headers: { Upgrade: "websocket" } },
        );
      if (socket) return browse(env, vault, ctx);
      if (
        path !== "/chat" &&
        path !== "/memory" &&
        path !== "/skills" &&
        raw.length > 48000
      )
        return reply({}, 413);
      const body = connect ?? JSON.parse(raw);
      if (path === "/messaging")
        return reply(await registerDevice(env, vault, body));
      if (path === "/voice") {
        if (!body.sdp)
          return reply(
            { error: "새 통화 기능을 사용하려면 앱을 업데이트해 주세요." },
            426,
          );
        return reply(await voice(env, body));
      }
      if (path === "/memory") return reply(await extractMemory(env, body));
      if (path === "/skills") {
        const library = new SkillLibrary(env.REGISTRY, access.owner);
        if (
          body.op === "draft" &&
          !(await env.VAULT.getByName("budget").allow("/chat", 150))
        )
          return reply({}, 429);
        try {
          return reply(await library.manage(body, env));
        } catch {
          return reply(
            { error: "스킬 형식, 이름, 출처와 저장 버전을 확인해 주세요." },
            422,
          );
        }
      }
      if (path === "/schedule" && env.SCHEDULE_ENABLED !== "enabled")
        return reply({ error: "예약 작업 기능을 준비 중이에요." }, 503);
      if (path === "/schedule")
        return reply(
          (await scheduleRequest(env, access, body)) ?? {
            mode: "answer",
            text: "예약 요청을 확인하지 못했어요.",
          },
        );
      if (path === "/tasks") {
        delete body.skill;
        if (body.op === "start") {
          const connected = await routeRequest(env, access, body);
          if (connected) return reply(connected);
        }
        const data = await jobRequest(env, access, body);
        return data ? reply(data) : reply({}, 404);
      }
      if (path === "/chat") {
        const run = async (emit) => {
          delete body.skill;
          // Photo turns are private model input and never start connector or skill work.
          if (body.photo !== undefined) return chat(env, body, emit);
          if (env.SCHEDULE_ENABLED === "enabled" && isScheduleChat(body)) {
            const scheduled = await scheduleRequest(env, access, {
              op: "natural",
              request: body.messages.at(-1).content,
              zone: body.zone,
              operationId: body.operationId,
            });
            if (scheduled) return scheduled;
          }
          if (body.agent === true && !body.tool) {
            const connected = await routeRequest(env, access, body);
            if (connected) return connected;
          }
          const r = await chat(env, body, emit, access.owner);
          const result =
            r.mode === "job" ? await startJob(env, access, body, r.goal) : r;
          if (body.skill) result.skillName = body.skill.name;
          return result;
        };
        return body.stream === true && body.agent === true
          ? streamChat(run)
          : reply(await run());
      }
      if (path === "/connections") {
        if (typeof body.op === "string" && body.op.startsWith("poppy-")) {
          if (body.op.startsWith("poppy-auth-")) {
            try {
              return reply(await vault.poppyConnections(access.owner, body));
            } catch {
              return reply({
                status: "unavailable",
                granted: [],
                pendingRevocation: false,
              });
            }
          }
          // Only hosted Workers enforce public addresses after DNS resolution.
          if (
            body.op !== "poppy-delete" &&
            env.POPPY_PUBLIC_FETCH !== "enabled"
          )
            return reply({ status: "unavailable" });
          return reply(await vault.poppyConnections(access.owner, body));
        }
        if (body.op === "suggest") {
          const catalog = await vault.catalog();
          const skills = await new SkillLibrary(
            env.REGISTRY,
            access.owner,
          ).list();
          return reply({
            companies: (await poppyTargets(env, access.owner)).map(
              ({ mention, label, domain, channel }) => ({
                mention,
                label,
                domain,
                channel,
              }),
            ),
            items: mentionTargets(catalog).map(
              ({ id, kind, provider, label, mention }) => ({
                mention,
                id,
                kind,
                provider,
                label,
              }),
            ),
            providers,
            skills: skills
              .filter((s) => s.enabled || s.connector)
              .map(({ name }) => ({ name })),
          });
        }
        let status;
        if (body.op === "save") {
          const args = connection(body);
          const [kind, origin, , value] = args;
          if (
            (body.provider || body.anonymous || body.verify) &&
            kind !== "login"
          ) {
            status = await connectionStatus({ kind, origin, value });
            if (status.reads) value.reads = status.reads;
            if (!status.ok)
              return reply({ error: "인증 또는 연결 확인에 실패했어요." }, 422);
          }
          await vault.save(...args);
        } else if (body.op === "check") {
          const item = await vault.read(body.id);
          if (!item) return reply({ error: "연결을 찾을 수 없어요." }, 404);
          const status = await connectionStatus(item);
          if (status.reads)
            await vault.rememberReads(body.id, item.updated, status.reads);
          return reply(status);
        } else if (body.op === "delete") {
          const record = await vault.read(body.id);
          if (kinds.includes(record?.kind)) await vault.remove(body.id);
        } else if (body.op !== "list") return reply({}, 400);
        return reply({
          ...status,
          items: await vault.catalog(),
          companies: await vault.poppyConnections(access.owner, { op: "list" }),
          providers,
          skills: (
            await new SkillLibrary(env.REGISTRY, access.owner).list()
          ).filter((s) => s.connector),
        });
      }
      if (path === "/vault") {
        if (body.op === "delete") await vault.remove(body.id);
        else if (
          body.op === "save" &&
          typeof body.value === "string" &&
          body.value.length > 0
        )
          await vault.save("value", body.origin, body.label, body.value);
        else if (body.op !== "list") return reply({}, 400);
        return reply({
          items: (await vault.list()).filter(
            (x) => !["api", "mcp"].includes(x.kind),
          ),
        });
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
