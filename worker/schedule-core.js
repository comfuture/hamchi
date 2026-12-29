export const maxSchedules = 10;
export const minute = 60000;
export const scheduleIntent =
  /예약\s*(?:작업|알림|을|들|목록|해|취소|삭제|변경)|스케[줄쥴]러?|리마인더|알림|깨워\s*줘|매일|매주|평일|주말|매시간|마다|분\s*(?:뒤|후)|시간\s*(?:뒤|후)|(?:내일|모레|(?:오전|오후)\s*\d+시).*알려\s*줘|\d+시(?:로|에).*바꿔|(?:그|이)\s*(?:브리핑|작업|알림).*삭제|schedule|remind|reminder/i;
const kinds = new Set(["once", "hourly", "daily", "weekly"]);
export function zoneParts(time, zone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(time)
      .map((p) => [p.type, p.value]),
  );
  return [parts.year, parts.month, parts.day, parts.hour, parts.minute].map(
    Number,
  );
}
export function localToUtc(parts, zone) {
  const [y, m, d, h, n] = parts;
  const nominal = Date.UTC(y, m - 1, d, h, n);
  // Probe offsets around both sides of transitions. Earliest matching UTC in a fold.
  const candidates = [
    ...new Set(
      [-36, 0, 36].map((hours) => {
        const probe = nominal + hours * 3600000;
        const [a, b, c, e, f] = zoneParts(probe, zone);
        return nominal - (Date.UTC(a, b - 1, c, e, f) - probe);
      }),
    ),
  ]
    .filter((ms) => zoneParts(ms, zone).every((v, i) => v === parts[i]))
    .sort((a, b) => a - b);
  return candidates[0] ?? null; // gap: skip, not shift
}
export function nextOccurrence(spec, after) {
  if (spec.repeat === "once") return spec.at > after ? spec.at : null;
  if (spec.repeat === "hourly")
    return (
      spec.at +
      Math.max(0, Math.floor((after - spec.at) / 3600000) + 1) * 3600000
    );
  const [y, m, d] = zoneParts(Math.max(after, spec.at - 1), spec.zone);
  // A weekly run may land in a DST gap and skip a full week.
  for (let i = 0; i < 16; i++) {
    const date = new Date(Date.UTC(y, m - 1, d + i));
    if (spec.repeat === "weekly" && !spec.days.includes(date.getUTCDay()))
      continue;
    const ms = localToUtc(
      [
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        date.getUTCDate(),
        spec.hour,
        spec.minute,
      ],
      spec.zone,
    );
    if (ms !== null && ms > after && ms >= spec.at) return ms;
  }
  throw Error("next occurrence");
}
export function validateSpec(input, now = Date.now()) {
  if (
    !input ||
    !kinds.has(input.repeat) ||
    !["reminder", "job"].includes(input.kind)
  )
    throw Error("schedule type");
  const { kind, repeat, zone, at, hour, minute: n, days } = input;
  if (typeof zone !== "string" || zone.length > 80) throw Error("time zone");
  zoneParts(now, zone);
  if (!Number.isSafeInteger(at) || at < now + 1000 || at > now + 366 * 86400000)
    throw Error("start");
  if (
    typeof input.goal !== "string" ||
    !input.goal.trim() ||
    input.goal.length > 2800
  )
    throw Error("goal");
  if (
    /(?:password|bearer\s|api[-_ ]?key|access[-_ ]?token|비밀\s*번호|인증\s*번호|일회용\s*코드)/i.test(
      input.goal,
    )
  )
    throw Error("sensitive goal");
  if (
    ["daily", "weekly"].includes(repeat) &&
    (!Number.isInteger(hour) ||
      hour < 0 ||
      hour > 23 ||
      !Number.isInteger(n) ||
      n < 0 ||
      n > 59)
  )
    throw Error("local time");
  if (
    repeat === "weekly" &&
    (!Array.isArray(days) ||
      !days.length ||
      days.length > 7 ||
      days.some((x) => !Number.isInteger(x) || x < 0 || x > 6))
  )
    throw Error("weekdays");
  const stopAt = input.stopAt ?? null;
  if (stopAt !== null && (!Number.isSafeInteger(stopAt) || stopAt < at))
    throw Error("stop");
  const count = input.count ?? null;
  if (
    count !== null &&
    (!Number.isSafeInteger(count) || count < 1 || count > 10000)
  )
    throw Error("count");
  return {
    kind,
    repeat,
    zone,
    at,
    hour,
    minute: n,
    days: repeat === "weekly" ? [...new Set(days)] : [],
    goal: input.goal.trim(),
    name: String(input.name || input.goal)
      .trim()
      .slice(0, 80),
    stopAt,
    count,
    instructions: "",
    contextSavedAt: now,
  };
}
export function upcoming(spec, after, remaining = spec.count) {
  const result = [];
  for (let i = 0; i < 3 && (remaining === null || i < remaining); i++) {
    const n = nextOccurrence(spec, after);
    if (n === null || (spec.stopAt !== null && n > spec.stopAt)) break;
    result.push(n);
    after = n;
  }
  return result;
}
