import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { defaults, navigationTabs, accounts, calendar, initialize, intlSchedules, legacySchedules, plan, proxyFor, readJSON, settle, validateConfig, writeJSON } from "../storage.mjs";
import { WorkBuddyClient, isRestricted } from "../client.mjs";
import { dropped } from "../network.mjs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import { Runner, jobOutcome, magpieBin, repositoryCommand, shifted } from "../runner.mjs";
import { createService, answering, claimMarker, portTaken, windowsProcessStart } from "../server.mjs";
import { WorkBuddyPlusPlugin, portOf, handoff, describeFault } from "../index.mjs";
import { actions } from "../engine.mjs";
import { newer, version } from "../storage.mjs";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir); mkdirSync(join(dir, "magpie"));
  const auth = { type: "oauth", uid: "u1", accountId: "fixture@example.test", access: "private-access", refresh: "private-refresh", expires: Date.now() + 86400_000 };
  const magpieDir = join(dir, "magpie");
  writeJSON(join(magpieDir, "plugin-auth.json"), { "workbuddy#u1": auth, other: { type: "api", key: "unrelated-secret" } });
  // Slots fire on their set minute here; the ±spread moment has its own test.
  writeJSON(join(dir, "config.json"), { ...defaults, spread: 0, magpieDir, schedules: Object.fromEntries(Object.keys(defaults.schedules).map(key => [key, []])), intlSchedules: Object.fromEntries(Object.keys(defaults.intlSchedules).map(key => [key, []])) });
  return { dir, auth, magpieDir, config: () => readJSON(join(dir, "config.json")) };
}
async function settled(runner) {
  for (let i = 0; i < 50; i++) {
    if (runner.state.jobs.every(j => !["running", "queued"].includes(j.status))) return;
    await delay(5);
  }
  throw new Error("fixture job did not settle");
}

test("0.7.2 defaults start at minute 01 and only untouched old defaults move", t => {
  const p = fixture(t), file = join(p.dir, "config.json");
  assert.deepEqual(defaults.schedules, { daily: ["09:01", "21:01"], tasks: ["09:11", "21:11"], sweep: ["10:01", "22:11"], night: ["01:01"] });
  assert.deepEqual(defaults.intlSchedules, { daily: ["09:01", "21:01"], web: ["10:31"] });
  assert.equal(defaults.campaignApp, false);
  assert.equal(defaults.buddyAuto, false);
  assert.deepEqual(defaults.pausedAccounts, []);
  const { scheduleDefaults: _, ...oldDefaults } = defaults;
  writeJSON(file, { ...oldDefaults, schedules: { ...legacySchedules.schedules, keepalive: ["22:00"] }, intlSchedules: { ...legacySchedules.intlSchedules, keepalive: ["22:00"] } });
  initialize(p.dir);
  assert.deepEqual([readJSON(file).schedules, readJSON(file).intlSchedules, readJSON(file).scheduleDefaults], [defaults.schedules, defaults.intlSchedules, 2]);
  const custom = { ...legacySchedules.schedules, daily: ["08:07"] };
  writeJSON(file, { ...oldDefaults, schedules: custom, intlSchedules: legacySchedules.intlSchedules });
  initialize(p.dir);
  assert.deepEqual([readJSON(file).schedules.daily, readJSON(file).intlSchedules, readJSON(file).scheduleDefaults], [["08:07"], defaults.intlSchedules, 2]);
});

test("China and WorkBuddy AI logins are read, each build's schedule on its own switch; status never reveals credentials", t => {
  const p = fixture(t);
  const authFile = join(p.magpieDir, "plugin-auth.json");
  const auths = readJSON(authFile);
  auths["workbuddy-ai"] = { ...p.auth, uid: "u2", access: "private-international" };
  writeJSON(authFile, auths);
  assert.deepEqual(accounts(p.config()).map(a => [a.id, a.realm, a.enabled]), [["cn:u1", "cn", true], ["intl:u2", "intl", true]]);
  assert.equal(accounts(p.config(), p.dir)[0].auth.access, "private-access");
  // The old whole-build switch only pauses WorkBuddy AI's schedule now; its accounts stay usable by hand.
  assert.deepEqual(accounts({ ...p.config(), intl: false }).map(a => [a.id, a.enabled]), [["cn:u1", true], ["intl:u2", true]]);
  const { intlEnabled: _, ...before } = { ...p.config(), enabled: true };
  assert.deepEqual([settle(before).intlEnabled, settle({ ...before, intl: false }).intlEnabled, settle({ ...before, enabled: false }).intlEnabled, "intl" in settle({ ...before, intl: false })], [true, false, false, false]);
  assert.deepEqual(plan({ ...before, intlEnabled: false }).map(s => s.on), [true, true, true, true, false, false]);
  const runner = new Runner(p.dir);
  const status = JSON.stringify(runner.status());
  assert.ok(!/private-access|private-refresh|unrelated-secret|private-international/.test(status));
  // Windows has no POSIX modes; its files report 0o666 whatever was asked.
  if (process.platform !== "win32") assert.equal(statSync(authFile).mode & 0o777, 0o600);
});

test("Magpie account switches are joined by provider and auth slot, not the display name", t => {
  const p = fixture(t), logins = join(p.magpieDir, "logins.json");
  writeJSON(join(p.magpieDir, "plugin-auth.json"), {
    "workbuddy#u1": p.auth,
    "workbuddy#u2": { ...p.auth, uid: "u2" },
    "workbuddy#u3": { ...p.auth, uid: "u3", enterpriseId: "ent" },
    "workbuddy-ai#u1": { ...p.auth, uid: "u1" },
    "workbuddy-ai#u2": { ...p.auth, uid: "u2" },
    "workbuddy-ai#u4": { ...p.auth, uid: "u4" }
  });
  const view = () => Object.fromEntries(new Runner(p.dir).status().accounts.map(a => [a.id, a.enabled]));
  const allOn = { "cn:u1": true, "cn:u2": true, "cn:u3": true, "intl:u1": true, "intl:u2": true, "intl:u4": true };
  assert.deepEqual(view(), allOn, "older installs may not have a Magpie login list");
  const rows = [
    { agent: "plugin:workbuddy", home: "workbuddy#u1", user: "renamed", first: true, auth: { secret: "other-login-secret" } },
    { agent: "plugin:workbuddy", home: "workbuddy#u2", user: "renamed" },
    { agent: "plugin:workbuddy", home: "workbuddy#u3", user: "org", on: true, hidden: "forgotten-own-login" },
    { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u1", user: "renamed" },
    { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u2", user: "renamed", offUntil: "2040-01-01T00:00:00Z" },
    { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u4", user: "renamed", offUntil: "2020-01-01T00:00:00Z" },
    { agent: "plugin:unrelated", home: "workbuddy#u1", user: "renamed" }
  ];
  writeJSON(logins, rows);
  assert.deepEqual(view(), { ...allOn, "cn:u2": false, "cn:u3": false, "intl:u2": false });
  assert.doesNotMatch(JSON.stringify(new Runner(p.dir).status()), /other-login-secret|private-refresh|forgotten-own-login/);
  assert.deepEqual(readJSON(logins), rows, "Plus reads but never changes Magpie's account switches");
  writeFileSync(logins, '"invalid-first-field-with-secret" x');
  assert.throws(view, {message: "无法读取 Magpie 账号开关"});
});

test("Magpie disabling an account removes it from the board and excludes it from all new reads and jobs", async t => {
  const p = fixture(t), logins = join(p.magpieDir, "logins.json");
  writeJSON(join(p.magpieDir, "plugin-auth.json"), {
    "workbuddy#u1": p.auth,
    "workbuddy#u2": { ...p.auth, uid: "u2" },
    "workbuddy-ai#u3": { ...p.auth, uid: "u3", domain: "www.workbuddy.ai" },
    "workbuddy-ai#u4": { ...p.auth, uid: "u4", domain: "www.workbuddy.ai" }
  });
  const config = p.config();
  config.enabled = true;
  config.schedules.tasks = ["09:00"];
  writeJSON(join(p.dir, "config.json"), config);
  const set = on => writeJSON(logins, [
    { agent: "plugin:workbuddy", home: "workbuddy#u1", first: true },
    { agent: "plugin:workbuddy", home: "workbuddy#u2", on },
    { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u3", on },
    { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u4", first: true }
  ]);
  const seen = [];
  const runner = new Runner(p.dir, { gap: 0, fetcher: async (url, { headers }) => {
    seen.push([new Headers(headers).get("x-user-id"), new URL(url).pathname]);
    return Response.json({ code: 0, data: { tasks: [], data: [] } });
  } });
  const ids = () => [...new Set(seen.map(([id]) => id).filter(Boolean))].sort();
  set(true);
  await runner.refreshBoard();
  assert.deepEqual(ids(), ["u1", "u2", "u3", "u4"]);
  seen.length = 0;
  set(false);
  assert.deepEqual(runner.boardView().accounts.map(a => a.id), ["cn:u1", "intl:u4"]);
  assert.equal(runner.boardView().intl.accounts, 1);
  assert.equal(runner.status().accounts.find(a => a.id === "cn:u2").enabled, false);
  await runner.heartbeat();
  await runner.refreshBoard(60 * 60_000);
  assert.ok(seen.length > 0, "the disable transition refreshes an otherwise fresh board");
  assert.deepEqual(ids(), ["u1", "u4"]);
  assert.throws(() => runner.submit(["tasks"], ["cn:u2"]), /账号不存在或已停用/);
  assert.throws(() => runner.requestUsageHistory({from:"2020-01-01",to:"2020-01-01",accounts:["intl:u3"]}), /账号列表无效/);
  runner.tick(new Date("2026-10-29T01:00:00Z"));
  await settled(runner);
  assert.deepEqual(runner.state.jobs[0].accounts, ["cn:u1"]);
  assert.deepEqual(ids(), ["u1", "u4"]);
  set(true); seen.length = 0;
  await runner.refreshBoard(60 * 60_000);
  assert.deepEqual(ids(), ["u1", "u2", "u3", "u4"]);
  assert.equal(runner.boardView().accounts.length, 4);
});

test("turning off a Magpie account during one action prevents the rest of the round", async t => {
  const p = fixture(t), logins = join(p.magpieDir, "logins.json");
  writeJSON(join(p.magpieDir, "plugin-auth.json"), {
    "workbuddy#u1": p.auth, "workbuddy#u2": { ...p.auth, uid: "u2" }
  });
  const set = on => writeJSON(logins, [
    { agent: "plugin:workbuddy", home: "workbuddy#u1", first: true },
    { agent: "plugin:workbuddy", home: "workbuddy#u2", on }
  ]);
  set(true);
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let first = true;
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => {
    if (first) { first = false; entered.resolve(); await gate.promise; }
    return Response.json({ code: 0, data: { tasks: [] } });
  } });
  const job = runner.submit(["tasks", "sweep"], ["cn:u2"]);
  await entered.promise;
  try { set(false); } finally { gate.resolve(); }
  await settled(runner);
  assert.deepEqual(job.results.map(r => r.action), ["tasks"]);
  assert.equal(job.queue[0].status, "skipped");
});

function pollingFixture(t, { modelFirst = false, clientOptions = {} } = {}) {
  const p = fixture(t), logins = join(p.magpieDir, "logins.json"), authFile = join(p.magpieDir, "plugin-auth.json");
  const providers = { u1: "workbuddy", u2: "workbuddy", u3: "workbuddy-ai", u4: "workbuddy-ai" };
  const order = modelFirst ? ["u2", "u1", "u3", "u4"] : ["u1", "u2", "u3", "u4"];
  writeJSON(authFile, Object.fromEntries(order.map(uid => [`${providers[uid]}#${uid}`, {
    ...p.auth, uid, accountId: `${uid}@example.test`, access: `private-${uid}`, ...(providers[uid] === "workbuddy-ai" ? { domain: "www.workbuddy.ai" } : {})
  }])));
  const originalAuth = readJSON(authFile), config = p.config();
  config.concurrency = 1; config.tasksCacheTtl = 0; config.pausedAccounts = ["cn:u1"];
  writeJSON(join(p.dir, "config.json"), config);
  const switches = { u2: true, u3: true };
  let expectedLogins;
  const set = (uid, on) => {
    switches[uid] = on;
    expectedLogins = [
      { agent: "plugin:workbuddy", home: "workbuddy#u1", first: true },
      { agent: "plugin:workbuddy", home: "workbuddy#u2", on: switches.u2 },
      { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u3", on: switches.u3 },
      { agent: "plugin:workbuddy-ai", home: "workbuddy-ai#u4", first: true }
    ];
    writeJSON(logins, expectedLogins);
  };
  set("u2", true);
  const seen = [], blocks = [];
  const block = (uid, path) => {
    const b = { uid, path, entered: Promise.withResolvers(), gate: Promise.withResolvers(), used: false, finished: false };
    blocks.push(b); t.after(() => b.gate.resolve()); return b;
  };
  const response = (url) => {
    const path = new URL(url).pathname;
    if (path === "/v3/config") return Response.json({ code: 0, data: { agents: [{ name: "cli", models: ["fixture-model"] }], models: [{ id: "fixture-model", name: "Fixture", credits: "x0.00" }] } });
    if (path === "/billing/meter/get-user-resource-summary") return Response.json({ code: 0, data: { SubscriptionPackageName: "Free", IsPaidUser: false } });
    return Response.json({ code: 0, data: { Accounts: [], tasks: [], data: [] } });
  };
  const f = { ...p, set, seen, block, originalAuth, authFile, logins, respond: response, request: null };
  f.runner = new Runner(p.dir, { gap: 0, ...clientOptions, fetcher: async (url, init) => {
    const uid = new Headers(init.headers).get("x-user-id"), path = new URL(url).pathname;
    seen.push([uid, path]);
    const b = blocks.find(b => !b.used && b.uid === uid && b.path === path);
    if (b) { b.used = true; b.entered.resolve(init.signal); await b.gate.promise; b.finished = true; }
    return f.request ? f.request(uid, path, init) : response(url);
  } });
  f.forUid = uid => seen.filter(([id]) => id === uid).map(([, path]) => path);
  f.modelReads = uid => f.forUid(uid).filter(path => ["/v3/config", "/billing/meter/get-user-resource-summary"].includes(path));
  f.assertAuth = () => {
    assert.deepEqual(readJSON(authFile), originalAuth);
    assert.deepEqual(readJSON(logins), expectedLogins);
    assert.doesNotMatch(JSON.stringify(f.runner.board), /private-u[1-4]|private-refresh/);
  };
  return f;
}

const pollingBalance = "/billing/meter/get-user-resource", pollingUsage = "/billing/meter/get-user-request-usage";
const pollingModel = "/v3/config", pollingPlan = "/billing/meter/get-user-resource-summary";
const pollingIds = board => board.accounts.map(a => a.id).sort();

test("completed web action remains successful when disable blocks only remote cleanup", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), base = "/console/as/conversations/", path = base + "c1", b = f.block("u3", path);
  const ok = data => Response.json({ code: 0, data });
  const seen = [], remote = new Set();
  let stream, streamSignal, cancelled = 0;
  f.request = (uid, p, init) => {
    seen.push(p === "/acp" && init.body ? JSON.parse(init.body).method : p);
    if (p === base) { remote.add("c1"); return ok({ id: "c1" }); }
    if (p === path + "/session") return ok({ link: "https://sandbox.test/acp", token: "fixture-sandbox", sessionId: "c1" });
    if (p === "/acp" && !init.body) {
      streamSignal = init.signal;
      stream = new ReadableStream({ cancel() { cancelled++; } });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Acp-Connection-Id": "fixture-connection" } });
    }
    if (p === "/acp") return new Response("", { status: 202 });
    if (p === path) return ok({ status: "completed" });
    if (p === path + "/stop") { remote.delete("c1"); return ok({ id: "c1" }); }
    throw new Error("unexpected fixture request: " + p);
  };
  const job = f.runner.submit(["web"], ["intl:u3"]);
  const signal = await b.entered.promise;
  try { f.set("u3", false); assert.equal(signal.aborted, false); } finally { b.gate.resolve(); }
  await settled(f.runner);
  assert.deepEqual(seen, [base, path + "/session", "/acp", "initialize", "session/load", "session/set_model", "session/prompt", path]);
  assert.equal(streamSignal.aborted, true); assert.equal(stream.locked, false); assert.equal(cancelled, 1);
  assert.deepEqual([...remote], ["c1"]);
  assert.equal(job.queue[0].status, "succeeded"); assert.equal(job.queue[0].completed, 1);
  assert.equal(job.status, "succeeded"); assert.equal(job.results[0].ok, true);
  assert.deepEqual(job.results[0].data.cleanup, { stop: false, delete: null });
  assert.ok(f.runner.state.daily["intl:u3:web"]);
  assert.ok(job.logs.some(log => log.message.includes("远程清理未确认")));
  assert.deepEqual(f.runner.state.networkByRoute || {}, {});
  f.set("u3", true);
  const next = f.runner.submit(["web"], ["intl:u3"]);
  await settled(f.runner);
  assert.equal(next.status, "succeeded"); assert.equal(next.results[0].data.skipped, true);
  assert.equal(seen.length, 8); assert.deepEqual([...remote], ["c1"]);
  f.assertAuth();
});

test("Magpie polling skips an account disabled while queued, keeps first and paused logins, and resumes", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), b = f.block("u1", pollingBalance);
  const round = f.runner.refreshBoard();
  const signal = await b.entered.promise;
  try { assert.deepEqual(f.forUid("u2"), []); f.set("u2", false); assert.equal(signal.aborted, false); }
  finally { b.gate.resolve(); }
  const board = await round;
  assert.equal(b.finished, true);
  assert.deepEqual(f.forUid("u2"), [], "a queued disabled login must never reach the transport");
  assert.ok(f.forUid("u1").includes(pollingBalance) && f.forUid("u3").includes(pollingBalance) && f.forUid("u4").includes(pollingBalance));
  assert.deepEqual(pollingIds(board), ["cn:u1", "intl:u3", "intl:u4"]);
  f.seen.length = 0; f.set("u2", true);
  assert.ok(pollingIds(await f.runner.refreshBoard(3600_000)).includes("cn:u2"));
  assert.ok(f.forUid("u2").includes(pollingBalance)); f.assertAuth();
});

test("Magpie polling lets an in-flight read finish but sends no subsequent reads and retains history", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), r = f.runner, b = f.block("u2", pollingBalance), a = accounts(f.config()).find(a => a.id === "cn:u2");
  const date = "2020-01-02";
  r.usageHistory.observe(f.config(), a, { days: [{ date, credit: 7, count: 1 }] }); r.usageHistory.flush();
  const history = r.usageHistory.read(f.config(), a)[date]; assert.equal(history.credit, 7);
  r.state.taskSnapshots ||= {}; r.state.taskSnapshots[a.id] = { at: Date.now(), tasks: { previous: true } };
  const taskSnapshot = structuredClone(r.state.taskSnapshots[a.id]);
  const round = r.refreshBoard(0, ["cn:u2"]), signal = await b.entered.promise;
  try { f.set("u2", false); assert.equal(signal.aborted, false); }
  finally { b.gate.resolve(); }
  const board = await round;
  assert.equal(b.finished, true); assert.equal(signal.aborted, false);
  assert.deepEqual(f.forUid("u2"), [pollingBalance]);
  assert.ok(f.modelReads("u1").includes(pollingModel)); assert.ok(!pollingIds(board).includes("cn:u2"));
  assert.deepEqual(r.usageHistory.read(f.config(), a)[date], history);
  assert.deepEqual(r.state.taskSnapshots[a.id], taskSnapshot);
  const restarted = new Runner(f.dir); assert.deepEqual(restarted.usageHistory.read(f.config(), a)[date], history);
  f.seen.length = 0; f.set("u2", true);
  assert.ok(pollingIds(await r.refreshBoard(3600_000)).includes("cn:u2"));
  assert.ok(f.forUid("u2").includes(pollingBalance));
  assert.deepEqual(r.usageHistory.read(f.config(), a)[date], history); f.assertAuth();
});

