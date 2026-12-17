import { test } from "node:test";
import assert from "node:assert/strict";
import { ledger, sourceOf } from "../history.mjs";

const at = s => Date.parse(`${s}+08:00`);
const grant = (time, credit = 50, grantReason = "成长计划奖励") => ({ at: at(time), credit, name: "示例积分包", left: credit, grantReason });
const log = (time, message, account = "cn:a") => ({ at: new Date(at(time)).toISOString(), account, message });
const growth = (time, account) => log(time, "体验「示例任务」：已领奖，50 积分 / 5 能量", account);
const streak = (time, account) => log(time, "已兑换连登 14d 档位", account);
const travel = time => log(time, "猫猫归来：已领取 50 积分");
const now = at("2026-11-28T22:00:00");
const tiers = [["14d", 50]];
const read = (grants, logs, signed = null, time = now, days = 7, realm = "cn", credits = tiers) =>
  ledger({ grants }, { credit: 2.5 }, logs, signed, time, days, realm, credits);

test("same-amount growth and streak use separate evidence regardless of row/log order", () => {
  const g = grant("2026-11-28T20:00:00"), s = grant("2026-11-28T20:02:00");
  const logs = [growth("2026-11-28T20:00:00"), streak("2026-11-28T20:02:00")];
  const original = structuredClone({ grants: [s, g], logs, tiers });
  for (const grants of [[s, g], [g, s]]) for (const evidence of [logs, [...logs].reverse()]) {
    const got = read(grants, evidence);
    assert.deepEqual(got.earned, { day: "2026-11-28", total: 100, modules: { growth: 50, streak: 50 } });
    assert.deepEqual([got.gained, got.used, got.sources], [100, 2.5, [["成长计划奖励", 100]]]);
    assert.deepEqual(got.entries, grants.map(({ grantReason, ...row }) => ({ ...row, source: grantReason })));
  }
  assert.deepEqual({ grants: [s, g], logs, tiers }, original, "inputs remain read-only");
});

test("one success line cannot classify two grants; nearest posting or cycle start wins", () => {
  const g = grant("2026-11-28T20:00:00"), s = grant("2026-11-28T20:02:00");
  const logs = [growth("2026-11-28T20:00:00")];
  assert.deepEqual(read([s, g], logs).earned.modules, { other: 50, growth: 50 });
  const delayed = { ...s, start: g.at };
  assert.deepEqual(read([delayed, { ...g, at: g.at + 1000 }], logs).earned.modules, { growth: 50, other: 50 });
  assert.deepEqual(read([s, g], [...logs, travel("2026-11-28T20:02:00")]).earned.modules, { growth: 50, travel: 50 });
});

test("equidistant grants and equidistant success lines are not assigned by iteration order", () => {
  const a = grant("2026-11-28T20:00:00"), b = grant("2026-11-28T20:00:02");
  const middle = "2026-11-28T20:00:01";
  for (const grants of [[a, b], [b, a]]) {
    assert.deepEqual(read(grants, [growth(middle)]).earned.modules, { other: 100 });
  }
  const conflicting = [growth(middle), travel(middle)];
  for (const logs of [conflicting, [...conflicting].reverse()]) {
    assert.deepEqual(read([a], logs).earned.modules, { other: 50 });
    assert.equal(sourceOf(a, logs), "");
  }
  assert.deepEqual(read([a], [growth(middle), growth(middle)]).earned.modules, { other: 50 });
});

test("strict streak ambiguity or conflicting reward evidence remains other", () => {
  const a = grant("2026-11-28T20:00:00"), b = grant("2026-11-28T20:00:04");
  const redeem = streak("2026-11-28T20:00:01");
  assert.deepEqual(read([a, b], [redeem]).earned.modules, { other: 100 });
  assert.deepEqual(read([a, b], [growth("2026-11-28T20:00:00"), redeem]).earned.modules, { other: 100 });
  assert.deepEqual(read([a], [redeem, streak("2026-11-28T20:00:02")]).earned.modules, { other: 50 });
  assert.deepEqual(read([a], [redeem, growth("2026-11-28T20:00:00")]).earned.modules, { other: 50 });
  assert.deepEqual(read([a], [redeem, log("2026-11-28T20:00:01", "成长抽奖 1/1：50 积分")]).earned.modules, { other: 50 });
  assert.deepEqual(read([a], [redeem], null, now, 7, "cn", [["14d", 50], ["14d", 60]]).earned.modules, { other: 50 });
  assert.deepEqual(read([a], [streak("2026-11-28T20:00:06")]).earned.modules, { other: 50 });
});

