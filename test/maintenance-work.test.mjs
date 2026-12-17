import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { activeWork } from "../scripts/maintenance-work.mjs";

const job = { branch: "codex/maintenance-issue-42", issue: 42, phase: "repair" };
const other = { branch: "codex/maintenance-issue-43", issue: 43, phase: "repair" };
const head = "a".repeat(40), releaseSha = "c".repeat(40);
const script = fileURLToPath(new URL("../scripts/maintenance-work.mjs", import.meta.url));
function files(t) {
  const dir = mkdtempSync(join(tmpdir(), "wbplus-work-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "active-work.json") };
}
const clearInput = ({ branch, revision }) => ({ branch, revision });
const ci = (file, version) => activeWork(file, "save", { ...activeWork(file, "claim", job), phase: "ci", pr: 43, head, ...(version ? { version } : {}) });
const release = (file, prior) => activeWork(file, "save", { ...prior, phase: "release", version: "0.8.32", releaseSha });

// Independent processes, with barriers immediately before the real filesystem
// mutation. No sleeps are used to choose the interleaving.
const worker = String.raw`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
const [script,file,action,raw,pause,ready,go] = process.argv.slice(2);
function wait(path) {
  const end = Date.now() + 15000;
  while (!fs.existsSync(path)) {
    if (Date.now() > end) throw new Error('barrier timeout');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}
function barrier() { fs.writeFileSync(ready, '1'); wait(go); }
if (pause === 'start') barrier();
if (pause === 'rename' || pause === 'remove') {
  const name = pause === 'rename' ? 'renameSync' : 'rmSync';
  const original = fs[name];
  fs[name] = (...args) => {
    if ((pause === 'rename' ? args[1] : args[0]) === file) barrier();
    return original(...args);
  };
  syncBuiltinESMExports();
}
const { activeWork } = await import(pathToFileURL(script).href);
try { console.log(JSON.stringify(activeWork(file, action, JSON.parse(raw)))); }
catch(e) { console.error(e.message); process.exitCode=1; }
`;
function child(args, env = process.env, input) {
  const p = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  p.stdin.on("error", () => {});
  p.stdin.end(input);
  let out = "", err = "";
  p.stdout.on("data", x => out += x); p.stderr.on("data", x => err += x);
  const done = new Promise((resolve, reject) => {
    p.on("error", reject); p.on("close", code => resolve({ code, out, err }));
  });
  return { p, done };
}
const launch = (file, action, input, pause = "", ready = "", go = "") =>
  child(["--input-type=module", "--eval", worker, "maintenance-test-worker", script, file, action, JSON.stringify(input), pause, ready, go]);
async function wait(path) {
  for (let i = 0; i < 1000; i++) { if (existsSync(path)) return; await sleep(10); }
  throw new Error("barrier timeout");
}
async function paused(t, { file, dir }, action, input, pause) {
  const ready = join(dir, "ready"), go = join(dir, "go");
  const c = launch(file, action, input, pause, ready, go);
  t.after(() => c.p.kill());
  await wait(ready);
  return { ...c, resume: () => writeFileSync(go, "1") };
}

test("one job survives separately from scan cursors", t => {
  const { dir, file } = files(t);
  assert.equal(activeWork(file, "read"), null);
  const scans = join(dir, "checkpoint.json");
  writeFileSync(scans, '{"issues":{}}');
  const current = activeWork(file, "claim", job);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => activeWork(file, "claim", other), /resume/);
  assert.deepEqual(activeWork(file, "read"), current);
  assert.equal(readFileSync(scans, "utf8"), '{"issues":{}}');
});

test("parallel claim: one winner across 12 independent processes", async t => {
  const { dir, file } = files(t), go = join(dir, "go");
  const children = Array.from({ length: 12 }, (_, i) => launch(file, "claim", { ...job, branch: `codex/maintenance-${i}` }, "start", join(dir, `ready${i}`), go));
  try {
    await Promise.all(children.map((_, i) => wait(join(dir, `ready${i}`))));
    writeFileSync(go, "1");
    const results = await Promise.all(children.map(x => x.done));
    const winners = results.filter(x => x.code === 0);
    assert.equal(winners.length, 1);
    assert.equal(results.filter(x => x.code !== 0 && /resume|lock busy/.test(x.err)).length, 11);
    assert.deepEqual(activeWork(file, "read"), JSON.parse(winners[0].out));
  } finally { children.forEach(x => x.p.kill()); }
});

test("resume original release across process exit; freeze head/version/merge SHA", async t => {
  const { file } = files(t);
  let current = ci(file, "0.8.32");
  assert.throws(() => activeWork(file, "save", { ...current, pr: 44 }), /replace/);
  current = activeWork(file, "save", { ...current, head: "b".repeat(40) });
  current = release(file, current);
  const result = await launch(file, "read", null).done;
  assert.deepEqual(JSON.parse(result.out), current);
  for (const change of [{ version: "0.8.33" }, { head }, { releaseSha: head }]) {
    assert.throws(() => activeWork(file, "save", { ...current, ...change }), /replace/);
  }
  current = activeWork(file, "save", { ...current, phase: "reply" });
  assert.throws(() => activeWork(file, "save", { ...current, phase: "release" }), /transition/);
  assert.throws(() => activeWork(file, "clear", { ...clearInput(current), branch: other.branch }), /stale/);
  assert.equal(activeWork(file, "clear", clearInput(current)), null);
  assert.equal(activeWork(file, "read"), null);
});

test("strict phase transitions; only unversioned CI can skip release", t => {
  const { file } = files(t);
  assert.throws(() => activeWork(file, "claim", { ...job, phase: "release", pr: 43, head, version: "0.8.32", releaseSha }), /new repair/);
  let current = activeWork(file, "claim", job);
  assert.throws(() => activeWork(file, "save", { ...current, phase: "release", pr: 43, head, version: "0.8.32", releaseSha }), /transition/);
  current = activeWork(file, "save", { ...current, phase: "ci", pr: 43, head });
  assert.throws(() => activeWork(file, "save", { ...current, phase: "repair" }), /transition/);
  assert.throws(() => activeWork(file, "save", { ...current, phase: "release", head: "b".repeat(40), version: "0.8.32", releaseSha }), /reviewed head/);
  assert.throws(() => activeWork(file, "save", { ...current, phase: "release", version: "0.8.32" }), /merge commit SHA/);
  assert.throws(() => release(file, current), /original version in CI/);
  const planned = activeWork(file, "save", { ...current, version: "0.8.32" });
  assert.throws(() => activeWork(file, "save", { ...planned, phase: "reply" }), /merge commit SHA|finish release/);
  assert.throws(() => activeWork(file, "save", { ...planned, phase: "release", version: "0.8.33", releaseSha }), /planned version/);
  assert.throws(() => activeWork(file, "clear", clearInput(planned)), /reconcile/);
  const recovered = release(file, planned);
  activeWork(file, "clear", clearInput(activeWork(file, "save", { ...recovered, phase: "reply" })));
  current = ci(file);
  assert.equal(activeWork(file, "save", { ...current, phase: "reply" }).phase, "reply");
});

test("old save holds transaction lock; new claim cannot interleave", async t => {
  const f = files(t), { file } = f;
  const prior = activeWork(file, "claim", job), next = { ...prior, phase: "ci", pr: 43, head };
  const p = await paused(t, f, "save", next, "rename");
  try {
    assert.throws(() => activeWork(file, "clear", clearInput(prior)), /lock busy/);
    assert.throws(() => activeWork(file, "claim", other), /lock busy/);
  } finally { p.resume(); }
  assert.equal((await p.done).code, 0);
  const latest = activeWork(file, "read");
  activeWork(file, "clear", clearInput(latest));
  const fresh = activeWork(file, "claim", other);
  assert.throws(() => activeWork(file, "save", next), /stale/);
  assert.deepEqual(activeWork(file, "read"), fresh);
});

test("old clear holds transaction lock; cannot delete newly claimed work", async t => {
  const f = files(t), { file } = f;
  const prior = activeWork(file, "claim", job);
  const p = await paused(t, f, "clear", clearInput(prior), "remove");
  try {
    assert.throws(() => activeWork(file, "clear", clearInput(prior)), /lock busy/);
    assert.throws(() => activeWork(file, "claim", other), /lock busy/);
  } finally { p.resume(); }
  assert.equal((await p.done).code, 0);
  const fresh = activeWork(file, "claim", other);
  assert.throws(() => activeWork(file, "clear", clearInput(prior)), /stale/);
  assert.deepEqual(activeWork(file, "read"), fresh);
});

test("late CI writer cannot overwrite release; same-branch ABA rejected", t => {
  const { file } = files(t), prior = ci(file, "0.8.32");
  const current = release(file, prior);
  assert.throws(() => activeWork(file, "save", { ...prior, head: "b".repeat(40) }), /stale/);
  assert.deepEqual(activeWork(file, "read"), current);
  assert.throws(() => activeWork(file, "clear", clearInput(current)), /complete or explicitly reconcile/);
  const replied = activeWork(file, "save", { ...current, phase: "reply" });
  activeWork(file, "clear", clearInput(replied));
  const fresh = activeWork(file, "claim", job);
  assert.throws(() => activeWork(file, "clear", clearInput(prior)), /stale/);
  assert.deepEqual(activeWork(file, "read"), fresh);
});

test("concurrent release waits for earlier CI mutation and must reconcile revision", async t => {
  const f = files(t), { file } = f, prior = ci(file, "0.8.32");
  const p = await paused(t, f, "save", { ...prior, head: "b".repeat(40) }, "rename");
  try { assert.throws(() => release(file, prior), /lock busy/); } finally { p.resume(); }
  assert.equal((await p.done).code, 0);
  assert.throws(() => release(file, prior), /stale/);
  const latest = activeWork(file, "read");
  assert.equal(release(file, latest).head, "b".repeat(40));
});

test("invalid state remains evidence; existing crash lock fails closed", t => {
  const { file } = files(t);
  assert.throws(() => activeWork(file, "claim", { ...job, report: "unexpected free text" }), /invalid/);
  assert.throws(() => activeWork(file, "claim", { ...job, phase: "ci" }), /exact PR/);
  writeFileSync(file, "{");
  assert.throws(() => activeWork(file, "read"), SyntaxError);
  assert.throws(() => activeWork(file, "claim", job), /resume/);
  assert.equal(readFileSync(file, "utf8"), "{");
  mkdirSync(`${file}.lock`);
  assert.throws(() => activeWork(file, "claim", job), /lock busy/);
  assert.equal(readFileSync(file, "utf8"), "{");
});

test("legacy release is read without mutation, needs verified merge SHA before clear", t => {
  const { file } = files(t), legacy = { ...job, phase: "release", pr: 43, head, version: "0.8.32" };
  writeFileSync(file, JSON.stringify(legacy));
  const old = activeWork(file, "read");
  assert.match(old.revision, /^legacy-/);
  assert.equal(readFileSync(file, "utf8"), JSON.stringify(legacy));
  assert.throws(() => activeWork(file, "clear", clearInput(old)), /reconcile/);
  const current = activeWork(file, "save", { ...old, releaseSha });
  assert.notEqual(current.revision, old.revision);
  assert.throws(() => activeWork(file, "save", { ...old, releaseSha }), /stale/);
  assert.deepEqual(activeWork(file, "read"), current);
});

test("entire writing heartbeat is exclusive; direct CLI mutations fail closed", async t => {
  const { dir } = files(t), env = { ...process.env, HOME: dir, USERPROFILE: dir };
  delete env.WBPLUS_MAINTENANCE_SESSION;
  const outside = await child([script, "claim"], env, JSON.stringify(job)).done;
  assert.notEqual(outside.code, 0);
  assert.match(outside.err, /start the writing heartbeat/);
  const ready = join(dir, "session-ready"), go = join(dir, "session-go");
  const program = String.raw`const fs = require('node:fs'); const [ready,go,script,raw]=process.argv.slice(1); const r=require('node:child_process').spawnSync(process.execPath,[script,'claim'],{input:raw,encoding:'utf8'}); if(r.status!==0)throw new Error(r.stderr); fs.writeFileSync(ready,r.stdout); const end=Date.now()+15000; while(!fs.existsSync(go)){if(Date.now()>end)throw new Error('timeout');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);}`;
  const first = child([script, "run", process.execPath, "-e", program, ready, go, script, JSON.stringify(job)], env);
  t.after(() => first.p.kill());
  try {
    await wait(ready);
    const second = await child([script, "run", process.execPath, "-e", "process.exit(0)"], env).done;
    assert.notEqual(second.code, 0);
    assert.match(second.err, /lock busy/);
    const read = await child([script, "read"], env).done;
    assert.deepEqual(JSON.parse(read.out), JSON.parse(readFileSync(ready, "utf8")));
  } finally { writeFileSync(go, "1"); }
  assert.equal((await first.done).code, 0);
  assert.equal((await child([script, "run", process.execPath, "-e", "process.exit(0)"], env).done).code, 0);
});


test("killing a writer before rename preserves old state and blocks automatic recovery", { skip: process.platform === "win32" }, async t => {
  const f = files(t), { file } = f;
  const prior = activeWork(file, "claim", job);
  const p = await paused(t, f, "save", { ...prior, phase: "ci", pr: 43, head }, "rename");
  p.p.kill("SIGKILL");
  await p.done;
  assert.deepEqual(activeWork(file, "read"), prior);
  assert.equal(existsSync(`${file}.lock`), true);
  assert.throws(() => activeWork(file, "save", { ...prior, phase: "ci", pr: 43, head }), /lock busy/);
});


test("an unsuccessful heartbeat retains the session lock; old session tokens cannot mutate after clean exit", async t => {
  const { dir } = files(t), env = { ...process.env, HOME: dir, USERPROFILE: dir };
  delete env.WBPLUS_MAINTENANCE_SESSION;
  const file = join(dir, "Library", "Application Support", "WorkBuddyPlusAutomation", "active-work.json");
  const first = await child([script, "run", process.execPath, "-e", "console.log(process.env.WBPLUS_MAINTENANCE_SESSION)"], env).done;
  assert.equal(first.code, 0);
  assert.equal(existsSync(`${file}.session-lock`), false);
  const stale = await child([script, "claim"], { ...env, WBPLUS_MAINTENANCE_SESSION: first.out.trim() }, JSON.stringify(job)).done;
  assert.notEqual(stale.code, 0);
  assert.equal(existsSync(file), false);
  const failed = await child([script, "run", process.execPath, "-e", "process.exit(7)"], env).done;
  assert.equal(failed.code, 7);
  assert.equal(existsSync(`${file}.session-lock`), true);
  const blocked = await child([script, "run", process.execPath, "-e", "process.exit(0)"], env).done;
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.err, /lock busy/);
});