test("Magpie polling selects current model sources after a board collection, not the initial active list", { timeout: 10000 }, async t => {
  const f = pollingFixture(t, { modelFirst: true }), b = f.block("u4", pollingBalance);
  const round = f.runner.refreshBoard(); await b.entered.promise;
  try {
    assert.ok(f.forUid("u2").includes(pollingBalance) && f.forUid("u3").includes(pollingBalance));
    assert.deepEqual(f.modelReads("u2"), []); assert.deepEqual(f.modelReads("u3"), []);
    f.set("u2", false); f.set("u3", false);
  } finally { b.gate.resolve(); }
  const board = await round;
  assert.deepEqual(f.modelReads("u2"), []); assert.deepEqual(f.modelReads("u3"), []);
  assert.deepEqual(f.modelReads("u1"), [pollingModel, pollingPlan]);
  assert.deepEqual(f.modelReads("u4"), [pollingModel, pollingPlan]);
  assert.deepEqual([board.models.cn.account, board.models.intl.account], ["u1@example.test", "u4@example.test"]);
  assert.deepEqual(pollingIds(board), ["cn:u1", "intl:u4"]); f.assertAuth();
});

test("Magpie polling does not send either model plan read after disabling its in-flight catalog read", { timeout: 10000 }, async t => {
  const f = pollingFixture(t, { modelFirst: true }), r = f.runner;
  const cn = f.block("u2", pollingModel), intl = f.block("u3", pollingModel);
  const round = r.refreshBoard(0, ["cn:u1"]);
  const cnSignal = await cn.entered.promise;
  try { f.set("u2", false); assert.equal(cnSignal.aborted, false); } finally { cn.gate.resolve(); }
  const intlSignal = await intl.entered.promise;
  try { f.set("u3", false); assert.equal(intlSignal.aborted, false); } finally { intl.gate.resolve(); }
  const board = await round;
  assert.ok(cn.finished && intl.finished); assert.equal(cnSignal.aborted || intlSignal.aborted, false);
  assert.deepEqual(f.modelReads("u2"), [pollingModel]); assert.deepEqual(f.modelReads("u3"), [pollingModel]);
  assert.equal(board.models.cn, undefined); assert.equal(board.models.intl, undefined);
  assert.equal(r.modelSnapshot, null, "do not cache an interrupted catalog as fresh");
  f.seen.length = 0; f.set("u2", true); f.set("u3", true);
  const next = await r.refreshBoard(3600_000);
  assert.deepEqual(f.modelReads("u2"), [pollingModel, pollingPlan]); assert.deepEqual(f.modelReads("u3"), [pollingModel, pollingPlan]);
  assert.deepEqual([next.models.cn.account, next.models.intl.account], ["u2@example.test", "u3@example.test"]); f.assertAuth();
});

for (const [phase, uid, path] of [
  ["before starting", null, null],
  ["during board collection", "u1", pollingBalance],
  ["after the final model request starts", "u3", pollingPlan]
]) {
  test(`Magpie polling preserves the previous board when switch reads fail ${phase}`, { timeout: 10000 }, async t => {
    const f = pollingFixture(t), r = f.runner;
    const previous = await r.refreshBoard(), oldRows = structuredClone(previous.accounts), oldAt = previous.at;
    r.modelSnapshot.until = 0;
    f.seen.length = 0;
    const b = uid ? f.block(uid, path) : null;
    if (!b) writeFileSync(f.logins, "{");
    const round = r.refreshBoard(b ? 0 : 3600_000);
    if (b) {
      const signal = await b.entered.promise;
      try { writeFileSync(f.logins, "{"); assert.equal(signal.aborted, false); }
      finally { b.gate.resolve(); }
    }
    const sent = f.seen.length;
    assert.strictEqual(await round, previous);
    assert.deepEqual(previous.accounts, oldRows);
    assert.equal(previous.at, oldAt);
    assert.equal(r.boardStale, true);
    assert.equal(r.modelSnapshot, null);
    assert.equal(f.seen.length, sent, "do not start another request after switch reads fail");
    if (!b) assert.equal(sent, 0);
    f.set("u2", false);
    f.seen.length = 0;
    const recovered = await r.refreshBoard(3600_000);
    assert.notStrictEqual(recovered, previous);
    assert.ok(!pollingIds(recovered).includes("cn:u2"));
    assert.deepEqual(f.forUid("u2"), []);
    assert.ok(f.forUid("u1").includes(pollingBalance));
    assert.equal(r.boardStale, false);
    f.assertAuth();
  });
}

test("Magpie polling stops a 429 retry when the login is disabled during the retry wait", { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers(); t.after(() => gate.resolve());
  const f = pollingFixture(t, { clientOptions: { wait: async () => { entered.resolve(); await gate.promise; } } });
  let first = true;
  f.request = (uid, path) => {
    if (uid === "u2" && path === pollingBalance && first) { first = false; return Response.json({ code: 429 }, { status: 429 }); }
    return f.respond("https://fixture.test" + path);
  };
  const round = f.runner.refreshBoard(0, ["cn:u2"]); await entered.promise;
  try { f.set("u2", false); } finally { gate.resolve(); }
  await round;
  assert.deepEqual(f.forUid("u2"), [pollingBalance]); assert.ok(f.modelReads("u1").includes(pollingModel)); f.assertAuth();
});


test("Magpie task execution stops a 429 retry during backoff without reporting success", { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers(); t.after(() => gate.resolve());
  const f = pollingFixture(t, { clientOptions: { wait: async () => { entered.resolve(); await gate.promise; } } });
  const path = "/v2/activity/growth/tasks";
  f.request = (uid, requestPath) => uid === "u3" && requestPath === path && f.forUid(uid).length === 1
    ? Response.json({ code: 429 }, { status: 429 }) : f.respond("https://fixture.test" + requestPath);
  const job = f.runner.submit(["tasks"], ["intl:u3"]);
  await entered.promise;
  try { f.set("u3", false); } finally { gate.resolve(); }
  await settled(f.runner);
  assert.deepEqual(f.forUid("u3"), [path]);
  assert.equal(job.queue[0].status, "skipped");
  assert.equal(job.queue[0].completed, 0);
  assert.equal(job.queue[0].retryAt, 0);
  assert.equal(job.results[0]?.ok, false);
  assert.equal(job.results[0]?.skipped, true);
  assert.equal(job.retries.length, 1);
  assert.equal(job.status, "skipped");
  assert.deepEqual(job.counts, { succeeded: 0, failed: 0, limited: 0, total: 1, skipped: 1 });
  assert.throws(() => f.runner.retry(job.id), /没有需要重试的操作/);
  assert.deepEqual(f.runner.state.networkByRoute || {}, {});
  f.set("u3", true); f.seen.length = 0;
  f.request = null;
  const next = f.runner.submit(["tasks"], ["intl:u3"]);
  await settled(f.runner);
  assert.equal(next.status, "succeeded");
  assert.deepEqual(f.forUid("u3"), [path]);
  f.assertAuth();
});

test("Magpie task execution lets an in-flight response finish but blocks the next request", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), path = "/v2/activity/growth/tasks", b = f.block("u3", path);
  const job = f.runner.submit(["inspect"], ["intl:u3", "intl:u4"]);
  const signal = await b.entered.promise;
  try { f.set("u3", false); assert.equal(signal.aborted, false); } finally { b.gate.resolve(); }
  await settled(f.runner);
  assert.equal(b.finished, true);
  assert.deepEqual(f.forUid("u3"), [path]);
  assert.deepEqual(f.forUid("u4"), [path, "/activity/growth/streak", "/v2/activity/growth/energy"]);
  assert.equal(job.queue.find(r => r.account === "intl:u3").status, "skipped");
  assert.equal(job.queue.find(r => r.account === "intl:u4").status, "succeeded");
  assert.equal(job.status, "succeeded");
  assert.deepEqual(job.counts, { succeeded: 1, failed: 0, limited: 0, total: 2, skipped: 1 });
  f.assertAuth();
});

test("Magpie task execution preserves the result of an already completed final request", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), path = "/v2/activity/growth/tasks", b = f.block("u3", path);
  const job = f.runner.submit(["tasks"], ["intl:u3"]);
  const signal = await b.entered.promise;
  try { f.set("u3", false); assert.equal(signal.aborted, false); } finally { b.gate.resolve(); }
  await settled(f.runner);
  assert.equal(b.finished, true);
  assert.deepEqual(f.forUid("u3"), [path]);
  assert.equal(job.results[0]?.ok, true);
  assert.equal(job.status, "succeeded");
  f.assertAuth();
});

test("Magpie task transport guard covers direct fetcher calls and remains stopped", async t => {
  const f = pollingFixture(t), account = f.runner.list().find(a => a.id === "intl:u3");
  let stopped = false, sent = 0;
  const client = new WorkBuddyClient(account, f.config(), { gap: 0,
    beforeSend: () => {
      stopped ||= !f.runner.list().find(a => a.id === account.id)?.enabled;
      if (stopped) throw new Error("账号已停用");
    },
    fetcher: async () => { sent++; return Response.json({ code: 0 }); }
  });
  await client.fetcher("https://fixture.test/");
  f.set("u3", false);
  await assert.rejects(async () => client.fetcher("https://fixture.test/"), /账号已停用/);
  f.set("u3", true);
  await assert.rejects(async () => client.fetcher("https://fixture.test/"), /账号已停用/);
  assert.equal(sent, 1);
  f.assertAuth();
});

test("Magpie polling does not restart a stopped collection inside the old batch when re-enabled", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), b = f.block("u2", pollingBalance), later = f.block("u3", pollingBalance);
  const round = f.runner.refreshBoard(); await b.entered.promise;
  try { f.set("u2", false); } finally { b.gate.resolve(); }
  await later.entered.promise;
  try { f.set("u2", true); } finally { later.gate.resolve(); }
  const board = await round;
  assert.deepEqual(f.forUid("u2"), [pollingBalance]); assert.ok(!pollingIds(board).includes("cn:u2"));
  f.seen.length = 0;
  assert.ok(pollingIds(await f.runner.refreshBoard(3600_000)).includes("cn:u2"));
  assert.ok(f.forUid("u2").includes(pollingBalance)); f.assertAuth();
});

test("Magpie polling checks the switch between heartbeat pages without treating a stop as upstream refusal", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), r = f.runner; await r.refreshBoard(); f.seen.length = 0;
  const b = f.block("u2", pollingUsage), day = calendar(new Date(), "Asia/Shanghai").day;
  const sample = r.usageSamples.get("cn:u2"); sample.lastAt = `${day} 00:00:00`; sample.synced = Date.now();
  let page = true;
  f.request = (uid, path) => {
    if (uid === "u2" && path === pollingUsage && page) {
      page = false; return Response.json({ code: 0, data: { data: Array.from({ length: 200 }, (_, i) => ({ requestId: `fixture-${i}`, requestTime: `${day} 00:01:00`, credit: 1, model: "fixture" })) } });
    }
    return f.respond("https://fixture.test" + path);
  };
  const beat = r.heartbeat(); await b.entered.promise;
  try { f.set("u2", false); } finally { b.gate.resolve(); }
  await beat;
  assert.deepEqual(f.forUid("u2"), [pollingUsage]); assert.ok(f.forUid("u3").includes(pollingUsage));
  assert.equal(r.state.usageSkip["workbuddy#u2"], undefined);
  f.seen.length = 0; f.set("u2", true); await r.heartbeat();
  assert.ok(f.forUid("u2").includes(pollingUsage)); f.assertAuth();
});

test("Magpie polling skips a disabled account waiting for a manual usage backfill", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), r = f.runner, b = f.block("u1", pollingUsage);
  r.requestUsageHistory({ from: "2020-01-02", to: "2020-01-02", accounts: ["cn:u1", "cn:u2"] });
  const backfill = r.usageBackfill; await b.entered.promise;
  try { f.set("u2", false); } finally { b.gate.resolve(); }
  await backfill;
  assert.ok(f.forUid("u1").includes(pollingUsage)); assert.deepEqual(f.forUid("u2"), []);
  assert.equal(r.usageBackfillState.failed, true); f.assertAuth();
});

test("Magpie polling skips an international login queued behind two occupied workers", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), config = f.config();
  config.concurrency = 2; writeJSON(join(f.dir, "config.json"), config);
  const a = f.block("u1", pollingBalance), b = f.block("u2", pollingBalance);
  const round = f.runner.refreshBoard();
  await Promise.all([a.entered.promise, b.entered.promise]);
  try {
    assert.deepEqual(f.forUid("u3"), []); assert.deepEqual(f.forUid("u4"), []);
    f.set("u3", false);
  } finally { a.gate.resolve(); b.gate.resolve(); }
  const board = await round;
  assert.ok(a.finished && b.finished);
  assert.deepEqual(f.forUid("u3"), []);
  assert.ok(f.forUid("u4").includes(pollingBalance));
  assert.deepEqual(pollingIds(board), ["cn:u1", "cn:u2", "intl:u4"]);
  f.seen.length = 0; f.set("u3", true);
  assert.ok(pollingIds(await f.runner.refreshBoard(3600_000)).includes("intl:u3"));
  assert.ok(f.forUid("u3").includes(pollingBalance)); f.assertAuth();
});

test("personal logins come first and enterprise logins last, whatever the login file order", t => {
  const p = fixture(t), file = join(p.magpieDir, "plugin-auth.json");
  writeJSON(file, {
    "workbuddy#ent": { ...p.auth, uid: "u3", enterpriseId: "ent-1" },
    "workbuddy#u1": p.auth,
    "workbuddy-ai": { ...p.auth, uid: "u2" }
  });
  assert.deepEqual(accounts(p.config()).map(a => [a.id, a.enterprise]), [["cn:u1", false], ["cn:u3", true], ["intl:u2", false]]);
});

test("requests use Magpie's saved login without renewing it or changing the auth file", async t => {
  const p = fixture(t), file = join(p.magpieDir, "plugin-auth.json");
  const saved = { ...readJSON(file), "workbuddy#u1": { ...p.auth, access: "magpie-access", expires: Date.now() + 30_000 } };
  writeJSON(file, saved);
  const seen = [];
  const client = new WorkBuddyClient(accounts(p.config())[0], p.config(), { gap: 0, fetcher: async (url, { headers }) => {
    seen.push([new URL(url).pathname, headers.Authorization]);
    return Response.json({ code: 0, data: { ready: true } });
  } });
  assert.deepEqual(await client.request("/v3/config"), { ready: true });
  assert.deepEqual(seen, [["/v3/config", "Bearer magpie-access"]]);
  assert.deepEqual(readJSON(file), saved);
});

test("retired renewal slots disappear from saved config and old renewals stay out of the board", t => {
  const p = fixture(t), config = p.config();
  config.schedules.keepalive = ["09:22"];
  config.schedules.tasks = ["09:11"];
  config.intlSchedules.keepalive = ["10:22"];
  config.intlSchedules.web = ["12:50"];
  const file = join(p.dir, "config.json");
  writeJSON(file, config);
  const runner = new Runner(p.dir), now = new Date().toISOString();
  runner.state.jobs.push({ actions: ["keepalive"], status: "succeeded", created: now, logs: [] });
  const saved = readJSON(file);
  assert.deepEqual(saved.schedules, { daily: [], tasks: ["09:11"], sweep: [], night: [] });
  assert.deepEqual(saved.intlSchedules, { daily: [], web: ["12:50"] });
  assert.deepEqual(runner.status().jobs, []);
  assert.deepEqual(runner.boardView().jobs, []);
  assert.throws(() => runner.submit(["keepalive"], ["cn:u1"]), /无效的操作/);
});

test("legacy Plus auto-update preference is ignored without changing Magpie settings", () => {
  const saved = { ...defaults, autoUpdate: true, schedules: { ...defaults.schedules, daily: ["07:12"] } };
  assert.equal("autoUpdate" in settle(saved), false);
  assert.equal("autoUpdate" in validateConfig(saved), false);
  assert.deepEqual(settle(saved).schedules.daily, ["07:12"]);
});

test("timer slots survive restart and do not run twice at the same minute", async t => {
  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules.tasks = ["09:00"];
  writeJSON(join(p.dir, "config.json"), config);
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => Response.json({ code: 0, data: { tasks: [] } }) });
  runner.tick(new Date("2026-10-29T00:59:00Z")); assert.equal(runner.state.jobs.length, 0);
  runner.tick(new Date("2026-10-29T01:00:00Z")); await settled(runner);
  assert.equal(runner.state.jobs.length, 1);
  assert.equal(runner.state.jobs[0].status, "succeeded");
  const file = join(p.dir, "state.json"), old = readJSON(file), key = "2026-10-29:tasks:09:00";
  old.slots[key] = { job: old.slots[key].job, attempts: 1 }; // legacy record still has matching history
  writeJSON(file, old);
  new Runner(p.dir).tick(new Date("2026-10-29T01:00:30Z"));
  const restored = readJSON(file);
  assert.equal(restored.jobs.length, 1);
  assert.equal(restored.slots[key].status, "succeeded");
});

test("startup migrates valid legacy slot history even when an empty slot entry is present", t => {
  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules.tasks = ["09:00"];
  writeJSON(join(p.dir, "config.json"), config);
  const file = join(p.dir, "state.json"), state = readJSON(file), key = "2026-10-29:tasks:09:00";
  const finished = "2026-10-29T01:00:15.000Z";
  const job = { id: "legacy-completed", actions: ["tasks"], accounts: ["cn:u1"], status: "succeeded", logs: [], finished };
  state.slots = { "2026-10-28:tasks:09:00": null, [key]: { job: job.id, attempts: 1 } };
  state.jobs = [job];
  writeJSON(file, state);
  const runner = new Runner(p.dir);
  runner.tick(new Date("2026-10-29T01:00:30Z"));
  assert.deepEqual(runner.state.jobs, [job], "startup preserves history and does not dispatch the completed slot again");
  assert.deepEqual(readJSON(file).slots[key], { job: job.id, attempts: 1, status: "succeeded", finished });
  assert.deepEqual(p.config(), config);
});

test("startup recovers a complete state surrounded by NULs without losing jobs or slot records", t => {
  const { dir } = fixture(t), file = join(dir, "state.json"), state = readJSON(file);
  const key = "2026-10-29:tasks:09:00", finished = "2026-10-29T01:00:15.000Z";
  state.jobs = [{ id: "completed", actions: ["tasks"], accounts: ["cn:u1"], status: "succeeded", logs: [], finished }];
  state.slots[key] = { job: "completed", status: "succeeded", attempts: 1, finished };
  const damaged = Buffer.from(`\0${JSON.stringify(state)}\n\0\0`);
  writeFileSync(file, damaged);
  const runner = new Runner(dir);
  assert.deepEqual(runner.state.jobs, state.jobs);
  assert.deepEqual(runner.state.slots, state.slots);
  assert.equal(runner.state.recoveredAt, undefined);
  const backups = readdirSync(dir).filter(name => name.startsWith("state-backup-"));
  assert.equal(backups.length, 1);
  assert.deepEqual(readFileSync(join(dir, backups[0], "state.json")), damaged);
  assert.deepEqual(readJSON(file), runner.state);
});

test("unreadable state is backed up and does not replay today's slots or pre-recovery page requests", async t => {
  const { dir, config } = fixture(t), file = join(dir, "state.json"), cfgFile = join(dir, "config.json");
  const damaged = Buffer.alloc(64);
  writeFileSync(file, damaged);
  const cfg = config();
  cfg.enabled = cfg.intlEnabled = true;
  cfg.schedules.tasks = ["00:00"];
  cfg.intlSchedules.daily = ["00:00"];
  writeJSON(cfgFile, cfg);
  const authFile = join(cfg.magpieDir, "plugin-auth.json"), auth = readJSON(authFile);
  writeJSON(authFile, { ...auth, "workbuddy-ai": { ...auth["workbuddy#u1"], uid: "u2" } });
  const runner = new Runner(dir);
  const backup = readdirSync(dir).find(name => name.startsWith("state-backup-"));
  assert.ok(backup);
  assert.deepEqual(readFileSync(join(dir, backup, "state.json")), damaged);
  if (process.platform !== "win32") assert.equal(statSync(join(dir, backup, "state.json")).mode & 0o777, 0o600);
  assert.deepEqual(readJSON(cfgFile), cfg);
  const restarted = new Runner(dir), at = restarted.state.recoveredAt;
  assert.ok(Number.isFinite(at) && at > 0);
  assert.equal(at, runner.state.recoveredAt);
  assert.equal(restarted.boardView().enabled, false);
  assert.equal(restarted.boardView().intlEnabled, false);
  const now = new Date(at), next = new Date(at + 86400_000);
  assert.ok(restarted.today(cfg, now).slots.every(s => s.paused));
  assert.ok(restarted.today(cfg, next).slots.every(s => !s.paused));
  let runs = 0;
  restarted.run = async () => { runs++; };
  restarted.tick(now);
  assert.equal(restarted.state.jobs.length, 0);
  const replay = await restarted.pageRequest({ id: "unknowable-previous-job", at: at - 1, action: "activity" });
  assert.equal(replay.ok, false);
  assert.equal(replay.beforeDispatch, undefined, "do not assume this request never ran before corruption");
  assert.equal(runs, 0);
  restarted.tick(next);
  assert.equal(runs, 2);
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith("state-backup-")), [backup]);
});