test("one Magpie check-in receipt cannot classify multiple reasonless grants", () => {
  const a = { ...grant("2026-11-28T20:00:00"), grantReason: undefined };
  const b = { ...grant("2026-11-28T20:02:00"), grantReason: undefined };
  const signed = { at: a.at, credit: 50 };
  assert.deepEqual(read([b, a], [], signed).earned.modules, { other: 50, checkin: 50 });
  assert.deepEqual(read([a, b], [], { ...signed, at: a.at + 60_000 }).earned.modules, { other: 100 });
});

test("Beijing midnight does not reset the evidence pool, even outside the display window", () => {
  const old = grant("2026-11-27T23:59:59"), today = grant("2026-11-28T00:00:02");
  const logs = [growth("2026-11-27T23:59:59")];
  for (const days of [1, 7]) {
    const got = read([today, old], logs, null, now, days);
    assert.deepEqual(got.earned, { day: "2026-11-28", total: 50, modules: { other: 50 } });
    assert.equal(got.gained, days === 1 ? 50 : 100);
  }
  const s = grant("2026-11-28T00:01:59");
  assert.deepEqual(read([s, old], [...logs, streak("2026-11-28T00:01:59")]).earned.modules, { streak: 50 });
  const across = grant("2026-11-28T00:00:01");
  assert.deepEqual(read([across], [growth("2026-11-27T23:59:59")]).earned.modules, { growth: 50 }, "posting date, not log date, decides today's total");
});

test("explicit reasons, international Bonus Pack heuristic and ledger totals remain compatible", () => {
  const base = grant("2026-11-28T20:00:00", 30), sample = { ...base, name: "Bonus Pack" };
  for (const [reason, source, module, flag] of [
    [undefined, "每日活跃奖励", "active", undefined],
    ["活动发放", "活动发放", "campaign", true],
    ["官方活动发放", "官方活动发放", "campaign", undefined],
    ["Campaign gift", "Campaign gift", "active", true],
    ["未知礼包", "未知礼包", "other", undefined],
    ["Buddy 加油站签到", "Buddy 加油站签到", "checkin", undefined]
  ]) {
    const got = read([{ ...sample, grantReason: reason }], [], null, now, 7, "intl");
    assert.deepEqual(got.earned.modules, { [module]: 30 });
    assert.deepEqual([got.entries[0].source, got.entries[0].activityReward], [source, flag]);
    assert.deepEqual([got.gained, got.used, got.sources], [30, 2.5, [[source, 30]]]);
  }
  const bonus = { ...sample, grantReason: undefined };
  const draw = log("2026-11-28T20:00:00", "成长抽奖 1/1：30 积分");
  assert.deepEqual(read([bonus], [draw], null, now, 7, "intl").earned.modules, { other: 30 });
  assert.deepEqual(read([bonus, { ...bonus }], [draw], null, now, 7, "intl").earned.modules, { other: 60 });
  assert.deepEqual(read([{ ...base, grantReason: "官方活动发放" }], [draw]).earned.modules, { campaign: 30 });
  const rows = Array.from({ length: 45 }, (_, i) => ({ ...base, at: base.at + i, credit: 1.25, grantReason: "成长任务" }));
  const got = read(rows, []);
  assert.deepEqual([got.entries.length, got.earned.total, got.gained, got.earned.modules], [40, 56.25, 56.25, { growth: 56.25 }]);
});

test("Runner keeps same-amount matching and tier evidence isolated per account", async t => {
  const { Runner } = await import("../runner.mjs");
  t.mock.method(Date, "now", () => now);
  const g = grant("2026-11-28T20:00:00"), s = grant("2026-11-28T20:02:00");
  const job = { accounts: ["cn:a", "cn:b"], logs: [growth("2026-11-28T20:00:00", "cn:a"), streak("2026-11-28T20:02:00", "cn:a")] };
  const runner = { state: { jobs: [job] }, config: () => ({ timezone: "Asia/Shanghai" }) };
  const view = id => Runner.prototype.withLedger.call(runner, {
    id, realm: "cn", balance: { grants: [{ ...s }, { ...g }] }, streak: { days: 14, tierCredits: tiers }
  }, id, {}, now);
  const a = view("cn:a"), b = view("cn:b");
  assert.deepEqual(a.ledger.earned.modules, { growth: 50, streak: 50 });
  assert.deepEqual(b.ledger.earned.modules, { other: 100 });
  assert.equal(a.ledger.gained, 100);
  assert.equal(b.ledger.gained, 100);
  assert.deepEqual([a.balance.grants, b.balance.grants, a.streak.tierCredits, b.streak.tierCredits], [undefined, undefined, undefined, undefined]);
  job.logs.push(growth("2026-11-28T20:02:00", "cn:b"));
  assert.deepEqual(view("cn:b").ledger.earned.modules, { growth: 50, other: 50 });
  assert.deepEqual(view("cn:a").ledger.earned.modules, { growth: 50, streak: 50 });
});
