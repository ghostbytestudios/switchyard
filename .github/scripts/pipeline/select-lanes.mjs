import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { selectLanes } from "./lanes.mjs";

const config = JSON.parse(await readFile(new URL("../../pipeline.json", import.meta.url), "utf8"));
const base = process.env.BASE_REF || config.baseBranch;
const runAll = process.env.RUN_ALL === "true";

function changedFiles() {
  if (runAll) return null;
  try {
    const output = execFileSync("git", ["diff", "--name-only", `origin/${base}...HEAD`], {
      encoding: "utf8",
    });
    return output.split("\n").filter(Boolean);
  } catch (error) {
    console.log(`The diff against origin/${base} is not available: ${error.message}`);
    return null;
  }
}

const files = changedFiles();
const lanes = selectLanes(files, config.ci);
const lines = Object.entries(lanes).map(([name, on]) => `${name}=${on}`);

console.log(files === null ? "All lanes run." : `${files.length} changed files.`);
for (const line of lines) console.log(line);

if (process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(lanes).map(([name, on]) => `| ${name} | ${on ? "run" : "skip"} |`);
  const summary = ["| Lane | Decision |", "| --- | --- |", ...rows, ""].join("\n");
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
}