test("a successful slot survives job history eviction and a restart without rerunning", async t => {
  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules.tasks = ["09:00", "09:10"];
  writeJSON(join(p.dir, "config.json"), config);
  let calls = 0;
  const client = { gap: 0, fetcher: async () => { calls++; return Response.json({ code: 0, data: { tasks: [] } }); } };
  const runner = new Runner(p.dir, client), due = new Date("2026-10-29T01:00:00Z");
  runner.tick(due);
  await settled(runner);
  const first = runner.state.jobs[0], key = "2026-10-29:tasks:09:00";
  assert.equal(first.status, "succeeded");
  assert.ok(calls > 0);

  // Fill the visible history and let a real submission evict the successful job.
  runner.state.jobs.unshift(...Array.from({ length: 99 }, (_, i) => ({ ...first, id: `history-${i}` })));
  runner.submit(["inspect"], ["cn:u1"]);
  await settled(runner);
  assert.equal(runner.state.jobs.length, 100);
  assert.ok(!runner.state.jobs.some(j => j.id === first.id));
  config.schedules.tasks.unshift("08:50");
  writeJSON(join(p.dir, "config.json"), config);
  const legacyKey = "2026-10-29:tasks:08:50";
  runner.state.slots[legacyKey] = { job: "evicted-before-the-upgrade", attempts: 1 };
  runner.save();
  const before = calls, restarted = new Runner(p.dir, client);
  restarted.tick(new Date("2026-10-29T01:01:00Z"));
  await settled(restarted);
  assert.equal(calls, before, "no requests for the completed slot");
  assert.equal(restarted.state.slots[key].job, first.id);
  assert.equal(restarted.state.slots[legacyKey].attempts, 1, "an unknown legacy outcome is not retried");
  assert.equal(restarted.today(config, due).slots.find(s => s.at === "09:00").status, "succeeded");

  restarted.tick(new Date("2026-10-29T01:10:00Z"));
  await settled(restarted);
  assert.ok(calls > before, "a different due slot still runs");
  assert.equal(restarted.state.jobs[0].trigger, "schedule:tasks:09:10");
});

test("the sweep slot runs its claim-only action without reporting events", async t => {
  const p = fixture(t), config = p.config(), paths = [];
  config.enabled = true; config.schedules.sweep = ["09:30"];
  writeJSON(join(p.dir, "config.json"), config);
  const runner = new Runner(p.dir, { gap: 0, fetcher: async url => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path === "/v2/activity/growth/tasks") return Response.json({ code: 0, data: { tasks: [] } });
    if (path === "/portal/activity/config") return Response.json({ code: 0, data: { config: { in_period: false } } });
    throw new Error("unexpected endpoint " + path);
  } });
  runner.tick(new Date("2026-10-29T01:30:00Z")); await settled(runner);
  assert.deepEqual(runner.state.jobs.map(j => [j.trigger, j.actions, j.status]), [["schedule:sweep:09:30", ["sweep"], "succeeded"]]);
  assert.ok(!paths.includes("/v2/report"));
});

test("each build runs its own slots; settings from before the split carry on from China's", async t => {
  const p = fixture(t), authFile = join(p.magpieDir, "plugin-auth.json"), auths = readJSON(authFile);
  auths["workbuddy-ai"] = { type: "oauth", uid: "u9", accountId: "abroad", access: "intl-access", expires: Date.now() + 86400_000 };
  writeJSON(authFile, auths);
  // Saved by 0.5.6: no intlSchedules. WorkBuddy AI takes China's times, its web conversation at the new 10:31 default.
  const { intlSchedules: _, intlEnabled: __, ...old } = { ...p.config(), enabled: true, schedules: { daily: ["09:00"], tasks: [], night: [], keepalive: ["22:00"] } };
  writeJSON(join(p.dir, "config.json"), old);
  assert.deepEqual(intlSchedules(old), { daily: ["09:00"], web: ["10:31"] });
  // Saved by 0.5.7 or 0.5.8: WorkBuddy AI's growth-task slot is dropped, the rest kept.
  assert.deepEqual(intlSchedules({ intlSchedules: { daily: ["08:00"], tasks: ["09:10"], web: [], keepalive: ["22:00"] } }), { daily: ["08:00"], web: [] });
  assert.ok(!plan({ ...old, intlSchedules: { daily: [], tasks: ["09:10"], web: [], keepalive: [] } }).some(s => s.kind === "intl-tasks"));
  assert.deepEqual(plan(settle(old)).map(s => `${s.kind}:${s.actions.join("+")}`), ["daily:activity+travel+bonus", "tasks:tasks", "sweep:sweep", "night:night", "intl-daily:activity+bonus", "intl-web:web"]);
  assert.equal(intlSchedules({ schedules: { ...old.schedules, daily: [] } }).web.length, 0, "activity off before, no web conversation now");
  assert.ok(!plan({ ...old, intlWeb: false }).some(s => s.kind === "intl-web"));

  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => Response.json({ code: 0, data: {} }) }, { pace: () => 0 });
  runner.tick(new Date("2026-10-29T01:00:00Z")); await settled(runner);
  runner.tick(new Date("2026-10-29T01:00:30Z")); await settled(runner);
  const jobs = () => runner.state.jobs.map(j => `${j.trigger}=${j.accounts.join(",")}:${j.actions.join("+")}`).sort();
  assert.deepEqual(jobs(), ["schedule:daily:09:00=cn:u1:activity+travel+bonus", "schedule:intl-daily:09:00=intl:u9:activity+bonus"]);
  runner.tick(new Date("2026-10-29T02:31:00Z")); await settled(runner);
  assert.ok(jobs().includes("schedule:intl-web:10:31=intl:u9:web"));
  assert.equal(runner.state.jobs.length, 4);
  assert.deepEqual(runner.today(runner.config(), new Date("2026-10-29T03:00:00Z")).slots.map(s => s.kind), ["daily", "intl-daily", "sweep", "intl-web", "sweep"]);

  // WorkBuddy AI paused from the page: its slots wait as paused, China's run on.
  runner.pageRequest({ id: "p1", action: "intl-off", at: Date.now() });
  assert.deepEqual([runner.config().enabled, runner.config().intlEnabled], [true, false]);
  const today = runner.today(runner.config(), new Date("2026-10-29T03:00:00Z"));
  assert.deepEqual(today.slots.filter(s => s.paused).map(s => s.kind), ["intl-daily", "intl-web"]);
  assert.deepEqual([today.next.kind, today.next.at], ["sweep", "22:11"], "the next slot is one that runs");
  const intlBefore = jobs().filter(j => j.startsWith("schedule:intl-"));
  runner.tick(new Date("2026-10-29T14:11:00Z")); await settled(runner);
  assert.deepEqual(jobs().filter(j => j.startsWith("schedule:intl-")), intlBefore);
  assert.equal(runner.boardView().intlEnabled, false);
});

test("paused schedules, paused tasks and disabled accounts make no jobs", t => {
  const p = fixture(t), config = p.config();
  config.schedules.tasks = ["09:00"];
  writeJSON(join(p.dir, "config.json"), config);
  const runner = new Runner(p.dir); runner.tick(new Date("2026-10-29T02:00:00Z"));
  assert.equal(runner.state.jobs.length, 0);
  config.enabled = true; config.disabledAccounts = ["cn:u1"];
  writeJSON(join(p.dir, "config.json"), config); runner.tick(new Date("2026-10-29T02:00:00Z"));
  assert.equal(runner.state.jobs.length, 0);
  assert.throws(() => runner.submit(["all"], ["cn:u1"]), /停用/);
  config.disabledAccounts = []; config.pausedAccounts = ["cn:u1"];
  writeJSON(join(p.dir, "config.json"), config);
  assert.equal(runner.status().accounts[0].paused, true);
  runner.tick(new Date("2026-10-29T02:00:00Z"));
  assert.equal(runner.state.jobs.length, 0);
});

test("restarting an unfinished job records interruption instead of success", t => {
  const p = fixture(t), state = readJSON(join(p.dir, "state.json"));
  state.jobs.push({ id: "before-crash", status: "running", logs: [], results: [] });
  writeJSON(join(p.dir, "state.json"), state);
  const runner = new Runner(p.dir);
  assert.equal(runner.state.jobs[0].status, "interrupted");
  assert.match(runner.state.jobs[0].logs[0].message, /重启/);
});

test("HTTP service serves the panel, rejects cross-site mutations, and validates schedule inputs", async t => {
  const p = fixture(t), { server } = createService({ dir: p.dir });
  server.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const panel = await fetch(base); assert.equal(panel.status, 200); assert.match(await panel.text(), /猫猫旅行/);
  const denied = await fetch(base + "/api/run", { method: "POST", headers: { Origin: "https://unrelated.example", "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify({ action: "all" }) });
  assert.equal(denied.status, 403);
  const malformed = await fetch(base + "/api/config", { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify({ ...p.config(), schedules: { ...p.config().schedules, daily: ["25:00"] } }) });
  assert.equal(malformed.status, 400);
  const checkin = await fetch(base + "/api/run", { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify({ action: "checkin" }) });
  assert.equal(checkin.status, 400);
  assert.match((await checkin.json()).error, /无效的操作/);
  const status = await (await fetch(base + "/api/status")).text(); assert.ok(!status.includes("private-access"));
});

test("HTTP status and config mask proxy credentials and preserve them when schedules are saved", async t => {
  const p = fixture(t);
  const proxy = "http://cn-user:cn-private@with-at@cn-proxy.example:8080";
  const intlProxy = "http://intl-user:intl-private@intl-proxy.example:8080";
  writeJSON(join(p.dir, "config.json"), { ...p.config(), proxy, intlProxy });
  const { server } = createService({ dir: p.dir });
  server.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const save = config => fetch(base + "/api/config", { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify(config) });

  const status = await fetch(base + "/api/status").then(r => r.json());
  const masked = ["http://***@cn-proxy.example:8080", "http://***@intl-proxy.example:8080"];
  assert.doesNotMatch(JSON.stringify(status), /cn-user|cn-private|with-at|intl-user|intl-private/);
  assert.deepEqual([status.config.proxy, status.config.intlProxy], masked);

  const schedules = { ...status.config.schedules, daily: ["09:21"] };
  const saved = await save({ ...status.config, schedules, intlEnabled: true });
  assert.equal(saved.status, 200);
  const shown = await saved.json();
  assert.doesNotMatch(JSON.stringify(shown), /cn-user|cn-private|with-at|intl-user|intl-private/);
  assert.deepEqual([shown.proxy, shown.intlProxy], masked);
  assert.deepEqual([p.config().proxy, p.config().intlProxy, p.config().schedules, p.config().intlEnabled], [proxy, intlProxy, schedules, true]);

  const replacement = "http://new-user:new-private@new-proxy.example:8080";
  const { proxy: _, ...otherSettings } = shown;
  const updated = await save({ ...otherSettings, intlProxy: replacement });
  assert.equal(updated.status, 200);
  const updatedConfig = await updated.json();
  assert.equal(updatedConfig.intlProxy, "http://***@new-proxy.example:8080");
  assert.doesNotMatch(JSON.stringify(updatedConfig), /new-user|new-private/);
  assert.deepEqual([p.config().proxy, p.config().intlProxy], [proxy, replacement]);

  const stale = await save(shown);
  assert.equal(stale.status, 400);
  assert.equal(p.config().intlProxy, replacement, "a stale masked address must not replace the current proxy");

  for (const [input, expected] of [["direct", ""], ["", proxy]]) {
    const res = await save({ ...updatedConfig, intlProxy: input });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).intlProxy, input);
    assert.equal(p.config().intlProxy, input);
    assert.equal(proxyFor(p.config(), "intl"), expected);
  }
});

test("local config patches preserve settings saved through Magpie and by other requests", async t => {
  const p = fixture(t);
  const { server } = createService({ dir: p.dir });
  server.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, value) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify(value) });
  const proxy = "http://test-user:test-private@intl-proxy.example:8080";
  const page = await post("/api/page", { id: "proxy-change", at: Date.now(), action: "config", config: { intlProxy: proxy } });
  assert.equal((await page.json()).ok, true);

  const [schedule, account] = await Promise.all([
    post("/api/config", { intlEnabled: true }),
    post("/api/config", { pausedAccounts: ["cn:u1"] })
  ]);
  assert.equal(schedule.status, 200);
  assert.equal(account.status, 200);
  assert.equal((await schedule.json()).intlProxy, "http://***@intl-proxy.example:8080");
  assert.equal((await account.json()).intlProxy, "http://***@intl-proxy.example:8080");
  const saved = p.config();
  assert.deepEqual([saved.enabled, saved.intlEnabled, saved.pausedAccounts, saved.intlProxy], [false, true, ["cn:u1"], proxy]);
  const invalid = await post("/api/config", { schedules: { ...saved.schedules, daily: ["25:00"] }, intlEnabled: false });
  assert.equal(invalid.status, 400);
  assert.deepEqual(p.config(), saved, "an invalid patch saves nothing");
});

// After a plugin update the running service still has the old code; the
// newer plugin asks it to step aside, never while a job runs.
test("an older service steps aside for a newer plugin, never mid-job; the same or an older plugin leaves it be", async t => {
  assert.ok(newer("0.5.10", "0.5.9") && newer("1.0.0", "0.9.9") && !newer("0.5.4", "0.5.4") && !newer("0.5.3", "0.5.4") && newer("0.5.5", undefined));
  const p = fixture(t);
  let stopped = 0;
  const { server, runner } = createService({ dir: p.dir, stop: () => { stopped++; } });
  server.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = v => fetch(base + "/api/handoff", { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify({ version: v }) });
  assert.equal((await (await fetch(base + "/api/status")).json()).version, version);
  assert.equal((await ask(version)).status, 409);
  runner.state.jobs.unshift({ id: "j", actions: ["tasks"], accounts: [], status: "running", logs: [] });
  const busy = await ask("999.0.0");
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).busy, true);
  assert.equal(stopped, 0);
  runner.state.jobs[0].status = "succeeded";
  assert.equal((await ask("999.0.0")).status, 202);
  assert.equal(stopped, 1);

  // The plugin side: asks only a service older than itself, then waits for it to go.
  const calls = [];
  let gone = false;
  const fetcher = async (url, init = {}) => {
    calls.push(new URL(url).pathname);
    if (gone) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
    if (url.endsWith("/api/status")) return Response.json({ config: {}, version: "0.5.4" });
    gone = true;
    return Response.json({ stopping: true }, { status: 202 });
  };
  assert.equal(await handoff({ fetcher, wait: async () => {}, mine: "0.5.4" }), "current");
  assert.equal(await handoff({ fetcher, wait: async () => {}, mine: "0.5.5" }), "stopped");
  assert.deepEqual(calls, ["/api/status", "/api/status", "/api/handoff", "/api/status"]);
  // A busy service is asked again a minute later.
  const later = [];
  const busyFetcher = async url => url.endsWith("/api/status") ? Response.json({ config: {}, version: "0.5.4" }) : Response.json({ busy: true }, { status: 409 });
  assert.equal(await handoff({ fetcher: busyFetcher, wait: async () => {}, mine: "0.5.5", retry: (f, ms) => later.push(ms) }), "busy");
  assert.deepEqual(later, [60_000]);
});

test("handoff retries a timed-out status once; only a confirmed older listener is asked to stop", async () => {
  for (const scenario of ["older", "busy", "same", "newer", "refused", "unresponsive", "foreign"]) {
    const paths = [];
    const fetcher = async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (paths.length === 1 || scenario === "unresponsive") throw new DOMException("timeout", "TimeoutError");
      if (path === "/api/handoff") return Response.json(scenario === "busy" ? { busy: true } : {}, { status: scenario === "busy" ? 409 : 202 });
      if (scenario === "refused" || paths.length > 2) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
      if (scenario === "foreign") return Response.json({ error: "not Plus" }, { status: 503 });
      return Response.json({ config: {}, version: ({ same: "0.8.18", newer: "0.8.19" })[scenario] || "0.8.15" });
    };
    const run = handoff({ fetcher, mine: "0.8.18", wait: async () => {}, tries: 1 });
    if (scenario === "unresponsive") await assert.rejects(run, /后台无响应.*127\.0\.0\.1.*service\.log/);
    else if (scenario === "foreign") await assert.rejects(run, /无法确认/);
    else assert.equal(await run, ({ older: "stopped", busy: "busy", refused: "none" })[scenario] || "current");
    assert.deepEqual(paths, ["/api/status", "/api/status", ...(scenario === "older" ? ["/api/handoff", "/api/status"] : scenario === "busy" ? ["/api/handoff"] : [])]);
  }
});

test("handoff checks status after ECONNRESET before deciding whether the service is absent", async () => {
  for (const recovery of ["new", "refused", "reset"]) {
    const paths = [];
    const fetcher = async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (paths.length === 1 || recovery === "reset") throw Object.assign(new Error("loopback reset"), { code: "ECONNRESET" });
      if (recovery === "refused") throw Object.assign(new Error("no listener"), { code: "ECONNREFUSED" });
      return Response.json({ config: {}, version: "0.8.39" });
    };
    const run = handoff({ fetcher, mine: "0.8.39", wait: async () => {}, tries: 1 });
    if (recovery === "reset") await assert.rejects(run, /后台.*连接被重置/);
    else assert.equal(await run, recovery === "refused" ? "none" : "current");
    assert.deepEqual(paths, ["/api/status", "/api/status"], "only an idempotent read was retried");
  }
});

test("handoff verifies the listener when a service restarts without an observable port gap", async () => {
  for (const replacement of ["0.7.10", "0.8.3"]) {
    let asked = false;
    const fetcher = async url => {
      if (url.endsWith("/api/handoff")) { asked = true; return Response.json({}, { status: 202 }); }
      return Response.json({ config: {}, version: asked ? replacement : "0.7.10" });
    };
    assert.equal(await handoff({ fetcher, wait: async () => {}, mine: "0.8.3" }), replacement === "0.8.3" ? "current" : "old");
  }
});

test("a rate limit is retried, then defers the slot instead of failing it", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T01:10:00Z") });
  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules.tasks = ["09:10"];
  writeJSON(join(p.dir, "config.json"), config);
  let calls = 0, limited = true;
  const waits = [];
  const fetcher = async () => { calls++; return limited ? new Response("{}", { status: 429, headers: { "Retry-After": "2" } }) : Response.json({ code: 0, data: { tasks: [] } }); };
  const client = { gap: 0, fetcher, wait: async ms => { waits.push(ms); } };
  const runner = new Runner(p.dir, client);
  runner.tick(); await settled(runner);
  const first = runner.state.jobs[0];
  assert.equal(first.status, "deferred");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [2000, 2000]);
  assert.match(first.logs.at(-1).message, /被限流/);
  // After eviction and restart, a known failure still observes the retry interval.
  runner.state.jobs = [];
  runner.save();
  const restarted = new Runner(p.dir, client);
  limited = false;
  t.mock.timers.tick(15 * 60_000 - 1);
  restarted.tick();
  assert.equal(restarted.state.jobs.length, 0);
  assert.equal(calls, 3);
  t.mock.timers.tick(1);
  restarted.tick(); await settled(restarted);
  assert.equal(restarted.state.jobs.length, 1);
  assert.equal(restarted.state.jobs[0].status, "succeeded");
  assert.equal(restarted.state.jobs[0].retryOf, first.id);
  assert.equal(restarted.state.jobs[0].attempt, 2);
});

