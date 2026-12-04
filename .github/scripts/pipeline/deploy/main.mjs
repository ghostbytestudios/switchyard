import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { createNetlify } from "./netlify.mjs";
import { deploy } from "./orchestrate.mjs";
import { createRender } from "./render.mjs";

const env = process.env;
const sha = env.DEPLOY_SHA || env.GITHUB_SHA;
const repo = env.GITHUB_REPOSITORY;
const branch = env.BASE_BRANCH || "main";
const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;

const netlify =
  env.NETLIFY_AUTH_TOKEN && env.NETLIFY_SITE_ID
    ? createNetlify({ token: env.NETLIFY_AUTH_TOKEN, siteId: env.NETLIFY_SITE_ID })
    : null;
const render =
  env.RENDER_API_KEY && env.RENDER_SERVICE_ID
    ? createRender({ token: env.RENDER_API_KEY, serviceId: env.RENDER_SERVICE_ID })
    : null;

async function github(method, path, body) {
  const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${path} gave ${response.status}`);
  return response.json();
}

const git = {
  async isHead(commit) {
    const head = await github("GET", `/commits/${encodeURIComponent(branch)}`);
    return head.sha === commit;
  },
  async changedSince(from) {
    try {
      const output = execFileSync("git", ["diff", "--name-only", `${from}..${sha}`], { encoding: "utf8" });
      return output.split("\n").filter(Boolean);
    } catch {
      return null;
    }
  },
};

async function http(url) {
  try {
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
    return response.status;
  } catch {
    return 0;
  }
}

const result = await deploy({
  sha,
  netlify,
  render,
  http,
  git,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (line) => console.log(line),
});

const table = [
  "| Step | Result | Detail |",
  "| --- | --- | --- |",
  ...result.steps.map((step) => `| ${step.name} | ${step.status} | ${step.detail.replaceAll("|", "\\|")} |`),
].join("\n");

if (env.GITHUB_STEP_SUMMARY) {
  await appendFile(env.GITHUB_STEP_SUMMARY, `## Deploy of \`${sha.slice(0, 7)}\`\n\n${table}\n`);
}

if (!result.ok) {
  const rollback =
    result.rolledBack.length > 0
      ? `The pipeline rolled back to: ${result.rolledBack.join(", ")}.`
      : "The pipeline did not roll back a service.";
  const body = [
    `The deploy of commit ${sha} failed.`,
    "",
    `**Cause:** ${result.error}`,
    "",
    rollback,
    "The pipeline does not roll back database migrations.",
    "",
    table,
    "",
    `[Workflow run](${runUrl})`,
  ].join("\n");
  try {
    const issue = await github("POST", "/issues", {
      title: `Deploy of ${sha.slice(0, 7)} failed`,
      body,
      labels: ["deploy-failed"],
    });
    console.log(`Opened issue ${issue.html_url}`);
  } catch (error) {
    console.log(`The issue was not opened: ${error.message}`);
  }
  process.exit(1);
}
