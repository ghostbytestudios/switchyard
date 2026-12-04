import {
  approvalBody,
  ciReworkBody,
  ciState,
  conflictReworkBody,
  hasReworkComment,
  isApprovalComment,
  isReworkComment,
  isStaleRun,
  protectedFiles,
} from "./decide.mjs";

const HEAD_POLL_ATTEMPTS = 30;
const HEAD_POLL_DELAY_MS = 2000;

export async function reconcile({ api, config, repo, log = () => {}, sleep = defaultSleep }) {
  const { rework, approval, hold } = config.labels;
  const pulls = (await api.listOpenPulls())
    .filter((pull) => pull.base.ref === config.baseBranch && pull.head.repo?.full_name === repo)
    .sort((a, b) => a.number - b.number);

  const summary = { merged: [], rework: [], approval: [], updated: [], waiting: [], stale: [] };
  const behind = [];
  let inFlight = false;

  for (const pull of pulls) {
    const labels = pull.labels.map((label) => label.name);
    const sha = pull.head.sha;
    const blocked = pull.draft || labels.includes(hold);
    const run = await api.latestCiRun(sha);
    const jobs = run ? await api.runJobs(run.id) : [];
    const gate = jobs.find((job) => job.name === config.gateJob) ?? null;
    const state = ciState(run, gate);

    if (isStaleRun(jobs, config.staleJob)) {
      if (blocked) continue;
      const comments = await api.listComments(pull.number);
      if (hasReworkComment(comments, sha, "conflict")) {
        summary.rework.push(pull.number);
        continue;
      }
      behind.push({ pull, comments, untested: true });
      summary.stale.push(pull.number);
      log(`#${pull.number}: behind ${config.baseBranch}, the full checks did not run`);
      continue;
    }

    if (state === "running") {
      if (!blocked) inFlight = true;
      summary.waiting.push(pull.number);
      continue;
    }

    if (state === "failed") {
      const comments = await api.listComments(pull.number);
      if (!hasReworkComment(comments, sha, "ci")) {
        const failed = jobs.filter(
          (job) => ["failure", "timed_out"].includes(job.conclusion) && job.name !== config.gateJob,
        );
        await replaceReworkComment(api, pull, comments, ciReworkBody({ sha, run, jobs: failed }));
      }
      if (!labels.includes(rework)) await api.addLabel(pull.number, rework);
      summary.rework.push(pull.number);
      log(`#${pull.number}: CI failed, sent back for rework`);
      continue;
    }

    if (state !== "passed") continue;

    const comments = await api.listComments(pull.number);
    if (hasReworkComment(comments, sha, "conflict")) {
      summary.rework.push(pull.number);
      continue;
    }
    for (const comment of comments.filter(isReworkComment)) await api.deleteComment(comment.id);
    if (labels.includes(rework)) await api.removeLabel(pull.number, rework);

    if (blocked) continue;

    const risky = protectedFiles(await api.changedFiles(pull.number), config.protectedPaths);
    if (risky.length > 0) {
      if (!comments.some(isApprovalComment)) {
        await api.createComment(pull.number, approvalBody({ files: risky }));
      }
      if (!labels.includes(approval)) await api.addLabel(pull.number, approval);
      summary.approval.push(pull.number);
      log(`#${pull.number}: changes protected paths, waits for the owner`);
      continue;
    }
    for (const comment of comments.filter(isApprovalComment)) await api.deleteComment(comment.id);
    if (labels.includes(approval)) await api.removeLabel(pull.number, approval);

    const behindBy = summary.merged.length > 0 ? 1 : await api.behindBy(sha);
    if (behindBy > 0) {
      behind.push({ pull, comments });
      continue;
    }

    if (await api.merge(pull.number, sha)) {
      summary.merged.push(pull.number);
      log(`#${pull.number}: merged`);
    } else {
      log(`#${pull.number}: merge refused`);
    }
  }

  if (summary.merged.length > 0) {
    await api.dispatchCi(config.baseBranch);
    if (config.deployWorkflow) await api.dispatchDeploy(config.baseBranch);
  }

  if (!inFlight) {
    for (const { pull, comments, untested } of behind) {
      const result = await api.updateBranch(pull.number, pull.head.sha);
      if (result === "conflict") {
        const body = conflictReworkBody({ sha: pull.head.sha, baseBranch: config.baseBranch });
        await replaceReworkComment(api, pull, comments, body);
        await api.addLabel(pull.number, rework);
        summary.rework.push(pull.number);
        log(`#${pull.number}: merge conflict, sent back for rework`);
        continue;
      }
      if (result !== "updated") {
        if (untested) {
          await api.dispatchCi(pull.head.ref);
          log(`#${pull.number}: branch update skipped, CI started on the branch`);
        } else {
          log(`#${pull.number}: branch update skipped`);
        }
        continue;
      }
      if (await headMoved(api, pull, sleep)) {
        await api.dispatchCi(pull.head.ref);
        summary.updated.push(pull.number);
        log(`#${pull.number}: branch updated, CI started`);
      } else {
        log(`#${pull.number}: branch update did not finish in time`);
      }
      break;
    }
  }

  return summary;
}

async function replaceReworkComment(api, pull, comments, body) {
  for (const comment of comments.filter(isReworkComment)) await api.deleteComment(comment.id);
  await api.createComment(pull.number, body);
}

async function headMoved(api, pull, sleep) {
  for (let attempt = 0; attempt < HEAD_POLL_ATTEMPTS; attempt += 1) {
    const current = await api.getPull(pull.number);
    if (current.head.sha !== pull.head.sha) return true;
    await sleep(HEAD_POLL_DELAY_MS);
  }
  return false;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