test("an upstream restriction pauses that account's automatic runs for the day", async t => {
  assert.ok(isRestricted(403, { code: 11140, msg: "request illegal" }));
  assert.ok(isRestricted(403, { code: "11140", msg: "账号存在异常行为，已被限制使用" }));
  assert.ok(isRestricted(403, { code: 11140, msg: "Your account shows unusual activity." }));
  assert.ok(isRestricted(400, { msg: "11-128 Illegal API invocation from an unapproved channel" }));
  assert.ok(!isRestricted(403, { msg: "permission denied" }));

  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules.tasks = ["09:10", "21:10"];
  writeJSON(join(p.dir, "config.json"), config);
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => Response.json({ code: 11140, msg: "request illegal" }, { status: 403 }) });
  runner.tick(new Date("2026-10-29T01:10:00Z")); await settled(runner);
  assert.equal(runner.state.jobs.length, 1);
  assert.equal(runner.state.jobs[0].status, "failed", JSON.stringify(runner.state.jobs[0].logs));
  assert.equal(runner.state.restricted["cn:u1"].day, "2026-10-29");
  assert.match(runner.state.jobs[0].logs.at(-1).message, /今天暂停这个账号的自动任务/);

  runner.tick(new Date("2026-10-29T13:10:00Z")); await settled(runner);
  assert.equal(runner.state.jobs.length, 1, "the later slot does not retry a restricted account");

  runner.clientOptions = { gap: 0, fetcher: async () => Response.json({ code: 0, data: { tasks: [] } }) };
  runner.submit(["tasks"], ["cn:u1"], "manual"); await settled(runner);
  assert.equal(runner.state.restricted["cn:u1"], undefined);
});

test("provider or model-only 11140 does not pause an account for the day", async t => {
  assert.equal(isRestricted(429, { code: 11140, msg: "The model provider is rate-limiting requests." }), false);
  assert.equal(isRestricted(403, { code: 10001, msg: "request illegal" }), false);
  const p = fixture(t), config = p.config();
  config.enabled = true;
  config.schedules.tasks = ["09:10", "21:10"];
  writeJSON(join(p.dir, "config.json"), config);
  let denied = true, calls = 0;
  const paths = [];
  const fetcher = async url => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path === "/v2/activity/growth/subscribe-task/status") return Response.json({ code: 0, data: {} });
    if (path === "/v2/activity/growth/tasks") calls++;
    return denied ? Response.json({ code: 11140, msg: "该模型已被限制使用，请稍后再试" }, { status: 403 }) : Response.json({ code: 0, data: { tasks: [] } });
  };
  const runner = new Runner(p.dir, { gap: 0, fetcher });
  runner.tick(new Date("2026-10-29T01:10:00Z")); await settled(runner);
  assert.equal(calls, 1);
  assert.deepEqual(paths, ["/v2/activity/growth/subscribe-task/status", "/v2/activity/growth/tasks"]);
  const first = runner.state.jobs[0];
  assert.equal(first.status, "failed");
  assert.equal(runner.state.restricted?.["cn:u1"], undefined);
  assert.doesNotMatch(first.logs.map(log => log.message).join("\n"), /暂停这个账号的自动任务/);
  runner.state.slots["2026-10-29:tasks:09:10"].attempts = 3;
  denied = false;
  runner.tick(new Date("2026-10-29T13:10:00Z")); await settled(runner);
  assert.ok(calls > 1);
  assert.equal(runner.state.jobs[0].status, "succeeded");
  assert.equal(runner.state.jobs[0].trigger, "schedule:tasks:21:10");
});

test("a one-task job carries its code to the engine and rejects a missing task", async t => {
  const p = fixture(t);
  let reported = false;
  const fetcher = async url => {
    const path = new URL(url).pathname;
    if (path === "/v2/activity/growth/tasks") return Response.json({ code: 0, data: { tasks: [
      { task_code: "chat_5", title: "聊天 5 次", accept_status: reported ? "completed" : "accepted", progress: { current: reported ? 1 : 0, target: 1 }, reward_credit: 100 }
    ] } });
    if (path === "/v2/report") { reported = true; return Response.json({ code: 0, data: {} }); }
    if (path === "/activity/growth/tasks/chat_5/claim") return Response.json({ code: 0, data: { credit: 100 } });
    throw new Error("unexpected endpoint " + path);
  };
  const runner = new Runner(p.dir, { gap: 0, fetcher });
  assert.throws(() => runner.submit(["task"], ["cn:u1"], "manual", {}), /无效的任务/);
  const job = runner.submit(["task"], ["cn:u1"], "manual", { task: "chat_5" });
  assert.equal(job.task, "chat_5");
  await settled(runner);
  assert.equal(job.status, "succeeded", JSON.stringify(job.logs));
  assert.deepEqual(job.results.map(r => [r.action, r.data]), [["task", { task: "chat_5", outcome: "claimed" }]]);

  // Magpie's sandboxed page hands the account and task code back through its
  // saved request.
  runner.clientOptions = { gap: 0, fetcher: async url => {
    if (new URL(url).pathname === "/v2/activity/growth/tasks") return Response.json({ code: 0, data: { tasks: [
      { task_code: "first_buddy", title: "领取一只 Buddy", accept_status: "claimed", progress: { current: 1, target: 1 } }
    ] } });
    throw new Error("unexpected endpoint " + new URL(url).pathname);
  } };
  const note = runner.pageRequest({ id: "page-task", action: "task", at: Date.now(), accounts: ["cn:u1"], task: "first_buddy" });
  assert.equal(note.ok, true, note.error);
  const pageJob = runner.state.jobs.find(j => j.id === note.job);
  assert.deepEqual([pageJob.actions, pageJob.task, pageJob.accounts], [["task"], "first_buddy", ["cn:u1"]]);
  await settled(runner);
  assert.equal(pageJob.status, "succeeded", JSON.stringify(pageJob.logs));
});

test("consecutive network failures pause scheduled runs; a manual success clears the pause", async t => {
  const reset = () => Object.assign(new Error("ECONNRESET: The socket connection was closed unexpectedly."), { code: "ECONNRESET" });
  assert.ok(dropped(reset()));
  assert.ok(dropped(new Error("The operation timed out.")));
  assert.ok(!dropped(Object.assign(new Error("HTTP 403，denied"), { status: 403 })));

  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules.tasks = ["09:10", "21:10"];
  writeJSON(join(p.dir, "config.json"), config);
  let calls = 0;
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => { calls++; throw reset(); } });
  for (let i = 0; i < 3; i++) { runner.submit(["tasks"], ["cn:u1"], `schedule:test:${i}`); await settled(runner); }
  assert.equal(calls, 3, "each failed job stops at its first network request");
  assert.equal(runner.state.jobs.length, 3);
  assert.match(runner.state.jobs[0].logs.at(-1).message, /网络\/代理连续失败 3 次/);
  assert.ok(runner.boardView().networkPaused?.until > Date.now());

  // Scheduled runs wait out the pause; a manual run can still test recovery.
  const before = runner.state.jobs.length;
  runner.tick(new Date("2026-10-29T01:10:00Z")); await settled(runner);
  assert.equal(runner.state.jobs.length, before);
  runner.clientOptions = { gap: 0, fetcher: async () => Response.json({ code: 0, data: { tasks: [] } }) };
  runner.submit(["tasks"], ["cn:u1"], "manual"); await settled(runner);
  assert.equal(runner.boardView().networkPaused, null);
  assert.match(runner.state.jobs[0].logs.map(l => l.message).join("\n"), /网络\/代理已恢复/);
});

const fixtureProxy = "http://fixture-user:fixture-proxy-secret@proxy.example.test";
function networkFixture(t, intlProxy, proxy = fixtureProxy) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T01:10:00Z") });
  const p = fixture(t), config = p.config();
  Object.assign(config, { proxy, intlProxy, enabled: true, intlEnabled: true });
  config.schedules.tasks = ["09:10"];
  config.intlSchedules.daily = ["09:10"];
  writeJSON(join(p.dir, "config.json"), config);
  writeJSON(join(p.magpieDir, "plugin-auth.json"), { workbuddy: p.auth, "workbuddy-ai": { ...p.auth, uid: "u2" } });
  const calls = [], failing = new Set();
  const clientOptions = { gap: 0, fetcher: async (_url, init) => {
    const uid = init.headers["X-User-Id"];
    calls.push({ uid, proxy: init.proxy });
    if (failing.has(uid)) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
    return Response.json({ code: 0, data: { tasks: [], streak: { days: 1 } } });
  } };
  const start = () => {
    const runner = new Runner(p.dir, clientOptions);
    runner.board.accounts = [{ id: "cn:u1", realm: "cn" }, { id: "intl:u2", realm: "intl" }];
    return runner;
  };
  return { ...p, calls, failing, start };
}

test("different network routes neither block nor recover each other", async t => {
  for (const [name, intlProxy, proxy, effectiveIntl] of [
    ["international direct", "direct", fixtureProxy, false],
    ["different proxies", "http://intl.example.test:8080", fixtureProxy, "http://intl.example.test:8080"],
    ["different proxy credentials", "http://intl-user:other-secret@proxy.example.test", fixtureProxy, "http://intl-user:other-secret@proxy.example.test"],
    ["both versions direct", "", "", false]
  ]) await t.test(name, async t => {
    const p = networkFixture(t, intlProxy, proxy);
    let runner = p.start();
    const run = async ids => { const job = runner.submit(["inspect"], ids); await settled(runner); return job; };
    p.failing.add("u1");
    const mixed = await run(["cn:u1", "intl:u2"]);
    assert.deepEqual(mixed.results.map(r => [r.account, r.ok]), [["cn:u1", false], ["intl:u2", true]], "a failed route does not stop another route in the same batch");
    assert.equal(p.calls.find(c => c.uid === "u2")?.proxy, effectiveIntl);
    await run(["cn:u1"]);
    assert.equal((await run(["intl:u2"])).status, "succeeded");
    await run(["cn:u1"]);
    assert.equal(runner.boardView().networkPaused?.until, Date.now() + 10 * 60_000, "successes on another route do not reset the failure count");

    runner = p.start();
    const view = runner.boardView();
    assert.match(view.networkPaused.message, /国内版/);
    assert.doesNotMatch(view.networkPaused.message, /国际版/);
    assert.deepEqual(view.accounts.map(a => a.health.cooldownUntil), [view.networkPaused.until, 0]);
    const before = p.calls.length;
    runner.tick(); await settled(runner);
    assert.equal(runner.state.jobs[0].trigger, "schedule:intl-daily:09:10");
    assert.equal(runner.state.jobs[0].status, "succeeded");
    assert.deepEqual([...new Set(p.calls.slice(before).map(c => c.uid))], ["u2"]);
    assert.equal((await run(["intl:u2"])).status, "succeeded");
    assert.equal(runner.boardView().networkPaused?.until, view.networkPaused.until);
    assert.doesNotMatch(JSON.stringify([readJSON(join(p.dir, "state.json")), runner.status(), runner.boardView()]), /fixture-proxy-secret|other-secret/);

    p.failing.clear();
    assert.equal((await run(["cn:u1"])).status, "succeeded");
    assert.equal(runner.boardView().networkPaused, null);
    runner.tick(); await settled(runner);
    assert.equal(runner.state.jobs[0].trigger, "schedule:tasks:09:10");
    assert.equal(runner.state.jobs[0].status, "succeeded");
  });
});

test("a shared proxy shares failures, pause and successful recovery across versions", async t => {
  for (const [name, intlProxy] of [["inherited", ""], ["explicit equivalent URL", fixtureProxy + ":80/"]]) await t.test(name, async t => {
    const p = networkFixture(t, intlProxy), runner = p.start();
    const run = async (action, ids) => { const job = runner.submit([action], ids); await settled(runner); return job; };
    p.failing.add("u1").add("u2");
    const mixed = await run("inspect", ["cn:u1", "intl:u2"]);
    assert.deepEqual(mixed.results.map(r => r.account), ["cn:u1"], "a failed shared route stops further accounts on that route");
    await run("inspect", ["intl:u2"]);
    await run("inspect", ["cn:u1"]);
    const view = runner.boardView();
    assert.ok(view.networkPaused?.until > Date.now());
    assert.match(view.networkPaused.message, /国内版、国际版/);
    assert.deepEqual(view.accounts.map(a => a.health.cooldownUntil), [view.networkPaused.until, view.networkPaused.until]);
    const before = p.calls.length;
    runner.tick(); await settled(runner);
    assert.equal(p.calls.length, before);
    assert.ok(!runner.state.jobs.some(j => j.trigger.startsWith("schedule:")));

    await run("sweep", ["intl:u2"]); // this action is skipped without touching the proxy
    assert.equal(p.calls.length, before);
    assert.equal(runner.boardView().networkPaused?.until, view.networkPaused.until);
    p.failing.clear();
    assert.equal((await run("inspect", ["intl:u2"])).status, "succeeded");
    assert.equal(runner.boardView().networkPaused, null);
    runner.tick(); await settled(runner);
    assert.deepEqual(runner.state.jobs.filter(j => j.trigger.startsWith("schedule:")).map(j => j.status), ["succeeded", "succeeded"]);
  });
});

test("an upgrade does not assign a legacy global network pause to an unknown route", async t => {
  const p = networkFixture(t, "direct"), stateFile = join(p.dir, "state.json");
  const state = readJSON(stateFile);
  state.network = { failures: 0, pausedUntil: Date.now() + 60_000 };
  writeJSON(stateFile, state);
  const runner = p.start();
  assert.equal(runner.boardView().networkPaused, null);
  assert.ok(!("network" in readJSON(stateFile)));
  runner.tick(); await settled(runner);
  assert.deepEqual(new Set(p.calls.map(c => c.uid)), new Set(["u1", "u2"]));
});

test("the board lists today's slots with how each went and which is next", async t => {
  const p = fixture(t), config = p.config();
  config.enabled = true; config.schedules = { ...config.schedules, tasks: ["09:00", "21:00"], night: ["01:00"] };
  writeJSON(join(p.dir, "config.json"), config);
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => Response.json({ code: 0, data: { tasks: [] } }) });
  runner.tick(new Date("2026-10-29T01:00:00Z")); await settled(runner);
  const today = runner.today(runner.config(), new Date("2026-10-29T02:00:00Z"));
  assert.deepEqual(today.slots.map(s => [s.at, s.kind, s.status]), [["01:00", "night", "missed"], ["09:00", "tasks", "succeeded"], ["21:00", "tasks", "upcoming"]]);
  assert.deepEqual([today.next.at, today.next.kind], ["21:00", "tasks"]);
  config.enabled = false; writeJSON(join(p.dir, "config.json"), config);
  assert.equal(runner.today(runner.config(), new Date("2026-10-29T02:00:00Z")).next, null);
});

test("the page lists every job from today with each log line", t => {
  const p = fixture(t), runner = new Runner(p.dir), now = new Date().toISOString();
  runner.state.jobs = [
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `today-${i}`, actions: ["tasks"], trigger: "page", status: "succeeded", created: now, finished: now,
      logs: [{ at: now, account: "cn:u1", message: `今天第 ${i + 1} 条` }], results: []
    })),
    { id: "yesterday", actions: ["tasks"], trigger: "page", status: "succeeded", created: new Date(Date.now() - 86400_000).toISOString(), finished: new Date(Date.now() - 86400_000).toISOString(), logs: [], results: [] }
  ];
  const jobs = runner.boardView().jobs;
  assert.equal(jobs.length, 7, "more than the old six-row limit");
  assert.ok(jobs.every(job => job.id !== "yesterday"));
  assert.deepEqual(jobs[0].logs, [{ at: now, account: "cn:u1", message: "今天第 1 条" }]);
});

test("the board recalls real prize logs across days without adding old jobs to the queue", t => {
  const p = fixture(t), runner = new Runner(p.dir), now = new Date().toISOString(), yesterday = new Date(Date.now() - 86400_000).toISOString();
  const physical = "成长抽奖 1/1：纪念杯（实物奖，请到成长中心填写收件信息）";
  runner.board.accounts = [{ id: "cn:u1", name: "主力号", realm: "cn", errors: {} }];
  runner.state.jobs = [
    { id: "today", actions: ["bonus"], accounts: ["cn:u1"], status: "succeeded", created: now, logs: [
      { at: now, account: "cn:u1", action: "bonus", message: "成长抽奖 1/1：100 积分" },
      { at: now, account: "cn:removed", action: "bonus", message: physical },
      { at: now, account: "cn:u1", action: "tasks", message: physical }
    ] },
    { id: "past-prize", actions: ["all"], accounts: ["cn:u1"], status: "partial", created: yesterday, logs: [
      { at: yesterday, account: "cn:u1", action: "all", message: physical },
      { at: yesterday, account: "cn:u1", action: "all", message: "官方补偿查询失败" }
    ] },
    { id: "other-past", actions: ["bonus"], accounts: ["cn:u1"], status: "failed", created: yesterday, logs: [] }
  ];
  const view = runner.boardView();
  assert.deepEqual(view.prizeReminders, [{ job: "past-prize", account: "cn:u1", at: yesterday, prize: "纪念杯" }]);
  assert.deepEqual(view.jobs.map(job => job.id), ["today"]);
  assert.deepEqual(view.pastPrizeJobs.map(job => job.id), ["past-prize"]);
  assert.equal(view.pastPrizeJobs[0].logs[1].message, "官方补偿查询失败");
});

test("a job with completed work and failures is partial and reports both counts", () => {
  const outcome = jobOutcome([
    { ok: true },
    { ok: false },
    { ok: false, partial: true, counts: { succeeded: 2, failed: 2, limited: 0, total: 4 } }
  ]);
  assert.deepEqual(outcome, {
    status: "partial",
    counts: { succeeded: 3, failed: 3, limited: 0, total: 6 }
  });
  assert.equal(jobOutcome([{ ok: false, limited: true }, { ok: false, limited: true }]).status, "deferred");
  assert.equal(jobOutcome([{ ok: false }]).status, "failed");
});

test("add account runs Magpie's own browser sign-in once and reports how it went", async t => {
  const p = fixture(t), spawned = [];
  const spawner = (bin, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    spawned.push({ bin, args, child });
    return child;
  };
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => Response.json({ code: 0, data: {} }) }, { spawner, magpie: () => "/fake/magpie" });
  assert.equal(runner.login().status, "waiting");
  assert.equal(runner.login().status, "waiting", "a second click while waiting starts nothing");
  assert.equal(spawned.length, 1);
  assert.deepEqual([spawned[0].bin, spawned[0].args], ["/fake/magpie", ["plugin", "login", "workbuddy", "1"]]);
  spawned[0].child.stdout.emit("data", "Sign in in your browser. If it didn't open, go to:\n\x1b[2mhttps://www.workbuddy.cn/login?state=abc\x1b[0m\n");
  assert.equal(runner.boardView().signin.url, "https://www.workbuddy.cn/login?state=abc");
  spawned[0].child.emit("close", 0);
  assert.equal(runner.signin.status, "done");
  assert.ok(runner.boarding, "a finished sign-in refreshes the board");
  await runner.boarding;

  runner.login();
  spawned[1].child.stderr.emit("data", "Error: sign-in timed out\n");
  spawned[1].child.emit("close", 1);
  assert.deepEqual([runner.signin.status, runner.signin.message], ["failed", "Error: sign-in timed out"]);

  const none = new Runner(p.dir, {}, { spawner, magpie: () => "" });
  assert.throws(() => none.login(), /找不到 magpie/);
  const page = new Runner(p.dir, {}, { spawner, magpie: () => "/fake/magpie" });
  assert.equal(page.pageRequest({ id: "l1", action: "login", at: Date.now() }).ok, true);
  assert.equal(spawned.length, 3);

  // 国际版 points to the same plugin's WorkBuddy AI sign-in.
  const abroad = new Runner(p.dir, {}, { spawner, magpie: () => "/fake/magpie" });
  assert.equal(abroad.pageRequest({ id: "l2", action: "login-intl", at: Date.now() }).ok, true);
  assert.deepEqual(spawned[3].args, ["plugin", "login", "workbuddy-ai", "1"]);
  assert.equal(abroad.boardView().signin.realm, "intl");
  assert.throws(() => new Runner(p.dir, {}, { spawner, magpie: () => "/fake/magpie" }).login("moon"), /未知的登录版本/);
});

