import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, initialize, readJSON, version, writeJSON } from "../storage.mjs";
import { WorkBuddyClient } from "../client.mjs";
import { summarize, usage, usageSince, collect, taskBoard, pageBuild, allowance, dropped, checkin } from "../board.mjs";
import { note } from "../limits.mjs";
import { Runner } from "../runner.mjs";

const ok = data => Response.json({ code: 0, data });
const clientFor = serve => {
  const seen = [];
  const account = { id: "cn:u1", name: "fixture", auth: { uid: "u1", access: "private-access", expires: Date.now() + 86400_000 } };
  const client = new WorkBuddyClient(account, defaults, { gap: 0, fetcher: async (url, init = {}) => {
    seen.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    return serve(new URL(url), seen.at(-1));
  } });
  return { account, client, seen };
};

test("packages merge by name, drop ended cycles and treat placeholder expiry as long-term", () => {
  const now = Date.parse("2026-10-29T12:00:00+08:00");
  const got = summarize([
    { PackageName: "活动赠送", CapacityRemain: 10, CapacitySize: 20, ExpiredTime: "2026-11-01 00:00:00" },
    { PackageName: "活动赠送", CapacityRemain: 5, CapacitySize: 5, ExpiredTime: "2026-10-30 00:00:00" },
    { PackageName: "活动赠送", CapacityRemain: 0, CapacitySize: 5, DeductionEndTime: Date.parse("2026-10-29T13:00:00+08:00") },
    { PackageName: "旧周期", CapacityRemain: 99, CapacitySize: 99, CycleEndTime: "2026-10-28 00:00:00" },
    { PackageName: "长期", CapacityRemain: 1, CapacitySize: 1, ExpiredTime: "2049-12-31 23:59:59" },
    { PackageName: "月度体验", CapacityRemain: 4, CapacitySize: 4, CycleEndTime: "2026-10-31 23:59:59", DeductionEndTime: Date.parse("2034-12-31T00:00:00Z") },
    { PackageName: "用完", CapacityRemain: 0, CapacitySize: 50 },
    { PackageName: "按扣费截止", CapacityRemain: 2, CapacitySize: 2, ExpiredTime: "", DeductionEndTime: Date.parse("2026-11-22T01:20:04+08:00") }
  ], now);
  assert.equal(got.balance, 22);
  assert.equal(got.size, 87);
  assert.deepEqual(got.packages.map(p => [p.name, p.balance, p.expires]), [
    ["活动赠送", 15, Date.parse("2026-10-30T00:00:00+08:00")], ["月度体验", 4, Date.parse("2026-10-31T23:59:59+08:00")],
    ["按扣费截止", 2, Date.parse("2026-11-22T01:20:04+08:00")], ["长期", 1, 0]
  ]);
});

test("conversation credit totals, expiries and grants exclude resource points", () => {
  const now = Date.parse("2026-11-14T00:00:00+08:00");
  const expiry = "2026-11-30 23:59:59";
  const pack = (name, remain, units = {}) => ({ PackageName: name, CreateTime: now - 3600_000,
    CycleEndTime: expiry, CapacitySize: remain + 10, CapacityRemain: remain, ...units });
  const got = summarize([
    pack("资源点包", 15000, { CapacityType: 4, CapacityUnit: "point", OriginUnit: "point", CycleCapacityRemain: 15000 }),
    pack("仅原始单位的资源点包", 20, { OriginUnit: "POINT" }),
    pack("体验版", 500, { CapacityUnit: "credits" }),
    pack("活动积分", 1500, { CapacityUnit: " CREDIT " }),
    pack("仅原始单位的积分包", 50, { CapacityUnit: " ", OriginUnit: "Credits" }),
    pack("旧版积分包", 25),
    pack("空单位积分包", 25, { CapacityUnit: "", OriginUnit: "" })
  ], now);

  assert.equal(got.balance, 2100);
  assert.equal(got.size, 2150);
  assert.deepEqual(got.packages.map(p => [p.name, p.lots[0].expires]),
    ["活动积分", "体验版", "仅原始单位的积分包", "旧版积分包", "空单位积分包"]
      .map(name => [name, Date.parse("2026-11-30T23:59:59+08:00")]));
  assert.deepEqual(got.grants.map(g => [g.name, g.credit]), [
    ["体验版", 510], ["活动积分", 1510], ["仅原始单位的积分包", 60], ["旧版积分包", 35], ["空单位积分包", 35]
  ]);
});

test("a slice package counts its cycle's remaining credits, not the whole slice", () => {
  const now = Date.parse("2026-11-14T00:00:00+08:00");
  const got = summarize([
    { PackageName: "体验版", CapacityType: 4, CreateTime: now - 3600_000, CycleStartTime: "2026-11-13 23:00:00", CycleEndTime: "2026-11-30 23:59:59", CapacityRemain: 500, CapacitySize: 500, CycleCapacityRemain: 266, CycleCapacityRemainPrecise: "266.8100011", CycleCapacitySize: 500, CycleCapacitySizePrecise: "500" }
  ], now);
  assert.equal(got.balance, 266.81);
  assert.equal(got.size, 500);
  assert.equal(got.packages[0].balance, 266.81);
  assert.equal(got.packages[0].lots[0].balance, 266.81);
  assert.deepEqual(got.grants.map(g => [g.credit, g.left]), [[500, 266.81]]);
});

test("usage pages past the 3000-row cap, deduplicates and keeps no prompt text", async () => {
  const row = (i, day) => ({ requestId: `r${i}`, model: i % 2 ? "glm" : "kimi", credit: 1, requestTime: `${day} 10:${String(i % 60).padStart(2, "0")}:00`, input: "private prompt" });
  const first = Array.from({ length: 3000 }, (_, i) => row(i, "2026-10-28"));
  const { client, seen } = clientFor((url, { body }) => ok({ total: 3001, data: body.startTime.endsWith("00:00:00") ? first : [first.at(-1), row(3000, "2026-10-29")] }));
  const got = await usage(client, "Asia/Shanghai", 7, new Date("2026-10-29T04:00:00Z"));
  assert.equal(seen.length, 2);
  assert.equal(seen[1].body.startTime, "2026-10-28 10:59:00");
  assert.equal(got.count, 3001);
  assert.deepEqual(got.days.slice(-2).map(d => [d.date, d.credit]), [["2026-10-28", 3000], ["2026-10-29", 1]]);
  assert.equal(got.days.length, 7);
  assert.ok(!JSON.stringify(got).includes("private prompt"));
});

test("usage keeps the newest charged requests as deductions, free ones only counted", async () => {
  const rows = [
    { requestId: "a", model: "glm-5.2", credit: 0.37, client: "WorkBuddy", requestTime: "2026-10-29 09:00:00", input: "secret", inputTrunc: "secret" },
    { requestId: "b", model: "hy3", credit: 0, client: "WorkBuddy", requestTime: "2026-10-29 10:00:00" },
    { requestId: "c", model: "kimi", credit: 1.5, requestTime: "2026-10-29 11:00:00" },
    { requestId: "d", model: "glm-5.2", credit: 2, requestTime: "2026-10-28 08:00:00" },
    { requestId: "old", model: "glm-5.2", credit: 9, requestTime: "2026-10-01 08:00:00" }
  ];
  const { client } = clientFor(() => ok({ data: rows }));
  const got = await usage(client, "Asia/Shanghai", 7, new Date("2026-10-29T04:00:00Z"), 2);
  assert.equal(got.charges, 3);
  assert.equal(got.free, 1);
  assert.deepEqual(got.recent, [
    { at: Date.parse("2026-10-29T11:00:00+08:00"), credit: 1.5, model: "kimi" },
    { at: Date.parse("2026-10-29T09:00:00+08:00"), credit: 0.37, model: "glm-5.2", client: "WorkBuddy" }
  ]);
  assert.ok(!JSON.stringify(got).includes("secret"));
});

