import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { noLanes, selectLanes, staleCheckApplies } from "./lanes.mjs";

const config = JSON.parse(await readFile(new URL("../../pipeline.json", import.meta.url), "utf8"));
const base = process.env.BASE_REF || config.baseBranch;
const runAll = process.env.RUN_ALL === "true";

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function labelNames() {
  try {
    const parsed = JSON.parse(process.env.PR_LABELS || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function commitsBehind() {
  const applies = staleCheckApplies({
    event: process.env.EVENT_NAME,
    baseRef: base,
    baseBranch: config.baseBranch,
    sameRepo: process.env.PR_SAME_REPO === "true",
    draft: process.env.PR_DRAFT === "true",
    labels: labelNames(),
    holdLabel: config.labels.hold,
  });
  const head = process.env.PR_HEAD_SHA;
  if (!applies || !head) return 0;
  try {
    return Number(git(["rev-list", "--count", `${head}..origin/${base}`]).trim()) || 0;
  } catch (error) {
    console.log(`The distance to origin/${base} is not available: ${error.message}`);
    return 0;
  }
}

function changedFiles() {
  if (runAll) return null;
  try {
    return git(["diff", "--name-only", `origin/${base}...HEAD`]).split("\n").filter(Boolean);
  } catch (error) {
    console.log(`The diff against origin/${base} is not available: ${error.message}`);
    return null;
  }
}

const behind = commitsBehind();
const stale = behind > 0;
const distance = `${behind} ${behind === 1 ? "commit" : "commits"}`;
const files = stale ? [] : changedFiles();
const lanes = stale ? noLanes(config.ci) : selectLanes(files, config.ci);
const lines = [...Object.entries(lanes).map(([name, on]) => `${name}=${on}`), `stale=${stale}`];

if (stale) {
  console.log(`The branch is ${distance} behind ${base}. No lane runs.`);
} else {
  console.log(files === null ? "All lanes run." : `${files.length} changed files.`);
}
for (const line of lines) console.log(line);

if (process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(lanes).map(([name, on]) => `| ${name} | ${on ? "run" : "skip"} |`);
  const note = stale
    ? [`The branch is ${distance} behind \`${base}\`. The full checks did not run.`, ""]
    : [];
  const summary = [...note, "| Lane | Decision |", "| --- | --- |", ...rows, ""].join("\n");
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
}