test("add account continues only the official Magpie login prompt, once per click", t => {
  const p = fixture(t), calls = [];
  const spawner = (_bin, args, options) => {
    const child = new EventEmitter(), answers = [];
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = text => answers.push(text);
    calls.push({ args, options, child, answers });
    return child;
  };
  const runner = new Runner(p.dir, {}, { spawner, magpie: () => "/fake/magpie" });
  for (const [realm, provider, host] of [["cn", "workbuddy", "www.workbuddy.cn"], ["intl", "workbuddy-ai", "www.workbuddy.ai"]]) {
    assert.equal(runner.login(realm).status, "waiting");
    const { args, options, child, answers } = calls.at(-1);
    assert.deepEqual(args, ["plugin", "login", provider, "1"]);
    assert.equal(options.stdio[0], "pipe");
    assert.deepEqual(answers, []);
    child.stderr.emit("data", "Sign in anyway? [y/N] ");
    child.stdout.emit("data", "Another prompt? [y/N] ");
    assert.deepEqual(answers, [], "do not answer other prompts or stderr");
    child.stdout.emit("data", "\nSign in any");
    assert.deepEqual(answers, [], "do not answer a partial prompt");
    child.stdout.emit("data", "way? [y/N] ");
    child.stdout.emit("data", "\nSign in anyway? [y/N] ");
    assert.deepEqual(answers, ["y\n"]);
    child.stdout.emit("data", `\nhttps://${host}/login?state=fixture\n`);
    assert.equal(runner.boardView().signin.url, `https://${host}/login?state=fixture`);
    child.emit("exit", 1);
    assert.equal(runner.signin.status, "waiting", "late pipe output must not be lost");
    child.stderr.emit("data", "\nError: sign-in timed out\n");
    child.emit("close", 1);
    assert.deepEqual([runner.signin.status, runner.signin.message], ["failed", "Error: sign-in timed out"]);
  }
  assert.equal(calls.length, 2, "never retries login on its own");
});

test("add account publishes a complete backup URL across pipe chunks only", t => {
  const p = fixture(t);
  for (const [realm, host] of [["cn", "www.workbuddy.cn"], ["intl", "www.workbuddy.ai"]]) {
    for (const stream of ["stdout", "stderr"]) {
      const url = `https://${host}/login?state=fixture%2Babc&code_challenge=xyz`;
      const line = `\x1b[2m${url}\x1b[0m\r\n`;
      for (const split of [1, 3, 4, 8, 13, line.indexOf("fixture") + 3, line.indexOf("%2B") + 2, line.indexOf("&") + 1, line.length - 4, line.length - 1]) {
        const child = new EventEmitter(), answers = [];
        child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.stdin = new EventEmitter(); child.stdin.end = value => answers.push(value);
        const runner = new Runner(p.dir, {}, { spawner: () => child, magpie: () => "/fake/magpie" });
        runner.login(realm);
        child.stderr.write("Sign in anyway? [y/N] \n");
        child.stdout.write("Sign in any");
        assert.deepEqual(answers, []);
        child.stdout.write("way? [y/N] ");
        assert.deepEqual(answers, ["y\n"]);
        child.stdout.write("\nSign in anyway? [y/N] \n");
        assert.deepEqual(answers, ["y\n"], "confirmation is sent only once");
        child[stream].write(line.slice(0, split));
        assert.equal(runner.boardView().signin.url, undefined, `partial ${realm}/${stream} at ${split}`);
        child.emit("exit", 1);
        child[stream === "stdout" ? "stderr" : "stdout"].write("unrelated output\n");
        child[stream].write(line.slice(split));
        assert.equal(runner.boardView().signin.url, url);
        child[stream].write("https://example.test/not-the-first-link\n");
        assert.equal(runner.boardView().signin.url, url);
        child.stderr.write("Error: sign-in timed out\n");
        child.emit("close", 1);
        assert.deepEqual([runner.signin.status, runner.signin.message], ["failed", "Error: sign-in timed out"]);
        child.stdout.destroy(); child.stderr.destroy();
      }
    }
  }
});

test("add account keeps long backup URLs separate from diagnostics and drops oversized lines", t => {
  const p = fixture(t), child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const runner = new Runner(p.dir, {}, { spawner: () => child, magpie: () => "/fake/magpie" });
  runner.login();
  child.stdout.write("x".repeat(70000));
  child.stdout.write("https://example.test/oversized-line\n");
  assert.equal(runner.boardView().signin.url, undefined);
  const url = `https://www.workbuddy.cn/login?state=${"a".repeat(6000)}&code_challenge=fixture`;
  child.stderr.write(url.slice(0, 4500));
  child.stdout.write("independent output\n");
  assert.equal(runner.boardView().signin.url, undefined);
  child.stderr.write(url.slice(4500));
  assert.equal(runner.boardView().signin.url, undefined);
  child.stderr.write("\n");
  assert.equal(runner.boardView().signin.url, url);
  const error = Buffer.from("Error: 登录超时\n");
  const split = error.indexOf(Buffer.from("登")) + 1;
  child.stderr.write(error.subarray(0, split));
  child.stderr.write(error.subarray(split));
  child.emit("close", 1);
  assert.deepEqual([runner.signin.status, runner.signin.message], ["failed", "Error: 登录超时"]);
  child.stdout.destroy(); child.stderr.destroy();
});

test("the GitHub sidebar request opens only the fixed repository and is not replayed", { timeout: 5000 }, async t => {
  const p = fixture(t), launches = [];
  const spawner = (bin, args, options) => {
    const child = new EventEmitter();
    launches.push({ bin, args, options, child });
    return child;
  };
  const runner = new Runner(p.dir, {}, { spawner });
  const url = "https://github.com/sabercomo/magpie-workbuddy-plus";
  assert.deepEqual(repositoryCommand("darwin"), ["/usr/bin/open", url]);
  assert.deepEqual(repositoryCommand("win32"), ["rundll32.exe", "url.dll,FileProtocolHandler", url]);
  assert.deepEqual(repositoryCommand("linux"), ["xdg-open", url]);
  const request = { id: "github", action: "open-github", at: Date.now(), url: "https://example.test/not-the-repository" };
  assert.equal((await runner.pageRequest({ ...request, id: "expired", at: Date.now() - 11 * 60_000 })).ok, false);
  assert.equal(launches.length, 0);
  const first = runner.pageRequest(request), duplicate = runner.pageRequest(request);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].args.at(-1), "https://github.com/sabercomo/magpie-workbuddy-plus");
  assert.notEqual(launches[0].options.shell, true);
  assert.deepEqual(runner.state.jobs, []);
  launches[0].child.emit("exit", 0);
  const result = await first;
  assert.equal(result.ok, true);
  assert.deepEqual(await duplicate, result);
  assert.deepEqual(await runner.pageRequest(request), result);
  assert.equal(launches.length, 1);

  const bad = runner.pageRequest({ ...request, id: "github-opener-error" });
  launches[1].child.emit("error", new Error("internal process error"));
  const rejected = await bad;
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /无法打开浏览器/);
  assert.doesNotMatch(JSON.stringify(rejected), /internal process error|example\.test/);

  const { server } = createService({ runner });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/page`;
  const send = (id, headers) => fetch(base, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ ...request, id })
  });
  const local = { "X-WorkBuddy-Plus": "1" };
  assert.equal((await send("cross-site", { ...local, Origin: "https://example.test" })).status, 403);
  assert.equal((await send("no-header", {})).status, 403);
  assert.equal(launches.length, 2);
  const response = send("via-http", local);
  for (let tries = 0; launches.length === 2 && tries < 100; tries++) await delay(5);
  assert.equal(launches.length, 3);
  launches[2].child.emit("exit", 0);
  assert.equal((await (await response).json()).ok, true, "HTTP waits for the asynchronous receipt");
  assert.equal(launches.length, 3);
});

test("the magpie command is found outside a LaunchAgent's bare PATH", t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-bin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = process.platform === "win32" ? "magpie.com" : "magpie";
  writeJSON(join(dir, name), {});
  assert.equal(magpieBin({ PATH: ["/usr/bin", dir].join(delimiter) }), join(dir, name));
  assert.equal(magpieBin({ WORKBUDDY_PLUS_MAGPIE_BIN: join(dir, name), PATH: "" }), join(dir, name));
});

test("Windows finds default, portable and custom Magpie installs without PATH", t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-win-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const programs = join(dir, "local", "Programs", "Magpie");
  mkdirSync(programs, { recursive: true });
  writeFileSync(join(programs, "magpie.com"), "");
  assert.equal(magpieBin({ LOCALAPPDATA: join(dir, "local") }, "win32", () => assert.fail("default install already found")), join(programs, "magpie.com"));

  const data = join(dir, "data"), portable = join(dir, "magpie-windows-amd64.exe");
  writeFileSync(portable, "");
  assert.equal(magpieBin({ WORKBUDDY_PLUS_HOST_CONFIG: data }, "win32", () => assert.fail("portable copy already found")), portable);

  const custom = join(dir, "custom install"), cli = join(custom, "magpie.com");
  mkdirSync(custom);
  writeFileSync(cli, "");
  assert.equal(magpieBin({}, "win32", (command, args) => {
    assert.deepEqual([command, ...args], ["reg.exe", "query", "HKCU\\Software\\magpie", "/v", "InstallLocation"]);
    return { stdout: `\r\n    InstallLocation    REG_SZ    ${custom}\r\n` };
  }), cli);
});

test("Magpie's active data folder supplies accounts when the Plus config still uses the default", t => {
  const p = fixture(t), custom = join(p.dir, "manual");
  writeJSON(join(p.dir, "config.json"), defaults);
  const runner = new Runner(p.dir, {}, { hostConfig: p.magpieDir });
  assert.deepEqual(runner.list().map(a => a.id), ["cn:u1"]);
  writeJSON(join(p.dir, "config.json"), { ...defaults, magpieDir: custom });
  assert.equal(runner.config().magpieDir, custom);
});

test("the board carries today's check-in from Magpie's own record, never the login key", t => {
  const p = fixture(t), runner = new Runner(p.dir), day = calendar(new Date(), "Asia/Shanghai").day;
  runner.board = { at: Date.now(), accounts: [{ id: "cn:u1", name: "a", key: "workbuddy#u1", errors: {} }, { id: "cn:u2", name: "b", key: "workbuddy#u2", errors: {} }] };
  const view = () => runner.boardView().accounts.map(a => a.checkin);
  assert.deepEqual(view().map(c => c.outcome), ["off", "off"]);
  writeJSON(join(p.magpieDir, "settings.json"), { pluginCheckins: { workbuddy: true } });
  writeJSON(join(p.magpieDir, "plugin-checkin.json"), {
    "workbuddy|workbuddy#u1": { day, at: `${day}T00:00:18+08:00`, claimed: `${day}T00:00:18+08:00`, outcome: "claimed", credit: 100, streak: 11 },
    "workbuddy|workbuddy#u2": { day: "2000-01-01", outcome: "claimed", credit: 100 }
  });
  assert.deepEqual(view(), [{ outcome: "claimed", credit: 100, streak: 11, at: Date.parse(`${day}T00:00:18+08:00`), source: "magpie" }, { outcome: "waiting", source: "magpie" }]);
  assert.ok(!JSON.stringify(runner.boardView()).includes("workbuddy#u1"));
});

for (const [realm, provider] of [["cn", "workbuddy"], ["intl", "workbuddy-ai"]]) {
  test(`${realm} check-in follows Beijing midnight while the schedule stays in Los Angeles`, t => {
    const now = Date.parse("2026-12-18T00:15:00+08:00"), old = "2026-12-17T23:59:00+08:00";
    t.mock.timers.enable({ apis: ["Date"], now });
    const p = fixture(t), config = p.config(), timezone = "America/Los_Angeles";
    config.schedules.daily = ["06:00"];
    writeJSON(join(p.dir, "config.json"), { ...config, timezone });
    writeJSON(join(p.magpieDir, "settings.json"), { pluginCheckins: { [provider]: true } });
    const runner = new Runner(p.dir), key = provider + "#u1", file = join(p.magpieDir, "plugin-checkin.json");
    const row = { id: realm + ":u1", realm, key };
    runner.board.accounts = [row];
    const record = at => writeJSON(file, { [provider + "|" + key]: { day: at.slice(0, 10), at, outcome: "claimed", credit: 30 } });
    const view = () => runner.boardView().accounts[0];
    record(old);
    row.balance = { grants: [{ at: Date.parse(old), name: "Bonus Pack", credit: 30, left: 30 }] };
    const yesterday = view();
    assert.equal(yesterday.ledger.entries[0].source, "每日签到");
    assert.equal(yesterday.ledger.earned.total, 0);
    record("2026-12-18T00:01:00+08:00");
    assert.deepEqual([yesterday.checkin.outcome, view().checkin.outcome], ["waiting", "claimed"]);
    const { today } = runner.boardView();
    assert.equal(today.timezone, timezone);
    assert.equal(today.slots.find(s => s.kind === "daily" && s.at === "06:00").status, "pending");
  });

  test(`${realm} check-in expires yesterday's snapshot and keeps today's across Tokyo midnight`, t => {
    const now = Date.parse("2026-12-18T00:15:00+08:00");
    t.mock.timers.enable({ apis: ["Date"], now });
    const p = fixture(t), snapshot = { checked: true, at: Date.parse("2026-12-17T23:59:00+08:00") };
    const setZone = timezone => writeJSON(join(p.dir, "config.json"), { ...p.config(), timezone });
    setZone("America/Los_Angeles");
    const runner = new Runner(p.dir);
    runner.board.accounts = [{ id: realm + ":u1", realm, key: provider + "#u1", checkinUpstream: snapshot }];
    const view = () => runner.boardView().accounts[0].checkin;
    const expired = view();
    setZone("Asia/Tokyo");
    snapshot.at = now;
    t.mock.timers.tick(23 * 3600_000);
    const fresh = view();
    assert.deepEqual([expired.outcome, expired.source, fresh.outcome, fresh.source], ["off", "magpie", "claimed", "upstream"]);
  });
}

test("the board reads live Magpie check-in switches per login without changing them", t => {
  const p = fixture(t), runner = new Runner(p.dir), file = join(p.magpieDir, "settings.json");
  const snapshot = { active: true, checked: false, at: Date.now() };
  runner.board.accounts = [
    { id: "cn:u1", realm: "cn", name: "same", key: "workbuddy#u1", checkinUpstream: snapshot },
    { id: "cn:u2", realm: "cn", name: "same", key: "workbuddy#u2" },
    { id: "intl:u1", realm: "intl", name: "same", key: "workbuddy-ai#u1", checkinUpstream: snapshot }
  ];
  const outcomes = () => runner.boardView().accounts.map(a => a.checkin.outcome);
  writeJSON(file, { workbuddyCheckin: true, pluginCheckins: { workbuddy: false } });
  assert.deepEqual(outcomes(), ["off", "off", "off"]);
  writeJSON(file, { workbuddyCheckin: true });
  assert.deepEqual(outcomes(), ["waiting", "waiting", "off"]);
  const settings = { pluginCheckins: { workbuddy: true, "workbuddy-ai": true }, checkinOff: ["workbuddy|workbuddy#u1"] };
  writeJSON(file, settings);
  assert.deepEqual(outcomes(), ["excluded", "waiting", "waiting"]);
  settings.pluginCheckins.workbuddy = false;
  writeJSON(file, settings);
  assert.deepEqual(outcomes(), ["off", "off", "waiting"]);
  settings.pluginCheckins.workbuddy = true;
  settings.checkinOff = ["workbuddy-ai|workbuddy-ai#u1"];
  writeJSON(file, settings);
  assert.deepEqual(outcomes(), ["waiting", "waiting", "excluded"]);
  assert.doesNotMatch(JSON.stringify(runner.boardView()), /workbuddy(?:-ai)?#u1|checkinOff/);
  assert.deepEqual(readJSON(file), settings);
  assert.equal(existsSync(join(p.magpieDir, "plugin-checkin.json")), false);
});

test("official WorkBuddy AI check-ins are read-only, matched to that login and counted separately from daily activity", t => {
  const p = fixture(t), runner = new Runner(p.dir), now = Date.now(), day = calendar(new Date(now), "Asia/Shanghai").day;
  const at = new Date(now).toISOString(), key = "workbuddy-ai#u1";
  const file = join(p.magpieDir, "plugin-checkin.json"), records = {
    ["workbuddy-ai|" + key]: { day, at, outcome: "claimed", credit: 30 },
    ["workbuddy|" + key]: { day, at, outcome: "claimed", credit: 99 }
  };
  writeJSON(file, records);
  const balance = { grants: [{ at: now, name: "Bonus Pack", credit: 30, left: 30 }] };
  runner.board.accounts = [{ id: "intl:u1", realm: "intl", key, balance }, { id: "intl:e", realm: "intl", enterprise: true, key: "workbuddy-ai#e" }];
  const [a, enterprise] = runner.boardView().accounts;
  assert.deepEqual([a.checkin.source, a.checkin.outcome, a.checkin.credit], ["magpie", "claimed", 30]);
  assert.deepEqual(a.ledger.earned.modules, { checkin: 30 });
  assert.equal(enterprise.checkin, undefined);
  assert.equal(enterprise.ledger, undefined);
  assert.deepEqual(readJSON(file), records);
  assert.doesNotMatch(JSON.stringify(a), /workbuddy-ai#|checkinUpstream/);
  runner.board.accounts[0].checkinUpstream = { active: true, checked: true, credit: 100, at: now };
  const updated = runner.boardView().accounts[0].checkin;
  assert.deepEqual([updated.source, updated.outcome, updated.credit], ["upstream", "claimed", 100]);
});

test("a board refresh reads both builds' model lists, each failing alone", async t => {
  const p = fixture(t), authFile = join(p.magpieDir, "plugin-auth.json"), auths = readJSON(authFile);
  auths["workbuddy-ai"] = { type: "oauth", uid: "u9", accountId: "abroad@example.test", access: "intl-access", expires: Date.now() + 86400_000 };
  writeJSON(authFile, auths);
  const cfg = { agents: [{ name: "cli", models: ["hy3"] }], models: [{ id: "hy3", name: "Hy3", credits: "x0.00" }] };
  const runner = new Runner(p.dir, { gap: 0, fetcher: async url => {
    const { host, pathname } = new URL(url);
    if (host === "www.workbuddy.ai") return pathname === "/v3/config" ? Response.json({ code: 0, data: cfg }) : Response.json({ code: 5, msg: "billing down" }, { status: 500 });
    if (pathname === "/v3/config") return Response.json({ code: 0, data: cfg });
    if (pathname === "/billing/meter/get-user-resource-summary") return Response.json({ code: 0, data: { SubscriptionPackageName: "体验版", IsPaidUser: false } });
    return Response.json({ code: 0, data: {} });
  } });
  await runner.refreshBoard();
  const { models } = runner.boardView();
  assert.deepEqual([models.cn.account, models.cn.plan.name, models.cn.models.map(m => m.id)], ["fixture@example.test", "体验版", ["hy3"]]);
  assert.match(models.intl.error, /billing down/);
  assert.equal(models.ent, undefined, "no enterprise login, no enterprise list");
  assert.ok(!JSON.stringify(runner.boardView()).includes("intl-access"));

  // An enterprise login reads its enterprise's own list with its own token.
  auths["workbuddy#e1"] = { type: "oauth", uid: "e1", accountId: "firm", access: "ent-access", enterpriseId: "corp", expires: Date.now() + 86400_000 };
  writeJSON(authFile, auths);
  const firmCfg = { agents: [{ name: "cli", models: ["kimi-k3.1-pro"] }], models: [{ id: "kimi-k3.1-pro", name: "Kimi-K3.1-Pro", credits: "x0.97", reasoning: { defaultEffort: "high", supportedEfforts: ["low", "high", "max"] } }] };
  const tokens = [];
  const both = new Runner(p.dir, { gap: 0, fetcher: async (url, init) => {
    const { host, pathname } = new URL(url);
    if (pathname === "/v3/config") { tokens.push(init.headers.Authorization); return Response.json({ code: 0, data: init.headers.Authorization === "Bearer ent-access" ? firmCfg : cfg }); }
    if (pathname === "/billing/meter/get-user-resource-summary") return Response.json({ code: 0, data: { SubscriptionPackageName: "体验版", IsPaidUser: false } });
    return Response.json({ code: 0, data: {} });
  } });
  await both.refreshBoard();
  const firm = both.boardView().models.ent;
  assert.deepEqual([firm.account, firm.plan.name, firm.models.map(m => [m.id, m.reasoning.levels.join("/")])], ["firm", "企业", [["kimi-k3.1-pro", "low/high/max"]]]);
  assert.deepEqual(both.boardView().models.cn.models.map(m => m.id), ["hy3"], "China's list still comes from the personal login");
  assert.ok(tokens.includes("Bearer ent-access"));
});

test("a campaign's closed write masks stale task reads only for that account and campaign", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const p = fixture(t), authFile = join(p.magpieDir, "plugin-auth.json");
  writeJSON(authFile, { ...readJSON(authFile), "workbuddy#u2": { ...p.auth, uid: "u2", accountId: "second@example.test" } });
  const starbucks = "campaign_starbucks_2026", reporter = "campaign_reporter_2026";
  const claims = [];
  let closed = true, starbucksReads = 0;
  const ok = data => Response.json({ code: 0, data });
  const runner = new Runner(p.dir, { gap: 0, fetcher: async (url, init) => {
    const { pathname, searchParams } = new URL(url), activity = searchParams.get("activity_code");
    if (pathname === "/v2/activity/growth/tasks") return ok({ tasks: [] });
    if (pathname === "/portal/activity/config") return ok({ config: { in_period: true } });
    if (pathname === "/portal/activity/tasks") {
      if (activity === starbucks) starbucksReads++;
      const task_code = activity === starbucks ? "ai_chat" : "expert_chat";
      return ok({ tasks: [{ task_code, target_count: 1, need_view: false }], progress: [{ task_code, progress: activity === starbucks ? 1 : 0 }] });
    }
    if (pathname.endsWith("/claim") && activity === starbucks) {
      claims.push([activity, init.headers.Authorization]);
      return closed ? Response.json({ code: 12331 }) : ok({});
    }
    assert.ok(!pathname.startsWith("/portal/activity/"), pathname);
    return ok({});
  } });
  const visible = () => Object.fromEntries(runner.boardView().accounts.map(a => [a.id, a.campaigns.map(c => c.code)]));
  const all = { "cn:u1": [starbucks, reporter], "cn:u2": [starbucks, reporter] };
  const masked = { ...all, "cn:u1": [reporter] };
  const sweep = async () => { runner.submit(["sweep"], ["cn:u1"]); await settled(runner); };
  await runner.refreshBoard();
  assert.deepEqual(visible(), all);
  await sweep();
  assert.deepEqual(claims, [[starbucks, "Bearer private-access"]]);
  assert.deepEqual(visible(), masked, "the already published board must stop offering the task");
  const before = starbucksReads;
  await runner.refreshBoard();
  assert.equal(starbucksReads, before + 2, "the read-only board still checks both accounts");
  assert.equal(claims.length, 1, "reading the board does not try to claim");
  assert.deepEqual(visible(), masked, "a stale successful read does not override the terminal write");
  t.mock.timers.tick(10 * 60_000);
  assert.deepEqual(visible(), all, "a temporary end marker cannot hide a future opening indefinitely");
  await sweep();
  assert.deepEqual(visible(), masked);
  closed = false;
  await sweep();
  assert.equal(claims.length, 3, "the marker must not block later normal attempts");
  assert.deepEqual(visible(), all, "a recent successful activity write clears the marker");
});

test("a login added in Magpie itself refreshes the board at the next beat, not when it is next due", async t => {
  const p = fixture(t), authFile = join(p.magpieDir, "plugin-auth.json");
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => Response.json({ code: 0, data: {} }) });
  await runner.refreshBoard();
  const at = runner.board.at;
  assert.equal(await runner.refreshBoard(10 * 60_000), runner.board);
  assert.equal(runner.board.at, at);
  const auths = readJSON(authFile);
  auths["workbuddy#u2"] = { ...p.auth, uid: "u2", accountId: "second@example.test" };
  writeJSON(authFile, auths);
  await runner.refreshBoard(10 * 60_000);
  assert.deepEqual(runner.board.accounts.map(a => a.id), ["cn:u1", "cn:u2"]);
});

test("Magpie renewal invalidates the board cache for both realms without exposing tokens", async t => {
  const p = fixture(t), authFile = join(p.magpieDir, "plugin-auth.json");
  const oldExpiry = Date.now() - 60_000, newExpiry = Date.now() + 28 * 86400_000;
  const saved = readJSON(authFile);
  saved["workbuddy#u1"] = { ...p.auth, expires: oldExpiry };
  saved["workbuddy-ai"] = { ...p.auth, uid: "u9", expires: oldExpiry };
  writeJSON(authFile, saved);
  let requests = 0;
  const runner = new Runner(p.dir, { gap: 0, fetcher: async () => {
    requests++;
    return Response.json({ code: 0, data: {} });
  } });
  await runner.refreshBoard();
  assert.equal(runner.board.accounts.length, 2);
  assert.ok(runner.board.accounts.every(a => a.expires === oldExpiry));
  const before = runner.board, beforeRequests = requests;
  assert.equal(await runner.refreshBoard(3 * 60_000), before);
  assert.equal(requests, beforeRequests);
  // Emulate an upstream atomic replacement, never renew from Plus.
  for (const key of ["workbuddy#u1", "workbuddy-ai"]) {
    saved[key] = { ...saved[key], access: `fake-renewed-access-${key}`, refresh: `fake-renewed-refresh-${key}`, expires: newExpiry };
  }
  writeJSON(authFile, saved);
  assert.ok(runner.status().accounts.every(a => a.expires === newExpiry));
  assert.ok(runner.board.accounts.every(a => a.expires === oldExpiry));
  await runner.refreshBoard(3 * 60_000);
  assert.notEqual(runner.board, before);
  assert.ok(runner.board.accounts.every(a => a.expires === newExpiry));
  assert.ok(runner.boardView().accounts.every(a => a.health.state !== "expired"));
  const visible = JSON.stringify([runner.status(), runner.boardView()]);
  assert.doesNotMatch(visible, /fake-renewed-(?:access|refresh)-/);
  assert.deepEqual(readJSON(authFile), saved, "Plus must not change upstream credentials");
  const after = runner.board, afterRequests = requests;
  assert.equal(await runner.refreshBoard(3 * 60_000), after);
  assert.equal(requests, afterRequests);
});

test("Plus only displays current, per-account Magpie renewal diagnostics", t => {
  const { dir, magpieDir, auth } = fixture(t), authFile = join(magpieDir, "plugin-auth.json");
  const saved = readJSON(authFile);
  saved["workbuddy-ai"] = { ...auth };
  saved["workbuddy#org"] = { ...auth, enterpriseId: "org" };
  writeJSON(authFile, saved);
  const runner = new Runner(dir, { fetcher: () => assert.fail("a diagnosis must not make requests") });
  runner.board.accounts = runner.list().map(({ key, id, realm, enterprise }) => ({ key, id, realm, enterprise }));
  const folder = join(magpieDir, "workbuddy-renewal-status");
  const report = (provider, tenant, reason, extra = {}) => {
    const hash = createHash("sha256").update(JSON.stringify([provider, auth.uid, tenant])).digest("hex");
    const file = join(folder, hash + ".json");
    writeJSON(file, { reason, expires: auth.expires, refreshExpiresAt: null, ...extra });
    return file;
  };
  const reasons = () => runner.boardView().accounts.map(a => a.renewalIssue);
  assert.deepEqual(reasons(), [undefined, undefined, undefined]);
  const file = report("workbuddy", "", "server_rejected", { raw: "never-publish-the-upstream-error" });
  report("workbuddy-ai", "", "network_failed");
  report("workbuddy", "org", "save_failed");
  assert.deepEqual(reasons(), ["server_rejected", "save_failed", "network_failed"]);
  assert.doesNotMatch(JSON.stringify(runner.boardView()), /never-publish-the-upstream-error|private-access|private-refresh/);
  const before = readFileSync(file, "utf8");
  saved["workbuddy#u1"] = { ...auth, expires: auth.expires + 1000, access: "fixture-relogin" };
  writeJSON(authFile, saved);
  assert.deepEqual(reasons(), [undefined, "save_failed", "network_failed"], "read current auth generation, not the older board expiry");
  assert.equal(readFileSync(file, "utf8"), before, "Plus never changes the record");
  report("workbuddy-ai", "", "arbitrary text");
  report("workbuddy", "org", "save_failed", { refreshExpiresAt: 123 });
  assert.deepEqual(reasons(), [undefined, undefined, undefined]);
  assert.deepEqual(readJSON(authFile), saved, "Plus never changes Magpie logins");
});

test("the service port comes from the plugin option, then the environment, then 3439", () => {
  assert.equal(portOf({ port: 4389 }, { WORKBUDDY_PLUS_PORT: "5000" }), 4389);
  assert.equal(portOf({ port: "nope" }, { WORKBUDDY_PLUS_PORT: "5000" }), 5000);
  assert.equal(portOf(undefined, {}), 3439);
  assert.equal(portOf({ port: 70000 }, {}), 3439);
});

test("the Magpie run tool advertises every backend action", async t => {
  const { promise: ready, resolve } = Promise.withResolvers();
  const server = createServer((request, response) => {
    response.end(JSON.stringify({ config: {}, version }));
    if (request.url === "/api/page-target") resolve();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { tool } = await WorkBuddyPlusPlugin({}, { port: server.address().port });
  await ready;
  assert.deepEqual(tool.run.args.properties.action.enum, actions);
  assert.equal(tool.sync_now, undefined, "standalone hosts cannot run account sync");
});

test("an old service that cannot target the plugin page leaves a diagnostic, not a settings write", { timeout: 5000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-handoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = new URL("../", import.meta.url);
  for (const file of readdirSync(root).filter(name => name.endsWith(".mjs") || name === "package.json" || name === "sync")) {
    cpSync(new URL(file, root), join(dir, file), { recursive: true });
  }
  const paths = [];
  let busy = false;
  const old = createServer((req, res) => {
    paths.push(req.url);
    const handoffBusy = busy && req.url === "/api/handoff";
    res.statusCode = req.url === "/api/status" || (busy && req.url === "/api/page-target") ? 200 : handoffBusy ? 409 : 404;
    res.end(JSON.stringify(req.url === "/api/status" ? { config: {}, ...(busy ? { version: "0.7.10" } : {}) } : handoffBusy ? { busy: true } : {}));
  });
  await new Promise(resolve => old.listen(0, "127.0.0.1", resolve));
  t.after(() => old.close());
  const env = { ...process.env, WORKBUDDY_PLUS_DIR: join(dir, "state"), WORKBUDDY_PLUS_MAGPIE_DIR: join(dir, "magpie") };
  const invoke = async action => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import { WorkBuddyPlusPlugin } from "./index.mjs";
      await WorkBuddyPlusPlugin({}, { port: ${old.address().port}, request: { action: ${JSON.stringify(action)}, config: { enabled: false } } });`], { cwd: dir, env });
    t.after(() => child.kill());
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    assert.equal(await new Promise(resolve => child.once("close", resolve)), 0);
    return stderr;
  };
  assert.match(await invoke("config"), /未能自动交接旧后台/);
  assert.match(readFileSync(join(dir, "page", "data.js"), "utf8"), /"handoff":"old"/);
  assert.deepEqual(paths, ["/api/status", "/api/handoff", "/api/page-target", "/api/status"]);
  paths.length = 0;
  await invoke("all");
  assert.deepEqual(paths, ["/api/status", "/api/handoff", "/api/page-target", "/api/status"], "a failed target registration must stop task delivery too");
  busy = true;
  for (const action of ["config", "pause-tasks"]) {
    paths.length = 0;
    await invoke(action);
    assert.deepEqual(paths, ["/api/status", "/api/handoff", "/api/page-target"], "no settings write during a busy handoff");
  }
});