// The heartbeat's light read: a window of requests, charged rows only, each
// carrying its request id so a merge over an overlapping window never doubles.
test("usageSince reads a window of charged requests with ids, and pages a full page forward", async () => {
  const calls = [];
  const { client } = clientFor((url, seen) => {
    calls.push(seen.body);
    // First page is full (2 = pageSize) and ends at 10:00; second page is short.
    return calls.length === 1
      ? ok({ data: [
        { requestId: "a", model: "glm", credit: 0.5, client: "WorkBuddy", requestTime: "2026-10-29 09:00:00" },
        { requestId: "b", model: "glm", credit: 0, requestTime: "2026-10-29 10:00:00" },
        { requestId: "c", model: "kimi", credit: 1.5, requestTime: "2026-10-29 10:00:00" }
      ].slice(0, 2) })
      : ok({ data: [{ requestId: "c", model: "kimi", credit: 1.5, requestTime: "2026-10-29 10:00:00" }] });
  });
  const got = await usageSince(client, "Asia/Shanghai", "2026-10-29 08:55:00", new Date("2026-10-29T04:00:00Z"), 2);
  // Charged rows only, newest first, ids kept; the free row at 10:00 is dropped.
  assert.deepEqual(got.rows.map(r => [r.rid, r.credit, r.model]), [["c", 1.5, "kimi"], ["a", 0.5, "glm"]]);
  assert.equal(got.end, "2026-10-29 23:59:59");
  // First call starts at the given cursor; a full page moves the second onward.
  assert.equal(calls[0].startTime, "2026-10-29 08:55:00");
  assert.ok(calls.length >= 2 && calls[1].startTime === "2026-10-29 10:00:00");
});

// An enterprise's allowance is shared by the team; its request list covers
// this login only, so the day's figures come from the daily usage endpoint.
test("an enterprise account takes its daily and total usage from the team's daily endpoint", async () => {
  const rows = [{ requestId: "a", model: "kimi-k3.1-pro", credit: 2, requestTime: "2026-10-29 09:00:00" }];
  const { client, seen } = clientFor(url => url.pathname.endsWith("/get-user-daily-usage")
    ? ok({ total: 2, data: [{ date: "2026-10-28", credit: 1000 }, { date: "2026-10-29", credit: 40.5 }] })
    : ok({ total: 1, data: rows }));
  const got = await usage(client, "Asia/Shanghai", 7, new Date("2026-10-29T04:00:00Z"), 50, true);
  const daily = seen.find(r => r.url.endsWith("/get-user-daily-usage"));
  assert.deepEqual(daily.body, { startTime: "2026-10-23 00:00:00", endTime: "2026-10-29 23:59:59", pageNum: 1, pageSize: 31 });
  assert.deepEqual(got.days.slice(-2).map(d => [d.date, d.credit]), [["2026-10-28", 1000], ["2026-10-29", 40.5]]);
  assert.equal(got.credit, 1040.5);
  // The deductions stay this login's own requests.
  assert.deepEqual([got.charges, got.recent.length, got.models[0].model], [1, 1, "kimi-k3.1-pro"]);
});

// A proxy resetting a connection now and then shouldn't show as a failed read.
test("a read whose connection drops is tried once more; WorkBuddy's own refusals are not", async () => {
  const reset = () => Object.assign(new Error("ECONNRESET: The socket connection was closed unexpectedly."), { code: "ECONNRESET" });
  assert.ok(dropped(reset()) && dropped(new Error("The operation timed out.")) && !dropped(Object.assign(new Error("HTTP 403，denied"), { status: 403 })) && !dropped(new Error("unexpected endpoint /x")));
  let resets = 1, usageCalls = 0;
  const waits = [];
  const { account, client } = clientFor(url => {
    if (url.pathname === "/billing/meter/get-enterprise-user-usage") { if (resets-- > 0) throw reset(); return ok({ credit: 1997, limitNum: 2000, cycleStartTime: "2026-11-01 00:00:00", cycleResetTime: "2026-12-01 00:00:00" }); }
    if (url.pathname === "/billing/meter/get-user-daily-usage") { usageCalls++; return Response.json({ code: 403, msg: "denied" }, { status: 403 }); }
    throw reset();
  });
  const row = await collect({ ...account, enterprise: true }, client, defaults, undefined, async ms => { waits.push(ms); });
  assert.equal(row.balance.balance, 3, "one reset, then read");
  assert.equal(row.errors.balance, undefined);
  assert.equal(usageCalls, 1, "a refusal is not asked again");
  assert.deepEqual(waits, [2000]);
  resets = 5;
  const again = await collect({ ...account, enterprise: true }, client, defaults, undefined, async () => {});
  assert.match(again.errors.balance, /ECONNRESET/, "two in a row still show");
});

test("one failing part leaves the rest of an account's board readable", async () => {
  const { account, client } = clientFor(url => {
    if (url.pathname === "/billing/meter/get-user-resource") return ok({ Response: { Data: { Accounts: [{ PackageName: "赠送", CapacityRemain: 3, CapacitySize: 3 }] } } });
    if (url.pathname === "/billing/meter/get-user-request-usage") return Response.json({ code: 403, msg: "denied" }, { status: 403 });
    if (url.pathname === "/activity/growth/buddy/info") return ok({ buddy: { name: "团子" } });
    if (url.pathname === "/activity/growth/buddy/travel/status") return ok({ state: "traveling", location: { name: "咖啡馆" }, depart_at: 100, arrive_at: 200, daily_limit_reached: false });
    if (url.pathname === "/activity/growth/streak") return ok({ streak: { days: 8, next_tier: "14d", next_tier_remaining: 6 }, makeup_cards: { balance: 1 }, redemption_status: { tiers: [{ tier: "14d", days: 14, credit: 50, energy: 3 }] } });
    if (url.pathname === "/billing/meter/get-enterprise-user-usage") return ok({ credit: 597.21, limitNum: 2000, cycleStartTime: "2026-10-01 00:00:00", cycleResetTime: "2026-11-01 00:00:00" });
    if (url.pathname === "/activity/growth/heatmap") return ok({ today: { date: "2026-10-29", is_active: true } });
    if (url.pathname === "/v2/activity/growth/energy") return ok({ balance: 30, total_earned: 110, total_consumed: 80 });
    if (url.pathname === "/activity/growth/lottery/summary") return ok({ chances: 1 });
    if (url.pathname === "/activity/growth/buddy/list") return ok({ buddies: [{ name: "团子", rarity: "R", current_buddy: true }, { name: "暗影", rarity: "SR" }] });
    throw new Error("unexpected endpoint " + url.pathname);
  });
  const row = await collect(account, client, defaults);
  assert.equal(row.balance.balance, 3);
  assert.match(row.errors.usage, /denied/);
  assert.deepEqual(row.travel, { state: "traveling", name: "团子", location: "咖啡馆", departAt: 100_000, arriveAt: 200_000, limitReached: false, reward: 0 });
  assert.deepEqual(row.streak, { days: 8, makeupCards: 1, active: true, nextTier: { days: 14, remaining: 6, credit: 50, energy: 3 }, tierCredits: [["14d", 50]] });
  assert.deepEqual(row.growth, { energy: 30, earned: 110, spent: 80, draws: 1, buddies: 2, rarity: { R: 1, SR: 1 }, current: ["团子"] });
  assert.match(row.errors.tasks, /unexpected endpoint/);
  const enterprise = await collect({ ...account, enterprise: true }, client, defaults);
  assert.equal(enterprise.travel, undefined);
  assert.deepEqual(enterprise.balance.packages, [{ name: "企业月度额度", balance: 1402.79, size: 2000, expires: Date.parse("2026-11-01T00:00:00+08:00"), resets: true }]);
  assert.equal(row.balance.balance, 3, "a personal account never reads the enterprise meter");
});

