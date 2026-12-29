// Immediate code turns are scoped to the authenticated owner's existing
// disconnected sandbox budget. No chat memory, skill, history or credentials
// are copied into the code-generation or execution payload.
import { codeAvailable, codeInput, runCode } from "./code-execution.js";
import { jsonResponse } from "./openai.js";

export const inlineCodeUnavailable =
  "코드 실행기를 사용할 수 없어서 실제 실행은 하지 못했어요.";

// Intent detection must inspect the same prose for both execution and prior-
// result requests: quoted literals and supplied code are data, not directives.
function requestProse(request) {
  return request
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\r\n]*`/g, " ")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, " ");
}
// A request about an already observed result is not a request to execute.
export function knownCodeResultRequest(request) {
  if (typeof request !== "string") return false;
  const prose = requestProse(request);
  if (
    /(?:다시|새로|재차)\s*(?:실행|돌려)|재실행|재계산|(?:검산|검증|검색)해\s*(?:줘|주세요|봐)|찾아\s*줘|\b(?:rerun|run again|execute again)\b|^\s*(?:please\s+)?(?:search|verify|recalculate)\s+/i.test(
      prose,
    )
  )
    return false;
  return /(?:(?:아까|앞서|이미|방금|이전|위에서)[^.\n]{0,55}(?:실행|돌린|코드)[^.\n]{0,25}결과[^.\n]{0,40}(?:설명|알려|보여|요약|해석)|(?:코드|스크립트|파이썬|자바스크립트|타입스크립트)\s*실행(?:한)?\s*결과[^.\n]{0,35}(?:설명|해석|요약)|\b(?:previous|existing|already)[^.!?]{0,50}(?:code|execution|run)[^.!?]{0,25}(?:result|output)\b)/i.test(
    prose,
  );
}

export function explicitCodeRequest(request) {
  if (typeof request !== "string" || knownCodeResultRequest(request))
    return false;
  // Inspect the user's prose rather than verbs embedded in a code block,
  // quoted literal, or identifier. Ambiguous cases stay with the planner.
  const suppliedCode = /```|`[^`\r\n]+`/.test(request);
  const prose = requestProse(request);
  if (
    /실행해도\s*(?:되|돼)|(?:실행(?:하는|할)?|돌리는)\s*(?:방법|원리|절차)|실행(?:해\s*보기)?\s*전에|실행하지\s*말고|실행\s*없이|how\s+to\s+(?:run|execute)/i.test(
      prose,
    )
  )
    return false;
  const code =
    /(?:코드|스크립트|파이썬|자바스크립트|타입스크립트|\b(?:python|javascript|typescript|code|script)\b)/i;
  const korean =
    /(?:실행(?:을)?\s*(?:해(?:\s*(?:줘|주세요|주십시오|봐|보세요|달라)|(?=[.!?]?\s*$)|서\s*(?:그\s*)?(?:결과|출력)(?:를|을)?\s*(?:보여|알려|확인|말해)|\s*보고\s*(?:그\s*)?(?:결과|출력)(?:를|을)?\s*(?:보여|알려|확인|말해))|하고\s*(?:나서\s*)?(?:실제\s*)?(?:그\s*)?(?:결과|출력)(?:를|을)?\s*(?:보여|알려|확인|말해)|하라|하세요|시켜(?:\s*(?:줘|주세요|봐)|(?=[.!?]?\s*$))|한\s*결과(?:를)?\s*(?:보여|알려|확인|말해))|돌려\s*(?:봐|줘|주세요)|(?:로|으로)\s*[^.\n]{0,50}(?:계산해|검산해|확인해|구해))/i;
  // English verbs count only at the beginning of a request (optionally after
  // an explicit polite imperative). "def test" or "run function" inside
  // an explanation request must not override a correct direct plan.
  const english =
    /^\s*(?:(?:can|could|would|will)\s+you\s+|i\s+want\s+you\s+to\s+)?(?:please\s+)?(?:run|execute|evaluate|test)\s+/i;
  return (
    (suppliedCode || code.test(prose)) &&
    (korean.test(prose) || english.test(prose))
  );
}

const generation = `지금 사용자 요청 하나에 필요한 격리 코드 실행을 계획하세요. 최신 요청에 충분한 자료가 있으면 다음 JSON 객체만 반환하세요.
{"action":"execute","language":"javascript|typescript|python","source":"export function main(input) { ... } 또는 def main(input): ...","input":null}
최신 요청에 필요한 값이나 조건이 없거나, 네트워크/파일/패키지/셸/외부 자료/여러 단계 장기 작업이 필요하면 {"action":"clarify","question":"부족한 자료 또는 격리 코드로는 할 수 없는 이유를 알려 주세요."}로 답하세요. 이 호출에서는 실행 권한이 없습니다.
- 사용자가 직접 준 코드가 있다면 의미를 변경하지 않고 필요한 main 래퍼만 추가하세요. 요청을 해결하기 위한 최소 순수 계산 코드를 작성하세요. JavaScript를 기본으로 하고 언어 지정이 있으면 따르세요.
- 현재 요청이 명시한 값 이외의 비밀, 인증정보, 다른 대화, 과거 기억, 사적 자료를 코드 또는 input으로 보내지 마세요. input에는 계산에 필요한 JSON 값만 넣으세요.
- 파일, 네트워크, 외부 커넥터, 서비스 바인딩, 셸, 패키지 설치를 사용하지 마세요. JS/TS main은 async가 아닌 동기 함수여야 합니다. JSON 가능한 값만 반환하세요. 결과만 요청하면 필요 최소한의 값을 반환하세요. 계산 과정이나 설명도 요청했다면 실제 계산된 중간값과 최종값을 읽을 수 있는 구조로 반환하세요. 실행한 적 없는 근거나 외부 사실을 지어내지 마세요. 한 번의 코드 실행으로 완료하세요. 실행한 척 답변을 쓰지 마세요.`;

// Source is optional; execution status and output are never delegated to a
// second model that could deny the verified run or invent a different result.
function sourceRequested(request) {
  const prose = requestProse(request);
  // Source is shown only when requested, never merely because the user
  // asks for a code execution result or explicitly omits the source.
  if (
    /(?:코드|소스|스크립트)[^.\n]{0,18}(?:생략|제외|보여주지|출력하지|없이)|\b(?:do not|don't|without|omit|exclude|no)\s+(?:(?:show|showing|include|including|display|displaying|provide|providing|the|me|any|source|actual|exact)\s+)*(?:source(?:\s+code)?|code|script)\b/i.test(
      prose,
    )
  )
    return false;
  return /(?:소스\s*코드|소스|코드|스크립트)(?:\s*(?:원문|자체))?\s*(?:(?:도|를|까지)\s*|(?:와|랑|및)\s*(?:실행\s*)?결과(?:를|도)?\s*)?(?:(?:같이|함께|그대로)\s*)?(?:보여|출력해|제공해|알려|공유해|첨부해)|\b(?:show|include|display|print|provide|share|report|return|give|paste)\s+(?:me\s+)?(?:(?:the|actual|exact|submitted|generated|used|your|original|javascript|typescript|python|what)\s+)*(?:source\s+code|source(?!\s+code)|code|script)\b(?!\s+(?:execution|run|result|output)\b)/i.test(
    prose,
  );
}
const codeBlock = (text) =>
  text
    .split("\n")
    .map((line) => "    " + line)
    .join("\n");

const message = (text, status, language) => ({
  mode: "answer",
  text,
  execution: { status, ...(language ? { language } : {}) },
});
const modelObject = (result) => JSON.parse(result.text);
// Promise.race registers rejection handlers on each input, including a late
// model response after the deadline settles. No second execution is started.
export async function boundedModel(request, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      request,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("inline model deadline")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function inlineCode(env, owner, request) {
  if (!owner || !codeAvailable(env))
    return message(inlineCodeUnavailable, "unavailable");
  if (typeof request !== "string" || !request.trim() || request.length > 16000)
    return message(
      "실행할 요청을 조금 더 짧고 구체적으로 알려 주세요. 코드를 실행하지 않았어요.",
      "not_run",
    );

  let raw, data;
  try {
    const proposal = modelObject(
      await boundedModel(
        jsonResponse(env, [
          { role: "system", content: generation },
          { role: "user", content: request },
        ]),
        15000,
      ),
    );
    if (proposal?.action === "clarify") {
      const question =
        typeof proposal.question === "string"
          ? proposal.question.trim().slice(0, 800)
          : "";
      return message(
        (question ? question + "\n\n" : "") + "아직 코드를 실행하지 않았어요.",
        "not_run",
      );
    }
    if (proposal?.action !== "execute") throw Error("code plan");
    raw = JSON.stringify({
      language: proposal.language,
      source: proposal.source,
      input: proposal.input ?? null,
    });
    data = codeInput(raw);
  } catch {
    return message(
      "실행할 코드를 준비하지 못했어요. 실제 실행은 하지 않았어요.",
      "not_run",
    );
  }

  // Exactly one sandbox call. Quota, CPU, wall-clock limits and output limits
  // are shared with the durable job path. Never fall back to shell or retry.
  let result;
  try {
    result = await runCode(env, owner, raw);
  } catch {
    return message(
      "코드 실행 결과를 확인하지 못했어요. 성공했다고 볼 수 없어요.",
      "failed",
      data.language,
    );
  }
  if (result.failed)
    return message(
      "코드 실행 실패 · " +
        data.language +
        "\n\n" +
        result.output +
        "\n\n확인된 성공 결과가 없어요.",
      "failed",
      data.language,
    );

  // The sandbox has returned valid JSON. Preserve the exact returned bytes
  // as text, including large Python integers and user-requested structures.
  // An optional code block is the exact submitted source, not a paraphrase.
  const source = sourceRequested(request)
    ? "\n\n실행에 제출한 코드 · " +
      data.language +
      "\n\n" +
      codeBlock(data.source)
    : "";
  return message(
    "실제 코드 실행 결과 · " +
      data.language +
      "\n\n" +
      codeBlock(result.output) +
      source,
    "complete",
    data.language,
  );
}