// A service that holds the port but never answers (a frozen process, or a
// firewall dropping loopback packets) leaves the page on whatever it last
// read. The reason is written where the page looks, not only into the log.
// `before` seeds the snapshot the page already has.
async function unresponsivePlugin(t, before) {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-silent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = new URL("../", import.meta.url);
  for (const file of readdirSync(root).filter(name => name.endsWith(".mjs") || name === "package.json" || name === "page" || name === "sync")) {
    cpSync(new URL(file, root), join(dir, file), { recursive: true });
  }
  mkdirSync(join(dir, "state"), { recursive: true });
  mkdirSync(join(dir, "page"), { recursive: true });
  const page = join(dir, "page", "data.js");
  rmSync(page, { force: true });
  if (before) writeFileSync(page, `globalThis.WBPLUS = ${JSON.stringify(before)};\n`);
  const sockets = new Set();
  // Accept and keep the connection open: every request runs to its timeout.
  const silent = createServer(() => {});
  silent.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise(resolve => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); silent.close(); });
  const env = { ...process.env, WORKBUDDY_PLUS_DIR: join(dir, "state"), WORKBUDDY_PLUS_MAGPIE_DIR: join(dir, "magpie") };
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { WorkBuddyPlusPlugin } from "./index.mjs";
    await WorkBuddyPlusPlugin({}, { port: ${silent.address().port} });`], { cwd: dir, env });
  t.after(() => child.kill());
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once("close", resolve));
  return { dir, page, exited, stderr: () => stderr };
}

test("a service that never answers leaves the reason in the page's snapshot", { timeout: 20_000 }, async t => {
  const { dir, exited, stderr } = await unresponsivePlugin(t);
  assert.equal(await exited, 0, "the plugin host process ends normally");
  const text = readFileSync(join(dir, "page", "data.js"), "utf8");
  assert.match(text, /globalThis\.WBPLUS = /);
  const view = new Function(text.replace("globalThis.WBPLUS =", "return"))();
  assert.equal(view.fault.state, "后台无响应");
  assert.match(view.fault.notice, new RegExp(`127\\.0\\.0\\.1:\\d+`), "the notice names the address that did not answer");
  assert.match(view.fault.notice, /service\.log/, "the notice points at the service log");
  assert.ok(view.fault.at && view.generated, "the snapshot says when it was written");
  // A diagnostic snapshot is not a board: nothing to act on, nothing sensitive.
  for (const key of ["accounts", "jobs", "settings", "request", "pageReceipts", "sync"]) assert.equal(view[key], undefined, `${key} must not appear in a diagnostic snapshot`);
  assert.match(stderr(), /后台无响应/, "the log keeps the same reason");
});

test("a live board is never replaced by a fault; an old or faulty one is", { timeout: 60_000 }, async t => {
  const live = { version, generated: new Date().toISOString(), accounts: [{ id: "cn:u1" }], pageReceipts: [{ id: "r1", action: "all", ok: true }] };
  const old = { ...live, generated: new Date(Date.now() - 30 * 60_000).toISOString() };
  const cases = [
    ["fresh board", live, false],
    ["board older than 25 minutes", old, true],
    ["an earlier fault", { generated: new Date().toISOString(), fault: { state: "后台无响应", notice: "earlier" } }, true],
    // "后台尚未完成升级" already tells the page what is wrong: an older service that will not step aside.
    ["a handoff notice", { generated: new Date().toISOString(), handoff: "old" }, false]
  ];
  for (const [name, before, replaced] of cases) {
    const { page, exited } = await unresponsivePlugin(t, before);
    assert.equal(await exited, 0, name);
    const text = readFileSync(page, "utf8"), view = new Function(text.replace("globalThis.WBPLUS =", "return"))();
    assert.equal("fault" in view, replaced, `${name}: ${replaced ? "shows the fault" : "keeps what the service wrote"}`);
    // Untouched means byte for byte: no new field, no new timestamp.
    if (!replaced) assert.equal(text, `globalThis.WBPLUS = ${JSON.stringify(before)};\n`, `${name}: the snapshot is left exactly as it was`);
  }
});

test("each way of not reaching the service is named for what it is", () => {
  const timedOutCause = Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
  const frozen = describeFault(new Error("后台无响应：访问 http://127.0.0.1:3439 超时，请查看 service.log。", { cause: timedOutCause }));
  assert.equal(frozen.state, "后台无响应");
  assert.equal(frozen.blocked, "后台没有响应，暂时不能操作");
  assert.equal(frozen.notice, "后台无响应：访问 http://127.0.0.1:3439 超时，请查看 service.log。", "the service's own wording is kept, not reworded");
  // The service exits at startup: rpc reports the last line it logged.
  const exited = describeFault(new Error("发现旧版后台锁。仅在确认所有共用此数据目录的旧后台都已停止后，才可移走旧的 .service-lock 目录再启动；不需要删除配置或状态文件。"));
  assert.equal(exited.state, "后台启动失败");
  assert.match(exited.notice, /旧版后台锁/, "the service's reason reaches the page whole");
  const taken = describeFault(new Error(portTaken(3439, "EACCES")));
  assert.equal(taken.state, "后台启动失败");
  assert.match(taken.notice, /端口 3439 无法使用/);
  // A rejected handoff is not a lost service and never gets here.
  for (const notice of [frozen.notice, exited.notice, taken.notice]) assert.ok(!/access|refresh/.test(notice));
});

test("only a WorkBuddy Plus answering on the port counts as one running", async () => {
  assert.equal(await answering(1, async () => Response.json({ config: {} })), true);
  assert.equal(await answering(1, async () => Response.json({ hello: 1 })), false);
  assert.equal(await answering(1, async () => { throw new Error("ECONNREFUSED"); }), false);
});

test("RPC reports a local timeout without replaying a saved task", async t => {
  const paths = [];
  let statusTimesOut = false;
  const { promise: reported, resolve } = Promise.withResolvers();
  t.mock.method(console, "error", (...parts) => resolve(parts.join(" ")));
  t.mock.method(globalThis, "fetch", async url => {
    const { pathname } = new URL(url);
    paths.push(pathname);
    if (pathname === "/api/status") {
      if (statusTimesOut) throw new DOMException("The operation timed out", "TimeoutError");
      return Response.json({ config: {}, version });
    }
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) });
  });
  const { tool } = await WorkBuddyPlusPlugin({}, { port: 4389, request: { action: "all" } });
  const message = await reported;
  assert.match(message, /后台无响应.*127\.0\.0\.1:4389.*service\.log/);
  if (process.platform === "win32") assert.match(message, /超时.*防火墙/);
  assert.deepEqual(paths, ["/api/status", "/api/page-target"]);
  statusTimesOut = true;
  await assert.rejects(tool.status.execute(), /后台无响应.*127\.0\.0\.1:4389.*service\.log/);
});

// Windows reserves port ranges (netsh excludedportrange) with nothing
// listening; a port held by anything but a WorkBuddy Plus must not leave the
// service waiting for a takeover that never comes.
test("a port held by another program makes the service exit and say why; a WorkBuddy Plus there makes it wait", async t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-port-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const start = async (answer, windowsLaunch = false) => {
    const other = createServer((request, response) => response.end(JSON.stringify(answer)));
    await new Promise(resolve => other.listen(0, "127.0.0.1", resolve));
    const child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
      env: { ...process.env, WORKBUDDY_PLUS_DIR: dir, WORKBUDDY_PLUS_MAGPIE_DIR: join(dir, "magpie"), WORKBUDDY_PLUS_PORT: String(other.address().port), WORKBUDDY_PLUS_WINDOWS_LAUNCH: windowsLaunch ? "1" : "" }, stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { out += d; });
    const code = await Promise.race([new Promise(resolve => child.once("exit", resolve)), delay(2500).then(() => "running")]);
    child.kill();
    other.close();
    return { code, out };
  };
  const blocked = await start({ hello: "not workbuddy" });
  assert.equal(blocked.code, 1);
  assert.match(blocked.out, /无法使用（EADDRINUSE）[\s\S]*excludedportrange[\s\S]*"port":4389/);
  const taken = await start({ config: {} });
  assert.equal(taken.code, "running");
  assert.match(taken.out, /已有 WorkBuddy Plus 在运行，本进程待命/);
  const duplicate = await start({ config: {} }, true);
  assert.equal(duplicate.code, 0, "an independent Windows plugin launch must not leave a waiting process");
});

test("standalone services cannot share a data directory across ports and can recover after a crash", { timeout: 10000 }, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wb-plus-owner-"))), copy = join(dir, "plugin");
  const children = [];
  t.after(async () => {
    for (const { child, closed } of children) { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await closed; }
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(copy, "page"), { recursive: true });
  const root = new URL("../", import.meta.url);
  for (const name of readdirSync(root).filter(n => n.endsWith(".mjs") || ["package.json", "sync"].includes(n))) {
    cpSync(new URL(name, root), join(copy, name), { recursive: true });
  }
  const sockets = [createServer(), createServer()];
  await Promise.all(sockets.map(server => new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve))));
  const [a, b] = sockets.map(server => server.address().port);
  await Promise.all(sockets.map(server => new Promise(resolve => server.close(resolve))));
  const shared = join(dir, "state"), magpie = join(dir, "magpie");
  const start = (port, data = shared) => {
    const child = spawn(process.execPath, [join(copy, "server.mjs")], {
      env: { ...process.env, WORKBUDDY_PLUS_DIR: data, WORKBUDDY_PLUS_MAGPIE_DIR: magpie, WORKBUDDY_PLUS_PORT: String(port), WORKBUDDY_PLUS_WINDOWS_LAUNCH: "" },
      stdio: ["ignore", "ignore", "pipe"]
    });
    const proc = { child, base: `http://127.0.0.1:${port}`, stderr: "", closed: new Promise((resolve, reject) => child.once("error", reject).once("close", resolve)) };
    child.stderr.on("data", chunk => { proc.stderr += chunk; });
    children.push(proc);
    return proc;
  };
  const status = proc => fetch(proc.base + "/api/status", { signal: AbortSignal.timeout(200) });
  const ready = async proc => {
    for (let i = 0; i < 100 && proc.child.exitCode === null; i++) {
      if ((await status(proc).catch(() => null))?.ok) return;
      await delay(10);
    }
    assert.fail(`service did not start: ${proc.stderr}`);
  };
  const owner = start(a);
  await ready(owner);
  const stateFile = join(shared, "state.json"), original = readFileSync(stateFile, "utf8") + "\n";
  writeFileSync(stateFile, original);
  const contender = start(b);
  const outcome = await Promise.race([contender.closed, ready(contender).then(() => "listening", () => contender.closed)]);
  assert.equal(outcome, 1, "another port cannot create a second owner");
  assert.match(contender.stderr, /数据目录已被另一个后台使用/);
  await assert.rejects(status(contender));
  assert.equal(readFileSync(stateFile, "utf8"), original, "the contender exits without initializing the Runner");

  const separate = start(b, join(dir, "other-state"));
  await ready(separate);
  assert.equal((await status(owner)).status, 200);
  const reply = await fetch(owner.base + "/api/page", { method: "POST", headers: { "X-WorkBuddy-Plus": "1", "Content-Type": "application/json" }, body: JSON.stringify({ id: "owner-receipt", action: "pause", at: Date.now() }), signal: AbortSignal.timeout(500) });
  assert.equal((await reply.json()).ok, true);
  assert.equal(readJSON(stateFile).pageRequest.id, "owner-receipt");

  owner.child.kill("SIGKILL"); await owner.closed;
  separate.child.kill("SIGKILL"); await separate.closed;
  if (process.platform === "linux" && ["/usr/bin/flock", "/bin/flock"].some(file => existsSync(file))) {
    const lock = join(shared, ".service-lock"), [name] = readdirSync(lock);
    const marker = join(lock, name), crashed = { ...readJSON(marker), host: "recreated-container-predecessor" };
    const legacy = { host: crashed.host, pid: 1, port: a };
    writeJSON(marker, legacy);
    const blocked = start(b);
    assert.equal(await blocked.closed, 1, "a marker from an older container cannot prove its owner exited");
    assert.match(blocked.stderr, /旧版后台锁.*\.service-lock/);
    assert.deepEqual(readJSON(marker), legacy);
    assert.equal(readJSON(stateFile).pageRequest.id, "owner-receipt");
    writeJSON(marker, crashed);
  }
  const replacement = start(b);
  await ready(replacement);
  assert.equal(readJSON(stateFile).pageRequest.id, "owner-receipt");
  const handoff = await fetch(replacement.base + "/api/handoff", { method: "POST", headers: { "X-WorkBuddy-Plus": "1", "Content-Type": "application/json" }, body: JSON.stringify({ version: "999.0.0" }), signal: AbortSignal.timeout(500) });
  assert.equal(handoff.status, 202);
  assert.equal(await replacement.closed, 0);
  await ready(start(b));
});