test("the WorkBuddy AI board only reads the supported parts and explains a rejected proxy tunnel", async () => {
  const account = { id: "intl:u1", name: "AI", realm: "intl", auth: { uid: "u1", expires: Date.now() + 86400_000 } };
  const config = { ...defaults, proxy: "http://fixture:1080" }, paths = [];
  const client = new WorkBuddyClient(account, config, { gap: 0, fetcher: async (url, { proxy }) => {
    assert.equal(proxy, config.proxy);
    const { pathname } = new URL(url);
    paths.push(pathname);
    if (pathname.endsWith("/get-user-resource")) throw new Error("Proxy refused to open a tunnel: 503 Service Unavailable");
    if (pathname.endsWith("/get-user-request-usage")) return ok({ total: 0, data: [] });
    if (pathname.endsWith("/streak")) return ok({ streak: { days: 6 } });
    if (pathname.endsWith("/heatmap")) return ok({});
    if (pathname.endsWith("/checkin-activity-status")) return ok({ active: true });
    throw new Error(`unexpected endpoint ${pathname}`);
  } });
  const row = await collect(account, client, config);
  assert.deepEqual(Object.keys(row.errors), ["balance"]);
  assert.match(row.errors.balance, /^HTTP 代理无法连接 .*503 Service Unavailable.*清空对应代理/);
  assert.equal(row.streak.days, 6);
  assert.equal(row.checkin.outcome, "waiting");
  assert.equal(paths.length, 5);
});

test("page snapshot carries no credentials and repeating the last request does not run it again", async t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-board-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir); mkdirSync(join(dir, "magpie"));
  const magpieExpiry = Date.now() - 60_000;
  writeJSON(join(dir, "magpie", "plugin-auth.json"), { "workbuddy#u1": { type: "oauth", uid: "u1", accountId: "fixture", access: "private-access", refresh: "private-refresh", expires: magpieExpiry } });
  writeJSON(join(dir, "config.json"), { ...defaults, magpieDir: join(dir, "magpie") });
  const pageFile = join(dir, "page", "data.js");
  const runner = new Runner(dir, { gap: 0, fetcher: async url => ({
    "/billing/meter/get-user-resource": ok({ Accounts: [] }), "/billing/meter/get-user-request-usage": ok({ data: [] }),
    "/activity/growth/buddy/info": ok({ buddy: {} }), "/activity/growth/streak": ok({ streak: { days: 1 } })
  })[new URL(url).pathname] ?? Response.json({ code: 0, data: {} }) }, { pageFile });
  await runner.refreshBoard();
  const page = readFileSync(pageFile, "utf8");
  assert.match(page, /globalThis\.WBPLUS = /);
  assert.ok(page.includes(`"version":"${version}"`), "the running service identifies itself in the snapshot");
  assert.ok(!/private-access|private-refresh/.test(page));
  assert.equal(runner.boardView().accounts[0].expires, magpieExpiry, "the snapshot reports the expiry Magpie saved");
  const build = page.match(/"build":"([0-9a-f]{12})"/)?.[1];
  assert.ok(build, "snapshot carries the page fingerprint");
  writeFileSync(join(dir, "page", "board.js"), "// updated");
  assert.notEqual(pageBuild(join(dir, "page"), "data.js"), build);
  assert.equal(runner.boardView().accounts[0].travel.state, "none");

  // Another copy of the plugin gets the snapshot in its own page folder, and
  // nothing is written outside a WorkBuddy Plus page folder.
  assert.throws(() => runner.addPageTarget(join(dir, "elsewhere", "data.js")), /页面目录/);
  const copy = join(dir, "copy");
  mkdirSync(join(copy, "page"), { recursive: true });
  writeJSON(join(copy, "package.json"), { name: "magpie-workbuddy-plus" });
  for (const f of ["index.html", "board.js"]) writeFileSync(join(copy, "page", f), "");
  runner.addPageTarget(join(copy, "page", "data.js"));
  assert.match(readFileSync(join(copy, "page", "data.js"), "utf8"), /globalThis\.WBPLUS = /);
  rmSync(copy, { recursive: true });
  runner.publish();
  assert.ok(!existsSync(copy), "a removed plugin folder is not recreated");
  assert.deepEqual(runner.state.pageTargets, []);

  const request = { id: "a1", action: "resume", at: Date.now() };
  assert.equal(runner.pageRequest(request).ok, true);
  assert.equal(readJSON(join(dir, "config.json")).enabled, true);
  writeJSON(join(dir, "config.json"), { ...runner.config(), enabled: false });
  rmSync(pageFile);
  runner.pageRequest(request); // Magpie restarting with the same options
  assert.equal(readJSON(join(dir, "config.json")).enabled, false);
  assert.match(readFileSync(pageFile, "utf8"), /"id":"a1"/, "duplicate delivery repairs the receipt, not the action");
  assert.match(runner.pageRequest({ id: "a2", action: "pause", at: Date.now() - 3600_000 }).error, /过期/);
  assert.match(runner.pageRequest({ id: "a3", action: "checkin", at: Date.now() }).error, /无效的操作/);

  // Settings saved from Magpie's page, for installs whose local panel can't be reached.
  writeJSON(join(dir, "config.json"), { ...runner.config(), proxy: "http://user:secret@proxy.example:8080" });
  assert.deepEqual(runner.boardView().settings, { navOrder: ["board", "usage", "accounts", "tasks", "schedule", "models"], timezone: "Asia/Shanghai", spread: 10, proxy: "http://***@proxy.example:8080", intlProxy: "", intlCheckin: false, intlWebModel: "auto", intlWeb: true, campaignApp: false, skillShare: true, buddyAuto: false, concurrency: 1, tasksCacheTtl: 20, progressCacheHours: 6 });
  assert.ok(!JSON.stringify(runner.boardView()).includes("secret"));
  const schedules = { daily: ["08:30"], tasks: ["08:40", "20:40"], sweep: ["10:20", "22:20"], night: [] };
  assert.equal(runner.pageRequest({ id: "c1", action: "config", at: Date.now(), config: { schedules, spread: 5, timezone: "Asia/Shanghai", proxy: "http://***@proxy.example:8080" } }).ok, true);
  const saved = readJSON(join(dir, "config.json"));
  assert.deepEqual(saved.schedules, schedules);
  assert.equal(saved.spread, 5);
  assert.equal(saved.proxy, "http://user:secret@proxy.example:8080", "a masked proxy sent back keeps the saved one");
  runner.pageRequest({ id: "c2", action: "config", at: Date.now(), config: { proxy: "" } });
  assert.equal(readJSON(join(dir, "config.json")).proxy, "");
  assert.match(runner.pageRequest({ id: "c3", action: "config", at: Date.now(), config: { schedules: { ...schedules, daily: ["25:00"] } } }).error, /HH:MM/);
  assert.deepEqual(readJSON(join(dir, "config.json")).schedules, schedules, "a refused change saves nothing");
  // WorkBuddy AI's own proxy: masked round-trip, direct, and clearing.
  writeJSON(join(dir, "config.json"), { ...runner.config(), intlProxy: "http://alice:secret@intl.example:8080" });
  assert.equal(runner.boardView().settings.intlProxy, "http://***@intl.example:8080");
  assert.ok(!JSON.stringify(runner.boardView()).includes("secret"));
  assert.equal(runner.pageRequest({ id: "d1", action: "config", at: Date.now(), config: { intlProxy: "http://***@intl.example:8080" } }).ok, true);
  assert.equal(readJSON(join(dir, "config.json")).intlProxy, "http://alice:secret@intl.example:8080", "a masked intl proxy sent back keeps the saved one");
  assert.equal(runner.pageRequest({ id: "d2", action: "config", at: Date.now(), config: { intlProxy: "direct" } }).ok, true);
  assert.equal(readJSON(join(dir, "config.json")).intlProxy, "direct");
  assert.equal(runner.pageRequest({ id: "d3", action: "config", at: Date.now(), config: { intlProxy: "" } }).ok, true);
  assert.equal(readJSON(join(dir, "config.json")).intlProxy, "");
  // WorkBuddy AI's own times and its web conversation's model.
  const intlSchedules = { daily: ["09:30"], web: ["11:00"] };
  assert.equal(runner.pageRequest({ id: "c4", action: "config", at: Date.now(), config: { schedules, intlSchedules, intlWebModel: "hy3" } }).ok, true);
  assert.deepEqual([readJSON(join(dir, "config.json")).intlSchedules, readJSON(join(dir, "config.json")).intlWebModel], [intlSchedules, "hy3"]);
  assert.deepEqual(runner.boardView().intlSchedules, intlSchedules);
  assert.match(runner.pageRequest({ id: "c5", action: "config", at: Date.now(), config: { intlSchedules: { ...intlSchedules, web: ["7:5"] } } }).error, /HH:MM/);
  assert.match(runner.pageRequest({ id: "c6", action: "config", at: Date.now(), config: { intlSchedules: { daily: [] } } }).error, /类别无效/);
});

