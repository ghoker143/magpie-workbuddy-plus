import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter, once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { Runner, magpieDataDir } from "../runner.mjs";
import { createService } from "../server.mjs";
import { defaults, readJSON, writeJSON, initialize } from "../storage.mjs";

function setup(t, options = {}, clientOptions = null) {
  const dir = mkdtempSync(join(tmpdir(), "wb-relogin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir);
  const magpieDir = join(dir, "magpie"), file = join(magpieDir, "plugin-auth.json");
  mkdirSync(magpieDir);
  const auth = { type: "oauth", uid: "u1", accountId: "same@example.test", access: "fixture-access", refresh: "fixture-refresh", expires: 100 };
  const original = { "workbuddy#person": auth, "workbuddy#ent": { ...auth, enterpriseId: "org1", access: "fixture-ent" }, "workbuddy-ai#person": { ...auth, access: "fixture-intl" } };
  writeJSON(file, original);
  const configFile = join(dir, "config.json");
  const config = { ...defaults, magpieDir, disabledAccounts: ["cn:u1"], pausedAccounts: ["cn:u1"], enabled: false, intlEnabled: false };
  writeJSON(configFile, config);
  const calls = [], refreshed = [];
  const runner = new Runner(dir, clientOptions || { fetcher: () => { throw new Error("network is forbidden"); } }, { magpie: () => "/fake/magpie", magpieData: () => magpieDir, spawner: (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.end = () => {};
    calls.push({ bin, args, opts, child });
    return child;
  }, ...options });
  // A spy at the read-only refresh boundary; no vendor requests are allowed.
  if (!clientOptions) runner.refreshBoard = () => { refreshed.push({ stale: runner.boardStale, snapshot: runner.modelSnapshot, auth: readJSON(file) }); return Promise.resolve(runner.board); };
  const target = (realm, enterprise = false) => runner.status().accounts.find(a => a.realm === realm && a.enterprise === enterprise)?.reloginTarget;
  const update = (key, changes) => { const saved = readJSON(file); saved[key] = { ...saved[key], ...changes }; writeJSON(file, saved); return saved; };
  const finish = (code = 1) => calls.at(-1).child.emit("close", code);
  return { dir, magpieDir, file, original, configFile, config, calls, refreshed, runner, target, update, finish };
}

test("targeted domestic login uses exact slot, defaults to manual browser, preserves switches and delegates saving", t => {
  const f = setup(t), r = f.runner, account = f.target("cn");
  assert.match(account, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(r.status()), /fixture-access|fixture-refresh|fixture-ent|fixture-intl/);
  assert.equal(r.relogin("cn", account).status, "waiting");
  assert.deepEqual(f.calls[0].args, ["plugin", "login", "workbuddy", "1", "--account", "workbuddy#person", "--no-open"]);
  assert.equal(f.calls[0].opts.shell, undefined);
  assert.deepEqual(readJSON(f.file), f.original);
  f.calls[0].child.stdout.emit("data", "https://example.test/signin?state=fake\n");
  assert.equal(r.signin.url, "https://example.test/signin?state=fake");
  const saved = f.update("workbuddy#person", { access: "fixture-new", expires: 200 });
  f.finish(0);
  assert.equal(r.signin.status, "done");
  assert.equal(r.signin.url, undefined);
  assert.equal(f.refreshed.length, 1);
  assert.equal(f.refreshed[0].stale, true);
  assert.deepEqual(readJSON(f.file), saved);
  assert.deepEqual(readJSON(f.configFile), f.config);
  assert.doesNotMatch(JSON.stringify(r.signin), /fixture-new|fixture-refresh/);
});

test("international login and explicit automatic browser use the official provider and inherited browser", t => {
  const f = setup(t);
  f.runner.relogin("intl", f.target("intl"), false);
  assert.deepEqual(f.calls[0].args, ["plugin", "login", "workbuddy-ai", "1", "--account", "workbuddy-ai#person"]);
  assert.equal(f.calls[0].opts.env, undefined, "inherit locally configured BROWSER; never take arbitrary commands from a request");
  f.finish();
});

test("unknown, stale, missing, wrong realm and invalid browser inputs never fall back to add", t => {
  const f = setup(t), r = f.runner;
  const target = f.target("cn");
  for (const args of [["cn", undefined], ["cn", ""], ["cn", "f".repeat(64)], ["intl", target], [undefined, target], ["cn", target, "false"]]) assert.throws(() => r.relogin(...args));
  const saved = readJSON(f.file); delete saved["workbuddy#person"]; writeJSON(f.file, saved);
  assert.throws(() => r.relogin("cn", target), /账号不存在/);
  assert.equal(f.calls.length, 0);
  assert.equal(r.signin, null);
});

test("same-UID enterprise account uses its own slot and not the personal display name", t => {
  const f = setup(t), r = f.runner, ent = f.target("cn", true), personal = f.target("cn");
  assert.notEqual(ent, personal);
  const saved = readJSON(f.file); delete saved["workbuddy#person"]; writeJSON(f.file, saved);
  assert.equal(f.target("cn", true), ent, "display ID can change but the stable identity cannot");
  r.relogin("cn", ent);
  assert.equal(f.calls[0].args[5], "workbuddy#ent");
  const next = f.update("workbuddy#ent", { access: "fixture-ent-new" });
  f.finish(0);
  assert.equal(r.signin.status, "done");
  assert.equal(r.signin.enterprise, true);
  assert.deepEqual(readJSON(f.file), next);
});

test("wrong browser account and nonzero exit remain failures even if another account was saved", t => {
  const f = setup(t), r = f.runner;
  r.relogin("cn", f.target("cn", true));
  const saved = f.update("workbuddy#person", { access: "fixture-other-new" });
  f.calls[0].child.stderr.emit("data", "the sign-in went to personal, not enterprise, so its sign-in is as it was.\n");
  f.finish(1);
  assert.equal(r.signin.status, "failed");
  assert.match(r.signin.message, /其他账号/);
  assert.equal(f.refreshed.length, 1);
  assert.deepEqual(readJSON(f.file), saved);
  assert.equal(saved["workbuddy#ent"].access, f.original["workbuddy#ent"].access);
  assert.equal(f.calls.length, 1, "no silent login retry");
});

test("zero exit without a new credential for the selected slot is not success", t => {
  const f = setup(t), r = f.runner;
  r.relogin("cn", f.target("cn", true));
  f.update("workbuddy#person", { access: "fixture-other-new" });
  f.finish(0);
  assert.equal(r.signin.status, "failed");
  assert.match(r.signin.message, /尚未确认/);
});

test("duplicate login coalesces; other targets, realms and browser modes reject until child closes", t => {
  const f = setup(t), r = f.runner, a = f.target("cn");
  const first = r.relogin("cn", a);
  assert.equal(r.relogin("cn", a), first);
  for (const args of [["cn", f.target("cn", true)], ["intl", f.target("intl")], ["cn", a, false]]) assert.throws(() => r.relogin(...args), /正在进行/);
  assert.throws(() => r.login(), /正在进行/);
  assert.equal(r.working(), true);
  const old = f.calls[0].child;
  old.emit("error", new Error("fixture spawn error"));
  assert.equal(r.working(), true, "error alone does not release the live child lock");
  assert.throws(() => r.relogin("intl", f.target("intl")), /正在进行/);
  f.finish(1);
  assert.equal(r.working(), false);
  r.relogin("intl", f.target("intl"));
  old.stdout.emit("data", "https://example.test/obsolete\n");
  assert.equal(r.signin.url, undefined);
  assert.equal(r.signin.realm, "intl");
  assert.equal(f.calls.length, 2);
  f.finish();
});

test("a finishing sign-in waits for an older board round and forces a fresh read", async t => {
  const f = setup(t), r = f.runner;
  let resolve;
  r.boarding = new Promise(done => { resolve = done; }).finally(() => { r.boarding = null; });
  r.boardStale = false; r.modelSnapshot = { old: true };
  r.relogin("cn", f.target("cn"));
  f.update("workbuddy#person", { access: "fixture-new" });
  f.finish(0);
  assert.equal(f.refreshed.length, 0);
  resolve();
  await new Promise(done => setImmediate(done));
  assert.equal(f.refreshed.length, 1);
  assert.equal(f.refreshed[0].stale, true);
  assert.equal(f.refreshed[0].snapshot, null);
  assert.equal(f.refreshed[0].auth["workbuddy#person"].access, "fixture-new");
});

test("mismatched CLI profile and Magpie-disabled account fail before spawning", t => {
  const f = setup(t, { magpieData: () => tmpdir() });
  assert.throws(() => f.runner.relogin("cn", f.target("cn")), /登录目录/);
  assert.equal(f.calls.length, 0);
  const g = setup(t);
  writeJSON(join(g.magpieDir, "logins.json"), [{ agent: "plugin:workbuddy", home: "workbuddy#person", first: true }, { agent: "plugin:workbuddy", home: "workbuddy#ent", on: false }]);
  assert.throws(() => g.runner.relogin("cn", g.target("cn", true)), /停用/);
  assert.equal(g.calls.length, 0);
});

test("sandbox page receipt does not replay login, wrong realm is rejected before dispatch", async t => {
  const f = setup(t), r = f.runner;
  const request = { id: "relogin-1", action: "relogin", realm: "cn", account: f.target("cn"), at: Date.now() };
  const a = await r.pageRequest(request);
  assert.equal(a.ok, true);
  assert.equal((await r.pageRequest(request)).ok, true);
  assert.equal(f.calls.length, 1);
  const b = await r.pageRequest({ ...request, id: "relogin-2", realm: "intl" });
  assert.equal(b.ok, false); assert.equal(b.beforeDispatch, true);
  f.finish();
  assert.equal((await r.pageRequest(request)).ok, true);
  assert.equal(f.calls.length, 1);
});

test("loopback HTTP uses separate relogin endpoint, rejects bad input and keeps legacy add args", async t => {
  const f = setup(t), r = f.runner;
  const { server } = createService({ runner: r });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, value) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify(value) });
  assert.equal((await post("/api/relogin", { realm: "cn" })).status, 400);
  assert.equal(f.calls.length, 0);
  assert.equal((await post("/api/relogin", { realm: "cn", account: f.target("cn") })).status, 202);
  assert.equal((await post("/api/login", { realm: "cn" })).status, 400);
  f.finish();
  assert.equal((await post("/api/login", { realm: "cn" })).status, 202);
  assert.deepEqual(f.calls.at(-1).args, ["plugin", "login", "workbuddy", "1"]);
  f.finish();
});

