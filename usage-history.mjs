import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { calendar, readJSON, writeJSON } from "./storage.mjs";

// Billing timestamps use +08:00; the scheduler can have a different time zone.
export const billingTimezone = "Asia/Shanghai";
const dayMs = 86400_000;
const dateStamp = d => /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(d + "T00:00:00Z") : NaN;
export const dayRange = (start, end) => {
  const first = dateStamp(start), last = dateStamp(end), n = (last - first) / dayMs + 1;
  if (!(n > 0 && n <= 366) || ![first, last].every((t, i) => new Date(t).toISOString().slice(0, 10) === [start, end][i]))
    throw new Error("请选择有效的时间范围（每次最多回填 366 天）");
  return Array.from({ length: n }, (_, i) => new Date(first + i * dayMs).toISOString().slice(0, 10));
};
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const profile = (config, login) => hash([config.magpieDir, login.realm, login.key, login.id, login.auth.domain, login.auth.enterpriseId]);

// Project before writing or publishing: no raw account namespace, token,
// request ID, payload, proxy, client history or request-level data is kept.
function project(item, source) {
  const ok = Number.isFinite(item.credit) && Number.isSafeInteger(item.count) && item.count >= 0;
  if (!ok) return {};
  return { credit: item.credit, count: item.count, source,
    ...(Number.isSafeInteger(item.charges) && item.charges >= 0 ? { charges: item.charges } : {}),
    ...(Array.isArray(item.models) ? { models: item.models.flatMap(m => typeof m.model === "string" && m.model.length <= 160 &&
      Number.isFinite(m.credit) && Number.isSafeInteger(m.count) && m.count >= 0 ? [{ model: m.model, credit: m.credit, count: m.count }] : []) } : {}) };
}

// Missing units are compatible with the live meter, but not proof of credits.
// Keep only hashed, account-scoped grant signatures and multiplicities for
// pending observations. A shorter list or an equal amount at a different time
// cannot classify the missing units; additional distinct grants are allowed.
const grantSums = () => ({ credits: 0, points: 0, unknown: 0, evidence: new Map() });
const groupSize = item => item.credit + item.point + item.unknown;
function matchingGroup(old, current) {
  return current && !current.unknown && current.credit >= old.credit && current.point >= old.point && groupSize(current) === groupSize(old);
}
function resolvedGain(pending, evidence) {
  if (!pending.evidence || !pending.required) return;
  for (const [key, old] of Object.entries(pending.required)) {
    if (!matchingGroup(old, evidence.get(key))) return;
  }
  let credits = 0;
  for (const [key, old] of Object.entries(pending.evidence)) {
    const item = evidence.get(key);
    if (!matchingGroup(old, item)) return;
    credits += item.credit * item.cents;
  }
  return credits / 100;
}
function pendingGain(prior, original, evidence) {
  // Preserve the actual highest compatibility observation for the audit, and
  // do not forget other unknown grants seen while the day is pending.
  const required = { ...prior?.required };
  const snapshot = {};
  for (const [key, { credit, point, unknown }] of evidence) {
    const item = { credit, point, unknown };
    snapshot[key] = item;
    if (unknown && (!required[key] || groupSize(item) > groupSize(required[key]))) required[key] = item;
  }
  return { ...(prior && prior.original >= original ? { original: prior.original, evidence: prior.evidence }
    : { original, evidence: snapshot }), required };
}

