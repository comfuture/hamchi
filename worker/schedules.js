import { DurableObject } from "cloudflare:workers";
import {
  validateSpec,
  upcoming,
  nextOccurrence,
  maxSchedules,
} from "./schedule-core.js";
import { sendCompletion } from "./fcm.js";
const utf = new TextEncoder();
const decode = new TextDecoder();
const row = "schedule:v1";
export class ScheduleOwner extends DurableObject {
  key() {
    return (this.derivedKey ??= this.deriveKey().catch((error) => {
      this.derivedKey = undefined;
      throw error;
    }));
  }
  async deriveKey() {
    const root = await crypto.subtle.importKey(
      "raw",
      utf.encode(this.env.VAULT_KEY),
      "HKDF",
      false,
      ["deriveKey"],
    );
    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: utf.encode(this.ctx.id.toString()),
        info: utf.encode("hamchi/schedule/v1"),
      },
      root,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }
  async read(tx) {
    const item = await tx.get(row);
    if (!item) return { items: [], operations: [], day: "", runs: 0 };
    const bytes = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: item.iv, additionalData: utf.encode(row) },
      await this.key(),
      item.cipher,
    );
    return JSON.parse(decode.decode(bytes));
  }
  async save(tx, state) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf.encode(row) },
      await this.key(),
      utf.encode(JSON.stringify(state)),
    );
    await tx.put(row, { iv, cipher });
    const next = Math.min(
      ...state.items
        .filter((s) => s.status === "active" || s.pending)
        .map((s) =>
          Math.min(
            s.status === "active" ? (s.nextAt ?? Infinity) : Infinity,
            s.pending?.retryAt ?? Infinity,
          ),
        ),
    );
    if (Number.isFinite(next))
      await tx.setAlarm(Math.max(Date.now() + 100, next));
    else await tx.deleteAlarm();
  }
  async manage(owner, body) {
    if (body.op === "list") await this.reconcile();
    return this.ctx.storage.transaction(async (tx) => {
      const state = await this.read(tx);
      if (state.owner && owner !== state.owner) throw Error("owner");
      state.owner = owner;
      const now = Date.now();
      const view = () => ({
        items: state.items
          .filter((s) => s.status !== "deleted")
          .map(({ pending, ...s }) => ({
            ...s,
            upcoming:
              s.status === "active"
                ? upcoming(s.spec, Math.max(now - 1, s.nextAt - 1), s.remaining)
                : [],
            pending: pending?.id ?? null,
          })),
      });
      if (body.op === "list") {
        if (
          state.items.some((s) => s.status === "active" || s.pending) &&
          (await tx.getAlarm()) === null
        )
          await this.save(tx, state);
        return view();
      }
      if (!["create", "update", "pause", "resume", "delete"].includes(body.op))
        throw Error("operation");
      if (
        typeof body.operationId !== "string" ||
        body.operationId.length < 8 ||
        body.operationId.length > 100
      )
        throw Error("operation id");
      const prior = state.operations.find(
        (value) => value.id === body.operationId,
      );
      if (prior) return { ...view(), changed: prior.changed };
      let changed;
      if (body.op === "create") {
        if (state.items.length >= maxSchedules) throw Error("schedule limit");
        const spec = validateSpec(body.spec, now);
        const nextAt = upcoming(spec, now)[0];
        if (!nextAt) throw Error("no occurrence");
        const id = crypto.randomUUID();
        changed = id;
        state.items.push({
          id,
          revision: 1,
          spec,
          nextAt,
          status: "active",
          remaining: spec.count,
        });
      } else {
        const s = state.items.find((x) => x.id === body.id);
        if (!s || s.status === "deleted" || s.revision !== body.revision)
          throw Error("schedule changed");
        changed = s.id;
        s.revision++;
        // A claimed occurrence is already in flight. Preserve its ledger; do not pretend to cancel.
        if (body.op === "delete") {
          // Hide the schedule immediately, but do not lose a claimed
          // occurrence whose Vault reservation might still need termination.
          if (s.pending?.claimed) {
            s.status = "deleted";
            s.nextAt = null;
          } else state.items = state.items.filter((x) => x !== s);
        } else if (body.op === "pause") {
          s.status = "paused";
          s.nextAt = null;
        } else if (body.op === "resume") {
          const nextAt = upcoming(s.spec, now, s.remaining)[0];
          if (!nextAt) throw Error("no remaining occurrence");
          s.status = "active";
          s.nextAt = nextAt;
        } else {
          const spec = validateSpec(body.spec, now),
            nextAt = upcoming(spec, now)[0];
          if (!nextAt) throw Error("no occurrence");
          Object.assign(s, {
            spec,
            nextAt,
            remaining: spec.count,
            status: "active",
          });
        }
        if (s.pending && !s.pending.claimed) delete s.pending;
      }
      state.operations = [
        { id: body.operationId, changed },
        ...state.operations,
      ].slice(0, 80);
      await this.save(tx, state);
      return { ...view(), changed };
    });
  }
  async alarm() {
    const now = Date.now();
    if (this.env.SCHEDULE_ENABLED !== "enabled") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    try {
      await this.reconcile();
      const queued = await this.ctx.storage.transaction(async (tx) => {
        const state = await this.read(tx);
        if (!state.owner) return [];
        const today = new Date(now).toISOString().slice(0, 10);
        if (state.day !== today) {
          state.day = today;
          state.runs = 0;
        }
        for (const s of state.items) {
          if (s.status !== "active" || s.nextAt > now) continue;
          const due = s.nextAt;
          if (s.remaining !== null) s.remaining--;
          const next = nextOccurrence(s.spec, now);
          s.nextAt = next;
          if (
            next === null ||
            s.remaining === 0 ||
            (s.spec.stopAt !== null && next > s.spec.stopAt)
          ) {
            s.status = "complete";
            s.nextAt = null;
          }
          if (s.pending || s.last?.status === "running") {
            s.lastSkipped = "overlap";
            continue;
          }
          if (now - due > 3600000) {
            s.lastSkipped = "expired";
            continue;
          }
          if (state.runs >= 48) {
            s.lastSkipped = "quota";
            continue;
          }
          state.runs++;
          s.pending = {
            id: crypto.randomUUID(),
            due,
            revision: s.revision,
            retryAt: now,
            attempts: 0,
          };
        }
        const queued = state.items
          .filter((s) => s.pending && s.pending.retryAt <= now)
          .map((s) => ({ owner: state.owner, id: s.id, run: s.pending.id }));
        // Reserve a retry before crossing the DO boundary.
        for (const q of queued) {
          const s = state.items.find((x) => x.id === q.id);
          s.pending.retryAt = now + 30000;
        }
        await this.save(tx, state);
        return queued;
      });
      // Every occurrence has a durable retry reservation; an unexpected
      // dispatch failure must not prevent another due occurrence.
      await Promise.allSettled(queued.map((item) => this.dispatch(item)));
      await this.reconcile();
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + 60000);
    }
  }
  async dispatch({ owner, id, run }) {
    const claim = await this.ctx.storage.transaction(async (tx) => {
      const state = await this.read(tx),
        s = state.items.find((x) => x.id === id);
      if (
        !s ||
        s.pending?.id !== run ||
        (s.pending.revision !== s.revision && !s.pending.claimed)
      )
        return null;
      s.pending.claimed = true;
      // Freeze the claimed input across edits and retries.
      s.pending.spec ??= s.spec;
      s.pending.attempts++;
      await this.save(tx, state);
      return {
        spec: s.pending.spec,
        attempts: s.pending.attempts,
        deleted: s.status === "deleted",
      };
    });
    if (!claim) return;
    // A global disable must be enforced at execution as well as enqueue.
    if (this.env.SCHEDULE_ENABLED !== "enabled") return;
    const vault = this.env.VAULT.getByName(owner);
    let result;
    const finishLaunch = async () => {
      // A lost Workflow response is ambiguous. Do not overwrite progress or a
      // terminal result. Only an untouched Vault reservation may be failed.
      if (await vault.failScheduledLaunch(run)) {
        await sendCompletion(this.env, vault, run, "failed").catch(() => {});
        return "failed";
      }
      return (await vault.taskStatus(run))?.status ?? "failed";
    };
    try {
      if (claim.deleted) {
        result = await finishLaunch();
      } else if (
        !Object.values(JSON.parse(this.env.DEVICE_ALLOWLIST || "{}")).includes(
          owner,
        ) &&
        !(await vault.scheduledPlayAllowed())
      ) {
        result = "blocked";
        if (
          claim.spec.kind === "job" &&
          (await vault.taskStatus(run))?.status === "running"
        )
          result = await finishLaunch();
      } else if (claim.attempts > 6) {
        result = await finishLaunch();
      } else if (claim.spec.kind === "reminder") {
        await vault.taskEvent(run, 0, {
          kind: "user",
          message: claim.spec.goal,
          goal: claim.spec.goal,
        });
        const finished = await vault.taskEvent(
          run,
          1,
          { kind: "answer", message: claim.spec.goal },
          "complete",
        );
        // Notification is optional; the durable answer is authoritative.
        if (finished)
          await sendCompletion(this.env, vault, run, "complete").catch(
            () => {},
          );
        result = "complete";
      } else {
        const prior = await vault.taskStatus(run);
        if (prior && prior.status !== "running") {
          result = prior.status;
        } else if (
          !prior &&
          !(await this.env.VAULT.getByName("budget").allow(
            "scheduled_dispatch",
            240,
          ))
        ) {
          result = "quota";
        } else {
          const allowed = await vault.reserveScheduledJob(run, {
            kind: "user",
            message: claim.spec.goal,
            goal: claim.spec.goal,
            instructions: claim.spec.instructions,
            tableColumns: 3,
          });
          if (!allowed) result = "quota";
          else {
            try {
              await this.env.JOBS.create({
                id: run,
                params: { owner, id: run },
              });
            } catch {
              const instance = await this.env.JOBS.get(run);
              const state = await instance.status();
              if (!state?.status || state.status === "unknown")
                throw Error("launch unknown");
            }
            result = "running";
          }
        }
      }
    } catch {
      if (claim.deleted || claim.attempts >= 6) {
        // If Vault itself is temporarily unavailable, retain the pending
        // occurrence and retry finalization, not a new launch.
        try {
          result = await finishLaunch();
        } catch {}
      }
    }
    await this.ctx.storage.transaction(async (tx) => {
      const state = await this.read(tx),
        s = state.items.find((x) => x.id === id);
      if (!s || s.pending?.id !== run) return;
      if (result) {
        if (s.status === "deleted")
          state.items = state.items.filter((item) => item !== s);
        else {
          s.last = { id: run, due: s.pending.due, status: result };
          delete s.pending;
        }
      } else
        s.pending.retryAt =
          Date.now() + Math.min(3600000, 30000 * 2 ** claim.attempts);
      await this.save(tx, state);
    });
  }
  async reconcile() {
    const state = await this.read(this.ctx.storage);
    if (!state.owner) return;
    const vault = this.env.VAULT.getByName(state.owner);
    for (const s of state.items.filter((x) => x.last?.status === "running")) {
      const status = (await vault.taskStatus(s.last.id))?.status;
      if (status && status !== "running")
        await this.ctx.storage.transaction(async (tx) => {
          const current = await this.read(tx),
            item = current.items.find((x) => x.id === s.id);
          if (item?.last?.id === s.last.id) {
            item.last.status = status;
            await this.save(tx, current);
          }
        });
    }
  }
}