test("scheduled command contract is discoverable and carries revisions across submit and defer", async t => {
  const { dir } = files(t), env = { ...process.env, HOME: dir, USERPROFILE: dir };
  delete env.WBPLUS_MAINTENANCE_SESSION;
  assert.equal((await child([script, "protocol"], env).done).out.trim(), "2");
  assert.match((await child([script, "session-check"], env).done).err, /writing heartbeat/);
  const program = String.raw`const { spawnSync } = require("node:child_process");
const [script, operation, raw] = process.argv.slice(1);
const call = (action, input) => {
  const result = spawnSync(process.execPath, [script, action], { input: JSON.stringify(input), encoding: "utf8" });
  if (result.status !== 0) throw Error(result.stderr);
  return JSON.parse(result.stdout);
};
const verified = spawnSync(process.execPath, [script, "session-check"], { encoding: "utf8" });
if (verified.status !== 0) throw Error(verified.stderr);
const job = call("read");
if (operation === "repair") call("claim", JSON.parse(raw));
if (operation === "submit") call("save", { ...job, ...JSON.parse(raw) });
if (operation === "defer") {
  if (job.phase !== "repair" || job.pr != null) throw Error("cannot defer public candidate");
  call("clear", { branch: job.branch, revision: job.revision });
}`;
  const dispatch = (mode, input = {}) => child([script, "run", process.execPath, "-e", program, script, mode, JSON.stringify(input)], env).done;
  const read = async () => JSON.parse((await child([script, "read"], env).done).out);
  assert.equal((await dispatch("repair", job)).code, 0);
  const before = await read();
  assert.match(before.revision, /^[a-f0-9-]{36}$/);
  assert.equal((await dispatch("defer")).code, 0);
  assert.equal(await read(), null);
  assert.equal((await dispatch("repair", job)).code, 0);
  assert.equal((await dispatch("submit", { phase: "ci", pr: 43, head })).code, 0);
  const candidate = await read();
  assert.equal(candidate.branch, job.branch);
  assert.equal(candidate.issue, job.issue);
  assert.equal(candidate.head, head);
  assert.equal(candidate.pr, 43);
  assert.notEqual(candidate.revision, before.revision);
});