// The heartbeat folds only the new charged requests onto the board's recent
// list, and a repeated window (overlap) never doubles a row it already has.
test("the heartbeat merges new deductions by request id and skips repeats", async t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-beat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir); mkdirSync(join(dir, "magpie"));
  writeJSON(join(dir, "magpie", "plugin-auth.json"), { "workbuddy#u1": { type: "oauth", uid: "u1", accountId: "fixture", access: "private-access", refresh: "private-refresh", expires: Date.now() + 86400_000 } });
  writeJSON(join(dir, "config.json"), { ...defaults, magpieDir: join(dir, "magpie") });
  // The first refresh seeds one deduction; the beat then adds a newer one and
  // replays the older one to prove the merge dedups it.
  let served = [];
  const now = () => new Date().toISOString().slice(0, 10);
  const day = now();
  // Times must sit inside the heartbeat's fresh window (last few minutes), or
  // its since-cursor would page past them.
  const hh = d => String(d.getHours()).padStart(2, "0"), mm = d => String(d.getMinutes()).padStart(2, "0"), ss = d => String(d.getSeconds()).padStart(2, "0");
  const at = minsAgo => { const d = new Date(Date.now() - minsAgo * 60_000); return `${hh(d)}:${mm(d)}:${ss(d)}`; };
  const row = (id, credit, time) => ({ requestId: id, model: "glm", credit, client: "WorkBuddy", requestTime: `${day} ${time}` });
  served = [row("r1", 1, at(4))];
  const fetcher = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/get-user-request-usage")) return ok({ data: served });
    if (path.endsWith("/get-user-resource")) return ok({ Accounts: [] });
    if (path.endsWith("/buddy/info")) return ok({ buddy: {} });
    if (path.endsWith("/streak")) return ok({ streak: { days: 1 } });
    return ok({});
  };
  const runner = new Runner(dir, { gap: 0, fetcher }, { pageFile: join(dir, "page", "data.js") });
  await runner.refreshBoard();
  const acct = () => runner.board.accounts.find(a => !a.enterprise);
  assert.equal(acct().usage.recent.length, 1);
  // A new charge arrives; the beat picks up both rows (overlap) but adds only the new one.
  served = [row("r2", 2, at(1)), row("r1", 1, at(4))];
  await runner.heartbeat();
  const recent = acct().usage.recent;
  assert.deepEqual(recent.map(r => r.credit), [2, 1], "newest first, the old row not doubled");
  assert.ok(!recent.some(r => "rid" in r), "the page never sees internal ids");
  await runner.heartbeat(); // identical window: nothing changes
  assert.deepEqual(acct().usage.recent.map(r => r.credit), [2, 1]);
});

function heartbeatFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-beat-")), magpieDir = join(dir, "magpie");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const authFile = join(magpieDir, "plugin-auth.json");
  const login = { type: "oauth", uid: "u1", access: "fixture-access" };
  writeJSON(authFile, { workbuddy: login });
  writeJSON(join(dir, "config.json"), { ...defaults, magpieDir });
  return { dir, authFile, login };
}

test("balance and deductions keep their cadence while history and catalogs have separate refresh periods", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T04:00:00Z") });
  const { dir } = heartbeatFixture(t), calls = { balance: 0, deductions: 0, history: 0, models: 0 };
  const row = (requestId, credit, requestTime) => ({ requestId, credit, model: "glm", requestTime, input: "not for the board" });
  const old = row("old", 3, "2026-10-28 10:00:00"), recent = row("recent", 1, "2026-10-29 11:59:00"), added = row("added", 2, "2026-10-29 12:00:30");
  const fetcher = async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/get-user-resource")) return ok({ Accounts: [{ PackageName: "fixture", CapacityRemain: ++calls.balance }] });
    if (pathname === "/v3/config") { calls.models++; return ok({ agents: [{ name: "cli", models: ["glm"] }] }); }
    if (!pathname.endsWith("/get-user-request-usage")) return ok({});
    if (JSON.parse(options.body).pageSize === 200) { calls.deductions++; return ok({ data: [recent, added] }); }
    calls.history++;
    return ok({ data: calls.history === 1 ? [old, recent] : [old, recent, added] });
  };
  const runner = new Runner(dir, { gap: 0, fetcher });
  const view = () => runner.boardView(), refresh = () => runner.refreshBoard(3 * 60_000);
  await refresh();
  const firstModels = view().models.at;
  assert.deepEqual(calls, { balance: 1, deductions: 0, history: 1, models: 1 });
  t.mock.timers.tick(60_000);
  await runner.heartbeat();
  assert.deepEqual(view().accounts[0].usage.recent.map(r => r.credit), [2, 1, 3], "new deductions merge with the 7-day list without duplicating the overlap");
  assert.equal(view().accounts[0].usage.credit, 4, "recent deductions do not replace official totals");
  assert.doesNotMatch(JSON.stringify(view()), /not for the board|"rid"/);

  t.mock.timers.tick(2 * 60_000);
  await refresh();
  assert.deepEqual(calls, { balance: 2, deductions: 1, history: 1, models: 1 });
  assert.equal(view().accounts[0].balance.balance, 2);
  assert.deepEqual(view().accounts[0].usage.recent.map(r => r.credit), [2, 1, 3]);
  assert.equal(view().models.at, firstModels);
  t.mock.timers.tick(12 * 60_000);
  await refresh();
  assert.deepEqual(calls, { balance: 3, deductions: 1, history: 2, models: 1 });
  assert.equal(view().accounts[0].usage.credit, 6);
  t.mock.timers.tick(15 * 60_000);
  await refresh();
  assert.deepEqual(calls, { balance: 4, deductions: 1, history: 3, models: 2 });
});

