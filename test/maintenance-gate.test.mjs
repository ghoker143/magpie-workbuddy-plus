import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidate, completeReview, issueEvidence, linkedIssue, saveReviewBlock, testEvidence, verifyReview } from "../scripts/maintenance-gate.mjs";

const base = "a".repeat(40), head = "b".repeat(40), other = "c".repeat(40);
const repo = "sabercomo/magpie-workbuddy-plus";
const packageAt = version => ({ name: "magpie-workbuddy-plus", version, scripts: { test: "node --test" } });
const file = (filename, status = "modified") => ({ filename, status });
function fixture() {
  return {
    login: "maintainer", base, forkPoint: base,
    pr: { number: 42, state: "open", draft: false, mergeable: true, changed_files: 5, user: { login: "maintainer" },
      base: { ref: "main", repo: { full_name: repo } },
      head: { ref: "codex/maintenance-history", sha: head, repo: { full_name: repo } } },
    runs: [{ id: 2, event: "pull_request", head_sha: head, head_branch: "codex/maintenance-history", status: "completed", conclusion: "success" }],
    files: ["history.mjs", "test/history.test.mjs", "package.json", "README.md", "README.en.md"].map(p => file(p)),
    basePackage: packageAt("0.8.30"), headPackage: packageAt("0.8.31"), latestTag: "v0.8.30",
  };
}

test("auto merge identifies the exact tested PR and its patch version", () => {
  assert.deepEqual(candidate(fixture()), { head, base, version: "0.8.31" });
  const x = fixture();
  x.files = [file("LESSONS.md", "added")];
  x.pr.changed_files = x.files.length;
  x.headPackage = x.basePackage;
  assert.deepEqual(candidate(x), { head, base, version: null });
});

test("draft, outside contributor, external repo, stale baseline and incomplete file list cannot merge", () => {
  const changes = [
    x => { x.pr.draft = true; },
    x => { x.pr.user.login = "someone-else"; },
    x => { x.pr.head.repo.full_name = "other/fork"; },
    x => { x.pr.head.ref = "codex/unrelated"; },
    x => { x.forkPoint = other; },
    x => { x.pr.changed_files++; },
  ];
  for (const change of changes) {
    const x = fixture();
    change(x);
    assert.throws(() => candidate(x));
  }
});

test("only the latest canonical PR workflow run for the current SHA may authorize merge", () => {
  const x = fixture();
  for (const update of [
    { conclusion: "failure" },
    { status: "in_progress", conclusion: null },
    { head_sha: other },
    { event: "push" },
    { head_branch: "other" },
  ]) {
    x.runs = [{ ...fixture().runs[0], ...update }];
    assert.throws(() => candidate(x), /CI/);
  }
  x.runs = [{ ...fixture().runs[0], id: 3, conclusion: "failure" }, fixture().runs[0]];
  assert.throws(() => candidate(x), /CI/);
  x.runs = [{ ...fixture().runs[0], id: 3 }, { ...fixture().runs[0], conclusion: "failure" }];
  assert.equal(candidate(x).head, head);
});

test("scope classification rejects credentials, UI, automation, renames and unrelated version changes", () => {
  for (const path of ["sync/index.mjs", "page/index.html", ".github/workflows/test.yml", "scripts/maintenance-gate.mjs", "test/maintenance-gate.test.mjs", "test/maintenance-work.test.mjs"]) {
    const x = fixture();
    x.files[0] = file(path);
    assert.throws(() => candidate(x), /scope/);
  }
  const x = fixture();
  x.files[0] = { ...file("history.mjs", "renamed"), previous_filename: "sync/index.mjs" };
  assert.throws(() => candidate(x), /scope/);
  for (const change of [
    x => { x.headPackage.scripts.test = "echo not-a-test"; },
    x => { x.headPackage.version = "0.9.0"; },
    x => { x.latestTag = "v0.8.29"; },
    x => { x.files[1] = file("LESSONS.md"); },
    x => { x.files[4] = file("LESSONS.md"); },
    x => { x.files[0] = file("THIRD_PARTY_NOTICES.md"); },
  ]) {
    const y = fixture();
    change(y);
    assert.throws(() => candidate(y));
  }
});

test("independent review fails closed if it blocks, is missing, or targets a different SHA", () => {
  const target = candidate(fixture());
  const ok = { head, base, verdict: "approve", findings: [] };
  assert.doesNotThrow(() => verifyReview(target, ok));
  for (const review of [undefined, {}, { ...ok, base: other }, { ...ok, head: other },
    { ...ok, verdict: "block" }, { ...ok, findings: ["behavior changed"] }]) {
    assert.throws(() => verifyReview(target, review));
  }
});

