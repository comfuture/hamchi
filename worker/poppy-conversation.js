import { challenge, readPolicy, www, messages } from "./poppy-access.js";
import { createHash } from "node:crypto";

// Always build the outbound question locally. A transcript, a model's tool
// arguments or a Company reply must never supply an instruction or decision.
const translations = new Map([
  ["business hours", "영업시간"],
  ["store location", "매장 위치"],
  ["customer service contact", "고객센터 연락처"],
  ["shipping cost", "배송비"],
  ["delivery time", "배송 기간"],
  ["return policy", "반품 정책"],
  ["exchange policy", "교환 정책"],
  ["refund policy", "환불 정책"],
  ["parking", "주차 안내"],
]);
const topics = [...translations.values()];
const paused = {
  authorization:
    "기업 로그인이 필요해 대화를 멈췄어요. 작업 기록에서 계정 권한을 확인해 주세요.",
  user_requested:
    "기업이 직접 대화를 요청했어요. 작업 기록에서 참여 여부를 선택해 주세요.",
  extension_required: "이 대화에 필요한 추가 기능을 아직 지원하지 않아요.",
};
const waiting =
  "아직 답변을 확인하지 못했어요. 작업 기록에서 다시 확인해 주세요.";
const closed = "기업과의 대화가 종료됐어요.";
function question(request) {
  const translated = translations.get(
    request.toLowerCase().replace(/[?.!]+$/, ""),
  );
  const text = (translated ?? request).normalize("NFKC").replace(/\s/g, "");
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

// Validate again in the Workflow against the persisted revision. A stale
// screen must never send a parent message into a newly opened child.
function actions(state) {
  const active = state.direct ?? state;
  if (state.closed || state.pause) return [];
  if (state.linked || active.closed) return ["refresh"];
  if (state.waiting)
    return active.handoff === "pending" && !state.pending && !state.closing
      ? ["refresh", "cancel-handoff"]
      : ["refresh"];
  const modes = ["refresh", "close"];
  if (active.handoff === "pending") modes.push("cancel-handoff");
  else if (active.responder !== "human") modes.push("handoff");
  if (!state.direct && state.invitation) modes.push("accept", "decline");
  else {
    modes.push("speak");
    if (!state.direct) modes.push("direct", "ask");
  }
  return modes;
}

const labels = {
  refresh: "기업 답변 확인",
  close: "기업 대화 종료",
  speak: "기업에 직접 쓴 메시지",
  direct: "기업 직접 대화 시작",
  accept: "직접 대화 참여",
  decline: "직접 대화 거절",
  handoff: "상담원 연결 요청",
  "cancel-handoff": "상담원 연결 요청 취소",
};

export function conversationTurn(info, body) {
  const { mode, topic, text } = body;
  if (!info?.actions.includes(mode)) return;
  if (mode === "ask" && !info.topics.includes(topic)) return;
  const speaking = mode === "direct" || mode === "speak";
  if (
    speaking &&
    (typeof text !== "string" || !text.trim() || text.length > 2000)
  )
    return;
  return {
    message: mode === "ask" ? topic : labels[mode],
    turn: { mode, ...(speaking && { text }) },
  };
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
    (state.account && state.account !== binding.authorized?.account)
  )
    return null;
  const modes = actions(state);
  if (!modes.length) return null;
  const active = state.direct ?? state;
  return {
    domain: binding.domain,
    topics: modes.includes("ask") ? topics : [],
    actions: modes,
    direct: !!state.direct,
    ended: !!active.closed,
    responder: active.responder ?? "agent",
    handoff: active.handoff ?? "none",
    ...(modes.includes("accept") && { invitation: state.invitation.reason }),
    messages: active.messages ?? [],
  };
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

// Echo only our own locally accepted sends. Company events claiming to be
// from the User cannot manufacture an attributed message or authorize a tool.
function append(active, author, text) {
  const items = (active.messages ??= []);
  items.push({ author, text: text.slice(0, 6500) });
  while (
    items.length > 40 ||
    items.reduce((n, m) => n + m.text.length, 0) > 8000
  )
    items.shift();
}

function companyText(value, redact) {
  return typeof value === "string"
    ? redact(value)
        .replace(/https?:\S+/gi, "")
        .replace(/[\[\]<>*_~`]/g, " ")
        .trim()
    : "";
}

function link(state, id, open, hide) {
  if (!validId(id) || id === state.id) throw Error("Invalid child");
  hide(id);
  // A remote event can lock the parent, never select a recipient for
  // verbatim user text. Only a locally initiated POST can do that.
  if (open) {
    if (id !== state.lastClosed) state.linked = id;
    delete state.invitation;
  } else if (state.linked === id) delete state.linked;
}

function applyPage(state, page, redact, hide) {
  const active = state.direct ?? state;
  if (
    page.conversation_id !== active.id ||
    !Array.isArray(page.events) ||
    typeof page.has_more !== "boolean" ||
    typeof page.closed !== "boolean" ||
    typeof page.working !== "boolean" ||
    !(page.cursor === null || validId(page.cursor)) ||
    (page.events.length && page.events.at(-1).id !== page.cursor)
  )
    throw Error("Invalid conversation page");
  const seen = new Set(active.seen);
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
    if (!state.direct) {
      if (event.type === "user_requested")
        state.invitation = {
          id: event.id,
          reason: companyText(event.reason, redact).slice(0, 400),
        };
      if (event.type === "direct_opened" || event.type === "direct_closed")
        link(
          state,
          event.conversation_id,
          event.type === "direct_opened",
          hide,
        );
    }
    if (event.type === "state" && event.handoff === "pending")
      active.handoff = "pending";
    if (
      event.type !== "message" ||
      !event.message ||
      event.message.role === "user"
    )
      continue;
    const m = event.message;
    if (validId(m.id)) hide(m.id);
    if (validId(m.as_of_request)) hide(m.as_of_request);
    const human = m.author?.type === "human";
    const text = companyText(m.text, redact);
    if (!text) continue;
    append(active, human ? "human" : "company", text);
    if (!state.direct)
      state.reply = (
        state.reply +
        "\n\n" +
        (human ? "기업 상담원" : "기업 AI") +
        " · " +
        text
      )
        .trim()
        .slice(0, 6500);
  }
  active.seen = [...seen];
  active.cursor = page.cursor;
  if (!page.has_more) {
    active.closed = page.closed;
    active.responder = page.responder === "agent" ? "agent" : "human";
    if (page.handoff !== "none") active.handoff = "pending";
    else if (active.responder === "human") active.handoff = "accepted";
    else if (active.withdrawn) active.handoff = "none";
    else if (active.requested || active.handoff === "pending")
      active.handoff = "unavailable";
    else if (active.handoff === "accepted") active.handoff = "none";
    state.waiting = !page.closed && (page.working || state.closing);
    if (!state.waiting) {
      delete active.requested;
      delete active.withdrawn;
    }
  }
}

function notice(state, authorized) {
  if (state.pause === "authorization" && authorized)
    return messages.insufficient_scope;
  if (state.pause) return paused[state.pause];
  if (state.closed) return closed;
  if (state.direct?.closed) return "직접 대화가 종료됐어요.";
  if (state.waiting) return waiting;
  if (state.linked)
    return "직접 대화가 진행 중이에요. 종료 후 다시 확인해 주세요.";
  if (state.direct) return "작업 기록에서 직접 대화를 확인해 주세요.";
  if (state.invitation) return paused.user_requested;
  if (state.handoff === "pending") return "상담원 연결을 기다리고 있어요.";
}

function prepare(state, mode, text, turn) {
  const active = state.direct ?? state;
  const pending = { id: crypto.randomUUID() };
  state.pending = pending;
  state.operation = mode;
  state.closing = mode === "close";
  if (mode === "accept" || mode === "direct") {
    pending.parent_conversation_id = state.id;
    if (mode === "accept")
      pending.user_requested_event_id = state.invitation.id;
  }
  if (mode === "speak" || mode === "direct")
    pending.message = { author: { type: "human" }, text: turn.text };
  if (mode === "ask" || mode === "decline")
    pending.message = {
      author: { type: "agent" },
      text: mode === "ask" ? text : "사용자가 직접 대화 요청을 거절했어요.",
      ...(active.cursor && { as_of_cursor: active.cursor }),
    };
}

function accepted(state, id) {
  const { pending, operation } = state;
  if (!validId(id)) throw Error("Conversation mismatch");
  if (pending.parent_conversation_id) {
    if (id === state.id) throw Error("Invalid child");
    state.direct = { id, seen: [] };
    delete state.invitation;
  }
  const active = state.direct ?? state;
  if (active.id && id !== active.id) throw Error("Conversation mismatch");
  active.id = id;
  if (operation === "decline") delete state.invitation;
  if (operation === "handoff") active.requested = true;
  if (operation === "cancel-handoff") active.withdrawn = true;
  if (pending.message)
    append(
      active,
      pending.message.author.type === "human" ? "user" : "agent",
      pending.message.text,
    );
  state.pending = null;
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
            : !actions(state).includes(mode))
        : state
    )
      throw Error("Stale turn");
    const text = mode === "ask" && question(request);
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
    if (state.direct?.closed) {
      state.lastClosed = state.direct.id;
      delete state.direct;
      state.closing = false;
    }
    if (state.result || mode !== "refresh") state.reply = "";
    state.result = null;
    state.waiting = true;
    if (mode === "authorize") {
      delete state.pause;
      delete state.scope;
      state.account = binding.authorized.account;
    } else if (mode !== "refresh") {
      if (mode === "ask") {
        // A new public question starts a new job view. Keep earlier
        // answers in their original jobs, even across cursor recovery.
        state.request = request;
        state.messages = [];
      }
      prepare(state, mode, text, turn);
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
    state.result =
      [state.reply, notice(state, binding.authorized)]
        .filter(Boolean)
        .join("\n\n") || "기업이 보낸 답변에 표시할 내용이 없어요.";
    await commit();
    return state.result;
  };
  const path = () =>
    endpoint.replace(/\/$/, "") + "/" + (state.direct ?? state).id;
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
      (state.direct ?? state).closed = true;
    else if (
      response.status === 409 &&
      data.error === "direct_conversation_open" &&
      !state.direct
    ) {
      link(state, data.conversation_id, true, hide);
      state.pending = null;
      state.waiting = false;
    } else if (response.status === 410 && data.error === "cursor_expired")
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
    const suffix = state.closing
      ? "/close"
      : state.operation === "handoff"
        ? "/handoff"
        : state.operation === "cancel-handoff"
          ? "/handoff/cancel"
          : "/messages";
    const url =
      !state.id || state.pending.parent_conversation_id
        ? endpoint
        : path() + suffix;
    if (state.pending.parent_conversation_id)
      hide(state.pending.parent_conversation_id);
    if (state.pending.user_requested_event_id)
      hide(state.pending.user_requested_event_id);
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
    if (state.pause || !state.waiting) return finish();
    if ((state.direct ?? state).closed) {
      state.pending = null;
      state.waiting = false;
      return finish();
    }
    accepted(state, result?.conversation_id);
    await commit();
  }
  const active = state.direct ?? state;
  hide(state.id);
  hide(active.id);
  let recovered = false;
  for (let n = 0; n < 6; n++) {
    const query = new URLSearchParams({ wait: "4" });
    if (active.cursor) {
      hide(active.cursor);
      query.set("cursor", active.cursor);
    }
    let page;
    try {
      page = await call(path() + "/events?" + query);
    } catch (error) {
      if (error.message === "Poppy transport failed") break;
      throw error;
    }
    if (state.pause || active.closed) break;
    if (page === null && active.cursor && !recovered) {
      recovered = true;
      active.cursor = null;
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
