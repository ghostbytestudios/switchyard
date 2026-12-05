const MARKER = "switchyard-pipeline";

const BOT = "github-actions[bot]";

function startTime(run) {
  return Date.parse(run.run_started_at ?? run.created_at ?? "") || 0;
}

export function latestRun(runs) {
  const started = runs.filter((run) => run.conclusion !== "action_required");
  started.sort((a, b) => startTime(b) - startTime(a) || b.run_number - a.run_number);
  return started[0] ?? null;
}

export function unapprovedBotRuns(runs) {
  return runs.filter(
    (run) =>
      run.conclusion === "action_required" && run.event === "pull_request" && run.actor?.login === BOT,
  );
}

export function ciState(run, gate = null) {
  if (!run) return "none";
  if (gate?.status === "completed") {
    if (gate.conclusion === "success") return "passed";
    if (["failure", "timed_out"].includes(gate.conclusion)) return "failed";
  }
  if (run.status !== "completed") return "running";
  if (run.conclusion === "success") return "passed";
  if (["failure", "timed_out", "startup_failure"].includes(run.conclusion)) return "failed";
  return "other";
}

export function isStaleRun(jobs, staleJob) {
  if (!staleJob) return false;
  return jobs.some((job) => job.name === staleJob && job.conclusion === "failure");
}

export function isProtected(files, protectedPaths) {
  return files.some((file) =>
    protectedPaths.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path)),
  );
}

export function protectedFiles(files, protectedPaths) {
  return files.filter((file) => isProtected([file], protectedPaths));
}

export function reworkMarker(sha, kind) {
  return `<!-- ${MARKER}:rework sha=${sha} kind=${kind} -->`;
}

export function approvalMarker() {
  return `<!-- ${MARKER}:approval -->`;
}

export function isReworkComment(comment) {
  return isPipelineComment(comment) && comment.body.includes(`<!-- ${MARKER}:rework `);
}

export function isApprovalComment(comment) {
  return isPipelineComment(comment) && comment.body.includes(approvalMarker());
}

export function hasReworkComment(comments, sha, kind) {
  return comments.some(
    (comment) => isPipelineComment(comment) && comment.body.includes(reworkMarker(sha, kind)),
  );
}

function isPipelineComment(comment) {
  return comment.user?.login === BOT && typeof comment.body === "string";
}

export function ciReworkBody({ sha, run, jobs }) {
  const lines = jobs.length
    ? jobs.map((job) => `- [${job.name}](${job.html_url})`)
    : [`- [CI run](${run.html_url})`];
  return [
    reworkMarker(sha, "ci"),
    "**The pipeline sent this pull request back for rework.**",
    "",
    `CI failed on commit \`${sha.slice(0, 7)}\`. These jobs failed:`,
    "",
    ...lines,
    "",
    "Push a correction to this branch. The pipeline then runs again.",
  ].join("\n");
}

export function conflictReworkBody({ sha, baseBranch }) {
  return [
    reworkMarker(sha, "conflict"),
    "**The pipeline sent this pull request back for rework.**",
    "",
    `Commit \`${sha.slice(0, 7)}\` has a merge conflict with \`${baseBranch}\`.`,
    "",
    `Merge \`${baseBranch}\` into this branch, correct the conflict and push. The pipeline then runs again.`,
  ].join("\n");
}

export function approvalBody({ files }) {
  return [
    approvalMarker(),
    "**This pull request needs the approval of the owner.**",
    "",
    "CI passed. The pipeline does not merge this pull request automatically, because it changes protected paths:",
    "",
    ...files.slice(0, 20).map((file) => `- \`${file}\``),
    ...(files.length > 20 ? [`- and ${files.length - 20} more`] : []),
    "",
    "The owner must examine the changes and merge the pull request.",
  ].join("\n");
}