test("a behavior-only sidebar patch must include an interface regression and version notes", () => {
  const x = fixture();
  x.files[0] = file("page/app.js");
  x.files[1] = file("test/ui.test.mjs");
  assert.deepEqual(candidate(x), { head, base, version: "0.8.31", sidebar: true });
  x.files[1] = file("test/history.test.mjs");
  assert.throws(() => candidate(x), /sidebar regression/);
});

test("the sidebar exception does not authorize design assets, entry points or governance", () => {
  const x = fixture();
  x.files[0] = file("page/app.js");
  x.files[1] = file("test/ui.test.mjs");
  for (const path of ["page/style.css", "page/index.html", "page/board.css", "page/data.js",
    "public/index.html", "AGENTS.md", "docs/maintenance.md", "scripts/maintenance-sidebar.mjs"]) {
    x.files.push(file(path));
    x.pr.changed_files++;
    assert.throws(() => candidate(x), /scope/);
    x.files.pop();
    x.pr.changed_files--;
  }
});

test("sidebar merge requires a host fixture result for the same candidate", () => {
  const x = fixture();
  x.files[0] = file("page/requests.js");
  x.files[1] = file("test/ui.test.mjs");
  const t = candidate(x);
  const review = { base, head, verdict: "approve", findings: [] };
  const host = { head, scenarios: ["save-in-settings", "task-reload", "standalone-tab",
    "settings-during-upgrade", "two-asset-upgrades", "bootstrap-only-upgrade", "bootstrap-new-dependency"] };
  assert.doesNotThrow(() => verifyReview(t, review, host));
  for (const wrong of [undefined, { ...host, head: other }, { ...host, scenarios: [] }, { ...host, scenarios: host.scenarios.slice(0, 3) }]) {
    assert.throws(() => verifyReview(t, review, wrong), /Magpie fixture/);
  }
});

test("normal regression fixes are eligible in existing backend modules, not just read-only modules", () => {
  for (const path of ["runner.mjs", "engine.mjs", "storage.mjs", "events.mjs", "network.mjs", "server.mjs"]) {
    const x = fixture();
    x.files[0] = file(path);
    x.files[1] = file("test/storage-runner.test.mjs");
    const result = candidate(x);
    assert.equal(result.version, "0.8.31");
    assert.equal(Boolean(result.sidebar), ["server.mjs", "network.mjs"].includes(path));
  }
});

test("other existing panel scripts can repair existing behavior with the same gate", () => {
  const x = fixture();
  x.files[0] = file("public/app.js");
  x.files[1] = file("test/ui.test.mjs");
  assert.deepEqual(candidate(x), { head, base, version: "0.8.31", sidebar: true });
  x.files[0] = file("page/usage.js");
  assert.equal(candidate(x).sidebar, true);
});

test("existing product source scope is not permission to add modules or change trust policies", () => {
  for (const changed of [file("new-module.mjs", "added"), file("page/new-view.js", "added"),
    file("sync/index.mjs"), file(".github/upstream-watch.mjs"), file("page/board.css")]) {
    const x = fixture();
    x.files[0] = changed;
    assert.throws(() => candidate(x), /scope/);
  }
});

