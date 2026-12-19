import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, initialize, readJSON, writeJSON } from "../storage.mjs";
import { Runner } from "../runner.mjs";

function fixture(t, timezone, at, outcome = "succeeded", slot = "09:00") {
  const dir = mkdtempSync(join(tmpdir(), "wb-plus-zone-dedup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir);
  const magpieDir = join(dir, "magpie");
  mkdirSync(magpieDir);
  writeJSON(join(magpieDir, "plugin-auth.json"), {
    "workbuddy#u1": { type: "oauth", uid: "u1", accountId: "fixture@example.test", access: "access", refresh: "refresh", expires: Date.now() + 86400000 }
  });
  writeJSON(join(dir, "config.json"), {
    ...defaults, enabled: true, spread: 0, timezone, magpieDir,
    schedules: { daily: [slot], tasks: [], sweep: [], night: [] },
    intlSchedules: { daily: [], web: [] }
  });
  const runner = new Runner(dir), calls = [];
  runner.run = async (job, _list, slotKey) => {
    calls.push({ job, slotKey });
    job.status = outcome;
    job.finished = new Date(at).toISOString();
    const slot = runner.state.slots[slotKey];
    if (slot?.job === job.id) { slot.status = outcome; slot.finished = job.finished; }
    runner.save();
  };
  return { dir, runner, calls };
}

test("switching from Los Angeles to Shanghai does not rerun a recent successful slot", t => {
  const first = new Date("2026-12-19T08:30:00Z"); // 00:30 in Los Angeles
  const p = fixture(t, "America/Los_Angeles", first, "succeeded", "00:00");
  p.runner.tick(first);
  assert.equal(p.calls.length, 1);
  const oldKey = "2026-12-19:daily:00:00";
  assert.equal(p.runner.state.slots[oldKey].status, "succeeded");

  writeJSON(join(p.dir, "config.json"), { ...readJSON(join(p.dir, "config.json")), timezone: "Asia/Shanghai" });
  p.runner.tick(new Date("2026-12-19T16:30:00Z")); // 00:30 in Shanghai
  assert.equal(p.calls.length, 1, "a new local date must not duplicate the recent slot");
  assert.deepEqual(Object.keys(p.runner.state.slots), [oldKey]);
});

test("a failed slot is retried through its original key after a timezone switch", t => {
  const first = new Date("2026-12-19T17:30:00Z");
  const p = fixture(t, "America/Los_Angeles", first, "failed");
  p.runner.tick(first);
  const oldKey = "2026-12-19:daily:09:00";
  assert.equal(p.runner.state.slots[oldKey].status, "failed");
  writeJSON(join(p.dir, "config.json"), { ...readJSON(join(p.dir, "config.json")), timezone: "Asia/Shanghai" });
  p.runner.run = async (job, _list, slotKey) => {
    p.calls.push({ job, slotKey }); job.status = "succeeded"; job.finished = new Date("2026-12-20T02:00:00Z").toISOString();
    const slot = p.runner.state.slots[slotKey];
    if (slot?.job === job.id) { slot.status = "succeeded"; slot.finished = job.finished; }
    p.runner.save();
  };
  p.runner.tick(new Date("2026-12-20T02:00:00Z"));
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[1].slotKey, oldKey);
  assert.equal(p.runner.state.jobs[0].retryOf, p.runner.state.jobs[1].id);
  assert.deepEqual(Object.keys(p.runner.state.slots), [oldKey]);
});

test("the next normal day and the 23-hour spring-forward day remain eligible", t => {
  const first = new Date("2026-03-07T17:30:00Z"); // 09:30 PST
  const p = fixture(t, "America/Los_Angeles", first);
  p.runner.tick(first);
  p.runner.tick(new Date("2026-03-08T16:30:00Z")); // 09:30 PDT, 23 hours later
  p.runner.tick(new Date("2026-03-09T16:30:00Z"));
  assert.equal(p.calls.length, 3);
  assert.deepEqual(Object.keys(p.runner.state.slots).sort(), [
    "2026-03-07:daily:09:00", "2026-03-08:daily:09:00", "2026-03-09:daily:09:00"
  ]);
});

test("the 25-hour fall-back day remains eligible", t => {
  const first = new Date("2026-10-31T16:30:00Z"); // 09:30 PDT
  const p = fixture(t, "America/Los_Angeles", first);
  p.runner.tick(first);
  p.runner.tick(new Date("2026-11-01T17:30:00Z")); // 09:30 PST, 25 hours later
  assert.equal(p.calls.length, 2);
  assert.deepEqual(Object.keys(p.runner.state.slots).sort(), [
    "2026-10-31:daily:09:00", "2026-11-01:daily:09:00"
  ]);
});

test("a restart keeps the recent-slot guard", t => {
  const first = new Date("2026-12-19T17:30:00Z");
  const p = fixture(t, "America/Los_Angeles", first);
  p.runner.tick(first);
  writeJSON(join(p.dir, "config.json"), { ...readJSON(join(p.dir, "config.json")), timezone: "Asia/Shanghai" });
  const restarted = new Runner(p.dir);
  restarted.run = async () => { throw new Error("duplicate dispatch"); };
  restarted.tick(new Date("2026-12-20T01:30:00Z"));
  assert.equal(restarted.state.jobs.length, 1);
});
