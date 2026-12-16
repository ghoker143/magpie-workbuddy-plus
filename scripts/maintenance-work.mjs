import { readFileSync, mkdirSync, mkdtempSync, linkSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readJSON, writeJSON } from "../storage.mjs";
import { ownerQueueBranch, ownerQueuePattern, validOwnerRef } from "./maintenance-pr.mjs";

const keys = ["branch", "ownerRef", "phase", "issue", "pr", "head", "version", "revision", "releaseSha"];
const branchPattern = /^codex\/maintenance-[a-z0-9-]+$/;
const shaPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const revisionPattern = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|legacy-[a-f0-9]{64})$/;
const phases = ["repair", "ci", "release", "reply"];

function need(ok, reason) {
  if (!ok) throw new Error(reason);
}

function number(n) {
  return Number.isSafeInteger(n) && n > 0;
}

function validate(job, legacyRead = false) {
  need(job && typeof job === "object" && !Array.isArray(job)
    && Object.keys(job).every(k => keys.includes(k))
    && typeof job.branch === "string" && job.branch.length <= 100 && branchPattern.test(job.branch)
    && phases.includes(job.phase)
    && (job.issue === undefined || number(job.issue))
    && (job.pr === undefined || number(job.pr))
    && (job.head === undefined || (typeof job.head === "string" && shaPattern.test(job.head)))
    && (job.version === undefined || (typeof job.version === "string" && versionPattern.test(job.version)))
    && (job.revision === undefined || (typeof job.revision === "string" && revisionPattern.test(job.revision)))
    && (job.releaseSha === undefined || (typeof job.releaseSha === "string" && shaPattern.test(job.releaseSha))),
  "invalid maintenance checkpoint");
  need(job.phase === "repair" || (job.pr && job.head), "this phase requires an exact PR and head");
  if (ownerQueuePattern.test(job.branch)) {
    need(validOwnerRef(job.ownerRef) && job.version && job.phase !== "repair" && job.branch === ownerQueueBranch(job.pr),
      "Owner handoff must use the exact numbered CI slot");
  } else need(job.ownerRef === undefined, "unexpected Owner handoff");
  need(legacyRead || Boolean(job.pr) === Boolean(job.head), "PR and head must be recorded together");
  need(job.phase !== "release" || job.version, "release requires the original version");
  need(!job.releaseSha || (["release", "reply"].includes(job.phase) && job.version), "release SHA requires a release version");
  need(legacyRead || !(["release", "reply"].includes(job.phase) && job.version) || job.releaseSha,
    "release requires the verified merge commit SHA");
  return job;
}

// Locks fail closed, including after a crash. Do not reclaim them on a timer:
// an old process or its descendants may still have remote write authority.
function withLock(lock, fn, canRelease = () => true) {
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (e) {
    if (e.code === "EEXIST") throw new Error("maintenance lock busy; verify the previous owner before recovery");
    throw e;
  }
  try { return fn(); }
  finally { if (canRelease()) rmSync(lock, { recursive: true }); }
}

