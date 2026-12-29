import { test } from "node:test";
import assert from "node:assert/strict";
import {
  localToUtc,
  nextOccurrence,
  validateSpec,
  upcoming,
  scheduleIntent,
} from "./schedule-core.js";
import { resolveTime, isScheduleChat } from "./schedule-chat.js";
const now = Date.parse("2026-12-29T07:00:00Z");
const base = {
  kind: "reminder",
  goal: "회의",
  repeat: "daily",
  zone: "Asia/Seoul",
  at: now + 60000,
  hour: 8,
  minute: 0,
  days: [],
};
test("calendar, recurrence, gap and fold", () => {
  const spec = validateSpec(base, now);
  assert.equal(nextOccurrence(spec, now), Date.parse("2026-12-29T23:00:00Z"));
  assert.equal(upcoming(spec, now).length, 3);
  assert.equal(localToUtc([2027, 3, 14, 2, 30], "America/New_York"), null);
  assert.equal(
    localToUtc([2027, 11, 7, 1, 30], "America/New_York"),
    Date.parse("2027-11-07T05:30:00Z"),
  );
  const h = validateSpec({ ...base, repeat: "hourly", at: now + 60000 }, now);
  assert.equal(
    nextOccurrence(h, now + 3600000 + 120000),
    now + 2 * 3600000 + 60000,
  );
  assert.equal(
    upcoming({ ...spec, stopAt: Date.parse("2026-12-30T00:00:00Z") }, now)
      .length,
    1,
  );
});
test("reject invalid time, zone, type, credentials and bare information question", () => {
  for (const changed of [
    { at: now },
    { zone: "bad" },
    { kind: "shell" },
    { hour: 24 },
    { count: -1 },
    { goal: "password 123" },
    { repeat: "weekly", days: [9] },
  ]) {
    assert.throws(() => validateSpec({ ...base, ...changed }, now));
  }
  assert.equal(scheduleIntent.test("오늘 예보를 알려 줘"), false);
  assert.equal(scheduleIntent.test("10분 뒤에 알려줘"), true);
});

test("parser resolves relative time and recurring calendar server-side", () => {
  assert.equal(
    resolveTime({ ...base, delayMinutes: 10 }, now).at,
    now + 600000,
  );
  assert.equal(
    resolveTime({ ...base, localDate: "2026-12-30T08:00" }, now).at,
    Date.parse("2026-12-29T23:00:00Z"),
  );
  assert.equal(
    resolveTime({ ...base, localDate: null, delayMinutes: null }, now).at,
    Date.parse("2026-12-29T23:00:00Z"),
  );
});

test("explicit future recurring start beyond the next week is supported", () => {
  const at = Date.parse("2027-02-01T23:00:00Z");
  const s = validateSpec({ ...base, at, instructions: "not persisted" }, now);
  assert.equal(nextOccurrence(s, now), at);
  assert.equal(s.instructions, "");
  assert.equal(s.contextSavedAt, now);
});

test("malformed chat envelopes and schedules fail closed before mutation", () => {
  for (const body of [
    null,
    {},
    { agent: true },
    { agent: true, messages: null },
    { agent: true, messages: {} },
    { agent: true, messages: [null] },
    { agent: true, messages: [{ role: "user", content: {} }] },
  ])
    assert.equal(isScheduleChat(body), false);
  assert.equal(
    isScheduleChat({
      agent: true,
      messages: [{ role: "user", content: "10분 뒤에 알려줘" }],
    }),
    true,
  );
  for (const changed of [
    { zone: "not-a-zone" },
    { zone: undefined },
    { hour: 24 },
    { repeat: "weekly", days: null },
    { localDate: "bad" },
    { delayMinutes: -1 },
    { localDate: "2027-02-30T08:00" },
  ]) {
    const result = resolveTime({ ...base, ...changed }, now);
    assert.throws(() => validateSpec(result, now));
  }
});

test("weekly DST gap skips a week without losing the surrounding runs", () => {
  const first = Date.parse("2027-03-07T07:30:00Z");
  const spec = validateSpec(
    {
      ...base,
      zone: "America/New_York",
      repeat: "weekly",
      days: [0],
      hour: 2,
      minute: 30,
      at: first,
    },
    now,
  );
  assert.equal(nextOccurrence(spec, first), Date.parse("2027-03-21T06:30:00Z"));
  assert.deepEqual(upcoming(spec, first - 1), [
    first,
    Date.parse("2027-03-21T06:30:00Z"),
    Date.parse("2027-03-28T06:30:00Z"),
  ]);
});
