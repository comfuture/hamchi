// Generated code is never evaluated in the parent Worker. Each call gets a
// disconnected runner with an explicit input and no service bindings.
import { transform } from "sucrase";
import {
  fixedId,
  fixedConfig,
  fixedSource,
  fixedWasm,
} from "./quickjs-payload.generated.js";

const langs = new Set(["javascript", "typescript", "python"]);
const encoder = new TextEncoder();
const bytes = (s) => encoder.encode(s).length;
const failure = (output) => ({ failed: true, output });
const unavailable = "코드 실행기를 사용할 수 없어요.";
const maxOutput = 4000;
// Never echo a provider exception: it can contain generated code, input, or
// infrastructure details. Only finite, constant diagnostic categories leave this scope.
export function classifyCodeError(error, stage, timedOut = false) {
  if (timedOut) return "deadline";
  if (stage === "decode") return "invalid_json";
  let message = "";
  try {
    if (typeof error === "string") message = error.slice(0, 2000);
    else if (typeof error?.message === "string")
      message = error.message.slice(0, 2000);
  } catch {}
  if (/sub.?requests?|cpu.?ms|resource.?limit|exceeded.*cpu/i.test(message))
    return "resource_limit";
  if (
    /global.?outbound|outbound.*(disabled|denied)|network.*(disabled|denied)/i.test(
      message,
    )
  )
    return "outbound_policy";
  if (/compatibility|python_workers|compatibilityFlag/i.test(message))
    return "compatibility";
  if (
    /AbortSignal|signal.*(serializ|transfer|unsupported)|Request.*(serializ|transfer)/i.test(
      message,
    )
  )
    return "request_transfer";
  if (
    /not enabled|not supported|unsupported|unimplemented|not available|not permitted/i.test(
      message,
    )
  )
    return "unsupported";
  if (/rate.?limit|quota|too many|capacity/i.test(message))
    return "provider_quota";
  if (
    /syntax|module.*(not found|resolve)|cannot find module|export.*main/i.test(
      message,
    )
  )
    return "module";
  if (
    /internal error|internal server|service unavailable|worker.*startup/i.test(
      message,
    )
  )
    return "provider_internal";
  return "unknown";
}
function diagnosticFailure(language, stage, reason, message) {
  // Constant event shape, no request identifier, owner, source, input, output,
  // raw exception, user message, or stack in operational logs.
  console.warn("hamchi_code_execution_failure", { language, stage, reason });
  return failure(message + " (진단: " + stage + "/" + reason + ")");
}
const pyWrapper = `from workers import WorkerEntrypoint, Response
import json
from user import main
class Default(WorkerEntrypoint):
    async def fetch(self, request):
        value = main(json.loads(await request.text()))
        return Response(json.dumps(value, ensure_ascii=False))
`;

export const codeAvailable = (env) =>
  env.CODE_EXECUTION_ENABLED === "true" &&
  (typeof env.LOADER?.get === "function" ||
    typeof env.LOADER?.load === "function");

// Requested program and owner never affect the fixed code or stable ID.
export function fixedWorkerCode() {
  return {
    ...fixedConfig,
    env: {},
    limits: { ...fixedConfig.limits },
    modules: {
      "quickjs.js": { js: fixedSource },
      "quickjs.wasm": {
        wasm: Uint8Array.from(atob(fixedWasm), (c) => c.charCodeAt(0)).buffer,
      },
    },
  };
}
function cap(env, name, fallback, maximum) {
  const value = env[name];
  // Invalid/missing config cannot disable the cap or silently raise it.
  if (typeof value !== "string" || !/^[1-9][0-9]{0,7}$/.test(value))
    return fallback;
  const number = Number(value);
  return number <= maximum ? number : fallback;
}
export function codeCaps(env, python) {
  return python
    ? [
        {
          scope: "installation",
          key: "code",
          cap: cap(env, "CODE_PY_INSTALL_DAY", 10, 30),
          period: "day",
        },
        {
          scope: "global",
          key: "code",
          cap: cap(env, "CODE_PY_GLOBAL_DAY", 30, 30),
          period: "day",
        },
        {
          scope: "global",
          key: "code-month",
          cap: cap(env, "CODE_PY_GLOBAL_MONTH", 900, 900),
          period: "month",
        },
      ]
    : [
        {
          scope: "installation",
          key: "quickjs-code",
          cap: cap(env, "CODE_JS_INSTALL_DAY", 100, 500),
          period: "day",
        },
        {
          scope: "global",
          key: "quickjs-code",
          cap: cap(env, "CODE_JS_GLOBAL_DAY", 1000, 2000),
          period: "day",
        },
        {
          scope: "global",
          key: "quickjs-code-month",
          cap: cap(env, "CODE_JS_GLOBAL_MONTH", 20000, 30000),
          period: "month",
        },
      ];
}
export function resetTime(period, now = new Date()) {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() + (period === "month" ? 1 : 0),
      period === "month" ? 1 : now.getUTCDate() + 1,
    ),
  ).toISOString();
}
const limitFailure = (python, limit) =>
  failure(
    (python ? "Python" : "JavaScript/TypeScript") +
      " 코드 실행 " +
      (limit.scope === "installation" ? "설치별" : "전체") +
      " " +
      (limit.period === "month" ? "월간" : "일일") +
      " " +
      limit.cap +
      "회 한도에 도달했어요. 초기화: " +
      resetTime(limit.period) +
      " (UTC).",
  );
