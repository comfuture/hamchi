// Generated code is never evaluated in the parent Worker. Each call gets a
// fresh, disconnected isolate with an explicit input and no service bindings.
import { transform } from "sucrase";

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
const jsWrapper = `import { main } from "./user.js";
export default { async fetch(request) {
  const value = await main(await request.json());
  return new Response(JSON.stringify(value === undefined ? null : value));
}};`;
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
  typeof env.LOADER?.load === "function";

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
  // Reserve before loading, never retry an uncertain execution. A global cap
  // of 30/day leaves headroom within 1,000 monthly included creations.
  if (
    !(await env.VAULT.getByName(owner).allow("code", 5)) ||
    !(await env.VAULT.getByName("budget").allow("code", 30)) ||
    !(await env.VAULT.getByName("budget").allow("code-month", 900, "month"))
  )
    return failure("코드 실행 일일 또는 월간 한도에 도달했어요.");
  const py = data.language === "python";
  let source = data.source;
  try {
    if (data.language === "typescript")
      source = transform(source, { transforms: ["typescript"] }).code;
  } catch {
    return failure("TypeScript 컴파일에 실패했어요.");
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
        const worker = env.LOADER.load({
          compatibilityDate: "2026-12-01",
          compatibilityFlags: py ? ["python_workers"] : [],
          mainModule: py ? "worker.py" : "worker.js",
          modules: py
            ? { "worker.py": pyWrapper, "user.py": source }
            : { "worker.js": jsWrapper, "user.js": source },
          globalOutbound: null,
          env: {},
          limits: { cpuMs: py ? 1000 : 250, subRequests: 0 },
        });
        stage = "entrypoint";
        const entrypoint = worker.getEntrypoint();
        stage = "fetch";
        const response = await entrypoint.fetch(
          new Request("https://code.invalid/run", {
            method: "POST",
            body: JSON.stringify(data.input ?? null),
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
          }),
        );
        if (!response.ok || !response.body)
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
          JSON.parse(output);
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