test("history refreshes at local midnight and cached history and models do not follow a reused login slot", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T15:57:00Z") });
  const { dir, authFile, login } = heartbeatFixture(t), histories = [], catalogs = [];
  const fetcher = async (url, options) => {
    const { pathname } = new URL(url), uid = options.headers["X-User-Id"];
    if (pathname.endsWith("/get-user-resource")) return ok({ Accounts: [] });
    if (pathname === "/v3/config") { catalogs.push(uid); return ok({ agents: [{ name: "cli", models: [uid] }] }); }
    if (pathname.endsWith("/get-user-request-usage")) {
      histories.push(JSON.parse(options.body).endTime);
      return ok({ data: [{ requestId: uid, credit: uid === "u1" ? 1 : 2, requestTime: "2026-10-29 23:55:00" }] });
    }
    return ok({});
  };
  const runner = new Runner(dir, { gap: 0, fetcher });
  const refresh = () => runner.refreshBoard(3 * 60_000);
  await refresh();
  t.mock.timers.tick(3 * 60_000);
  await refresh();
  assert.deepEqual(histories, ["2026-10-29 23:59:59", "2026-10-30 23:59:59"]);
  assert.deepEqual(catalogs, ["u1"]);
  assert.equal(runner.boardView().accounts[0].usage.days.at(-1).date, "2026-10-30");

  writeJSON(authFile, { workbuddy: { ...login, uid: "u2" } });
  await refresh();
  const { accounts, models } = runner.boardView();
  assert.deepEqual(histories, ["2026-10-29 23:59:59", "2026-10-30 23:59:59", "2026-10-30 23:59:59"]);
  assert.deepEqual(catalogs, ["u1", "u2"]);
  assert.deepEqual(accounts.map(a => [a.id, a.usage.recent.map(r => r.credit)]), [["cn:u2", [2]]]);
  assert.deepEqual(models.cn.models.map(m => m.id), ["u2"]);

  writeJSON(authFile, {});
  await refresh();
  assert.deepEqual(runner.boardView().accounts, []);
  assert.equal(runner.boardView().models.cn, undefined);
});

test("a stalled heartbeat cannot roll back a refreshed board or republish its stale deductions", { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T04:00:00Z") });
  const { dir, authFile, login } = heartbeatFixture(t), pageFile = join(dir, "page", "data.js");
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const row = (requestId, credit) => ({ requestId, credit, model: "glm", requestTime: "2026-10-29 11:59:00" });
  let fullCredit = 1, stall = true;
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/get-user-resource")) return ok({ Accounts: [] });
    if (!path.endsWith("/get-user-request-usage")) return ok({});
    if (JSON.parse(options.body).pageSize !== 200) return ok({ data: [row("full", fullCredit)] });
    if (!stall) return ok({ data: [] });
    started.resolve();
    await release.promise;
    return ok({ data: [row("stale", 3)] });
  };
  const runner = new Runner(dir, { gap: 0, fetcher }, { pageFile });
  const usage = () => runner.boardView().accounts.map(a => [a.id, a.usage.recent.map(r => r.credit)]);
  await runner.refreshBoard();
  assert.deepEqual(usage(), [["cn:u1", [1]]]);
  const pending = runner.heartbeat();
  let fresh;
  try {
    await started.promise;
    fullCredit = 8;
    writeJSON(authFile, { workbuddy: login, "workbuddy#u2": { ...login, uid: "u2" } });
    t.mock.timers.tick(15 * 60_000);
    await runner.refreshBoard();
    assert.deepEqual(usage(), [["cn:u1", [8]], ["cn:u2", [8]]]);
    fresh = readFileSync(pageFile, "utf8");
  } finally { release.resolve(); await pending; }
  assert.deepEqual(usage(), [["cn:u1", [8]], ["cn:u2", [8]]]);
  assert.equal(readFileSync(pageFile, "utf8"), fresh);

  stall = false;
  await runner.heartbeat();
  assert.deepEqual(usage(), [["cn:u1", [8]], ["cn:u2", [8]]], "the discarded poll did not poison the next beat's cache");
});

test("a heartbeat without a usable cursor sends a five-minute window, including across midnight", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T04:02:37Z") });
  const { dir } = heartbeatFixture(t), windows = [];
  let rows = [];
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/get-user-resource")) return ok({ Accounts: [] });
    if (!path.endsWith("/get-user-request-usage")) return ok({});
    const { pageSize, startTime, endTime } = JSON.parse(options.body);
    if (pageSize === 200) windows.push([startTime, endTime]);
    return ok({ data: rows });
  };
  const runner = new Runner(dir, { gap: 0, fetcher });
  await runner.refreshBoard();
  await runner.heartbeat();
  t.mock.timers.setTime(Date.parse("2026-10-29T16:02:37Z"));
  rows = [{ requestId: "deduction", model: "glm", credit: 1, requestTime: "2026-10-30 00:01:59" }];
  await runner.heartbeat();
  rows = [];
  t.mock.timers.tick(60_000);
  await runner.heartbeat(); // the valid cursor still takes precedence
  t.mock.timers.tick(60 * 60_000);
  await runner.heartbeat();
  assert.deepEqual(windows, [
    ["2026-10-29 11:57:37", "2026-10-29 23:59:59"],
    ["2026-10-29 23:57:37", "2026-10-30 23:59:59"],
    ["2026-10-30 00:01:59", "2026-10-30 23:59:59"],
    ["2026-10-30 00:58:37", "2026-10-30 23:59:59"]
  ]);
});