test("real isolated child receives argv and BROWSER, writes only fixture auth and exits", async t => {
  let child;
  const f = setup(t, { spawner: (_bin, args, options) => (child = spawn(process.execPath, [join(f.dir, "fake-magpie.mjs"), ...args], options)) });
  const script = `import {readFileSync,writeFileSync} from 'node:fs';\nconst args=process.argv.slice(2);\nconst p=${JSON.stringify(f.file)};\nconst saved=JSON.parse(readFileSync(p,'utf8'));\nconst key=args[args.indexOf('--account')+1];\nwriteFileSync(${JSON.stringify(join(f.dir,"seen.json"))},JSON.stringify({args,browser:process.env.BROWSER}));\nsaved[key].access='fixture-child-new';\nwriteFileSync(p,JSON.stringify(saved));\nconsole.log('https://example.test/login?state=fake');\n`;
  writeFileSync(join(f.dir,"fake-magpie.mjs"), script);
  const old = process.env.BROWSER;
  process.env.BROWSER = "fixture-browser %s";
  try { f.runner.relogin("intl", f.target("intl"), false); }
  finally { if (old === undefined) delete process.env.BROWSER; else process.env.BROWSER = old; }
  await once(child,"close");
  assert.equal(f.runner.signin.status,"done");
  assert.deepEqual(readJSON(join(f.dir,"seen.json")), { args: ["plugin","login","workbuddy-ai","1","--account","workbuddy-ai#person"], browser: "fixture-browser %s" });
  assert.equal(readJSON(f.file)["workbuddy-ai#person"].access,"fixture-child-new");
  assert.equal(readJSON(f.file)["workbuddy#person"].access,f.original["workbuddy#person"].access);
});

