import { maintenanceRepo } from "./maintenance-auth.mjs";

// This repository's verified GitHub Owner. Do not trust display names,
// branch-name hints, labels, PR prose, or the identity of the current client.
const ownerLogin = maintenanceRepo.split("/")[0];
const queueBranch = /^codex\/maintenance-[a-z0-9-]+$/;
export const ownerQueuePattern = /^codex\/maintenance-owner-pr-[1-9]\d*$/;
export const ownerQueueBranch = number => "codex/maintenance-owner-pr-" + number;
const sameRepo = pr => pr?.head?.repo?.full_name === maintenanceRepo
  && pr?.base?.repo?.full_name === maintenanceRepo && pr?.base?.ref === "main";

export const validOwnerRef = ref => typeof ref === "string" && ref.length > 0 && ref !== "main" && !/[\s\p{Cc}]/u.test(ref);

export function ownerPullRequest(pr) {
  if (!sameRepo(pr)) return false;
  const { id, owner } = pr.base.repo;
  return Number.isSafeInteger(id) && id > 0 && pr.head.repo.id === id
    && owner?.login === ownerLogin && pr.user?.login === ownerLogin
    && Number.isSafeInteger(owner.id) && owner.id > 0 && pr.user.id === owner.id
    && Number.isSafeInteger(pr.number) && pr.number > 0
    && validOwnerRef(pr.head.ref);
}

export function eligibleSource(pr, bot) {
  const ref = pr?.head?.ref;
  return ownerPullRequest(pr) || (sameRepo(pr) && pr?.user?.login === bot
    && queueBranch.test(ref) && !ownerQueuePattern.test(ref));
}
