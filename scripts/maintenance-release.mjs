import { isDeepStrictEqual } from "node:util";
import { activeWork, requireSession } from "./maintenance-work.mjs";
import { ownerPullRequest, ownerQueueBranch } from "./maintenance-pr.mjs";

const sha = /^[a-f0-9]{40}$/;
const patch = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function need(ok, reason) {
  if (!ok) throw new Error(reason);
}

export function hasUnreleasedRuntime(paths) {
  return !paths || paths.some(p => /^(?:[a-z][a-z0-9-]*\.mjs$|(?:page|public|sync)\/)/.test(p)
    || p === "package.json" || p === ".github/workflows/publish-npm.yml");
}

export function matchesTagPolicy(rule, approval) {
  const range = rule?.conditions?.ref_name;
  return approval != null && Number.isSafeInteger(approval.id) && rule?.id === approval.id
    && typeof approval.updated_at === "string" && Date.parse(rule.updated_at) === Date.parse(approval.updated_at)
    && rule.target === "tag" && rule.enforcement === "active"
    && (rule.bypass_actors === undefined || rule.bypass_actors?.length === 0)
    && ["refs/tags/v*", "~ALL"].some(ref => range?.include?.includes(ref)) && range?.exclude?.length === 0
    && ["update", "deletion"].every(wanted => rule.rules?.some(r => r.type === wanted));
}

export async function resolveTagCommit(object, resolveAnnotated) {
  for (let depth = 0; depth <= 4 && sha.test(object?.sha ?? ""); depth++) {
    if (object.type === "commit") return object.sha;
    if (object.type !== "tag" || depth === 4) break;
    const tag = await resolveAnnotated(object.sha);
    need(tag?.sha === object.sha, "GitHub returned a different annotated release tag");
    object = tag.object;
  }
  throw new Error("release tag does not resolve to a commit");
}

export function releaseNotes(tag, zh, en) {
  const section = (text, heading) => {
    const lines = text.split(/\r?\n/);
    const start = lines.indexOf(heading);
    if (start === -1) return "";
    const end = lines.findIndex((line, i) => i > start && /^(?:\*\*v\d|<\/details>|#)/.test(line));
    return lines.slice(start + 1, end === -1 ? undefined : end).join("\n").trim();
  };
  const cn = section(zh, "**" + tag + " 变更**"), english = section(en, "**" + tag + " changes**");
  need(cn && english && cn.length + english.length < 8_000, "the final tree needs both version notes");
  return cn + "\n\n## English\n\n" + english;
}

export function releaseCommit(receipt, row, actor) {
  need(receipt && Number.isSafeInteger(receipt.pr) && receipt.pr > 0 && patch.test(receipt.version ?? "")
    && sha.test(receipt.head ?? "") && sha.test(receipt.base ?? "") && receipt.head !== receipt.base
    && receipt.actor === actor, "no trusted approval receipt for an install-bot patch");
  const pr = row.pr;
  const authorMatches = receipt.ownerRef === undefined ? pr?.user?.login === actor
    : ownerPullRequest(pr) && pr.head.ref === receipt.ownerRef;
  need(pr?.number === receipt.pr && authorMatches && pr.merged === true && pr.merged_by?.login === actor
    && pr.head?.sha === receipt.head && pr.base?.ref === "main" && sha.test(pr.merge_commit_sha ?? "")
    && row.commit === pr.merge_commit_sha && row.parent === receipt.base && row.sameTree === true
    && row.package?.name === "magpie-workbuddy-plus" && row.package.version === receipt.version,
  "the reviewed patch does not match the final protected merge");
  return row.commit;
}

export async function guardedRelease(receipt, actor, io) {
  const tag = "v" + receipt.version;
  const read = () => io.snapshot(receipt.pr, tag);
  const initial = await read();
  const commit = releaseCommit(receipt, initial, actor);
  const body = releaseNotes(tag, initial.zh, initial.en);
  function check(row) {
    need(releaseCommit(receipt, row, actor) === commit, "merge changed during release");
    need(row.tag == null || row.tag === commit, "release tag already points elsewhere");
    if (row.release != null) need(row.tag === commit && row.release.tag_name === tag
      && row.release.author?.login === actor && row.release.draft === false && row.release.prerelease === false
      && row.release.body?.trim() === body,
    "existing release is not the expected final bot release");
  }
  check(initial);
  await io.recordMerge?.(initial, commit);
  if (initial.release == null) {
    need(initial.main === commit && initial.pendingRuntime === false && initial.priorReleaseKnown === true,
      "main moved or earlier unpublished runtime changes need review");
    need(initial.tagLocked === true, "release tags must be protected from moves and deletion");
    await io.requireUnpublishedNpm(tag);
    await io.offlineTest(commit);
    if (!isDeepStrictEqual(await read(), initial)) {
      // Another run might have finished. Reconcile on the next turn, never
      // issue another write from stale release state.
      throw new Error("release state changed during final tests; reconcile the same version");
    }
    if (initial.tag == null) {
      await io.requireUnpublishedNpm(tag);
      await io.assertMain(commit);
      await io.createTag(tag, commit);
    }
    const beforeRelease = await read();
    check(beforeRelease);
    need(beforeRelease.main === commit && beforeRelease.tagLocked === true && beforeRelease.tag === commit
      && beforeRelease.release == null && beforeRelease.priorReleaseKnown === true && beforeRelease.pendingRuntime === false,
      "tag, main or release changed; reconcile the same version");
    await io.requireUnpublishedNpm(tag);
    await io.assertMain(commit);
    await io.publish(tag, commit, body);
  }
  const published = await read();
  check(published);
  need(published.release != null, "GitHub Release creation is not confirmed");
  need(initial.release != null || published.main === commit, "main advanced after the release request; reconcile the same fixed tag");
  const npm = await io.verifyNpm(tag, commit);
  return { tag, commit, release: published.release.html_url, npm };
}

// Persist the app-approved squash before the first publication attempt. On
// restart, only the original PR, tree and version can advance this checkpoint.
export async function releaseActiveWork(file, receipt, actor, io) {
  requireSession(file);
  let job = activeWork(file, "read");
  need(job?.pr === receipt.pr && job.head === receipt.head && job.ownerRef === receipt.ownerRef
    && (job.version === receipt.version || (job.phase === "ci" && job.version === undefined))
    && ["ci", "release", "reply"].includes(job.phase), "release does not match the active maintenance candidate");
  const save = fields => { job = activeWork(file, "save", { ...job, ...fields }, true); };
  const result = await guardedRelease(receipt, actor, {
    ...io,
    recordMerge(row, commit) {
      const branch = receipt.ownerRef === undefined ? row.pr.head?.ref : ownerQueueBranch(receipt.pr);
      need(branch === job.branch && (!job.releaseSha || job.releaseSha === commit),
        "the squash does not match the active maintenance branch or commit");
      need(job.phase !== "reply" || row.release != null, "a completed release candidate cannot be published again");
      if (job.phase === "ci") {
        if (!job.version) save({ version: receipt.version });
        save({ phase: "release", releaseSha: commit });
      } else if (!job.releaseSha) save({ releaseSha: commit });
    },
  });
  if (job.phase === "release" && result.npm === "verified") save({ phase: "reply" });
  return result;
}