test("task board puts claimable first, then what the scheduler does; what nothing here can do is left out", () => {
  const now = Date.parse("2026-10-29T12:00:00+08:00");
  const got = taskBoard([
    { task_code: "wb_wechat_oa_subscribe_task", title: "关注公众号", accept_status: "accepted", progress: { current: 0, target: 1 }, reward_credit: 100 },
    { task_code: "Expert_Philanthropy", title: "公益捐赠", accept_status: "not_accepted", progress: null, reward_credit: 100 },
    { task_code: "chat_5", title: "聊天 5 次", accept_status: "accepted", progress: { current: 2, target: 5 }, reward_credit: 100, valid_end: "2026-11-02T23:59:00+08:00" },
    { task_code: "skill_1", title: "尝鲜技能", accept_status: "accepted", progress: { current: 1, target: 1 }, reward_credit: 50 },
    { task_code: "RichMeow_Chat", title: "桌面端对话", accept_status: "accepted", progress: { current: 0, target: 1 }, reward_credit: 100 },
    { task_code: "Sequential_Tasks_4", title: "创建 1 个定时任务", accept_status: "not_accepted", progress: null, reward_credit: 300, locked: true, unlock_at: "2026-10-30T00:00:00+08:00", task_desc: "在小程序内创建一个定时任务\t" },
    { task_code: "skill_share", title: "别人帮忙完成的", accept_status: "completed", progress: null, reward_credit: 100 },
    { task_code: "New_Task_X", title: "今天新出的任务", accept_status: "not_accepted", progress: null, reward_credit: 80 },
    { task_code: "template_5", title: "已领", accept_status: "claimed", progress: { current: 5, target: 5 }, reward_credit: 100 },
    { task_code: "expert_5", title: "已过期", accept_status: "accepted", progress: { current: 0, target: 5 }, valid_end: "2026-10-01T00:00:00+08:00" }
  ], now);
  // Following an account and donating are neither listed nor counted; a task nothing here does still shows once it waits for a claim.
  assert.deepEqual([got.total, got.claimed, got.credit], [7, 1, 730]);
  // A task no one has written yet still shows, to do by hand, until it is.
  assert.deepEqual(got.open.map(t => [t.title, t.state]), [["尝鲜技能", "claimable"], ["别人帮忙完成的", "claimable"], ["聊天 5 次", "auto"], ["桌面端对话", "auto"], ["今天新出的任务", "manual"], ["创建 1 个定时任务", "locked"]]);
  assert.match(got.open.find(t => t.state === "manual").note, /尚未适配/);
  assert.deepEqual([got.open.at(-1).unlockAt, got.open.at(-1).note], [Date.parse("2026-10-30T00:00:00+08:00"), "在小程序内创建一个定时任务"]);
});

test("skill sharing is shown as an automatic task with its deadline", () => {
  const now = Date.parse("2026-11-16T12:00:00+08:00");
  const got = taskBoard([{ task_code: "skill_share", title: "分享一个技能给好友", accept_status: "not_accepted", progress: null, reward_credit: 50, valid_end: "2026-11-18T23:59:00+08:00" }], now);
  assert.deepEqual([got.total, got.open.length, got.open[0].state, got.open[0].ends], [1, 1, "auto", Date.parse("2026-11-18T23:59:00+08:00")]);
});

test("the task board keeps a task's code and mini-program channel for one-task runs", () => {
  const got = taskBoard([{ task_code: "Sequential_Tasks_1", mp: true, title: "小程序首对话", accept_status: "accepted", progress: { current: 0, target: 1 }, reward_credit: 100 }]);
  assert.deepEqual([got.open[0].code, got.open[0].mp, got.open[0].state], ["Sequential_Tasks_1", true, "auto"]);
});

test("an enterprise allowance is what's left of the month, and none when it grants nothing", () => {
  assert.deepEqual(allowance({ credit: 2100, limitNum: 2000, cycleResetTime: "2026-11-01 00:00:00" }), { balance: 0, size: 2000, used: 2100, resets: Date.parse("2026-11-01T00:00:00+08:00"), packages: [] });
  assert.equal(allowance({ credit: 3, limitNum: 0 }), null);
  assert.equal(allowance(null), null);
});

// One package name holds many grants: only the grant due soon is due soon.
test("a package keeps each grant's own lapse time, so a small early grant doesn't mark the whole package", () => {
  const now = Date.parse("2026-11-07T10:00:00+08:00");
  const got = summarize([
    { PackageName: "国内运营裂变包", CapacityRemain: 3, CapacitySize: 100, CycleEndTime: "2026-11-07 12:42:00" },
    { PackageName: "国内运营裂变包", CapacityRemain: 100, CapacitySize: 100, CycleEndTime: "2026-11-12 09:00:00" },
    { PackageName: "国内运营裂变包", CapacityRemain: 100, CapacitySize: 100, CycleEndTime: "2026-11-12 09:00:00" },
    { PackageName: "国内运营裂变包", CapacityRemain: 9796, CapacitySize: 9796, CycleEndTime: "2026-11-27 09:00:00" },
    { PackageName: "国内运营裂变包", CapacityRemain: 0, CapacitySize: 100, CycleEndTime: "2026-11-08 09:00:00" }
  ], now);
  const [p] = got.packages;
  assert.equal(p.balance, 9999);
  assert.equal(p.expires, Date.parse("2026-11-07T12:42:00+08:00"));
  assert.deepEqual(p.lots, [
    { balance: 3, expires: Date.parse("2026-11-07T12:42:00+08:00") },
    { balance: 200, expires: Date.parse("2026-11-12T09:00:00+08:00") },
    { balance: 9796, expires: Date.parse("2026-11-27T09:00:00+08:00") }
  ]);
});

// Model limits are only learned from a real chat refusal; the board never asks.
test("the board shows limits learned from a real refusal, never by probing", async () => {
  const at = new Date(Date.now() - 10 * 60_000).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
  let probes = 0;
  const { account, client } = clientFor(url => {
    if (url.pathname.endsWith("/chat/completions")) { probes++; return new Response("data: {}\n\n"); }
    if (url.pathname.endsWith("/get-user-request-usage")) return ok({ data: [{ requestId: "r", model: "glm-5.2", credit: 1, requestTime: at }] });
    return Response.json({ code: 404, msg: "not here" }, { status: 404 });
  });
  const who = { ...account, id: "cn:u1", realm: "cn" }, memory = {}, now = Date.now();
  note(memory, "glm-5.2", { code: 6004 }, now);
  const row = await collect(who, new WorkBuddyClient(who, defaults, { gap: 0, fetcher: client.fetcher }), defaults, memory, async () => {});
  assert.ok(row.usage, "usage was read");
  assert.equal(probes, 0, "collect never asks a model");
  assert.deepEqual(row.limits, [{ model: "glm-5.2", resets: now + 86400_000 }]);
});

test("board travel distinguishes confirmed first Buddy from unknown or failed reads", async () => {
  const { travel } = await import("../board.mjs");
  for (const [info, status, expected] of [
    [{ buddy: null }, { state: "" }, "none"],
    [{ buddy: {} }, {}, "none"],
    [{}, {}, "unknown"],
    [{ buddy: [] }, {}, "unknown"],
    [{ buddy: { name: "fixture" } }, {}, "unknown"],
    [{ buddy: {} }, { state: "none" }, "unknown"],
    [{ buddy: {} }, { state: "traveling" }, "traveling"]
  ]) {
    const { client } = clientFor(url => url.pathname.endsWith("/info") ? ok(info) : ok(status));
    assert.equal((await travel(client)).state, expected);
  }
  const { client } = clientFor(url => url.pathname.endsWith("/info") ? ok({ buddy: {} }) : new Response(null, { status: 502 }));
  await assert.rejects(travel(client), /HTTP 502/);
});

