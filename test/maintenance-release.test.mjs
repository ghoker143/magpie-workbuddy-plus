import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeWork } from "../scripts/maintenance-work.mjs";
import { guardedRelease, releaseActiveWork, hasUnreleasedRuntime, matchesTagPolicy, resolveTagCommit } from "../scripts/maintenance-release.mjs";

const base = "a".repeat(40), head = "b".repeat(40), merge = "c".repeat(40);
const actor = "wbplus-test[bot]", tag = "v0.8.32";
const receipt = { pr: 50, actor, base, head, version: tag.slice(1) };

function fixture() {
  const row = { pr: { number: receipt.pr, user: { login: actor }, merged_by: { login: actor }, merged: true,
    head: { sha: head }, base: { ref: "main" }, merge_commit_sha: merge }, commit: merge, main: merge,
  parent: base, sameTree: true, package: { name: "magpie-workbuddy-plus", version: receipt.version },
  zh: "**v0.8.32 变更**\n\n- 修复。\n\n**v0.8.31 变更**\n- 旧改动。",
  en: "**v0.8.32 changes**\n\n- Fixed.\n\n**v0.8.31 changes**\n- Older.",
  tag: null, release: null, priorReleaseKnown: true, pendingRuntime: false, tagLocked: true };
  const calls = [];
  const io = {
    snapshot: (n, v) => { assert.deepEqual([n, v], [receipt.pr, tag]); return structuredClone(row); },
    offlineTest: commit => { calls.push(["test", commit]); },
    assertMain: commit => { assert.equal(row.main, commit); },
    requireUnpublishedNpm: () => {},
    createTag: (v, commit) => { calls.push(["tag", v, commit]); row.tag = commit; },
    publish: (v, commit, body) => { calls.push(["publish", v, commit, body]); row.release = {
      tag_name: v, author: { login: actor }, body, draft: false, prerelease: false, html_url: "https://example.invalid/release",
    }; },
    verifyNpm: (v, commit) => { calls.push(["npm", v, commit]); return "pending"; },
  };
  return { row, calls, io };
}

test("checks the final squash, tests it, publishes on GitHub once and rechecks only the same npm version", async () => {
  const { calls, io } = fixture();
  const expected = [["test", merge], ["tag", tag, merge], ["publish", tag, merge, "- 修复。\n\n## English\n\n- Fixed."],
    ["npm", tag, merge]];
  assert.equal((await guardedRelease(receipt, actor, io)).npm, "pending");
  assert.deepEqual(calls, expected);
  assert.equal((await guardedRelease(receipt, actor, io)).tag, tag);
  assert.deepEqual(calls, [...expected, ["npm", tag, merge]]);
});

test("resume when the correct tag exists after a partial write; do not retag or skip final tests", async () => {
  const { row, calls, io } = fixture();
  row.tag = merge;
  await guardedRelease(receipt, actor, io);
  assert.deepEqual(calls.map(c => c[0]), ["test", "publish", "npm"]);
});

test("wrong base, changed tree, personal merge, pre-existing tag conflict and missing change notes never write", async () => {
  for (const modify of [ r => { r.parent = merge; }, r => { r.sameTree = false; },
    r => { r.pr.merged_by.login = "owner"; }, r => { r.tag = head; },
    r => { r.en = ""; }, r => { r.main = head; }, r => { r.pendingRuntime = true; },
    r => { r.priorReleaseKnown = false; }, r => { r.tagLocked = false; }]) {
    const { row, calls, io } = fixture();
    modify(row);
    await assert.rejects(guardedRelease(receipt, actor, io));
    assert.deepEqual(calls, []);
  }
});

test("a main move while testing or between tag and release cannot start a new write", async () => {
  for (const when of ["offlineTest", "createTag"]) {
    const { row, calls, io } = fixture();
    const original = io[when];
    io[when] = (...args) => { original(...args); row.main = head; };
    await assert.rejects(guardedRelease(receipt, actor, io), /changed/);
    assert.deepEqual(calls.map(c => c[0]), when === "offlineTest" ? ["test"] : ["test", "tag"]);
  }
});

