import { runCode } from "./code-execution.js";
import { ensureTaskPolicy } from "./task-model.js";
import { OpenAIRequestError, textModel } from "./openai.js";
import { decision } from "./poppy-access.js";
import { conversationActions, conversationTurn } from "./poppy-conversation.js";
import { executePoppy, pilotEnabled } from "./poppy-jobs.js";
import {
  approveStep,
  executeConnector,
  planConnector,
  visibleEntry,
} from "./connector-task.js";
import { trackSkillRun } from "./skill-chat.js";
import { sendCompletion, waitForRegistration } from "./fcm.js";
import { WorkflowEntrypoint } from "cloudflare:workers";
import { decide, maxSteps } from "./planner.js";
import { readPublicPage } from "./browser.js";
import { runSearches } from "./task-search.js";
import { taskSearch } from "./ai.js";

export async function startJob(
  env,
  { owner, vault },
  body,
  goal,
  binding,
  resumeId,
) {
  const user = body.messages?.at(-1);
  if (user?.role !== "user" || !user.content?.trim())
    throw Error("missing request");
  if (!(await vault.allow("new_job", 10))) throw Error("daily limit");
  if (resumeId && !(await vault.claimPoppyResume(resumeId))) return null;
  const id = crypto.randomUUID();
  const message = user.content.slice(0, 2800);
  await vault.taskEvent(id, 0, {
    kind: "user",
    message,
    goal: goal || message,
    modelRouting: true,
    ...(binding ? { binding } : {}),
    ...(body.skill ? { skill: body.skill, skillName: body.skill.name } : {}),
    tableColumns: [2, 3, 4].includes(body.tableColumns) ? body.tableColumns : 3,
    instructions: String(body.instructions || "").slice(0, 1200),
  });
  try {
    await env.JOBS.create({ id, params: { owner, id } });
  } catch {
    await vault.taskEvent(
      id,
      999,
      { kind: "error", message: "작업을 시작하지 못했어요." },
      "failed",
    );
  }
  return { mode: "job", job: id };
}

export async function jobRequest(env, access, body) {
  const { vault } = access;
  if (body.op === "list") {
    const items = await vault.taskIndex(
      Array.isArray(body.awaiting) ? body.awaiting.slice(0, 80) : [],
    );
    return { items: items.slice(0, 100) };
  }
  if (body.op === "start") return startJob(env, access, body);
  const id = body.id;
  if (!/^[a-f0-9-]{36}$/.test(id) || !(await vault.taskStatus(id))) return null;
  if (body.op === "approval") {
    if (!(await approveStep(env, vault, id, body.seq, body.allow))) return null;
    return { ok: true };
  }
  if (body.op === "cancel") {
    if (
      await vault.taskEvent(
        id,
        999,
        { kind: "stop", message: "사용자가 중단했어요." },
        "cancelled",
      )
    ) {
      const instance = await env.JOBS.get(id);
      await instance.terminate().catch(() => {});
    }
  } else if (body.op === "status") return vault.taskStatus(id);
  else if (!["get", "conversation", "poppy-resume"].includes(body.op))
    return null;
  const data = await vault.task(id);
  const binding = data.entries[0]?.binding;
  let consent = pilotEnabled(env)
    ? await decision(vault, access.owner, data, binding)
    : null;
  if (body.op === "poppy-resume") {
    if (!consent?.authorized || body.confirmation !== consent.info.confirmation)
      return null;
    return startJob(
      env,
      access,
      { messages: [{ role: "user", content: data.entries[0].message }] },
      null,
      {
        ...binding,
        authorized: consent.authorized,
        ...(binding.channel === "conversation" && {
          turn: {
            root: binding.turn?.root ?? id,
            parent: id,
            mode: "authorize",
          },
        }),
      },
      id,
    );
  }
  let conversation =
    pilotEnabled(env) &&
    (data.status === "complete" || data.status === "failed")
      ? await conversationActions(vault, access.owner, id, binding)
      : null;
  if (conversation && binding.authorized) {
    const current = await vault.poppyAccount(access.owner, binding.id);
    if (current?.account !== binding.authorized.account) {
      conversation = null;
      consent = { info: { blocked: true, domain: binding.domain, scopes: [] } };
    }
  }
  if (body.op === "conversation") {
    const next = conversationTurn(conversation, body);
    if (!next) return null;
    const { message, turn } = next;
    return startJob(
      env,
      access,
      { messages: [{ role: "user", content: message }] },
      null,
      {
        ...binding,
        turn: { root: binding.turn?.root ?? id, parent: id, ...turn },
      },
    );
  }
  return {
    ...data,
    ...(conversation && { conversation }),
    ...(consent && { authorization: consent.info }),
    entries: data.entries.map(visibleEntry),
  };
}

