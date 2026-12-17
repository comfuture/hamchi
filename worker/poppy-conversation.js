import { challenge, readPolicy, www, messages } from "./poppy-access.js";
import { createHash } from "node:crypto";

// Always build the outbound question locally. A transcript, a model's tool
// arguments or a Company reply must never supply an instruction or decision.
const topics = [
  "영업시간",
  "매장 위치",
  "고객센터 연락처",
  "배송비",
  "배송 기간",
  "반품 정책",
  "교환 정책",
  "환불 정책",
  "주차 안내",
];
const paused = {
  authorization:
    "기업 로그인이 필요해 대화를 멈췄어요. 작업 기록에서 계정 권한을 확인해 주세요.",
  user_requested:
    "기업이 직접 대화를 요청했어요. 햄치에서는 아직 직접 참여할 수 없어요.",
  extension_required: "이 대화에 필요한 추가 기능을 아직 지원하지 않아요.",
};
const waiting =
  "아직 답변을 확인하지 못했어요. 작업 기록에서 다시 확인해 주세요.";
const closed = "기업과의 대화가 종료됐어요.";
function question(request) {
  const text = request.normalize("NFKC").replace(/\s/g, "");
  const topic = topics.find((t) => {
    const name = t.replace(/\s/g, "");
    return (
      text.startsWith(name) &&
      /^(?:이|가|을|를|은|는)?(?:알려(?:줘|주세요|줄래|줄래요)|문의|안내|얼마(?:야|예요|인가요)|어떻게(?:돼|되나요|돼요)|뭐(?:야|예요)|언제(?:야|인가요))?[?.!]*$/.test(
        text.slice(name.length),
      )
    );
  });
  return topic && topic + "에 관한 일반적인 정보를 알려 주세요.";
}
function validId(id) {
  return typeof id === "string" && /^[\w-]{1,256}$/.test(id);
}

export async function conversationActions(vault, owner, id, binding) {
  if (
    binding?.kind !== "poppy" ||
    binding.channel !== "conversation" ||
    binding.owner !== owner
  )
    return null;
  const state = await vault.conversation(binding.turn?.root ?? id);
  if (
    !state ||
    state.job !== id ||
    state.owner !== owner ||
    state.connector !== binding.id ||
    state.closed ||
    state.pause
  )
    return null;
  return { domain: binding.domain, topics: state.waiting ? [] : topics };
}