test("governance-only CI changes since the prior release do not strand a reviewed patch", () => {
  assert.equal(hasUnreleasedRuntime([".github/workflows/test.yml", "docs/maintenance.md", "scripts/maintenance-gate.mjs"]), false);
  for (const p of ["engine.mjs", "public/app.js", "sync/index.mjs", "package.json", ".github/workflows/publish-npm.yml"]) {
    assert.equal(hasUnreleasedRuntime([p]), true);
  }
  assert.equal(hasUnreleasedRuntime(null), true);
});

test("final test failure writes neither a tag nor a release", async () => {
  const { io, calls } = fixture();
  io.offlineTest = () => { calls.push(["test", merge]); throw new Error("failed offline tests"); };
  await assert.rejects(guardedRelease(receipt, actor, io), /failed offline tests/);
  assert.deepEqual(calls, [["test", merge]]);
});

test("retry after an ambiguous successful write never duplicates a tag or Release", async () => {
  for (const step of ["createTag", "publish"]) {
    const { io, calls } = fixture();
    const write = io[step];
    io[step] = (...args) => { write(...args); throw new Error("lost response"); };
    await assert.rejects(guardedRelease(receipt, actor, io), /lost response/);
    io[step] = write;
    await guardedRelease(receipt, actor, io);
    assert.equal(calls.filter(c => c[0] === "tag").length, 1);
    assert.equal(calls.filter(c => c[0] === "publish").length, 1);
    assert.deepEqual(calls.at(-1), ["npm", tag, merge]);
  }
});

test("the read-only App must see the same version of a previously audited tag rule", () => {
  const id = 1, updated_at = "2026-12-06T03:00:00Z";
  const approval = { id, updated_at };
  const rule = { ...approval, target: "tag", enforcement: "active",
    conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
    rules: [{ type: "update" }, { type: "deletion" }] };
  assert.equal(matchesTagPolicy(rule, { id, updated_at: "2026-12-06T11:00:00+08:00" }), true);
  assert.equal(matchesTagPolicy({ ...rule, bypass_actors: [] }, approval), true);
  assert.equal(matchesTagPolicy(rule, null), false);
  assert.equal(matchesTagPolicy({ ...rule, updated_at: "2026-12-06T04:00:00Z" }, approval), false);
  assert.equal(matchesTagPolicy({ ...rule, bypass_actors: [{ actor_id: 42 }] }, approval), false);
  assert.equal(matchesTagPolicy({ ...rule, rules: [{ type: "deletion" }] }, approval), false);
});

test("an occupied npm version or GitHub Release with unexpected notes cannot publish", async () => {
  let { io, calls } = fixture();
  io.requireUnpublishedNpm = () => { throw new Error("occupied"); };
  await assert.rejects(guardedRelease(receipt, actor, io), /occupied/);
  assert.deepEqual(calls, []);
  const setup = fixture();
  setup.io.createTag(tag, merge);
  setup.io.publish(tag, merge, "wrong notes");
  await assert.rejects(guardedRelease(receipt, actor, setup.io), /not the expected final bot release/);
  assert.deepEqual(setup.calls.map(c => c[0]), ["tag", "publish"]);
});

test("a missing prior release at the final write check cannot create the Release", async () => {
  const { row, io, calls } = fixture();
  const tagWrite = io.createTag;
  io.createTag = (...args) => { tagWrite(...args); row.priorReleaseKnown = false; };
  await assert.rejects(guardedRelease(receipt, actor, io), /changed/);
  assert.deepEqual(calls.map(c => c[0]), ["test", "tag"]);
});