const fixedErrors = {
  output_limit:
    "코드 결과가 4000바이트를 초과했거나 JSON으로 반환할 수 없어요.",
  async_result: "JS/TS 실행기는 동기 JSON 반환만 지원해요.",
  interrupted: "코드 실행 시간 제한을 넘었어요.",
  guest_error:
    "코드 실행에 실패했어요. main 함수와 JSON 반환값을 확인해 주세요.",
  invalid_input: "코드 입력 형식을 확인해 주세요.",
  busy: "코드 실행기가 다른 실행을 처리하고 있어 이번에는 실행하지 못했어요.",
};

export function codeInput(raw) {
  if (typeof raw !== "string" || bytes(raw) > 16000)
    throw Error("invalid code");
  const data = JSON.parse(raw);
  if (
    !data ||
    !langs.has(data.language) ||
    typeof data.source !== "string" ||
    !data.source.trim() ||
    bytes(data.source) > 12000 ||
    Object.keys(data).some(
      (k) => !["language", "source", "input"].includes(k),
    ) ||
    bytes(JSON.stringify(data.input ?? null)) > 8000
  )
    throw Error("invalid code");
  return data;
}

export async function runCode(env, owner, raw) {
  if (!codeAvailable(env)) return failure(unavailable);
  let data;
  try {
    data = codeInput(raw);
  } catch {
    return failure("코드 입력 형식을 확인해 주세요.");
  }
  const py = data.language === "python";
  if (typeof env.LOADER?.[py ? "load" : "get"] !== "function")
    return failure(unavailable);
  let source = data.source;
  try {
    if (data.language === "typescript")
      source = transform(source, { transforms: ["typescript"] }).code;
  } catch {
    return failure("TypeScript 컴파일에 실패했어요.");
  }
  if (!py && bytes(source) > 20000)
    return failure("변환된 코드가 실행기 크기 제한을 초과했어요.");
  // Reserve attempts, never refund uncertain calls or reset existing native
  // usage keys during the migration. QuickJS has a separate request budget.
  try {
    for (const limit of codeCaps(env, py)) {
      if (
        !(await env.VAULT.getByName(
          limit.scope === "installation" ? owner : "budget",
        ).allow(limit.key, limit.cap, limit.period))
      )
        return limitFailure(py, limit);
    }
  } catch {
    return failure("코드 실행 한도를 확인할 수 없어요.");
  }
  const controller = new AbortController();
  let timer;
  let stage = "load",
    timedOut = false;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(Error("deadline"));
    }, 20000);
  });
  try {
    return await Promise.race([
      timeout,
      (async () => {
        const worker = py
          ? env.LOADER.load({
              compatibilityDate: "2026-12-01",
              compatibilityFlags: ["python_workers"],
              mainModule: "worker.py",
              modules: { "worker.py": pyWrapper, "user.py": source },
              globalOutbound: null,
              env: {},
              limits: { cpuMs: 1000, subRequests: 0 },
            })
          : env.LOADER.get(fixedId, fixedWorkerCode);
        stage = "entrypoint";
        const entrypoint = worker.getEntrypoint();
        stage = "fetch";
        const response = await entrypoint.fetch(
          new Request("https://code.invalid/run", {
            method: "POST",
            body: JSON.stringify(
              py ? (data.input ?? null) : { source, input: data.input ?? null },
            ),
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
          }),
        );
        if ((!response.ok && (py || response.status !== 422)) || !response.body)
          return diagnosticFailure(
            data.language,
            stage,
            "response_status",
            "코드 실행에 실패했어요.",
          );
        stage = "read";
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let total = 0,
          output = "";
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxOutput)
              return failure("코드 결과가 4000바이트를 초과했어요.");
            output += decoder.decode(value, { stream: true });
          }
          output += decoder.decode();
          stage = "decode";
          const value = JSON.parse(output);
          if (!response.ok)
            return failure(
              Object.hasOwn(fixedErrors, value?.reason)
                ? fixedErrors[value.reason]
                : "코드 실행에 실패했어요.",
            );
          return { output };
        } finally {
          await reader.cancel().catch(() => {});
        }
      })(),
    ]);
  } catch (error) {
    return diagnosticFailure(
      data.language,
      stage,
      classifyCodeError(error, stage, timedOut),
      "코드 실행에 실패했거나 시간 제한을 넘었어요.",
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