test("a board row reads compensation, blind-box quota and the upstream check-in snapshot for personal China accounts", async t => {
  let failTravelAt = "", buddyInfo = {};
  const { account, client, seen } = clientFor(url => {
    const path = url.pathname;
    if (path === failTravelAt) return new Response(null, { status: 502 });
    if (path === "/billing/meter/get-user-resource") return ok({ Accounts: [] });
    if (path === "/billing/meter/get-user-request-usage") return ok({ data: [] });
    if (path === "/activity/growth/buddy/info") return ok({ buddy: buddyInfo });
    if (path === "/activity/growth/buddy/travel/status") return ok({ state: "" });
    if (path === "/activity/growth/streak") return ok({ streak: { days: 0 } });
    if (path === "/v2/activity/growth/tasks") return ok({ tasks: [] });
    if (path === "/v2/activity/growth/energy") return ok({ balance: 20 });
    if (path === "/activity/growth/lottery/summary") return ok({ chances: 0 });
    if (path === "/activity/growth/buddy/list") return ok({ buddies: [] });
    if (path === "/billing/meter/compensation-status") return ok({ active: true, claimed: false, credit_num: 500, end_time: "2026-11-22 23:59:59" });
    if (path === "/v2/activity/growth/buddy/quota") return ok({ affordable: 2, max_open_count: 5 });
    if (path === "/v2/billing/meter/checkin-activity-status") return ok({ active: true, today_checked_in: true, today_credit: 100, streak_days: 12 });
    if (path === "/portal/activity/config") return ok({ config: { in_period: false } });
    return ok({});
  });
  const who = { ...account, id: "cn:u1", realm: "cn" };
  const row = await collect(who, client, defaults, undefined, async () => {});
  assert.deepEqual(row.travel, { state: "none" }, "confirmed absence permits a first Buddy");
  assert.deepEqual(row.compensation, { active: true, claimed: false, credit: 500, end: "2026-11-22 23:59:59" });
  assert.deepEqual(row.buddy, { affordable: 2, maxOpen: 5 });
  assert.deepEqual({ active: row.checkinUpstream.active, checked: row.checkinUpstream.checked, credit: row.checkinUpstream.credit, streak: row.checkinUpstream.streak }, { active: true, checked: true, credit: 100, streak: 12 });
  for (const [pet, path] of [[{}, "/activity/growth/buddy/info"], [{}, "/activity/growth/buddy/travel/status"], [null, "/activity/growth/buddy/travel/status"], [{ name: "fixture" }, "/activity/growth/buddy/travel/status"]]) {
    buddyInfo = pet;
    failTravelAt = path;
    seen.length = 0;
    const failed = await collect(who, client, defaults, undefined, async () => {});
    assert.match(failed.errors.travel, /HTTP 502/);
    assert.equal(failed.travel, undefined, "a failed read cannot become a first-Buddy state");
    assert.deepEqual(failed.buddy, row.buddy, "quota succeeds independently of the travel read");
    assert.ok(seen.some(r => new URL(r.url).pathname.endsWith("/buddy/quota")));
    assert.ok(!seen.some(r => /\/(open|depart|claim|adopt|checkin)$/.test(new URL(r.url).pathname)), "collect never spends energy or claims rewards");
    assert.ok(!JSON.stringify(failed).includes(account.auth.access), "the failed snapshot keeps credentials private");
  }
  failTravelAt = "";
  buddyInfo = {};
  const recovered = await collect(who, client, defaults, undefined, async () => {});
  assert.deepEqual(recovered.travel, { state: "none" });
  assert.equal(recovered.errors.travel, undefined, "successful refresh removes the previous travel error");
  assert.deepEqual(recovered.buddy, row.buddy);
});

test("an enterprise account skips personal compensation and blind-box reads", async t => {
  const { account, client } = clientFor(url => {
    const path = url.pathname;
    if (path === "/billing/meter/get-user-resource") return ok({ Accounts: [] });
    if (path === "/billing/meter/get-user-request-usage") return ok({ data: [] });
    return ok({});
  });
  const row = await collect({ ...account, id: "cn:e", realm: "cn", enterprise: true }, client, defaults, undefined, async () => {});
  assert.equal(row.compensation, undefined);
  assert.equal(row.buddy, undefined);
  assert.equal(row.checkinUpstream, undefined);
});

test("the upstream check-in wins when it says checked; Magpie's same-day record still counts", () => {
  const day = "2026-11-17", at = Date.parse(`${day}T00:10:00+08:00`);
  const found = { on: true, records: { "workbuddy|workbuddy#u1": { day, at: `${day}T00:00:18+08:00`, outcome: "claimed", credit: 100, streak: 11 } } };
  const upstream = checkin(found, "workbuddy#u1", day, { active: true, checked: true, credit: 100, streak: 12, at });
  assert.deepEqual([upstream.outcome, upstream.streak, upstream.source], ["claimed", 12, "upstream"]);
  const local = checkin(found, "workbuddy#u1", day, { active: true, checked: false, at: at - 600_000 });
  assert.deepEqual([local.outcome, local.credit, local.source], ["claimed", 100, "magpie"]);
  const waiting = checkin({ on: true, records: {} }, "workbuddy#u1", day, { active: true, checked: false, at: at - 600_000 });
  assert.deepEqual([waiting.outcome, waiting.source], ["waiting", "upstream"]);
});

test("China's check-in switch changes waiting, not same-day signed or closed evidence", () => {
  const day = "2026-12-17", key = "workbuddy#fixture", recordKey = `workbuddy|${key}`;
  const at = Date.parse(`${day}T10:00:00+08:00`);
  const waiting = { active: true, checked: false, streak: 12, at };
  const checked = { ...waiting, checked: true, credit: 100 };
  const yesterday = { ...checked, at: at - 86400_000 };
  const modes = [
    { found: { on: false, records: {} }, off: { outcome: "off", source: "magpie" } },
    { found: { on: true, records: {}, off: new Set([recordKey]) }, off: { outcome: "off", source: "magpie", accountOff: true } }
  ];
  for (const { found, off } of modes) {
    assert.deepEqual(checkin(found, key, day), off);
    assert.deepEqual(checkin(found, key, day, waiting), off);
    assert.deepEqual(checkin(found, key, day, yesterday), off);
    assert.deepEqual(checkin(found, key, day, checked), { outcome: "claimed", credit: 100, streak: 12, at, source: "upstream" });
    assert.equal(checkin(found, key, day, { ...waiting, active: false }).outcome, "closed");
    for (const outcome of ["claimed", "done", "failed", "pending"]) {
      const local = { ...found, records: { [recordKey]: { day, outcome, at: new Date(at + 1000).toISOString(), credit: 100, streak: 12 } } };
      assert.equal(checkin(local, key, day, waiting).outcome, outcome, "a newer actual Magpie result is preserved");
      assert.equal(checkin(local, key, day).outcome, outcome);
    }
    const oldLocal = { ...found, records: { [recordKey]: { day, outcome: "claimed", at: new Date(at - 1000).toISOString() } } };
    assert.deepEqual(checkin(oldLocal, key, day, waiting), off, "a newer unchecked reading still supersedes the older observation");
  }
  assert.equal(checkin({ on: true, records: {}, off: new Set(["workbuddy-ai|workbuddy-ai#fixture", "workbuddy|workbuddy#another"]) }, key, day, waiting).outcome, "waiting");
});

test("task board recognizes a new expert task from jump_url and marks unsupported tasks unknown", () => {
  const jump = `workbuddy://chat?deeplink=${encodeURIComponent("workbuddy://expert?expertId=ex_Abc123")}`;
  const got = taskBoard([
    { task_code: "expert_use_new", title: "新专家", accept_status: "accepted", progress: { current: 0, target: 1 }, jump_url: jump, reward_credit: 100 },
    { task_code: "New_Task_X", title: "新任务", accept_status: "not_accepted", progress: null, reward_credit: 80 }
  ]);
  const expert = got.open.find(t => t.code === "expert_use_new");
  const unknown = got.open.find(t => t.code === "New_Task_X");
  assert.deepEqual([expert.state, expert.dynamic, expert.jump_url], ["auto", true, jump]);
  assert.deepEqual([unknown.state, unknown.unknown], ["manual", true]);
});

