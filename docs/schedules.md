# Server-side scheduled tasks (pilot)

Hamchi can create, list, edit, pause, resume and delete reminders or
public-information research schedules in text chat, voice calls and the
reservation screen. The owner can close their app after creating a schedule:
a SQLite-backed Durable Object per owner stores encrypted schedule state and
sets its next alarm. There is no polling worker or app timer.

Examples (Korean chat):

- "10분 뒤에 물 마시라고 알려줘" — a one-time reminder.
- "매일 오전 8시에 서울 날씨를 조사해 줘" — recurring public research.
- "예약 작업 목록 보여줘", "서울 날씨 예약을 오전 9시로 바꿔줘",
  "서울 날씨 예약 일시정지", "서울 날씨 예약 다시 시작", "서울 날씨 예약 삭제".

The supported recurrence vocabulary is once, hourly, daily and weekly. Use an
explicit IANA timezone when the schedule should not run in Asia/Seoul (the
default). Daily/weekly runs follow local time. Nonexistent spring-forward
times are skipped; duplicated fall-back times run only once. Relative delays
are resolved by the server. This is not a general-purpose cron interface.

## Runtime and guardrails

* The authenticated owner owns all schedule IDs. Revision checks and operation
  IDs protect against conflicting edits and duplicate requests. A pending run
  is persisted before dispatch; a stable occurrence ID is reused on retries.
* A missed occurrence over one hour old is skipped rather than replaying the
  backlog. Jobs do not overlap; pausing/deleting prevents future launches but
  does not promise to cancel a run already claimed. Deleting a schedule hides it immediately and retains only a bounded pending cleanup record until an unconfirmed launch is finalized. Job results can be read
  in the existing task archive. Push delivery uses the existing optional FCM
  completion path; the saved result is authoritative.
* The reminder path produces a durable task result without a model, Workflow
  or connector call. Public research jobs use the existing JOBS Workflow and
  Vault task history, without passing enrolled connector credentials. The
  job planner's existing public-data-only restrictions still apply.
* Pilot ceilings: 10 schedules per owner, 48 due occurrences per UTC day,
  5 scheduled jobs per owner/day inside the existing 10 job/day budget, and
  240 global scheduled job starts/day. Authenticated schedule requests also
  use the existing route budget mechanism. These are service policy, not
  Cloudflare's quota. No lower-level arbitrary connector mutation or periodic
  private-account polling is supported in this pilot.

## Cloudflare cost and rollout

A raw SQLite DO alarm is sufficient: one DO per active owner, one next alarm
per DO and no standing compute. We chose raw DO alarms for the existing
Vault/Workflow architecture rather than bringing in the Agents SDK; its
composable Scheduler also uses DO infrastructure, but would introduce another
scheduler state/retry layer. The underlying [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
still applies: check account-wide request, duration, SQL storage/read/write
quotas and rates before enabling at scale. Free includes 100k requests/day,
100k row writes/day and 13k GB-s/day DO duration; idle eligible DOs do not incur
duration charge. Alarm invocations are counted, and setting alarms consumes
a storage row write. Existing Workflow and model costs are additional for
research jobs; the reminder path avoids them. Migration to the Agents SDK or
a long-running DO task engine is separate work (#35).

The `SCHEDULES` binding and SQLite migration are included. The feature is
**off unless SCHEDULE_ENABLED=enabled**; no background jobs are launched when
disabled. Reopening the schedule list after reenabling re-arms an owner whose
alarm was cleared. Set the feature flag only in a chosen pilot environment.
No production flag, migration or deployment is made by this change.

Local acceptance uses an actual Miniflare/workerd SQLite DO alarm with the
actual Vault in a test harness. It verifies that an idle app is not needed,
duplicate create uses one ID, owner data is isolated, and exhausted launch
retries fail the untouched Vault reservation without overriding progressed work. Live Cloudflare/FCM delivery,
production Workflow dispatch and native handset testing are separate rollout
gates, not proven by the local fixture.