test("Windows reclaims a PID reused after the marker was created without touching state", t => {
  const { dir } = fixture(t);
  const state = join(dir, "state.json"), config = join(dir, "config.json");
  const lock = join(dir, ".service-lock"), marker = join(lock, "12345678-1234-4321-8123-123456789abc");
  writeJSON(state, { jobs: [{ id: "keep" }] });
  const originals = [readFileSync(state, "utf8"), readFileSync(config, "utf8")];
  const owner = { host: hostname(), pid: process.pid, port: 3439 };
  mkdirSync(lock);
  writeJSON(marker, owner);
  const born = statSync(marker).birthtimeMs;
  const claim = started => claimMarker(dir, 4389, false, { platform: "win32", processStart: pid => {
    assert.equal(pid, owner.pid);
    return started;
  } });
  for (const started of [undefined, born - 5000, born + 500]) {
    assert.deepEqual(claim(started), { port: owner.port });
    assert.deepEqual(readJSON(marker), owner);
  }
  const taken = claim(born + 5000);
  assert.equal(typeof taken.release, "function", "a live PID newer than the lock is not its owner");
  t.after(taken.release);
  assert.equal(existsSync(marker), false);
  assert.equal(readJSON(join(lock, readdirSync(lock)[0])).port, 4389);
  assert.deepEqual([readFileSync(state, "utf8"), readFileSync(config, "utf8")], originals);
});

test("macOS reclaims a reused local PID only when its creation is later than the lock", t => {
  const { dir } = fixture(t);
  const state = join(dir, "state.json"), config = join(dir, "config.json");
  const lock = join(dir, ".service-lock"), marker = join(lock, "12345678-1234-4321-8123-123456789abc");
  writeJSON(state, { jobs: [{ id: "keep" }] });
  const verifyUntouched = [readFileSync(state, "utf8"), readFileSync(config, "utf8")];
  const owner = { host: hostname(), pid: process.pid, port: 3439 };
  mkdirSync(lock);
  writeJSON(marker, { ...owner, host: hostname() + "-other-host" });
  assert.deepEqual(claimMarker(dir, 4389, false, { platform: "darwin", processStart: () => assert.fail("foreign hosts must not be queried") }), {});
  assert.equal(readJSON(marker).host, hostname() + "-other-host");
  writeJSON(marker, owner);
  const born = statSync(marker).birthtimeMs;
  const claim = started => claimMarker(dir, 4389, false, { platform: "darwin", processStart: pid => {
    assert.equal(pid, owner.pid);
    return started;
  } });
  for (const started of [undefined, born - 5000, born + 1000]) {
    assert.deepEqual(claim(started), { port: owner.port });
    assert.deepEqual(readJSON(marker), owner);
  }
  const taken = claim(born + 5000);
  assert.equal(typeof taken.release, "function", "a live PID newer than the lock is not its owner");
  t.after(taken.release);
  assert.equal(existsSync(marker), false);
  assert.equal(readJSON(join(lock, readdirSync(lock)[0])).port, 4389);
  assert.deepEqual([readFileSync(state, "utf8"), readFileSync(config, "utf8")], verifyUntouched);
});

test("macOS process creation time parses C-locale UTC output only", async () => {
  const { macosProcessStart } = await import("../server.mjs");
  const read = (status, stdout) => (file, args, options) => {
    assert.equal(file, "/bin/ps");
    assert.deepEqual(args, ["-p", "123", "-o", "lstart="]);
    assert.equal(options.env.LC_ALL, "C");
    assert.equal(options.env.TZ, "UTC0");
    assert.ok(options.timeout > 0);
    return { status, stdout };
  };
  assert.equal(macosProcessStart(123, read(0, " Thu Dec  3 08:09:10 2026  \n")),
    Date.UTC(2026, 11, 3, 8, 9, 10));
  for (const [status, stdout] of [
    [1, "Thu Dec  3 08:09:10 2026"], [null, null], [0, ""], [0, "warning\nThu Dec  3 08:09:10 2026"],
    [0, "Mon Nov 31 01:02:03 2026"], [0, "Wed Dec  3 08:09:10 2026"],
  ]) assert.equal(macosProcessStart(123, read(status, stdout)), undefined);
  for (const pid of [-1, 0, 1.5, "123"]) {
    assert.equal(macosProcessStart(pid, () => assert.fail("invalid PID must not be queried")), undefined);
  }
});

test("Windows process creation time is used only when the system query succeeds", () => {
  const systemRoot = "C:\\Windows";
  const result = (status, stdout) => (command, args, options) => {
    assert.equal(command, systemRoot + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    assert.ok(args.includes("-NoProfile") && args.includes("-NonInteractive"));
    assert.match(args.at(-1), /Get-Process -Id 123 -ErrorAction Stop/);
    assert.ok(options.timeout > 0);
    return { status, stdout };
  };
  assert.equal(windowsProcessStart(123, result(0, "1796250000123\r\n"), systemRoot), 1796250000123);
  for (const reply of [result(1, "1796250000123"), result(null, null), result(0, ""), result(0, "0"), result(0, "warning\n1796250000123")]) {
    assert.equal(windowsProcessStart(123, reply, systemRoot), undefined);
  }
});

test("Windows falls back to CIM creation time only if StartTime is unavailable", () => {
  const started = 1796250000123;
  const windows = "C:\\Windows";
  const read = cim => (_command, args) => {
    const script = args.at(-1);
    const guarded = /if \(\$null -eq \$started\) \{ \$started = \(Get-CimInstance Win32_Process -Filter "ProcessId=123" -ErrorAction Stop\)\.CreationDate \}/.test(script);
    return guarded ? cim : { status: 0, stdout: "" };
  };
  assert.equal(windowsProcessStart(123, read({ status: 0, stdout: `${started}\r\n` }), windows), started);
  assert.equal(windowsProcessStart(123, read({ status: 0, stdout: "" }), windows), undefined);
  assert.equal(windowsProcessStart(123, read({ status: 1, stdout: String(started) }), windows), undefined);
});

test("Windows PowerShell reads the current process creation time", { skip: process.platform !== "win32" }, () => {
  const started = windowsProcessStart(process.pid);
  assert.ok(started <= performance.timeOrigin + 1000 && started > performance.timeOrigin - 60_000, `unexpected process creation time: ${started}`);
});

test("Windows PowerShell can read the System process creation time through CIM", { skip: process.platform !== "win32" }, () => {
  const systemPid = 4;
  const forceFallback = (command, args, options) => {
    const original = args.at(-1);
    const script = original.replace(/^\$started = \(Get-Process [^;]+\)\.StartTime;/, "$started = $null;");
    assert.notEqual(script, original, "fixture must make Get-Process return no start time");
    return spawnSync(command, [...args.slice(0, -1), script], options);
  };
  const started = windowsProcessStart(systemPid, forceFallback);
  assert.ok(Number.isSafeInteger(started) && started > 0 && started <= Date.now(), `unexpected CIM creation time: ${started}`);
});

test("offline recovery backs up only a legacy marker and refuses a held kernel lease", {
  skip: process.platform !== "linux" || !["/usr/bin/flock", "/bin/flock"].some(file => existsSync(file))
}, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wb-plus-legacy-recovery-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, ".service-lock"), id = "12345678-1234-4321-8123-123456789abc";
  const old = { host: "previous-container", pid: 100, port: 4389 };
  const state = join(dir, "state.json"), config = join(dir, "config.json");
  writeFileSync(state, '{"jobs":[]}');
  writeFileSync(config, '{"enabled":false}');
  mkdirSync(lock);
  writeJSON(join(lock, id), old);

  const recover = (...flags) => spawnSync(process.execPath, [fileURLToPath(new URL("../cli.mjs", import.meta.url)), "recover-legacy-lock", ...flags], {
    env: { ...process.env, WORKBUDDY_PLUS_DIR: dir }, encoding: "utf8", timeout: 3000
  });
  const explicit = () => recover("--confirm-all-stopped");
  const intact = () => assert.deepEqual(readJSON(join(lock, id)), old);
  assert.notEqual(recover().status, 0);
  intact();

  const flock = ["/usr/bin/flock", "/bin/flock"].find(file => existsSync(file));
  const holder = spawn(flock, [join(dir, ".service-lease"), process.execPath, "-e", 'console.log("held");process.stdin.resume()']);
  const done = new Promise(resolve => holder.once("close", resolve));
  t.after(async () => { holder.stdin.end(); await done; });
  await new Promise((resolve, reject) => { holder.stdout.once("data", resolve); holder.once("error", reject); holder.once("exit", reject); });
  const busy = explicit();
  assert.notEqual(busy.status, 0);
  assert.match(busy.stderr, /仍在使用/);
  intact();
  holder.stdin.end(); await done;

  const modern = { ...old, pid: 0, lock: "flock-v1" };
  writeJSON(join(lock, id), modern);
  assert.notEqual(explicit().status, 0);
  assert.deepEqual(readJSON(join(lock, id)), modern);
  writeJSON(join(lock, id), old);
  const success = explicit();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(existsSync(lock), false);
  const backups = readdirSync(dir).filter(name => name.startsWith(".service-lock-backup-"));
  assert.equal(backups.length, 1);
  assert.deepEqual(readJSON(join(dir, backups[0], ".service-lock", id)), old);
  assert.equal(readFileSync(state, "utf8"), '{"jobs":[]}');
  assert.equal(readFileSync(config, "utf8"), '{"enabled":false}');
  assert.equal(existsSync(join(dir, ".service-lease")), true);
});