test('check-in uses the newer same-day observation and rejects yesterday snapshots', () => {
  const day = '2026-11-18', found = { on: true, records: { 'workbuddy|workbuddy#u1': { day, at: `${day}T09:00:00+08:00`, outcome: 'claimed', credit: 100 } } };
  const early = { active: true, checked: false, at: Date.parse(`${day}T00:44:00+08:00`) };
  assert.equal(checkin(found, 'workbuddy#u1', day, early).source, 'magpie');
  const later = { ...early, at: Date.parse(`${day}T10:00:00+08:00`) };
  assert.equal(checkin(found, 'workbuddy#u1', day, later).outcome, 'waiting');
  const yesterday = { active: true, checked: true, at: Date.parse('2026-11-17T23:59:00+08:00') };
  assert.equal(checkin({ on: true, records: {} }, 'workbuddy#u1', day, yesterday).outcome, 'waiting');
  assert.equal(checkin({ on: true, records: {} }, 'workbuddy#u1', day, { checked: true }).outcome, 'waiting');
});

test("snapshot IO failures are isolated, but registration requires the requested copy to be writable", t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-target-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = copy => {
    const root = join(dir, copy), page = join(root, "page");
    mkdirSync(page, { recursive: true });
    writeJSON(join(root, "package.json"), { name: "magpie-workbuddy-plus" });
    for (const f of ["index.html", "board.js"]) writeFileSync(join(page, f), "");
    return join(page, "data.js");
  };
  const own = target("own"), other = target("other");
  const runner = new Runner(dir, {}, { pageFile: own, hostConfig: join(dir, "magpie") });
  const warnings = [];
  t.mock.method(console, "warn", (...msg) => warnings.push(msg.join(" ")));
  mkdirSync(own); // rename fails on every platform, including as root
  runner.addPageTarget(other);
  assert.match(readFileSync(other, "utf8"), /globalThis.WBPLUS/);
  assert.throws(() => runner.addPageTarget(own), /快照/);
  assert.ok(warnings.length && warnings.every(w => !w.includes(dir)));
  rmSync(own, { recursive: true }); runner.publish();
  assert.match(readFileSync(own, "utf8"), /globalThis.WBPLUS/);
  runner.boardView = () => ({ invalid: 1n });
  assert.throws(() => runner.publish(), TypeError, "serialization failures are not file failures");
});

test("package capacity uses the current cycle, preserves explicit zero and does not rewrite historical grants", () => {
  const now = Date.now(), get = fields => summarize([{ PackageName: "fixture", CreateTime: now, CapacitySize: 100,
    CapacityRemain: 100, CycleCapacitySizePrecise: " ", CycleCapacitySize: 40, ...fields }], now);
  let result = get({ CycleCapacityRemainPrecise: "invalid", CycleCapacityRemain: 0 });
  assert.equal(result.balance, 0); assert.equal(result.size, 40); assert.equal(result.grants[0].credit, 100);
  result = get({ CycleCapacityUsedPrecise: "16.75" });
  assert.equal(result.balance, 23.25); assert.equal(result.packages[0].size, 40);
  result = get({ CycleCapacitySize: null, CapacitySizePrecise: "100.5", CapacityRemainPrecise: "12.25" });
  assert.equal(result.balance, 12.25); assert.equal(result.size, 100.5); assert.equal(result.grants[0].credit, 100.5);
  result = get({ CycleCapacitySize: null, CapacityRemain: null, CapacityUsedPrecise: "25.25" });
  assert.equal(result.balance, 74.75);
});

test("pageBuild caches digest until page file metadata changes and isolates skip", t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-page-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.html"), "<h1>a</h1>");
  writeFileSync(join(dir, "board.js"), "console.log(1);");
  writeFileSync(join(dir, "data.js"), "globalThis.WBPLUS = {};");
  const reads = [];
  const read = file => { reads.push(file); return readFileSync(file); };
  const first = pageBuild(dir, "data.js", read);
  assert.equal(reads.length, 2);
  assert.equal(pageBuild(dir, "data.js", read), first);
  assert.equal(reads.length, 2);
  writeFileSync(join(dir, "data.js"), "globalThis.WBPLUS = { changed: true };");
  assert.equal(pageBuild(dir, "data.js", read), first);
  assert.equal(reads.length, 2);
  const withData = pageBuild(dir, "other.js", read);
  assert.notEqual(withData, first);
  assert.equal(reads.length, 5);
  writeFileSync(join(dir, "board.js"), "console.log(12345);");
  const updated = pageBuild(dir, "data.js", read);
  assert.notEqual(updated, first);
  assert.equal(reads.length, 7);
  writeFileSync(join(dir, "extra.css"), "body{}");
  const added = pageBuild(dir, "data.js", read);
  assert.notEqual(added, updated);
  rmSync(join(dir, "extra.css"));
  assert.equal(pageBuild(dir, "data.js", read), updated);
});

test("refreshBoard respects config.concurrency across accounts while keeping account order", async t => {
  const runWith = async concurrency => {
    const dir = mkdtempSync(join(tmpdir(), "wb-board-conc-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    initialize(dir);
    const magpie = join(dir, "magpie");
    mkdirSync(magpie);
    writeJSON(join(magpie, "plugin-auth.json"), Object.fromEntries(
      [1, 2, 3, 4].map(i => [`workbuddy#u${i}`, { type: "oauth", uid: `u${i}`, accountId: `User ${i}`, access: `tok-${i}`, expires: Date.now() + 3600_000 }])
    ));
    writeJSON(join(dir, "config.json"), { ...defaults, magpieDir: magpie, concurrency });
    let inFlight = 0, peak = 0;
    const gates = new Map();
    const runner = new Runner(dir, {
      gap: 0,
      fetcher: async (url, init) => {
        const path = new URL(url).pathname;
        if (path === "/billing/meter/get-user-resource") {
          const uid = init.headers["X-User-Id"];
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise(resolve => gates.set(uid, resolve));
          inFlight--;
          return ok({ Accounts: [] });
        }
        if (path === "/billing/meter/get-user-request-usage") return ok({ data: [] });
        if (path === "/activity/growth/buddy/info") return ok({ buddy: {} });
        if (path === "/activity/growth/streak") return ok({ streak: { days: 1 } });
        if (path === "/v2/activity/growth/tasks") return ok({ tasks: [] });
        return ok({});
      }
    });
    let finished = false;
    const pending = runner.refreshBoard().finally(() => { finished = true; });
    for (let i = 0; i < 200 && gates.size < concurrency; i++) await new Promise(r => setTimeout(r, 1));
    assert.equal(gates.size, concurrency);
    // Flush out of order so completion order differs from login order.
    while (!finished) {
      if (gates.size) {
        const entries = [...gates.entries()].reverse();
        gates.clear();
        for (const [, release] of entries) release();
      }
      await new Promise(r => setTimeout(r, 1));
    }
    const board = await pending;
    return { peak, ids: board.accounts.map(a => a.id) };
  };
  const serial = await runWith(1);
  assert.equal(serial.peak, 1);
  assert.deepEqual(serial.ids, ["cn:u1", "cn:u2", "cn:u3", "cn:u4"]);

  const parallel = await runWith(2);
  assert.equal(parallel.peak, 2);
  assert.deepEqual(parallel.ids, ["cn:u1", "cn:u2", "cn:u3", "cn:u4"]);
});