export class UsageHistory {
  constructor(dir) {
    this.file = join(dir, "usage-history.json");
    let data = {};
    const exists = existsSync(this.file);
    try { if (exists) data = readJSON(this.file); }
    catch { this.readOnly = true; } // Leave the original alone if it cannot be read.
    if (exists && (data?.version !== 1 || !data.accounts || typeof data.accounts !== "object" || Array.isArray(data.accounts)))
      this.readOnly = true;
    this.rows = this.readOnly ? {} : data.accounts ?? {};
    this.dirty = false;
  }
  read(config, account) { return this.rows[profile(config, account)] || {}; }
  observe(config, account, { days, grants, stamp, source = "live" }) {
    const key = profile(config, account), old = this.rows[key] || {};
    let next;
    const put = (date, part) => {
      const previous = (next || old)[date];
      const value = { ...previous, ...part };
      if (JSON.stringify(previous) === JSON.stringify(value)) return;
      next ??= { ...old };
      next[date] = value;
    };
    for (const item of days || []) {
      if (!Number.isFinite(dateStamp(item.date)) || (source === "backfill" && old[item.date]?.credit != null)) continue;
      const value = project(item, source);
      if (Number.isFinite(value.credit)) put(item.date, value);
    }
    if (source !== "backfill" && !account.enterprise && Array.isArray(grants) && stamp) {
      const now = new Date(stamp);
      const dates = dayRange(calendar(new Date(+now - 6 * dayMs), billingTimezone).day, calendar(now, billingTimezone).day);
      // A live refresh covers seven days. Older rows from the same response
      // can explain an archived total, but do not establish new history.
      const sums = new Map(dates.map(date => [date, grantSums()]));
      for (const item of grants) {
        if (!Number.isFinite(item.at) || !Number.isFinite(item.credit) || item.credit <= 0) continue;
        const date = calendar(new Date(item.at), billingTimezone).day;
        if (!sums.has(date)) {
          if (date >= dates[0] || !Number.isFinite(old[date]?.gained)) continue;
          sums.set(date, grantSums());
        }
        const sum = sums.get(date);
        const cents = Math.round(item.credit * 100);
        const unit = item.unit === "point" ? "point" : item.unit === "unknown" ? "unknown" : "credit";
        if (unit === "unknown") sum.unknown += cents;
        sum[unit === "point" ? "points" : "credits"] += cents;
        const signature = hash([key, item.at, cents]);
        const entry = sum.evidence.get(signature) || { cents, credit: 0, point: 0, unknown: 0 };
        entry[unit]++;
        sum.evidence.set(signature, entry);
      }
      for (const [date, { credits, points, unknown, evidence }] of sums) {
        const prior = old[date], recent = date >= dates[0];
        const verified = Number.isFinite(prior?.gained) && prior.gained === prior.creditUnitsGained;
        const gained = credits / 100, explicit = (credits - unknown) / 100;
        const pending = verified && prior.gainPending;
        const hold = previous => pendingGain(previous, gained, evidence);
        if (pending) {
          const counted = resolvedGain(pending, evidence);
          const resolved = counted != null;
          const total = recent || resolved ? Math.max(prior.gained, explicit) : prior.gained;
          // Never subtract an already explicitly observed credit, including
          // credits found in a different, partial response. Preserve the old
          // review if this day was previously reconciled by the legacy path.
          if (resolved) {
            const status = pending.original === counted ? "match" : "points";
            put(date, { gained: total, creditUnitsGained: total,
              gainPending: recent && unknown ? hold() : undefined,
              gainReview: prior.gainReview || { original: pending.original, status, counted } });
          } else if (recent && (total > prior.gained || unknown)) {
            put(date, { gained: total, creditUnitsGained: total,
              gainPending: unknown ? hold(pending) : pending });
          }
          continue;
        }
        // Keep fresh compatibility amounts separate from the explicit floor.
        // Do not turn a previously unresolved legacy total into a new record.
        if (unknown && (verified || !(prior?.gained > 0))) {
          if (verified && prior.gainReview?.status === "mismatch") continue;
          if (!recent) continue;
          const total = Math.max(verified ? prior.gained : 0, explicit);
          // A partial response may be smaller than the confirmed floor yet
          // still contain an unknown grant that must stay pending.
          put(date, { gained: total, creditUnitsGained: total, gainPending: hold() });
          continue;
        }
        // A later refresh can add today's earnings without changing what the
        // archived amount proved. A partial package list must not shrink it.
        if (verified && prior.gainReview?.status !== "mismatch") {
          if (recent && gained > prior.gained) put(date, { gained, creditUnitsGained: gained });
          continue;
        }
        const original = verified ? prior.gainReview.original : prior?.gained;
        if (original > 0) {
          // Missing units are compatible with the live meter, not proof about an old total.
          if (unknown || !(credits + points)) continue;
          const cents = Math.round(original * 100);
          const status = cents === credits ? "match" : cents === credits + points ? "points" : "mismatch";
          const gainReview = { original, status };
          if (status === "mismatch" && (!recent || !credits || (verified && gained < prior.gained))) {
            if (!verified) put(date, { gainReview });
            continue;
          }
          // A shorter response may explain the old amount without including
          // later credits already seen that day. Never add the two totals.
          const total = verified ? Math.max(prior.gained, gained) : gained;
          put(date, { gained: total, creditUnitsGained: total, ...(prior?.gainPending ? { gainPending: undefined } : {}), gainReview: { ...gainReview, counted: gained } });
        } else if (recent) {
          put(date, { gained, creditUnitsGained: gained, ...(prior?.gainPending ? { gainPending: undefined } : {}), ...(prior?.gainReview ? { gainReview: undefined } : {}) });
        }
      }
    }
    if (!next) return;
    this.rows[key] = next;
    this.dirty = true;
  }
  flush() {
    if (!this.dirty || this.readOnly) return;
    writeJSON(this.file, { version: 1, accounts: this.rows });
    this.dirty = false;
  }
  public(config, logins) {
    return Object.fromEntries(logins.map(a => [a.id, {
      days: Object.fromEntries(Object.entries(this.read(config, a)).map(([date, row]) => {
        const { gained, creditUnitsGained, gainReview, gainPending, ...rest } = row ?? {};
        if (!Number.isFinite(gained)) return [date, rest];
        // A downgrade may rewrite gained while keeping newer, unknown fields.
        if (gained === creditUnitsGained) {
          if (gainPending) return [date, { ...rest, ...(gained > 0 ? { gained } : {}), legacyGained: gainPending.original }];
          return [date, { ...rest, gained, ...(gainReview ? { gainReview } : {}) }];
        }
        const mismatch = gainReview?.status === "mismatch" && gainReview.original === gained && gainReview.counted == null;
        return [date, { ...rest, legacyGained: gained, ...(mismatch ? { gainReview } : {}) }];
      })),
      ...(a.enterprise ? { team: hash([a.realm, a.auth.enterpriseId || a.id]) } : {})
    }]));
  }
}

// Group only missing closed days. Keeping the windows bounded matches the
// meter's page size and lets successful windows survive a later error.
export function missingWindows(archive, days, size = 30) {
  const windows = [];
  let batch = [];
  for (const day of days) {
    if (Number.isFinite(archive[day]?.credit)) {
      if (batch.length) windows.push(batch);
      batch = [];
    } else {
      batch.push(day);
      if (batch.length === size) { windows.push(batch); batch = []; }
    }
  }
  if (batch.length) windows.push(batch);
  return windows;
}