function readWork(file) {
  let job;
  try { const raw = readJSON(file); job = validate(raw, !raw?.revision); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
  // Legacy records remain readable without a write. Their first successful
  // save rotates to a random revision. Old script versions must be stopped.
  return job.revision ? job : { ...job, revision: `legacy-${createHash("sha256").update(JSON.stringify(job)).digest("hex")}` };
}

function nextRevision(job) { return { ...job, revision: randomUUID() }; }

const transitions = { repair: ["repair", "ci"], ci: ["ci", "release", "reply"], release: ["release", "reply"], reply: ["reply"] };

function mutate(file, action, input) {
  if (action === "claim") {
    const initial = validate(input);
    const handedOff = initial.phase === "ci" && ownerQueuePattern.test(initial.branch) && initial.version;
    need(!initial.revision && (initial.phase === "repair" || handedOff), "claim must start a new repair or a versioned Owner CI handoff");
    const job = nextRevision(initial);
    const dir = dirname(file);
    const temp = mkdtempSync(join(dir, ".wbplus-work-"));
    try {
      const complete = join(temp, "job.json");
      writeJSON(complete, job);
      try { linkSync(complete, file); }
      catch (e) { if (e.code === "EEXIST") throw new Error("an active job already exists; resume it first"); throw e; }
    } finally { rmSync(temp, { recursive: true, force: true }); }
    return job;
  }

  const prior = readWork(file);
  need(prior, "no active job");
  need(input && input.branch === prior.branch && input.revision === prior.revision,
    "stale or non-matching checkpoint revision; read again and reconcile");
  if (action === "save") {
    const job = validate(input);
    need(job.issue === prior.issue && (!prior.pr || prior.pr === job.pr), "cannot replace an active job or its PR");
    if (prior.ownerRef) need(job.ownerRef === prior.ownerRef && job.head === prior.head, "cannot replace an Owner candidate");
    need(transitions[prior.phase].includes(job.phase), "invalid maintenance phase transition");
    if (prior.phase === "ci") {
      need(prior.version === undefined || job.version === prior.version, "cannot replace the planned version");
      if (job.phase !== "ci") {
        need(job.head === prior.head, "cannot replace the reviewed head on transition");
        if (job.phase === "release") need(prior.version && job.version === prior.version, "record the original version in CI before release");
        if (job.phase === "reply") need(!job.version && !prior.version, "a versioned candidate must finish release first");
      }
    }
    if (["release", "reply"].includes(prior.phase)) {
      need(job.head === prior.head && job.version === prior.version
        && (!prior.releaseSha || job.releaseSha === prior.releaseSha), "cannot replace a merged or published candidate");
    }
    const next = nextRevision(job);
    writeJSON(file, next);
    return next;
  }
  need(action === "clear" && Object.keys(input).every(k => ["branch", "revision"].includes(k)), "clear requires branch and revision only");
  need(!(["release", "reply"].includes(prior.phase) && prior.version) || prior.releaseSha,
    "reconcile legacy release SHA before clearing");
  need(prior.phase !== "release" && !(prior.phase === "ci" && prior.version),
    "complete or explicitly reconcile the release before clearing");
  rmSync(file);
  return null;
}

export function activeWork(file, action, input, sessionRequired = false) {
  if (action === "read") return readWork(file);
  need(["claim", "save", "clear"].includes(action), "invalid maintenance action");
  return withLock(`${file}.lock`, () => {
    if (sessionRequired) requireSession(file);
    return mutate(file, action, input);
  });
}

// The scheduler must wrap the *entire* writing heartbeat, not just individual
// commands. The child must wait for all privileged descendants to finish.
export function runMaintenanceSession(file, command, args) {
  need(command, "missing maintenance command");
  const lock = `${file}.session-lock`;
  let safeToRelease = true;
  return withLock(lock, () => {
    const session = randomUUID();
    withLock(`${file}.lock`, () => writeJSON(join(lock, "owner.json"), { pid: process.pid, session }));
    const result = spawnSync(command, args, { stdio: "inherit", env: { ...process.env, WBPLUS_MAINTENANCE_SESSION: session } });
    if (result.error) {
      if (!["ENOENT", "EACCES"].includes(result.error.code)) safeToRelease = false;
      throw result.error;
    }
    if (result.status === null) {
      safeToRelease = false;
      throw new Error("maintenance command terminated by signal; verify all descendants before recovery");
    }
    // An abnormal exit cannot prove that every privileged descendant stopped.
    if (result.status !== 0) safeToRelease = false;
    return result.status;
  }, () => {
    // Release the session while holding the mutation lock, so a late writer
    // cannot pass the old session check and mutate after a clean shutdown.
    if (safeToRelease) withLock(`${file}.lock`, () => rmSync(lock, { recursive: true }));
    return false;
  });
}

export function requireSession(file) {
  const token = process.env.WBPLUS_MAINTENANCE_SESSION;
  need(token, "start the writing heartbeat with maintenance-work.mjs run");
  const owner = readJSON(join(`${file}.session-lock`, "owner.json"));
  need(owner.session === token, "stale maintenance session");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [action, ...args] = process.argv.slice(2);
    const file = join(homedir(), "Library", "Application Support", "WorkBuddyPlusAutomation", "active-work.json");
    if (action === "protocol" && !args.length) {
      console.log(2);
    } else if (action === "session-check" && !args.length) {
      requireSession(file);
    } else if (action === "run") {
      process.exitCode = runMaintenanceSession(file, args[0], args.slice(1));
    } else {
      need(!args.length && ["read", "claim", "save", "clear"].includes(action),
        "usage: maintenance-work.mjs protocol | session-check | read | claim/save/clear < job.json | run COMMAND [ARGS...]");
      const input = action === "read" ? undefined : JSON.parse(readFileSync(0, "utf8"));
      console.log(JSON.stringify(activeWork(file, action, input, true)));
    }
  } catch (e) {
    console.error(e instanceof SyntaxError ? "maintenance checkpoint is not valid JSON" : e.message);
    process.exitCode = 1;
  }
}