async function execute(env, owner, action) {
  const { tool, input } = action;
  if (tool === "code") return runCode(env, owner, input);
  if (tool === "shell") return env.SHELLS.getByName(owner).command(input);
  const budget = env.VAULT.getByName("budget");
  const limited = { failed: true, output: "도구 일일 한도에 도달했어요." };
  if (tool === "browser")
    return (await budget.allow("/browse", 35))
      ? readPublicPage(env, input)
      : limited;
  return runSearches(action, async (query, lang) =>
    (await budget.allow("/chat", 150))
      ? taskSearch(env, query.slice(0, 800), lang)
      : limited,
  );
}

export class AgentJob extends WorkflowEntrypoint {
  async run(event, step) {
    const { owner, id } = event.payload;
    const vault = () => this.env.VAULT.getByName(owner);
    const notify = async (status) => {
      try {
        await step.do(
          "skill-usage-" + status,
          { retries: { limit: 0, delay: "1 second" }, timeout: "10 seconds" },
          async () => {
            await trackSkillRun(
              this.env,
              owner,
              id,
              status,
              await vault().task(id),
            );
            return true;
          },
        );
      } catch {
        /* A removed skill must not block the result or push. */
      }
      if (!this.env.FCM_SERVICE_ACCOUNT) return;
      try {
        await waitForRegistration(step, vault());
        await step.do(
          "notify-" + status,
          {
            retries: { limit: 2, delay: "10 seconds", backoff: "exponential" },
            timeout: "25 seconds",
          },
          async () => {
            return sendCompletion(this.env, vault(), id, status);
          },
        );
      } catch {
        /* Delivery failures must not change the task result. */
      }
    };
    try {
      for (let i = 0; i <= maxSteps; i++) {
        const n = i * 2 + 1;
        const plannedTool = await step.do(
          "plan-" + i,
          {
            retries: { limit: 2, delay: "3 seconds", backoff: "exponential" },
            timeout: "90 seconds",
          },
          async () => {
            const log = await vault().task(id);
            if (log.status !== "running")
              return log.status === "failed" &&
                log.seq === n &&
                log.entries[n]?.reason === "task_model_request_rejected"
                ? "failed"
                : null;
            // A retry after a committed event must replay the existing decision.
            if (log.seq >= n)
              return log.entries[n]?.approval
                ? "approval"
                : log.entries[n]?.tool;
            const policy = await ensureTaskPolicy(this.env, vault(), log);
            if (!policy) return null;
            const { model, effort } = policy;
            let a;
            try {
              a = log.entries[0].binding
                ? await planConnector(
                    this.env,
                    log.entries,
                    i === maxSteps,
                    model,
                    effort,
                  )
                : await decide(
                    this.env,
                    log.entries,
                    i === maxSteps,
                    false,
                    model,
                    effort,
                  );
            } catch (error) {
              // Unsupported/unauthorized paid model or invalid request is not
              // transient. Do not retry or silently switch the chosen model.
              if (
                (model !== textModel || effort !== "low") &&
                error instanceof OpenAIRequestError &&
                [400, 401, 403, 404].includes(error.status)
              ) {
                await vault().taskEvent(
                  id,
                  n,
                  {
                    kind: "error",
                    reason: "task_model_request_rejected",
                    message:
                      "선택한 작업 모델의 요청이 거부되어 중단했어요. 모델 접근 권한 또는 설정을 확인해 주세요.",
                  },
                  "failed",
                );
                return "failed";
              }
              throw error;
            }
            const done = a.tool === "finish";
            await vault().taskEvent(
              id,
              n,
              { kind: done ? "answer" : "tool", ...a },
              done ? "complete" : "running",
            );
            // Only checkpoint the tool name. Keep commands and answers in
            // the encrypted event stream instead of workflow step outputs.
            return a.approval ? "approval" : a.tool;
          },
        );
        if (!plannedTool) return;
        if (plannedTool === "failed") {
          await notify("failed");
          return;
        }
        if (plannedTool === "finish") {
          await notify("complete");
          return;
        }
        let approved = false;
        if (plannedTool === "approval") {
          try {
            const event = await step.waitForEvent("confirm-" + n, {
              type: "approval-" + n,
              timeout: "15 minutes",
            });
            approved = event.payload?.allow === true;
          } catch {
            /* Unanswered requests expire without executing. */
          }
        }
        for (let attempt = 0; attempt < 12; attempt++) {
          const state = await step.do(
            "tool-" + i + "-" + attempt,
            { retries: { limit: 0, delay: "1 second" }, timeout: "90 seconds" },
            async () => {
              const task = await vault().task(id, n - 1);
              if (task.status !== "running") return "stop";
              if (task.seq > n) return "next";
              const action = task.entries[0];
              if (
                (action?.approval ? "approval" : action?.tool) !== plannedTool
              )
                throw Error("stale action");
              const connected = ["login", "api", "mcp", "poppy"].includes(
                action.tool,
              );
              let result;
              try {
                if (connected) {
                  const first = (await vault().task(id)).entries[0];
                  if (
                    action.approval &&
                    !(await vault().consumeApproval(id, n))
                  )
                    throw Error("stale approval");
                  result =
                    action.tool === "poppy"
                      ? await executePoppy(this.env, vault(), owner, id, first)
                      : await executeConnector(
                          this.env,
                          vault(),
                          first,
                          action,
                          approved,
                        );
                } else result = await execute(this.env, owner, action);
              } catch {
                result = connected
                  ? {
                      terminal: true,
                      failed: true,
                      output:
                        "커넥터 응답을 확인하지 못했어요. 인증 상태와 서비스 권한을 확인해 주세요. 중복 실행을 피하기 위해 재시도하지 않았어요.",
                    }
                  : {
                      failed: true,
                      output:
                        action.tool === "browser"
                          ? "브라우저를 시작하거나 페이지를 읽지 못했어요. 기존 검색 근거나 다른 공개 출처를 활용하세요."
                          : action.tool === "search"
                            ? "검색 서비스에서 결과를 받지 못했어요. 이미 확인한 출처를 활용하거나 공개 원문을 열어 보세요."
                            : action.tool === "code"
                              ? "코드 실행기를 사용하지 못했어요. 이미 시도한 실행은 재시도하지 마세요."
                              : "셸을 실행하지 못했어요. 입력과 실행 환경을 확인해 주세요.",
                    };
              }
              if (result.busy) {
                if (attempt < 11) return "wait";
                result = {
                  failed: true,
                  output:
                    "수동 셸이 사용 중이라 격리된 셸을 시작하지 못했어요.",
                };
              }
              await vault().taskEvent(id, n + 1, {
                kind: "result",
                tool: action.tool,
                ...result,
              });
              return "next";
            },
          );
          if (state === "stop") return;
          if (state === "next") break;
          await step.sleep("free-shell-" + i + "-" + attempt, "15 seconds");
        }
      }
    } catch (e) {
      await step.do("mark-failed", async () =>
        vault().taskEvent(
          id,
          999,
          {
            kind: "error",
            message: "작업이 중단됐어요. 완료된 단계의 결과를 확인해 주세요.",
          },
          "failed",
        ),
      );
      await notify("failed");
      throw e;
    }
  }
}