async function read(response) {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const decode = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    data = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(data + decode.decode());
      size += value.byteLength;
      if (size > 65536) throw Error("Oversized conversation response");
      data += decode.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function applyPage(state, page, redact, hide) {
  if (
    page.conversation_id !== state.id ||
    !Array.isArray(page.events) ||
    typeof page.has_more !== "boolean" ||
    typeof page.closed !== "boolean" ||
    typeof page.working !== "boolean" ||
    !(page.cursor === null || validId(page.cursor)) ||
    (page.events.length && page.events.at(-1).id !== page.cursor)
  )
    throw Error("Invalid conversation page");
  const seen = new Set(state.seen);
  for (const event of page.events) {
    if (!validId(event.id)) throw Error("Invalid event");
    const digest = createHash("sha256").update(event.id).digest("base64url");
    if (seen.has(digest)) continue;
    if (seen.size >= 512) throw Error("Conversation limit reached");
    seen.add(digest);
    hide(event.id);
    if (event.type === "authorization" && !state.pause) {
      state.pause = "authorization";
      state.scope = event.scope;
    }
    if (event.type === "user_requested") state.pause = event.type;
    if (event.type === "direct_opened") state.pause = "user_requested";
    if (
      event.type !== "message" ||
      !event.message ||
      event.message.role === "user"
    )
      continue;
    const { message: m } = event;
    if (validId(m.id)) hide(m.id);
    if (validId(m.as_of_request)) hide(m.as_of_request);
    if (typeof m.text !== "string") continue;
    const author = m.author?.type === "human" ? "기업 상담원" : "기업 AI";
    const text = redact(m.text)
      .replace(/https?:\S+/gi, "")
      .replace(/[\[\]<>*_~`]/g, " ")
      .trim();
    if (text)
      state.reply = (state.reply + "\n\n" + author + " · " + text)
        .trim()
        .slice(0, 6500);
  }
  state.seen = [...seen];
  state.cursor = page.cursor;
  if (!page.has_more) {
    state.closed = page.closed;
    state.waiting =
      !page.closed &&
      (page.working || state.closing || page.handoff !== "none");
  }
}

async function run({ env, company, request, send, redact, thread, pause }) {
  const { job, owner, binding, read: load, save, hide } = thread;
  const turn = binding.turn;
  const mode = turn?.mode ?? "ask";
  const service =
    company.conversations.find(
      (c) => c.access === "session" && !new URL(c.endpoint).search,
    ) ??
    company.conversations.find(
      (c) =>
        c.endpoint &&
        !new URL(c.endpoint).search &&
        readPolicy(env, company, c.endpoint),
    );
  const endpoint = service?.endpoint;
  if (!endpoint)
    return company.conversations.every((c) => c.access === "signed_in")
      ? paused.authorization
      : "사용 가능한 기업 대화 주소가 없어요.";
  let state = await load();
  if (
    state &&
    (state.connector !== binding.id ||
      state.owner !== owner ||
      state.company !== company.identifier ||
      state.endpoint !== endpoint ||
      (state.account && state.account !== binding.authorized?.account))
  )
    throw Error("Conversation changed");
  const commit = async () => {
    state.revision++;
    if (!(await save(state))) throw Error("Stale conversation");
  };
  if (state?.job !== job) {
    if (
      turn
        ? !state ||
          state.job !== turn.parent ||
          state.closed ||
          (mode === "authorize"
            ? state.pause !== "authorization" || !binding.authorized
            : state.pause || state.waiting !== (mode === "refresh"))
        : state
    )
      throw Error("Stale turn");
    const text = question(request);
    if (mode === "ask" && !text)
      return (
        "공개 정보만 문의할 수 있어요. 다음 중 한 가지를 입력해 주세요.\n" +
        topics.join(" · ")
      );
    state ??= {
      revision: 0,
      owner,
      connector: binding.id,
      company: company.identifier,
      endpoint,
      seen: [],
    };
    state.job = job;
    if (state.result || mode !== "refresh") state.reply = "";
    state.result = null;
    state.waiting = true;
    if (mode === "authorize") {
      delete state.pause;
      delete state.scope;
      state.account = binding.authorized.account;
    } else if (mode !== "refresh") {
      state.request = request;
      state.closing = mode === "close";
      state.pending = { id: crypto.randomUUID() };
      if (!state.closing)
        state.pending.message = {
          author: { type: "agent" },
          text,
          ...(state.cursor && { as_of_cursor: state.cursor }),
        };
    }
    await commit();
  }
  const capture = () => {
    if (
      state.pause === "authorization" &&
      !state.closed &&
      !binding.authorized
    ) {
      const need = challenge(env, company, endpoint, state.scope);
      if (need) pause(need);
    }
  };
  if (state.result) {
    capture();
    return state.result;
  }
  const finish = async () => {
    capture();
    const notice =
      (state.pause === "authorization" && binding.authorized
        ? messages.insufficient_scope
        : paused[state.pause]) ??
      (state.closed ? closed : state.waiting ? waiting : null);
    state.result =
      [state.reply, notice].filter(Boolean).join("\n\n") ||
      "기업이 보낸 답변에 표시할 내용이 없어요.";
    await commit();
    return state.result;
  };
  const path = () => endpoint.replace(/\/$/, "") + "/" + state.id;
  const signal = AbortSignal.timeout(35000);
  const call = async (url, options = {}) => {
    const response = await send(url, { signal, ...options });
    const challengeHeader = www(response);
    if (
      response.status === 401 ||
      (response.status === 403 && response.headers.has("WWW-Authenticate"))
    ) {
      if (challengeHeader.error === "invalid_token") {
        await response.body?.cancel();
        throw Error("invalid_token");
      }
      state.scope = challengeHeader.scope;
      await response.body?.cancel();
      state.pause = "authorization";
      return;
    }
    const data = await read(response);
    if (response.status === 403)
      state.pause =
        data.error === "extension_required"
          ? "extension_required"
          : "authorization";
    else if (response.status === 409 && data.error === "conversation_closed")
      state.closed = true;
    else if (
      response.status === 409 &&
      data.error === "direct_conversation_open"
    )
      state.pause = "user_requested";
    else if (response.status === 410 && data.error === "cursor_expired")
      return null;
    else if (response.ok) return data;
    else throw Error("Conversation refused");
  };
  if (service.access === "signed_in" && !binding.authorized) {
    state.pause = "authorization";
    state.scope = readPolicy(env, company, endpoint).join(" ");
  }
  if (state.pause || state.closed || !state.waiting) return finish();
  if (state.pending) {
    hide(state.pending.id);
    const url = state.id
      ? path() + (state.closing ? "/close" : "/messages")
      : endpoint;
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state.pending),
    };
    let result;
    for (let i = 0; i < 2; i++) {
      try {
        result = await call(url, options);
        break;
      } catch (e) {
        if (e.message !== "Poppy transport failed") throw e;
        if (i === 1) return finish();
      }
    }
    if (state.pause || state.closed) return finish();
    if (
      !validId(result?.conversation_id) ||
      (state.id && result.conversation_id !== state.id)
    )
      throw Error("Conversation mismatch");
    state.id = result.conversation_id;
    state.pending = null;
    await commit();
  }
  hide(state.id);
  let recovered = false;
  for (let n = 0; n < 6; n++) {
    const query = new URLSearchParams({ wait: "4" });
    if (state.cursor) {
      hide(state.cursor);
      query.set("cursor", state.cursor);
    }
    let page;
    try {
      page = await call(path() + "/events?" + query);
    } catch (error) {
      if (error.message === "Poppy transport failed") break;
      throw error;
    }
    if (state.pause || state.closed) break;
    if (page === null && state.cursor && !recovered) {
      recovered = true;
      state.cursor = null;
    } else applyPage(state, page, redact, hide);
    await commit();
    if (state.pause || !state.waiting) break;
  }
  return finish();
}

export const conversation = {
  channel: "conversation",
  available: (_env, row) => row.channels.includes("conversation"),
  run,
};
