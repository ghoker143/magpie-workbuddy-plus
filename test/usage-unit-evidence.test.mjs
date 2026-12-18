import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { summarize } from "../board.mjs";
import { dayRange, UsageHistory } from "../usage-history.mjs";

const config = { magpieDir: "/isolated/fake", timezone: "America/Los_Angeles" };
const person = { id: "cn:fixture", realm: "cn", key: "fake-key", auth: { domain: "fake-domain", access: "fake-access" } };
const date = "2026-12-18", stamp = date + "T12:00:00+08:00";
const pack = (at, credit, unit, origin) => ({ CycleStartTime: at, CapacitySizePrecise: credit, CapacityRemain: credit, CapacityUnit: unit, OriginUnit: origin });
const c = pack(date + " 01:00:00", 500, "credits");
const u = pack(date + " 02:00:00", 15000, "");
const p = { ...u, CapacityUnit: " POINTS " };
const extra = pack(date + " 03:00:00", 80, "credit");
const directory = t => { const dir = mkdtempSync(join(tmpdir(), "wb-unit-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const refresh = (h, rows, at = stamp, a = person) => {
  const board = summarize(rows, Date.parse(at));
  h.observe(config, a, { grants: board.archiveGrants, stamp: at });
  return board;
};
const view = (h, a = person) => ({ usageHistory: h.public(config, [a]) });
const row = (h, day = date, a = person) => view(h, a).usageHistory[a.id].days[day];
const month = (h, from = "2026-12-01", to = "2026-12-31", a = person) => {
  const sandbox = { document: { addEventListener() {} } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  return sandbox.WBUsage.stats(view(h, a), a, dayRange(from, to));
};

test("unknown unit in a new archive is not confirmed; explicit evidence survives restart and updates monthly totals", t => {
  const dir = directory(t);
  let h = new UsageHistory(dir);
  const first = refresh(h, [c, u]);
  assert.equal(first.balance, 15500, "live compatibility remains unchanged");
  assert.deepEqual(first.archiveGrants.map(g => g.unit), ["credit", "unknown"]);
  h.flush();
  h = new UsageHistory(dir);
  const second = refresh(h, [c, p]);
  assert.equal(second.balance, 500);
  assert.equal(row(h).gained, 500);
  assert.equal(row(h).legacyGained, undefined);
  assert.deepEqual(row(h).gainReview, { original: 15500, status: "points", counted: 500 });
  assert.equal(month(h).gained, 500);
  h.flush();
  assert.deepEqual(row(new UsageHistory(dir)), row(h));
});

test("pending compatibility receipts are separate from confirmed earnings and survive incomplete reads", t => {
  const dir = directory(t);
  let h = new UsageHistory(dir);
  refresh(h, [c, u]);
  assert.equal(row(h).gained, 500);
  assert.equal(row(h).legacyGained, 15500);
  assert.equal(month(h).pendingGainDays, 1);
  assert.equal(month(h).gained, 500);
  h.flush(); h = new UsageHistory(dir);
  refresh(h, [c]);
  assert.equal(row(h).legacyGained, 15500);
  refresh(h, [p]);
  assert.equal(row(h).gained, 500);
  assert.equal(row(h).legacyGained, 15500);
  refresh(h, []);
  h.observe(config, person, { stamp, days: [{ date, credit: 12.5, count: 2 }] });
  h.observe(config, person, { stamp, grants: summarize([c, p], Date.parse(stamp)).archiveGrants, source: "backfill" });
  assert.equal(row(h).legacyGained, 15500);
  refresh(h, [extra, c, p]);
  assert.equal(row(h).gained, 580);
  assert.equal(row(h).legacyGained, undefined);
  assert.equal(month(h).gained, 580);
  assert.equal(month(h).credit, 12.5);
  assert.equal(month(h).pendingGainDays, 0);
  refresh(h, [c]); refresh(h, []); refresh(h, [c, u]);
  assert.equal(row(h).gained, 580, "unknown replay must not inflate known credits");
  assert.equal(month(h).gained, 580);
});

test("missing units can turn out to be real credits; only matching evidence clears pending", t => {
  const h = new UsageHistory(directory(t));
  refresh(h, [c, u]);
  const unrelated = pack(date + " 04:00:00", 15000, "point");
  refresh(h, [c, unrelated]);
  assert.equal(row(h).legacyGained, 15500, "same amount at a different time is not proof");
  refresh(h, [c, { ...u, OriginUnit: " CREDIT " }]);
  assert.equal(row(h).gained, 15500);
  assert.equal(row(h).legacyGained, undefined);
  assert.equal(row(h).gainReview.status, "match");
});

test("unknown-only day is not verified zero; cross-month and older evidence remain account-scoped", t => {
  const dir = directory(t);
  let h = new UsageHistory(dir);
  const a = { ...person, id: "intl:fixture", realm: "intl" };
  const earlier = pack("2026-11-30 23:59:59", 19.25, undefined);
  const next = pack("2026-12-01 00:00:00", 8.5, "credit");
  const at = "2026-12-01T00:01:00+08:00";
  refresh(h, [earlier, next], at);
  refresh(h, [{ ...earlier, CapacityUnit: "credits" }], at, a);
  assert.equal(row(h, "2026-11-30").gained, undefined);
  assert.equal(row(h, "2026-11-30").legacyGained, 19.25);
  h.flush(); h = new UsageHistory(dir);
  refresh(h, [{ ...earlier, OriginUnit: " point " }], "2026-12-09T01:00:00+08:00");
  assert.equal(row(h, "2026-11-30").gained, 0);
  assert.equal(row(h, "2026-11-30").legacyGained, undefined);
  assert.equal(row(h, "2026-11-30", a).gained, 19.25);
  assert.equal(month(h, "2026-11-01", "2026-11-30").gained, 0);
  assert.equal(month(h).gained, 8.5);
  assert.doesNotMatch(JSON.stringify(view(h)), /gainPending|creditUnitsGained|fake-key|fake-access/);
});

test("explicitly verified older rows, existing review records and equal-amount ambiguous duplicates are protected", t => {
  const h = new UsageHistory(directory(t));
  refresh(h, [c, { ...u, CapacityUnit: "credits" }]);
  refresh(h, [c, p]);
  assert.equal(row(h).gained, 15500, "a prior explicit credit total is never reduced by an unrelated/contradictory snapshot");
  const a = { ...person, id: "cn:duplicate" };
  refresh(h, [c, u], stamp, a);
  refresh(h, [c, p, { ...u, CapacityUnit: "credit" }], stamp, a);
  assert.equal(row(h, date, a).gained, 15500);
  assert.equal(row(h, date, a).legacyGained, 15500, "extra identical keys make attribution ambiguous");
  refresh(h, [c, p], stamp, a);
  assert.equal(row(h, date, a).gained, 15500, "even a later matching list cannot remove already observed explicit credit");
});

test("a subsequent unknown grant must not disappear when only the earlier snapshot is explained", t => {
  const h = new UsageHistory(directory(t));
  const later = pack(date + " 04:00:00", 240, "");
  refresh(h, [c, u]);
  refresh(h, [c, u, later]);
  refresh(h, [c, p]);
  assert.equal(row(h).gained, 500);
  assert.equal(row(h).legacyGained, 15740);
  refresh(h, [c, p, { ...later, CapacityUnit: "credits" }]);
  assert.equal(row(h).gained, 740);
  assert.equal(row(h).legacyGained, undefined);
  assert.deepEqual(row(h).gainReview, { original: 15740, status: "points", counted: 740 });
});

test("a legacy mismatch remains eligible for the existing reconciliation after an unknown-unit refresh", t => {
  const h = new UsageHistory(directory(t));
  h.observe(config, person, { days: [{ date, credit: 7, count: 1 }] });
  h.read(config, person)[date].gained = 500;
  refresh(h, [c, extra]);
  assert.equal(row(h).gained, 580);
  assert.equal(row(h).gainReview.status, "mismatch");
  refresh(h, [c, u]);
  assert.equal(row(h).gained, 580);
  assert.equal(row(h).gainReview.status, "mismatch");
  refresh(h, [c]);
  assert.equal(row(h).gained, 580);
  assert.deepEqual(row(h).gainReview, { original: 500, status: "match", counted: 500 });
});

test("a smaller unknown-only partial response remains pending behind an already confirmed floor", t => {
  const h = new UsageHistory(directory(t));
  const smaller = pack(date + " 04:00:00", 240, "");
  refresh(h, [c]);
  refresh(h, [smaller]);
  assert.equal(row(h).gained, 500);
  assert.equal(row(h).legacyGained, 240);
  assert.equal(month(h).pendingGainDays, 1);
  refresh(h, [c, { ...smaller, CapacityUnit: "credit" }]);
  assert.equal(row(h).gained, 740);
  assert.equal(row(h).legacyGained, undefined);
  assert.equal(month(h).pendingGainDays, 0);
});

test("Runner archives new unit evidence from mocked resource responses across restart and Beijing midnight", async t => {
  const { Runner } = await import("../runner.mjs");
  const { defaults } = await import("../storage.mjs");
  const dir = directory(t), cfg = { ...defaults, ...config, magpieDir: dir };
  const a = { ...person, enabled: true, key: "workbuddy#fixture", name: "Fixture", auth: { ...person.auth, uid: "fixture" } };
  const next = pack("2026-12-19 00:00:00", 80, "credits");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-18T23:59:59+08:00") });
  let rows = [c, u];
  const paths = [];
  const make = () => {
    const runner = new Runner(dir, { gap: 0, fetcher: async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      const data = path.endsWith("/get-user-resource") ? { Accounts: rows }
        : path.endsWith("/growth/tasks") ? { tasks: [] } : { data: [] };
      return Response.json({ code: 0, data });
    } });
    runner.config = () => cfg;
    runner.list = () => [a];
    runner.refreshModels = async () => ({});
    return runner;
  };
  let runner = make();
  await runner.refreshBoard();
  let view = runner.boardView();
  assert.equal(view.accounts[0].balance.balance, 15500);
  assert.equal(view.usageHistory[a.id].days[date].gained, 500);
  assert.equal(view.usageHistory[a.id].days[date].legacyGained, 15500);
  assert.doesNotMatch(JSON.stringify(view), /archiveGrants|gainPending|creditUnitsGained|fake-access/);
  assert.doesNotMatch(readFileSync(join(dir, "usage-history.json"), "utf8"), /fake-access|workbuddy#fixture|fake-domain/);
  runner = make();
  t.mock.timers.setTime(Date.parse("2026-12-19T00:00:01+08:00"));
  rows = [c, next];
  await runner.refreshBoard();
  assert.equal(runner.boardView().usageHistory[a.id].days[date].legacyGained, 15500);
  rows = [c, p, next];
  await runner.refreshBoard();
  view = runner.boardView();
  assert.equal(view.accounts[0].balance.balance, 580);
  assert.equal(view.usageHistory[a.id].days[date].gained, 500);
  assert.equal(view.usageHistory[a.id].days[date].legacyGained, undefined);
  assert.equal(view.usageHistory[a.id].days["2026-12-19"].gained, 80);
  const sandbox = { document: { addEventListener() {} } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  assert.equal(sandbox.WBUsage.stats(view, a, dayRange("2026-12-01", "2026-12-31")).gained, 580);
  assert.deepEqual(new UsageHistory(dir).public(cfg, [a]), view.usageHistory);
  assert.equal(paths.filter(path => path.endsWith("/get-user-resource")).length, 3);
  assert.ok(!paths.some(path => path.endsWith("/daily-checkin")));
});