test("official data where preflight checks the real child profile on POSIX", { skip: process.platform === "win32" }, async t => {
  let child;
  // CI uses a noexec /tmp. Let Node read the synthetic CLI as data rather
  // than executing a temporary file. Production still spawns Magpie directly.
  const f = setup(t, {
    magpie: () => process.execPath,
    magpieData: bin => magpieDataDir(bin, (exe, args, opts) => spawnSync(exe, [fake, ...args], opts)),
    spawner: (bin, args, opts) => (child = spawn(bin, [fake, ...args], opts))
  });
  const fake = join(f.dir, "fake-magpie.cjs");
  const script = `const fs=require('node:fs');\nconst args=process.argv.slice(2);\nif(args.join(' ')==='data where'){console.log('files: '+${JSON.stringify(f.magpieDir)});process.exit(0);}\nfs.writeFileSync(${JSON.stringify(join(f.dir,"preflight-argv.json"))},JSON.stringify(args));\nconst p=${JSON.stringify(f.file)};const saved=JSON.parse(fs.readFileSync(p,'utf8'));saved[args[args.indexOf('--account')+1]].access='fixture-preflight-new';fs.writeFileSync(p,JSON.stringify(saved));\n`;
  writeFileSync(fake, script, { mode: 0o600 });
  f.runner.relogin("cn", f.target("cn"));
  await once(child,"close");
  assert.equal(f.runner.signin.status,"done");
  assert.deepEqual(readJSON(join(f.dir,"preflight-argv.json")),["plugin","login","workbuddy","1","--account","workbuddy#person","--no-open"]);
});

