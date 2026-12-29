// Generated code is never evaluated in the parent Worker. Each call gets a
// fresh, disconnected isolate with an explicit input and no service bindings.
import { transform } from "sucrase";

const langs = new Set(["javascript", "typescript", "python"]);
const encoder = new TextEncoder();
const bytes = (s) => encoder.encode(s).length;
const failure = (output) => ({ failed: true, output });
const unavailable = "코드 실행기를 사용할 수 없어요.";
const maxOutput = 4000;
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
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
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
        const response = await worker.getEntrypoint().fetch(
          new Request("https://code.invalid/run", {
            method: "POST",
            body: JSON.stringify(data.input ?? null),
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
          }),
        );
        if (!response.ok || !response.body)
          return failure("코드 실행에 실패했어요.");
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
          JSON.parse(output);
          return { output };
        } finally {
          await reader.cancel().catch(() => {});
        }
      })(),
    ]);
  } catch {
    return failure("코드 실행에 실패했거나 시간 제한을 넘었어요.");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