test("resolve the remote baseline without requiring a local tag checkout", async () => {
  assert.equal(await resolveTagCommit({ type: "commit", sha: base }, () => assert.fail("unexpected lookup")), base);
  assert.equal(await resolveTagCommit({ type: "tag", sha: head }, async sha => ({ sha, object: { type: "commit", sha: base } })), base);
  await assert.rejects(resolveTagCommit({ type: "tag", sha: head }, async () => ({ sha: merge })), /different/);
  await assert.rejects(resolveTagCommit({ type: "tag", sha: head }, async sha => ({ sha, object: { type: "tag", sha } })), /does not resolve/);
});

test("release interruption after squash, tag, or Release preserves one candidate through npm verification", async t => {
  const dir = mkdtempSync(join(tmpdir(), "wbplus-release-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "active-work.json");
  const token = "test-session";
  const previous = process.env.WBPLUS_MAINTENANCE_SESSION;
  t.after(() => {
    if (previous === undefined) delete process.env.WBPLUS_MAINTENANCE_SESSION;
    else process.env.WBPLUS_MAINTENANCE_SESSION = previous;
  });
  const branch = "codex/maintenance-issue-1";
  activeWork(file, "claim", { branch, phase: "repair" });
  const initial = activeWork(file, "save", { ...activeWork(file, "read"), phase: "ci", pr: receipt.pr, head });
  const { row, io, calls } = fixture();
  row.pr.head.ref = branch;
  const verified = { branch, pr: receipt.pr, head, version: receipt.version, releaseSha: merge };
  const check = (phase) => {
    const current = activeWork(file, "read");
    assert.deepEqual({ ...current, revision: undefined }, { ...verified, phase, revision: undefined });
  };
  delete process.env.WBPLUS_MAINTENANCE_SESSION;
  await assert.rejects(releaseActiveWork(file, receipt, actor, io), /writing heartbeat/);
  assert.deepEqual(activeWork(file, "read"), initial);
  assert.deepEqual(calls, []);
  function nextSession(session) {
    rmSync(file + ".session-lock", { recursive: true, force: true });
    mkdirSync(file + ".session-lock");
    writeFileSync(join(file + ".session-lock", "owner.json"), JSON.stringify({ session }));
    process.env.WBPLUS_MAINTENANCE_SESSION = session;
  }
  nextSession(token);
  const writeTag = io.createTag;
  io.createTag = (...args) => { check("release"); writeTag(...args); throw new Error("lost tag response"); };
  await assert.rejects(releaseActiveWork(file, receipt, actor, io), /lost tag response/);
  check("release");

  nextSession("after-tag");
  const writeRelease = io.publish;
  io.publish = (...args) => { check("release"); writeRelease(...args); throw new Error("lost release response"); };
  await assert.rejects(releaseActiveWork(file, receipt, actor, io), /lost release response/);
  check("release");
  assert.equal(calls.filter(c => c[0] === "tag").length, 1);
  assert.equal(calls.filter(c => c[0] === "publish").length, 1);

  nextSession("publishing");
  row.main = base;
  assert.equal((await releaseActiveWork(file, receipt, actor, io)).npm, "pending");
  check("release");
  io.verifyNpm = (v, commit) => { calls.push(["npm", v, commit]); return "verified"; };
  nextSession("verified");
  assert.equal((await releaseActiveWork(file, receipt, actor, io)).npm, "verified");
  check("reply");
  assert.deepEqual(calls.map(c => c[0]), ["test", "tag", "test", "publish", "npm", "npm"]);
  assert.ok(calls.every(call => call[1] === tag || call[1] === merge));
  const { revision } = activeWork(file, "read");
  activeWork(file, "clear", { branch, revision }, true);
  assert.equal(activeWork(file, "claim", { branch, phase: "repair" }, true).phase, "repair");
});

test("release refuses a different checkout, head or planned version before any remote writes", async t => {
  const dir = mkdtempSync(join(tmpdir(), "wbplus-release-identity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "active-work.json"), lock = file + ".session-lock";
  mkdirSync(lock);
  writeFileSync(join(lock, "owner.json"), JSON.stringify({ session: "test" }));
  const previous = process.env.WBPLUS_MAINTENANCE_SESSION;
  process.env.WBPLUS_MAINTENANCE_SESSION = "test";
  t.after(() => {
    if (previous === undefined) delete process.env.WBPLUS_MAINTENANCE_SESSION;
    else process.env.WBPLUS_MAINTENANCE_SESSION = previous;
  });
  const branch = "codex/maintenance-issue-1";
  const initial = { branch, phase: "ci", pr: receipt.pr, head, version: receipt.version };
  for (const changed of [{ branch: "codex/maintenance-issue-2" }, { head: merge }, { version: "0.8.33" }]) {
    const { row, calls, io } = fixture();
    row.pr.head.ref = branch;
    writeFileSync(file, JSON.stringify({ ...initial, ...changed }));
    const current = activeWork(file, "read");
    await assert.rejects(releaseActiveWork(file, receipt, actor, io), /active maintenance|release candidate/);
    assert.deepEqual(calls, []);
    assert.deepEqual(activeWork(file, "read"), current);
  }
});

test("Owner-authored patches still require the exact admitted head and an installation-bot squash", async t => {
  const home = "sabercomo/magpie-workbuddy-plus", ownerRef = "fix/from-another-machine";
  const prepare = (row) => {
    row.pr.user = { login: "sabercomo", id: 78901 };
    row.pr.head.ref = ownerRef;
    row.pr.head.repo = { full_name: home, id: 9001 };
    row.pr.base.repo = { full_name: home, id: 9001, owner: { ...row.pr.user } };
  };
  const dir = mkdtempSync(join(tmpdir(), "wbplus-owner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "active-work.json"), lock = file + ".session-lock";
  mkdirSync(lock);
  writeFileSync(join(lock, "owner.json"), JSON.stringify({ session: "owner-test" }));
  const previous = process.env.WBPLUS_MAINTENANCE_SESSION;
  process.env.WBPLUS_MAINTENANCE_SESSION = "owner-test";
  t.after(() => {
    if (previous === undefined) delete process.env.WBPLUS_MAINTENANCE_SESSION;
    else process.env.WBPLUS_MAINTENANCE_SESSION = previous;
  });
  const initial = activeWork(file, "claim", { branch: "codex/maintenance-owner-pr-" + receipt.pr, ownerRef,
    phase: "ci", pr: receipt.pr, head, version: receipt.version }, true);
  const ok = fixture();
  prepare(ok.row);
  await assert.rejects(releaseActiveWork(file, { ...receipt, ownerRef: "fix/replaced" }, actor, ok.io));
  assert.deepEqual(activeWork(file, "read"), initial);
  assert.deepEqual(ok.calls, []);
  const approved = { ...receipt, ownerRef };
  assert.equal((await releaseActiveWork(file, approved, actor, ok.io)).npm, "pending");
  assert.equal(activeWork(file, "read").phase, "release");
  ok.io.verifyNpm = () => "verified";
  assert.equal((await releaseActiveWork(file, approved, actor, ok.io)).npm, "verified");
  assert.equal(activeWork(file, "read").phase, "reply");
  assert.equal(activeWork(file, "read").ownerRef, ownerRef);
  assert.deepEqual(ok.calls.map(c => c[0]), ["test", "tag", "publish", "npm"]);
  for (const change of [
    row => { row.pr.user.id++; },
    row => { row.pr.head.repo.id++; },
    row => { row.pr.head.sha = merge; },
    row => { row.pr.base.repo.owner.id++; },
    row => { row.pr.user = { login: actor }; },
    row => { row.pr.base.ref = "other"; },
    row => { row.pr.head.ref = "another-branch"; },
    row => { row.pr.head.repo.full_name = "outside/fork"; },
    row => { row.pr.merged_by.login = "sabercomo"; },
  ]) {
    const x = fixture();
    prepare(x.row);
    change(x.row);
    await assert.rejects(guardedRelease({ ...receipt, ownerRef }, actor, x.io));
    assert.deepEqual(x.calls, []);
  }
});