test("trusted gate rejects merge and release before App or network access outside a session", async t => {
  const { dir } = files(t);
  const env = { ...process.env, HOME: dir, USERPROFILE: dir };
  delete env.WBPLUS_MAINTENANCE_SESSION;
  const gate = fileURLToPath(new URL("../scripts/maintenance-gate.mjs", import.meta.url));
  for (const action of ["--merge", "--release"]) {
    const result = await child([gate, action, "49"], env).done;
    assert.notEqual(result.code, 0);
    assert.match(result.err, /start the writing heartbeat/);
  }
});

test("an Owner handoff claims only its numbered CI slot; it cannot replace another active job", t => {
  const { file } = files(t);
  const incoming = { branch: "codex/maintenance-owner-pr-61", ownerRef: "fix/bug", phase: "ci", pr: 61, head, version: "0.8.37" };
  assert.throws(() => activeWork(file, "claim", { ...incoming, pr: 62 }));
  assert.throws(() => activeWork(file, "claim", { ...incoming, phase: "repair" }));
  for (const edit of [{ ownerRef: undefined }, { ownerRef: "main" }, { version: undefined }, { branch: job.branch }]) {
    assert.throws(() => activeWork(file, "claim", { ...incoming, ...edit }));
  }
  const accepted = activeWork(file, "claim", incoming);
  for (const edit of [{ ownerRef: "fix/replaced" }, { head: releaseSha }]) {
    assert.throws(() => activeWork(file, "save", { ...accepted, ...edit }));
  }
  assert.equal(accepted.phase, "ci");
  assert.equal(accepted.head, head);
  assert.throws(() => activeWork(file, "claim", job), /resume/);
  assert.deepEqual(activeWork(file, "read"), accepted);
});