// Windows' http.sys answers on some ports with nothing of ours there; the
// plugin must not take its replies for the service's, and says why in the log.
test("the plugin reports a port answered by another program instead of reading its reply", async t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-foreign-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const other = createServer((request, response) => { response.statusCode = 404; response.end("Not Found"); });
  await new Promise(resolve => other.listen(0, "127.0.0.1", resolve));
  t.after(() => other.close());
  const probe = join(dir, "probe.mjs");
  writeFileSync(probe, `const { WorkBuddyPlusPlugin } = await import(${JSON.stringify(new URL("../index.mjs", import.meta.url).href)});
const { tool } = await WorkBuddyPlusPlugin({}, { port: ${other.address().port} });
try { await tool.status.execute({}); console.log("no error"); } catch (e) { console.log(e.message); }\n`);
  const child = spawn(process.execPath, [probe], { env: { ...process.env, WORKBUDDY_PLUS_DIR: dir, WORKBUDDY_PLUS_MAGPIE_DIR: join(dir, "magpie") }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  const code = await Promise.race([new Promise(resolve => child.once("exit", resolve)), delay(10000).then(() => "running")]);
  child.kill();
  assert.equal(code, 0);
  assert.match(out, /端口 \d+ 无法使用（HTTP 404）[\s\S]*"port":4389/);
  assert.match(readFileSync(join(dir, "service.log"), "utf8"), /无法使用（HTTP 404）/);
});

test("a slot moves within ±spread minutes, the same all day, differently each day, the night task kept to its window", t => {
  const days = ["2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11"];
  const at = days.map(day => shifted(day, "daily", "09:00", 10, "salt"));
  for (const runAt of at) assert.ok(runAt >= "08:50" && runAt <= "09:10", runAt);
  assert.equal(shifted("2026-11-07", "daily", "09:00", 10, "salt"), at[0], "stable within a day");
  assert.ok(new Set(at).size > 1, "varies across days");
  assert.notEqual(days.map(day => shifted(day, "daily", "09:00", 10, "other")).join(), at.join(), "varies across installs");
  assert.equal(shifted("2026-11-07", "daily", "09:00", 0, "salt"), "09:00");
  for (const day of days) {
    assert.ok(shifted(day, "night", "07:55", 30, "salt") <= "07:59");
    assert.ok(shifted(day, "night", "23:05", 30, "salt") >= "23:00");
    assert.ok(shifted(day, "tasks", "23:55", 30, "salt") <= "23:59");
  }
  // The board says when each slot runs today; a scheduled run waits between accounts.
  const p = fixture(t), config = p.config();
  config.spread = 10; config.schedules.daily = ["09:00"];
  writeJSON(join(p.dir, "config.json"), config);
  const runner = new Runner(p.dir);
  const slot = runner.today(runner.config(), new Date("2026-11-07T00:00:00Z")).slots[0];
  assert.equal(slot.runAt, shifted("2026-11-07", "daily", "09:00", 10, runner.state.salt));
});

test("the retired Plus check-in switch cannot return through a cached form or old config", t => {
  const { dir } = fixture(t);
  const runner = new Runner(dir);
  assert.ok(!Object.hasOwn(runner.config(), "intlCheckin"));
  assert.equal(runner.pageRequest({ id: "s1", action: "config", at: Date.now(), config: { intlWeb: false } }).ok, true);
  assert.equal(runner.pageRequest({ id: "s2", action: "config", at: Date.now(), config: { campaignApp: true, skillShare: false, buddyAuto: true } }).ok, true);
  const saved = readJSON(join(dir, "config.json"));
  assert.deepEqual([saved.intlWeb, saved.campaignApp, saved.skillShare, saved.buddyAuto], [false, true, false, true]);
  writeJSON(join(dir, "config.json"), { ...saved, intlCheckin: true, intlSchedules: { daily: ["18:31"], web: [] } });
  assert.ok(!Object.hasOwn(runner.config(), "intlCheckin"));
  initialize(dir);
  assert.deepEqual(readJSON(join(dir, "config.json")), { ...saved, intlSchedules: { daily: ["18:31"], web: [] } });
  assert.equal(runner.pageRequest({ id: "ci-on", action: "config", at: Date.now(), config: { intlCheckin: true } }).ok, true);
  assert.ok(!Object.hasOwn(runner.boardView().settings, "intlCheckin"));
  assert.ok(!Object.hasOwn(runner.updateConfig({ intlCheckin: true }), "intlCheckin"));
  assert.ok(!Object.hasOwn(readJSON(join(dir, "config.json")), "intlCheckin"));
  assert.equal(runner.config().intlWeb, false);
  assert.equal(runner.boardView().settings.skillShare, false);
  assert.equal(runner.boardView().settings.buddyAuto, true);
  assert.throws(() => validateConfig({ ...defaults, intlWeb: "no" }), /国际版网页会话开关无效/);
  assert.ok(!Object.hasOwn(validateConfig({ ...defaults, intlCheckin: "yes" }), "intlCheckin"));
  assert.throws(() => validateConfig({ ...defaults, skillShare: "no" }), /自动分享技能开关无效/);
  assert.throws(() => validateConfig({ ...defaults, buddyAuto: "no" }), /自动开盲盒开关无效/);
  assert.throws(() => validateConfig({ ...defaults, pausedAccounts: "no" }), /暂停任务列表无效/);
});

test("host delivers only after its own snapshot is writable; repeated options restore ACK without another job", { timeout: 8000 }, async t => {
  const { dir } = fixture(t), copy = join(dir, "install"), page = join(copy, "page");
  mkdirSync(page, { recursive: true });
  const root = new URL("../", import.meta.url);
  for (const name of readdirSync(root).filter(n => n.endsWith(".mjs") || ["package.json", "sync"].includes(n))) {
    cpSync(new URL(name, root), join(copy, name), { recursive: true });
  }
  for (const name of ["index.html", "board.js"]) writeFileSync(join(page, name), "");
  let runs = 0;
  const runner = new Runner(dir);
  runner.run = async () => { runs++; }; // real job creation, no business actions
  const { server } = createService({ runner });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const invoke = async request => {
    const child = spawn(process.execPath, ["--input-type=module", "-e",
      `import { WorkBuddyPlusPlugin } from "./index.mjs"; await WorkBuddyPlusPlugin({}, ${JSON.stringify({ port: server.address().port, request })});`],
    { cwd: copy, env: { ...process.env, WORKBUDDY_PLUS_DIR: dir, WORKBUDDY_PLUS_MAGPIE_DIR: join(dir, "magpie") }, stdio: "ignore" });
    t.after(() => child.kill());
    assert.equal(await new Promise(resolve => child.once("close", resolve)), 0);
  };
  const file = join(page, "data.js"), request = { id: "fixture-request", action: "all", at: Date.now() };
  mkdirSync(file);
  await invoke(request);
  assert.equal(runs, 0); assert.equal(runner.state.jobs.length, 0);
  rmSync(file, { recursive: true }); await invoke(request);
  const stored = readJSON(join(dir, "state.json")).pageRequest;
  assert.equal(stored.job, runner.state.jobs[0].id);
  assert.equal(stored.ok, true);
  rmSync(file); await invoke(request);
  assert.match(readFileSync(file, "utf8"), /"request":\{"id":"fixture-request"/);
  assert.deepEqual(runner.state.pageRequest, stored); assert.equal(runs, 1); assert.equal(runner.state.jobs.length, 1);
});

test("a timed-out sidebar target is retried before sending the original task once", { timeout: 15_000 }, async t => {
  const { dir, magpieDir } = fixture(t), copy = join(dir, "install"), page = join(copy, "page");
  mkdirSync(page, { recursive: true });
  const root = new URL("../", import.meta.url);
  for (const name of readdirSync(root).filter(n => n.endsWith(".mjs") || ["package.json", "sync"].includes(n))) {
    cpSync(new URL(name, root), join(copy, name), { recursive: true });
  }
  for (const name of ["index.html", "board.js"]) writeFileSync(join(page, name), "");
  const runner = new Runner(dir);
  let runs = 0, targets = 0, deliveries = 0, timedOut = false;
  runner.run = async () => { runs++; };
  const { handler } = createService({ runner });
  const server = createServer((req, res) => {
    if (req.url === "/api/page-target" && ++targets === 1) {
      req.resume();
      res.once("close", () => { timedOut = true; });
      return; // The first request never gets a response; only the caller's deadline ends it.
    }
    if (req.url === "/api/page") deliveries++;
    return handler(req, res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const request = { id: "fixture-target-timeout", action: "all", at: Date.now() };
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    `import { WorkBuddyPlusPlugin } from "./index.mjs"; await WorkBuddyPlusPlugin({}, ${JSON.stringify({ port: server.address().port, request })});`],
  { cwd: copy, env: { ...process.env, WORKBUDDY_PLUS_DIR: dir, WORKBUDDY_PLUS_MAGPIE_DIR: magpieDir }, stdio: "ignore" });
  t.after(() => child.kill());
  assert.equal(await new Promise(resolve => child.once("close", resolve)), 0);
  assert.equal(timedOut, true, "the original target must really reach the client deadline");
  assert.equal(targets, 2, "a new page target is registered before dispatch");
  assert.equal(deliveries, 1);
  assert.equal(runs, 1);
  assert.equal(runner.state.jobs.length, 1);
  const ack = runner.state.pageRequest;
  assert.deepEqual([ack.id, ack.ok, ack.job], [request.id, true, runner.state.jobs[0].id]);
  assert.match(readFileSync(join(page, "data.js"), "utf8"), /"request":\{"id":"fixture-target-timeout","action":"all"/);
});

test("missing receipt after dispatch is not a rejected job; restart republishes the last saved receipt", t => {
  const { dir } = fixture(t);
  const runner = new Runner(dir), pageFile = join(dir, "page", "data.js");
  const request = { id: "before-snapshot", at: Date.now(), action: "all" };
  let runs = 0;
  runner.run = async () => { runs++; };
  runner.publish = () => { throw new TypeError("injected snapshot error"); };
  assert.throws(() => runner.pageRequest(request), /injected snapshot error/);
  assert.equal(runs, 1);
  const fresh = new Runner(dir, {}, { pageFile });
  fresh.run = runner.run;
  const ack = fresh.pageRequest(request);
  assert.equal(ack.ok, true); assert.equal(ack.job, fresh.state.jobs[0].id);
  assert.match(readFileSync(pageFile, "utf8"), /"id":"before-snapshot"/);
  assert.equal(runs, 1);
  const rejected = fresh.pageRequest({ ...request, id: "too-late", at: Date.now() - 11 * 60_000 });
  assert.equal(rejected.ok, false); assert.equal(rejected.beforeDispatch, true); assert.equal(runs, 1);
  fresh.submit = () => { throw new Error("outcome uncertain"); };
  const unknown = fresh.pageRequest({ ...request, id: "new-id" });
  assert.equal(unknown.ok, false); assert.equal(unknown.beforeDispatch, undefined);
});

test("interleaved sidebar requests retain their own receipts across an upgrade and restart", t => {
  const { dir } = fixture(t), stateFile = join(dir, "state.json");
  const first = { id: "first-page-job", action: "all", at: Date.now() };
  const second = { ...first, id: "second-page-job" };
  // The 0.8.5 state format contains only the latest receipt.
  const legacy = { id: first.id, action: first.action, at: new Date().toISOString(), ok: true, job: "legacy-job" };
  writeJSON(stateFile, { ...readJSON(stateFile), pageRequest: legacy });
  const upgraded = new Runner(dir);
  let queued;
  upgraded.run = async () => { queued = readJSON(stateFile); };
  const saved = upgraded.pageRequest(second);
  assert.deepEqual(queued.pageRequest, saved);
  assert.equal(queued.jobs[0].id, saved.job);
  const restarted = new Runner(dir);
  let restartedRuns = 0;
  restarted.run = async () => { restartedRuns++; };
  assert.deepEqual(restarted.pageRequest(first), legacy);
  assert.deepEqual(restarted.pageRequest(second), saved);
  assert.equal(restartedRuns, 0);
  assert.equal(restarted.state.jobs.length, 1);
  assert.deepEqual(restarted.boardView().pageReceipts, [saved, legacy]);
  assert.deepEqual(restarted.boardView().request, saved);
});

test("saved navigation order is shared by both panels, without masking legacy or unrelated settings", t => {
  const p = fixture(t), r = new Runner(p.dir);
  const original = p.config(), wanted = ["usage", "models", "board", "accounts", "tasks", "schedule"];
  assert.deepEqual(r.boardView().settings.navOrder, navigationTabs);
  const submit = (navOrder, id) => r.pageRequest({ action: "config", id, at: Date.now(), config: { navOrder } });
  assert.equal(submit(wanted, "nav-order").ok, true);
  assert.deepEqual(new Runner(p.dir).status().config.navOrder, wanted);
  assert.deepEqual(r.boardView().settings.navOrder, wanted);
  for (const [i, invalid] of [["usage", "usage"], ["unknown"], null, "usage"].entries()) {
    assert.equal(submit(invalid, "nav-bad-" + i).ok, false);
    assert.deepEqual(p.config().navOrder, wanted);
  }
  assert.deepEqual(p.config().schedules, original.schedules);
  assert.deepEqual(p.config().intlSchedules, original.intlSchedules);
  assert.equal(p.config().magpieDir, original.magpieDir);
  assert.deepEqual(r.updateConfig({ navOrder: ["models"] }).navOrder, ["models", ...navigationTabs.filter(k => k !== "models")]);
  assert.deepEqual(settle({ ...original, navOrder: ["retired-tab", "usage", "usage"] }).navOrder,
    ["usage", ...navigationTabs.filter(k => k !== "usage")]);
  assert.deepEqual(r.updateConfig({ navOrder: navigationTabs }).navOrder, navigationTabs);
});

test("calendar caches Intl.DateTimeFormat per timezone without caching invalid zones", () => {
  const sample = new Date("2026-11-14T16:30:00Z");
  assert.deepEqual(calendar(sample, "Asia/Shanghai"), { day: "2026-11-15", time: "00:30", hour: 0 });
  assert.deepEqual(calendar(sample, "Asia/Shanghai"), { day: "2026-11-15", time: "00:30", hour: 0 });
  assert.deepEqual(calendar(sample, "UTC"), { day: "2026-11-14", time: "16:30", hour: 16 });
  assert.throws(() => calendar(sample, "Invalid/Timezone"), RangeError);
});

test("boardView reads config and computes today once across multiple accounts", t => {
  const p = fixture(t);
  writeJSON(join(p.config().magpieDir, "plugin-auth.json"), Object.fromEntries(
    [1, 2, 3].map(i => [`workbuddy#u${i}`, { type: "oauth", uid: `u${i}`, accountId: `User ${i}`, access: `tok-${i}`, expires: Date.now() + 3600_000 }])
  ));
  const r = new Runner(p.dir);
  r.board.accounts = [1, 2, 3].map(i => ({ id: `cn:u${i}`, name: `User ${i}`, realm: "cn", enterprise: false, key: `workbuddy#u${i}`, expires: Date.now() + 3600_000, errors: {} }));
  let configCalls = 0, todayCalls = 0;
  const origConfig = r.config.bind(r), origToday = r.today.bind(r);
  r.config = () => { configCalls++; return origConfig(); };
  r.today = (...args) => { todayCalls++; return origToday(...args); };
  const view = r.boardView();
  assert.equal(view.accounts.length, 3);
  assert.equal(configCalls, 1);
  assert.equal(todayCalls, 1);
});

test("runAccount merges same-tick save and publish calls on success and terminal errors", async t => {
  const p = fixture(t);
  const runCase = async (mode) => {
    const r = new Runner(p.dir, { gap: 0, fetcher: async () => {
      if (mode === "restricted") return Response.json({ code: "11-128", msg: "unapproved channel" }, { status: 403 });
      return Response.json({ code: 0, data: { tasks: [], streak: { days: 1 }, balance: 0 } });
    } });
    if (mode === "ok") {
      r.state.restricted = { "cn:u1": { day: calendar(new Date(), "Asia/Shanghai").day, at: new Date().toISOString(), message: "old" } };
    }
    let saves = 0, publishes = 0;
    const origSave = r.save.bind(r), origPublish = r.publish.bind(r);
    r.save = () => { saves++; return origSave(); };
    r.publish = () => { publishes++; return origPublish(); };
    const job = r.submit(["inspect"], ["cn:u1"]);
    for (let i = 0; i < 200 && ["queued", "running"].includes(job.status); i++) await delay(5);
    return { job, saves, publishes, restricted: r.state.restricted };
  };
  const okRun = await runCase("ok");
  assert.equal(okRun.job.status, "succeeded");
  assert.equal(okRun.restricted["cn:u1"], undefined);
  assert.deepEqual([okRun.saves, okRun.publishes], [4, 3]);
  assert.ok(okRun.job.logs.some(l => l.message === "账号限制标记已清除"));
  assert.ok(okRun.job.logs.some(l => l.message === "状态查询已完成"));

  const restrictedRun = await runCase("restricted");
  assert.equal(restrictedRun.job.status, "failed");
  assert.ok(restrictedRun.restricted["cn:u1"]);
  assert.deepEqual([restrictedRun.saves, restrictedRun.publishes], [4, 3]);
  assert.ok(restrictedRun.job.logs.some(l => l.message.includes("被上游限制")));
});

test("queued task with unreadable Magpie switches settles without rejecting the worker", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), r = f.runner;
  const account = r.list().find(a => a.id === "intl:u3");
  const job = { trigger: "manual", queue: [{ account: account.id, status: "queued", actions: ["tasks"], completed: 0, retryAt: 0 }], results: [], logs: [] };
  const blocked = new AbortController();
  assert.equal(await r.acquire(blocked.signal), true);
  const execution = r.runAccount(job, account, new AbortController(), new Set());
  writeFileSync(f.logins, "{");
  --r.active; r.wake();
  await execution;
  assert.equal(job.queue[0].status, "skipped");
  assert.match(job.queue[0].message, /无法读取 Magpie 账号开关/);
  assert.equal(job.results[0]?.skipped, true);
  assert.deepEqual(f.forUid("u3"), []);
  assert.equal(r.active, 0);
  f.set("u3", true);
  const next = r.submit(["tasks"], ["intl:u3"]);
  await settled(r);
  assert.equal(next.status, "succeeded");
  assert.deepEqual(f.forUid("u3"), ["/v2/activity/growth/tasks"]);
  f.assertAuth();
});

test("final task records count only real failures and keep unreadable switches retryable", () => {
  const intentional = { ok: false, skipped: true, skipReason: "disabled" };
  const unavailable = { ok: false, skipped: true, skipReason: "switch-unreadable" };
  assert.deepEqual(jobOutcome([{ ok: false }, intentional]), {
    status: "failed", counts: { succeeded: 0, failed: 1, limited: 0, total: 2, skipped: 1 }
  });
  assert.equal(jobOutcome([unavailable]).status, "failed");
  assert.equal(jobOutcome([intentional], true).status, "cancelled");
});

test("manual retry targets real task failures, not a deliberately skipped login", { timeout: 10000 }, async t => {
  const f = pollingFixture(t), path = "/v2/activity/growth/tasks", b = f.block("u3", path);
  f.request = (uid, requestPath) => uid === "u4" && requestPath === path
    ? Response.json({ code: 400, message: "fixture failure" }, { status: 400 })
    : f.respond("https://fixture.test" + requestPath);
  const job = f.runner.submit(["inspect"], ["intl:u3", "intl:u4"]);
  await b.entered.promise;
  try { f.set("u3", false); } finally { b.gate.resolve(); }
  await settled(f.runner);
  assert.equal(job.status, "failed");
  assert.deepEqual(job.counts, { succeeded: 0, failed: 1, limited: 0, total: 2, skipped: 1 });
  assert.equal(f.runner.boardView().jobs.find(j => j.id === job.id).counts.skipped, 1);
  f.set("u3", true); f.seen.length = 0; f.request = null;
  const retry = f.runner.retry(job.id);
  await settled(f.runner);
  assert.deepEqual(retry.accounts, ["intl:u4"]);
  assert.deepEqual(f.forUid("u3"), []);
  assert.equal(retry.status, "succeeded");
  f.assertAuth();
});


const checkinStatusPath = "/v2/billing/meter/checkin-activity-status";
const checkinClaimPath = "/v2/billing/meter/daily-checkin";
const checkinBenefits = ["/activity/growth/heatmap", "/activity/growth/streak", "/activity/growth/redeem", "/activity/growth/lottery/summary", "/activity/growth/lottery/draw"];
function intlCheckinFixture(t, options) {
  const f = pollingFixture(t, options);
  f.runner.updateConfig({ intlCheckin: true });
  const ok = data => Response.json({ code: 0, data });
  f.request = (uid, path) => {
    if (path === checkinStatusPath) return ok({ active: true, today_checked_in: false });
    if (path === checkinClaimPath) return ok({ credit: 100 });
    if (path === "/v2/report") return ok({});
    if (path === checkinBenefits[0]) return ok({ cells: [] });
    if (path === checkinBenefits[1]) return ok({ streak: { days: 14 }, redemption_status: { tiers: [{ tier: 14 }], tier_14_status: "available" } });
    if (path === checkinBenefits[2]) return ok({});
    if (path === checkinBenefits[3]) return ok({ chances: 1 });
    if (path === checkinBenefits[4]) return ok({ name: "fixture prize" });
    throw new Error(`unexpected fixture endpoint ${path}`);
  };
  return f;
}
function assertBenefitsOnly(f, job) {
  const seen = f.forUid("u3");
  assert.ok(!seen.includes(checkinStatusPath));
  assert.ok(!seen.includes(checkinClaimPath));
  for (const path of checkinBenefits) assert.ok(seen.includes(path), `missing ${path}`);
  assert.equal(job.status, "succeeded");
  assert.equal(job.queue.find(row => row.account === "intl:u3").retryAt, 0);
  f.assertAuth();
}

test("an old check-in setting cannot reach a queued international bonus job", { timeout: 10000 }, async t => {
  const f = intlCheckinFixture(t), r = f.runner;
  assert.equal(await r.acquire(new AbortController().signal), true);
  let job;
  try {
    job = r.submit(["bonus"], ["intl:u3"]);
    assert.deepEqual(f.forUid("u3"), []);
    r.updateConfig({ intlCheckin: true });
  } finally { --r.active; r.wake(); }
  await settled(r);
  assertBenefitsOnly(f, job);
});

test("old check-in settings during a 429 backoff do not interrupt international benefits", { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const f = intlCheckinFixture(t, { clientOptions: { wait: async () => { entered.resolve(); await gate.promise; } } }), r = f.runner;
  const respond = f.request;
  let first = true;
  f.request = (uid, p, init) => {
    if (p === "/v2/report" && first) { first = false; return Response.json({}, { status: 429 }); }
    return respond(uid, p, init);
  };
  const job = r.submit(["activity", "bonus"], ["intl:u3"]);
  await entered.promise;
  try { r.updateConfig({ intlCheckin: true }); } finally { gate.resolve(); }
  await settled(r);
  assertBenefitsOnly(f, job);
  assert.deepEqual(job.retries.map(e => e.status), [429, 200]);
  assert.equal(f.forUid("u3").filter(path => path === "/v2/report").length, 2);
});

test("manual international bonus retry cannot trigger daily check-in", { timeout: 10000 }, async t => {
  const f = intlCheckinFixture(t), r = f.runner, respond = f.request;
  f.request = (uid, p, init) => p === checkinBenefits[0] ? Response.json({ code: 500 }, { status: 500 }) : respond(uid, p, init);
  const first = r.submit(["bonus"], ["intl:u3"]);
  await settled(r);
  assert.equal(first.status, "failed");
  r.updateConfig({ intlCheckin: true });
  f.request = respond; f.seen.length = 0;
  const retry = r.retry(first.id);
  await settled(r);
  assert.equal(retry.retryOf, first.id);
  assertBenefitsOnly(f, retry);
});

test("scheduled international retry keeps benefits but never claims daily check-in", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-29T01:10:00Z") });
  const f = intlCheckinFixture(t), r = f.runner, respond = f.request;
  r.updateConfig({ intlEnabled: true, intlSchedules: { daily: ["09:10"], web: [] } });
  f.request = (uid, p, init) => p === checkinBenefits[0] ? Response.json({ code: 500 }, { status: 500 }) : respond(uid, p, init);
  r.tick(); await settled(r);
  const first = r.state.jobs[0];
  assert.equal(first.status, "partial");
  r.updateConfig({ intlCheckin: true });
  f.request = respond; f.seen.length = 0;
  t.mock.timers.tick(15 * 60_000);
  r.tick(); await settled(r);
  const retry = r.state.jobs[0];
  assert.equal(retry.retryOf, first.id);
  assert.equal(retry.attempt, 2);
  assertBenefitsOnly(f, retry);
  assert.ok(!f.seen.some(([, path]) => [checkinStatusPath, checkinClaimPath].includes(path)));
});

test("new installs follow Magpie live, keep manual zones on upgrade and never change Magpie", t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-zone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const magpie = join(dir, "magpie"), settings = join(magpie, "settings.json"), file = join(dir, "config.json");
  mkdirSync(magpie);
  initialize(dir);
  assert.equal(readJSON(file).timezone, "magpie");
  const runner = new Runner(dir, {}, { hostConfig: magpie });
  runner.updateConfig({ magpieDir: magpie });
  const system = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(runner.today().timezone, system);
  for (const timeZone of ["Asia/Tokyo", "UTC", "America/New_York"]) {
    writeJSON(settings, { timeZone, private: "not-for-panel" });
    const status = runner.status(), view = runner.boardView();
    assert.equal(status.config.timezone, "magpie");
    assert.equal(view.settings.timezone, "magpie");
    assert.equal(status.magpieTimezone, timeZone);
    assert.equal(view.magpieTimezone, timeZone);
    assert.equal(view.today.timezone, timeZone);
    assert.doesNotMatch(JSON.stringify([status, view]), /not-for-panel/);
  }
  runner.updateConfig({ spread: 0 });
  assert.equal(readJSON(file).timezone, "magpie");
  const save = timezone => runner.pageRequest({ action: "config", config: { timezone }, id: "zone-" + timezone, at: Date.now() });
  assert.equal(save("America/Los_Angeles").ok, true);
  initialize(dir);
  assert.equal(runner.config().timezone, "America/Los_Angeles");
  for (const [month, time] of [["01", "01:00"], ["07", "02:00"]]) {
    assert.equal(calendar(new Date(`2026-${month}-15T09:00:00Z`), runner.config().timezone).time, time);
  }
  assert.equal(save("Bad/Zone").ok, false);
  assert.equal(save("").ok, false);
  assert.equal(readJSON(file).timezone, "America/Los_Angeles");
  assert.deepEqual(readJSON(settings), { timeZone: "America/New_York", private: "not-for-panel" });
  assert.equal(save("magpie").ok, true);
  assert.equal(runner.today().timezone, "America/New_York");
  writeJSON(settings, { timeZone: "Bad/Zone" });
  assert.equal(runner.today().timezone, system);
  for (const timezone of ["Asia/Shanghai", "Europe/Paris"]) {
    runner.updateConfig({ timezone });
    initialize(dir);
    assert.equal(runner.today().timezone, timezone);
  }
});