// Exercise actual collection and publication rather than a refresh spy.
for (const finalCode of [200, 401]) test(`relogin verifies the current credential generation, then handles a fresh ${finalCode}`, { timeout: 15000 }, async t => {
  const old = Promise.withResolvers(), oldEntered = Promise.withResolvers();
  const fresh = Promise.withResolvers(), freshEntered = Promise.withResolvers();
  t.after(() => { old.resolve(); fresh.resolve(); });
  let blockOld = false, blockFresh = true, result = 503;
  const f = setup(t, {}, { gap: 0, fetcher: async (url, init) => {
    const path = new URL(url).pathname, token = new Headers(init.headers).get("authorization");
    if (path === "/billing/meter/get-enterprise-user-usage") {
      if (token === "Bearer fixture-ent") {
        if (blockOld) { oldEntered.resolve(); await old.promise; }
        return Response.json({}, { status: 401 });
      }
      assert.equal(token, "Bearer fixture-ent-new");
      if (blockFresh) { freshEntered.resolve(); await fresh.promise; }
      return result === 200 ? Response.json({ code: 0, data: { limitNum: 25, credit: 13 } }) : Response.json({}, { status: result });
    }
    return Response.json({ code: 0, data: { Accounts: [], tasks: [], data: [] } });
  } });
  const r = f.runner, target = f.target("cn", true);
  // Keep the expiry unchanged: a newer timestamp alone cannot establish recovery.
  const expiry = Date.now() + 3600_000;
  f.update("workbuddy#ent", { expires: expiry });
  const current = () => r.boardView().accounts.find(a => a.reloginTarget === target);
  await r.refreshBoard();
  assert.match(current().errors.balance, /HTTP 401/);
  blockOld = true;
  const reading = r.refreshBoard(); await oldEntered.promise;
  r.relogin("cn", target);
  const saved = f.update("workbuddy#ent", { access: "fixture-ent-new" });
  f.finish(0);
  assert.equal(r.signin.status, "done");
  assert.equal(current().loginSync, "checking");
  assert.throws(() => r.relogin("cn", target), /先刷新看板/);
  assert.equal(f.calls.length, 1);
  old.resolve(); await reading; await freshEntered.promise;
  assert.equal(current().loginSync, "checking");
  assert.match(current().errors.balance, /HTTP 401/);
  assert.ok(r.boardView().accounts.some(a => a.reloginTarget !== target && !a.loginSync));
  assert.throws(() => r.relogin("cn", target), /先刷新看板/);
  const pending = r.boarding;
  fresh.resolve(); await pending;
  assert.equal(current().loginSync, "unverified");
  assert.equal(r.signin.sync, "unverified");
  assert.throws(() => r.relogin("cn", target), /先刷新看板/);
  result = finalCode; blockFresh = false;
  await r.refreshBoard();
  assert.equal(current().loginSync, undefined);
  assert.equal(r.signin.sync, finalCode === 200 ? "verified" : "rejected");
  assert.equal(current().expires, expiry);
  if (finalCode === 200) assert.equal(current().balance.balance, 12);
  else {
    assert.match(current().errors.balance, /HTTP 401/);
    assert.equal(r.relogin("cn", target).status, "waiting");
    assert.equal(f.calls.length, 2);
    f.finish(1); if (r.boarding) await r.boarding;
  }
  assert.deepEqual(readJSON(f.file), saved);
  assert.deepEqual(readJSON(f.configFile), f.config);
  assert.doesNotMatch(JSON.stringify(r.boardView()), /fixture-ent-new|fixture-refresh|loginGeneration/);
});