test("a blocked review leaves a private, SHA-bound handoff and the revised head must pass CI and a new review", t => {
  const dir = mkdtempSync(join(tmpdir(), "wbplus-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = fixture(), number = first.pr.number;
  let current = first;
  const merges = [];
  const io = {
    getCurrent: () => candidate(current),
    saveBlock: (n, result) => saveReviewBlock(dir, n, result),
    merge: (n, h) => merges.push([n, h]),
  };
  const before = candidate(first);
  const blocked = { base, head, verdict: "block", findings: ["history.mjs: add coverage for an empty response"] };
  const file = completeReview(number, before, blocked, undefined, io);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { pr: number, ...blocked });
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(merges, []);

  current = fixture();
  current.pr.head.sha = other;
  assert.throws(() => candidate(current), /CI/);
  current.runs.unshift({ ...current.runs[0], id: 3, head_sha: other });
  const after = candidate(current);
  assert.throws(() => completeReview(number, after, blocked, undefined, io), /exact commits/);
  const approve = { ...blocked, verdict: "approve", findings: [] };
  assert.throws(() => completeReview(number, before, approve, undefined, io), /moved/);
  assert.deepEqual(merges, []);
  assert.equal(completeReview(number, after, { ...approve, head: other }, undefined, io), null);
  assert.deepEqual(merges, [[number, other]]);
});

test("an empty or malformed blocker does not merge or create a handoff", () => {
  const target = candidate(fixture());
  const fail = () => assert.fail("unexpected write");
  const io = { getCurrent: () => target, saveBlock: fail, merge: fail };
  for (const findings of [[], [42], ["   "], ["line one\nline two"], ["a".repeat(1001)]]) {
    assert.throws(() => completeReview(42, target, { head, base, verdict: "block", findings }, undefined, io), /valid verdict/);
  }
});

test("review reads the original linked GitHub Issue, including replies, without forwarding pasted credentials", () => {
  const url = "https://github.com/" + repo + "/issues/31";
  const issue = { number: 31, title: "Legacy lock", html_url: url, body: "Startup remains blocked.", comments: 1 };
  const comments = [{ body: "Observed after upgrading. Authorization: Bearer synthetic_credential_for_fixture" }];
  assert.equal(linkedIssue("Summary\n\nRefs #31\n"), 31);
  assert.equal(linkedIssue("Documentation only"), null);
  assert.throws(() => linkedIssue("Summary without the Issue", 31), /active checkpoint/);
  assert.throws(() => linkedIssue("Refs #32", 31), /active checkpoint/);
  assert.throws(() => linkedIssue("Refs #31\nRefs #32"), /single/);
  assert.deepEqual(issueEvidence(31, issue, comments), {
    number: 31, url, title: issue.title, body: issue.body,
    comments: [{ body: "Observed after upgrading. Authorization: Bearer [credential redacted]" }],
  });
  for (const other of [{ ...issue, number: 32 }, { ...issue, pull_request: {} },
    { ...issue, html_url: "https://github.com/other/repo/issues/31" }, { ...issue, comments: 2 }]) {
    assert.throws(() => issueEvidence(31, other, comments), /incomplete or do not match/);
  }
});

test("review receives successful exact-attempt CI jobs plus observed offline and Magpie results", () => {
  const target = { head, ci: { id: 99, attempt: 2 } };
  const jobs = ["linux", "windows", "test"].map(name => ({
    name, run_id: 99, head_sha: head, status: "completed", conclusion: "success",
  }));
  const log = "# tests 5\n# pass 4\n# fail 0\n# skipped 1";
  const host = { head, scenarios: ["save-in-settings", "task-reload", "standalone-tab",
    "settings-during-upgrade", "two-asset-upgrades", "bootstrap-only-upgrade", "bootstrap-new-dependency"] };
  assert.deepEqual(testEvidence(target, jobs, log, host), {
    githubActions: { run: 99, attempt: 2, linux: "success", windows: "success", test: "success" },
    offlineNode22: { head, tests: 5, pass: 4, fail: 0, skipped: 1 }, isolatedMagpie: host,
  });
  for (const change of [{ head_sha: other }, { run_id: 98 }, { status: "in_progress" }, { conclusion: "failure" }]) {
    assert.throws(() => testEvidence(target, [{ ...jobs[0], ...change }, ...jobs.slice(1)], log, host));
  }
  assert.throws(() => testEvidence(target, jobs.slice(1), log), /CI jobs/);
  assert.throws(() => testEvidence(target, jobs, log.replace("fail 0", "fail 1")), /offline/);
});

test("the verified Owner's ready same-repo patch may use its original branch", () => {
  const x = fixture();
  x.pr.user = { login: "sabercomo", id: 78901 };
  x.pr.base.repo.id = x.pr.head.repo.id = 9001;
  x.pr.base.repo.owner = { ...x.pr.user };
  x.runs[0].head_repository = { ...x.pr.head.repo };
  x.pr.head.ref = "fix/from-another-machine";
  x.runs[0].head_branch = x.pr.head.ref;
  assert.deepEqual(candidate(x), { head, base, version: "0.8.31" });
  for (const change of [
    y => { y.pr.user.id++; },
    y => { delete y.pr.user.id; },
    y => { y.pr.base.repo.owner.id++; },
    y => { y.pr.head.repo.id++; },
    y => { y.pr.base.repo.full_name = "other/fork"; },
    y => { y.pr.head.repo = null; },
    y => { y.runs[0].head_repository.full_name = "other/fork"; },
    y => { y.runs[0].head_repository.id++; },
    y => { y.pr.draft = undefined; },
    y => { y.pr.head.ref = y.runs[0].head_branch = "main"; },
    y => { y.files = [file("README.md")]; y.pr.changed_files = 1; y.headPackage = y.basePackage; },
    y => { y.pr.user.login = "somebody-else"; },
    y => { y.pr.draft = true; },
    y => { y.pr.head.repo = { full_name: "sabercomo/fork" }; },
    y => { y.pr.base.ref = "other"; },
    y => { y.runs[0].conclusion = "failure"; },
    y => { y.files[0] = file("scripts/maintenance-gate.mjs"); },
  ]) {
    const variant = structuredClone(x);
    change(variant);
    assert.throws(() => candidate(variant));
  }
});

test("a third party cannot enter the queue using a bot branch or an owner slot", () => {
  const x = fixture();
  x.pr.user.login = "other";
  assert.throws(() => candidate(x), /queue/);
  x.pr.user.login = x.login;
  x.pr.head.ref = x.runs[0].head_branch = "codex/maintenance-owner-pr-42";
  assert.throws(() => candidate(x), /queue/);
});