for (const [realm, provider] of [["cn", "workbuddy"], ["intl", "workbuddy-ai"]]) {
  test(`${realm} failed re-login banner needs fresh balance evidence from the selected credential generation`, { timeout: 20_000 }, async t => {
    const key = provider + "#u1", other = provider + "#u2", reads = [];
    let mode = "zero", gate;
    const f = setup(t, {}, { gap: 0, fetcher: async (url, options) => {
      const path = new URL(url).pathname;
      if (!path.endsWith("/billing/meter/get-user-resource")) return Response.json({ code: 0, data: {} });
      const selected = options.headers.Authorization !== "Bearer fixture-other";
      if (!selected) return Response.json({ code: 0, data: { Accounts: [] } });
      reads.push(options.headers.Authorization);
      if (gate) { const block = gate; gate = null; block.entered.resolve(); await block.release.promise; }
      if (mode === "transport") throw new TypeError("fetch failed");
      if (mode === "503" || mode === "401") return Response.json({}, { status: Number(mode) });
      return Response.json({ code: 0, data: { Accounts: [] } });
    } });
    const { runner, file: authFile } = f;
    const auth = { ...f.original["workbuddy#person"], expires: Date.now() + 86400_000 };
    const initial = { [key]: auth, [other]: { ...auth, uid: "u2", access: "fixture-other" } };
    writeJSON(authFile, initial);
    const row = () => runner.boardView().accounts.find(a => a.id === realm + ":u1");
    const recovered = () => runner.boardView().signin?.recovered === true;
    const blockNext = () => {
      const block = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
      t.after(() => block.release.resolve());
      gate = block; return block;
    };
    await runner.refreshBoard();
    const account = row().reloginTarget;
    assert.equal(row().balance.balance, 0);
    const failLogin = () => {
      const waiting = runner.relogin(realm, account);
      assert.equal(waiting.status, "waiting");
      assert.equal(runner.relogin(realm, account), waiting, "duplicate click starts no process");
      f.finish(1);
      assert.equal(runner.boardView().signin.status, "failed");
      assert.equal(recovered(), false, "previously successful balance is not a new verification");
    };
    // A round begun before the login failure may complete afterwards. Hold the
    // replacement read until the old round has actually been published.
    const old = blockNext(), oldRound = runner.refreshBoard();
    await old.entered.promise;
    failLogin();
    const fresh = blockNext();
    old.release.resolve();
    await oldRound;
    await fresh.entered.promise;
    assert.equal(row().balance.balance, 0);
    assert.equal(recovered(), false, "an in-flight pre-failure read cannot verify recovery");
    mode = "503"; fresh.release.resolve(); await runner.boarding;
    assert.equal(row().balance, undefined);
    assert.match(row().errors.balance, /HTTP 503/);
    assert.equal(recovered(), false);
    for (const [failure, error] of [["401", /HTTP 401/], ["transport", /fetch failed/]]) {
      mode = failure; await runner.refreshBoard();
      assert.equal(row().balance, undefined); assert.match(row().errors.balance, error);
      assert.equal(recovered(), false);
    }
    const manual = { ...initial, [key]: { ...auth, access: "fixture-manual", refresh: "fixture-manual-refresh" } };
    writeJSON(authFile, manual);
    mode = "zero";
    await runner.refreshBoard(0, [realm + ":u2"]);
    assert.equal(recovered(), false, "another account's successful read proves nothing");
    const stale = blockNext(), staleRound = runner.refreshBoard(0, [realm + ":u1"]);
    await stale.entered.promise;
    const newer = { ...manual, [key]: { ...manual[key], access: "fixture-newer" } };
    writeJSON(authFile, newer);
    stale.release.resolve(); await staleRound;
    assert.equal(recovered(), false, "a changed credential generation invalidates an otherwise successful read");
    await runner.refreshBoard(0, [realm + ":u1"]);
    assert.equal(row().balance.balance, 0); assert.equal(row().errors.balance, undefined);
    assert.equal(recovered(), true, "fresh successful zero balance confirms manual recovery");
    assert.ok(reads.includes("Bearer fixture-newer"));
    assert.doesNotMatch(JSON.stringify(runner.boardView()), /fixture-manual|fixture-newer|fixture-access|fixture-refresh/);
    assert.deepEqual(readJSON(authFile), newer, "only Magpie writes credentials");
    const changed = { ...newer, [key]: { ...newer[key], access: "fixture-changed-again" } };
    writeJSON(authFile, changed);
    assert.equal(recovered(), false, "generation changes also invalidate a previously verified cached balance");
    await runner.refreshBoard(0, [realm + ":u1"]);
    assert.equal(recovered(), true);
    mode = "503"; failLogin();
    await runner.boarding;
    assert.equal(recovered(), false, "the next failed attempt does not inherit recovery");
    assert.equal(f.calls.length, 2);
    assert.deepEqual(runner.state.jobs, []);
  });
}
