import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { conflictReworkBody } from "./decide.mjs";
import { reconcile } from "./reconcile.mjs";

const config = JSON.parse(await readFile(new URL("../../pipeline.json", import.meta.url), "utf8"));
const repo = "owner/app";
const bot = { login: "github-actions[bot]" };
const passed = { id: 1, status: "completed", conclusion: "success", html_url: "https://example.test/run/1" };
const failed = { id: 2, status: "completed", conclusion: "failure", html_url: "https://example.test/run/2" };
const running = { id: 3, status: "in_progress", conclusion: null };

function pull(number, overrides = {}) {
  return {
    number,
    draft: false,
    labels: [],
    base: { ref: "main" },
    head: { ref: `branch-${number}`, sha: `sha-${number}`, repo: { full_name: repo } },
    ...overrides,
  };
}

const staleRun = { id: 4, status: "completed", conclusion: "failure", html_url: "https://example.test/run/4" };
const staleJobs = [
  { name: "changes", status: "completed", conclusion: "success" },
  { name: "stale", status: "completed", conclusion: "failure", html_url: "https://example.test/job/stale" },
  { name: "gate", status: "completed", conclusion: "failure", html_url: "https://example.test/job/gate" },
];
const failedJobs = [
  { name: "check", status: "completed", conclusion: "success" },
  { name: "rust", status: "completed", conclusion: "failure", html_url: "https://example.test/job/rust" },
  { name: "gate", status: "completed", conclusion: "failure", html_url: "https://example.test/job/gate" },
];

function fakeApi({ pulls, runs = {}, gates = {}, files = {}, behind = {}, comments = {}, update = {}, mergeOk = true }) {
  const calls = [];
  const record = (name, ...args) => calls.push([name, ...args]);
  const moved = new Set();
  const api = {
    calls,
    listOpenPulls: async () => pulls,
    getPull: async (number) => {
      const found = pulls.find((item) => item.number === number);
      return moved.has(number) ? { ...found, head: { ...found.head, sha: `${found.head.sha}-new` } } : found;
    },
    ciRuns: async (sha) => [runs[sha] ?? []].flat(),
    deleteRun: async (runId) => {
      record("deleteRun", runId);
      return true;
    },
    runJobs: async (runId) => {
      if (gates[runId]) return [gates[runId]];
      if (runId === staleRun.id) return staleJobs;
      if (runId === failed.id) return failedJobs;
      return [];
    },
    changedFiles: async (number) => files[number] ?? ["README.md"],
    behindBy: async (sha) => behind[sha] ?? 0,
    listComments: async (number) => comments[number] ?? [],
    createComment: async (number, body) => record("createComment", number, body),
    deleteComment: async (id) => record("deleteComment", id),
    addLabel: async (number, label) => record("addLabel", number, label),
    removeLabel: async (number, label) => record("removeLabel", number, label),
    merge: async (number, sha) => {
      record("merge", number, sha);
      return mergeOk;
    },
    updateBranch: async (number, sha) => {
      record("updateBranch", number, sha);
      const result = update[number] ?? "updated";
      if (result === "updated") moved.add(number);
      return result;
    },
    dispatchCi: async (ref) => record("dispatchCi", ref),
    dispatchDeploy: async (ref) => record("dispatchDeploy", ref),
  };
  return api;
}

function names(api) {
  return api.calls.map(([name, ...args]) => [name, ...args.filter((arg) => typeof arg !== "string" || !arg.includes("\n"))]);
}

async function run(api) {
  return reconcile({ api, config, repo, sleep: async () => {} });
}

test("merges a pull request that passed and is up to date, then starts CI on main", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": passed } });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
  assert.deepEqual(names(api), [
    ["merge", 1, "sha-1"],
    ["dispatchCi", "main"],
    ["dispatchDeploy", "main"],
  ]);
});

test("sends a failed pull request back with a label and one comment", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": failed } });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
  const comment = api.calls.find(([name]) => name === "createComment");
  assert.match(comment[2], /\[rust\]/);
  assert.equal(comment[2].includes("[gate]"), false);
  assert.deepEqual(api.calls.at(-1), ["addLabel", 1, "needs-rework"]);
  assert.equal(api.calls.some(([name]) => name === "merge"), false);
});

test("does not repeat the rework comment for the same commit", async () => {
  const first = fakeApi({ pulls: [pull(1)], runs: { "sha-1": failed } });
  await run(first);
  const body = first.calls.find(([name]) => name === "createComment")[2];
  const api = fakeApi({
    pulls: [pull(1, { labels: [{ name: "needs-rework" }] })],
    runs: { "sha-1": failed },
    comments: { 1: [{ id: 9, user: bot, body }] },
  });
  await run(api);
  assert.deepEqual(api.calls, []);
});

test("clears the rework label and comment when a new commit passes", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: [{ name: "needs-rework" }] })],
    runs: { "sha-1": passed },
    comments: {
      1: [{ id: 9, user: bot, body: "<!-- switchyard-pipeline:rework sha=old kind=ci -->" }],
    },
  });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
  assert.deepEqual(names(api).slice(0, 2), [
    ["deleteComment", 9],
    ["removeLabel", 1, "needs-rework"],
  ]);
});

test("holds a pull request that changes protected paths for the owner", async () => {
  const api = fakeApi({
    pulls: [pull(1)],
    runs: { "sha-1": passed },
    files: { 1: ["README.md", "infra/db/migrations/0006_new.sql"] },
  });
  const summary = await run(api);
  assert.deepEqual(summary.approval, [1]);
  assert.deepEqual(summary.merged, []);
  const comment = api.calls.find(([name]) => name === "createComment");
  assert.match(comment[2], /infra\/db\/migrations\/0006_new\.sql/);
  assert.deepEqual(api.calls.at(-1), ["addLabel", 1, "needs-approval"]);
});

test("does not merge drafts, held pull requests, forks or other base branches", async () => {
  const api = fakeApi({
    pulls: [
      pull(1, { draft: true }),
      pull(2, { labels: [{ name: "hold" }] }),
      pull(3, { head: { ref: "x", sha: "sha-3", repo: { full_name: "stranger/app" } } }),
      pull(4, { base: { ref: "release" } }),
      pull(5, { head: { ref: "y", sha: "sha-5", repo: null } }),
    ],
    runs: { "sha-1": passed, "sha-2": passed, "sha-3": passed, "sha-4": passed, "sha-5": passed },
  });
  const summary = await run(api);
  assert.deepEqual(summary.merged, []);
  assert.deepEqual(api.calls, []);
});

test("updates a branch that is behind and starts CI on it", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": passed }, behind: { "sha-1": 2 } });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [1]);
  assert.deepEqual(names(api), [
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
  ]);
});

test("merges the first pull request and updates only the next one", async () => {
  const api = fakeApi({
    pulls: [pull(3), pull(1), pull(2)],
    runs: { "sha-1": passed, "sha-2": passed, "sha-3": passed },
  });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
  assert.deepEqual(summary.updated, [2]);
  assert.deepEqual(names(api), [
    ["merge", 1, "sha-1"],
    ["dispatchCi", "main"],
    ["dispatchDeploy", "main"],
    ["updateBranch", 2, "sha-2"],
    ["dispatchCi", "branch-2"],
  ]);
});

test("does not update a branch while CI runs on a different pull request", async () => {
  const api = fakeApi({
    pulls: [pull(1), pull(2)],
    runs: { "sha-1": running, "sha-2": passed },
    behind: { "sha-2": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.waiting, [1]);
  assert.deepEqual(api.calls, []);
});

test("CI on a draft does not stop a branch update", async () => {
  const api = fakeApi({
    pulls: [pull(1, { draft: true }), pull(2)],
    runs: { "sha-1": running, "sha-2": passed },
    behind: { "sha-2": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [2]);
});

test("sends a merge conflict back for rework and tries the next branch", async () => {
  const api = fakeApi({
    pulls: [pull(1), pull(2)],
    runs: { "sha-1": passed, "sha-2": passed },
    behind: { "sha-1": 1, "sha-2": 1 },
    update: { 1: "conflict" },
  });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
  assert.deepEqual(summary.updated, [2]);
  const comment = api.calls.find(([name]) => name === "createComment");
  assert.match(comment[2], /merge conflict with `main`/);
});

test("does not report the same merge conflict again", async () => {
  const body = conflictReworkBody({ sha: "sha-1", baseBranch: "main" });
  const api = fakeApi({
    pulls: [pull(1, { labels: [{ name: "needs-rework" }] })],
    runs: { "sha-1": passed },
    behind: { "sha-1": 1 },
    comments: { 1: [{ id: 4, user: bot, body }] },
  });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
  assert.deepEqual(api.calls, []);
});

test("merges when the gate job passed and the CI run still has a job in progress", async () => {
  const api = fakeApi({
    pulls: [pull(1)],
    runs: { "sha-1": running },
    gates: { [running.id]: { name: "gate", status: "completed", conclusion: "success" } },
  });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
});

test("sends back a pull request when the gate job failed and the CI run still has a job in progress", async () => {
  const api = fakeApi({
    pulls: [pull(1)],
    runs: { "sha-1": running },
    gates: { [running.id]: { name: "gate", status: "completed", conclusion: "failure" } },
  });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
});

test("does not start CI on main when the merge is refused", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": passed }, mergeOk: false });
  const summary = await run(api);
  assert.deepEqual(summary.merged, []);
  assert.deepEqual(names(api), [["merge", 1, "sha-1"]]);
});

test("ignores a pull request that has no CI run", async () => {
  const api = fakeApi({ pulls: [pull(1)] });
  const summary = await run(api);
  assert.deepEqual(summary, { merged: [], rework: [], approval: [], updated: [], waiting: [], stale: [] });
  assert.deepEqual(api.calls, []);
});

test("updates a stale branch and starts the full checks, with no rework label", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": staleRun } });
  const summary = await run(api);
  assert.deepEqual(summary.stale, [1]);
  assert.deepEqual(summary.updated, [1]);
  assert.deepEqual(summary.rework, []);
  assert.deepEqual(names(api), [
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
  ]);
});

test("updates a stale branch that changes protected paths", async () => {
  const api = fakeApi({
    pulls: [pull(1)],
    runs: { "sha-1": staleRun },
    files: { 1: [".github/workflows/ci.yml"] },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [1]);
  assert.deepEqual(summary.approval, []);
});

test("does not update a stale branch while CI runs on a different pull request", async () => {
  const api = fakeApi({ pulls: [pull(1), pull(2)], runs: { "sha-1": running, "sha-2": staleRun } });
  const summary = await run(api);
  assert.deepEqual(summary.waiting, [1]);
  assert.deepEqual(summary.stale, [2]);
  assert.deepEqual(api.calls, []);
});

test("a stale pull request does not stop the update of a different branch", async () => {
  const api = fakeApi({
    pulls: [pull(1), pull(2)],
    runs: { "sha-1": passed, "sha-2": staleRun },
    behind: { "sha-1": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [1]);
  assert.deepEqual(names(api), [
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
  ]);
});

test("merges the first pull request and then updates the stale one", async () => {
  const api = fakeApi({ pulls: [pull(1), pull(2)], runs: { "sha-1": passed, "sha-2": staleRun } });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
  assert.deepEqual(summary.updated, [2]);
});

test("does not touch a stale pull request that is a draft or on hold", async () => {
  const api = fakeApi({
    pulls: [pull(1, { draft: true }), pull(2, { labels: [{ name: "hold" }] })],
    runs: { "sha-1": staleRun, "sha-2": staleRun },
  });
  const summary = await run(api);
  assert.deepEqual(summary.stale, []);
  assert.deepEqual(api.calls, []);
});

test("sends a stale branch with a merge conflict back for rework", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": staleRun }, update: { 1: "conflict" } });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
  const comment = api.calls.find(([name]) => name === "createComment");
  assert.match(comment[2], /merge conflict with `main`/);
  assert.deepEqual(api.calls.at(-1), ["addLabel", 1, "needs-rework"]);
  assert.equal(api.calls.some(([name]) => name === "dispatchCi"), false);
});

test("does not report the merge conflict of a stale branch again", async () => {
  const body = conflictReworkBody({ sha: "sha-1", baseBranch: "main" });
  const api = fakeApi({
    pulls: [pull(1, { labels: [{ name: "needs-rework" }] })],
    runs: { "sha-1": staleRun },
    comments: { 1: [{ id: 4, user: bot, body }] },
  });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
  assert.deepEqual(api.calls, []);
});

test("starts the full checks on a stale branch that the pipeline cannot update", async () => {
  const api = fakeApi({
    pulls: [pull(1), pull(2)],
    runs: { "sha-1": staleRun, "sha-2": staleRun },
    update: { 1: "skipped" },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [2]);
  assert.deepEqual(names(api), [
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
    ["updateBranch", 2, "sha-2"],
    ["dispatchCi", "branch-2"],
  ]);
});

const protectedChange = ["infra/db/migrations/0009_new.sql"];
const approvalLabel = [{ name: "needs-approval" }];
const approvalComment = { id: 7, user: bot, body: "<!-- switchyard-pipeline:approval -->" };

test("updates a pull request that waits for the owner when it is behind", async () => {
  const api = fakeApi({
    pulls: [pull(1)],
    runs: { "sha-1": passed },
    files: { 1: protectedChange },
    behind: { "sha-1": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.approval, [1]);
  assert.deepEqual(summary.updated, [1]);
  assert.deepEqual(summary.merged, []);
  assert.deepEqual(names(api).slice(-3), [
    ["addLabel", 1, "needs-approval"],
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
  ]);
});

test("does not update a pull request that waits for the owner when it is up to date", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel })],
    runs: { "sha-1": passed },
    files: { 1: protectedChange },
    comments: { 1: [approvalComment] },
  });
  const summary = await run(api);
  assert.deepEqual(summary.approval, [1]);
  assert.deepEqual(api.calls, []);
});

test("updates all the pull requests that wait for the owner in one run", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel }), pull(2, { labels: approvalLabel })],
    runs: { "sha-1": passed, "sha-2": passed },
    files: { 1: protectedChange, 2: protectedChange },
    comments: { 1: [approvalComment], 2: [approvalComment] },
    behind: { "sha-1": 2, "sha-2": 2 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [1, 2]);
  assert.deepEqual(names(api), [
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
    ["updateBranch", 2, "sha-2"],
    ["dispatchCi", "branch-2"],
  ]);
});

test("does not update a pull request that waits for the owner while CI runs on an automatic one", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel }), pull(2)],
    runs: { "sha-1": passed, "sha-2": running },
    files: { 1: protectedChange },
    comments: { 1: [approvalComment] },
    behind: { "sha-1": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, []);
  assert.deepEqual(api.calls, []);
});

test("updates the automatic pull request first and leaves the one that waits for the owner", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel }), pull(2)],
    runs: { "sha-1": passed, "sha-2": passed },
    files: { 1: protectedChange },
    comments: { 1: [approvalComment] },
    behind: { "sha-1": 1, "sha-2": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [2]);
  assert.deepEqual(names(api), [
    ["updateBranch", 2, "sha-2"],
    ["dispatchCi", "branch-2"],
  ]);
});

test("updates a pull request that waits for the owner after the pipeline merges a different one", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel }), pull(2)],
    runs: { "sha-1": passed, "sha-2": passed },
    files: { 1: protectedChange },
    comments: { 1: [approvalComment] },
  });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [2]);
  assert.deepEqual(summary.updated, [1]);
  assert.deepEqual(names(api), [
    ["merge", 2, "sha-2"],
    ["dispatchCi", "main"],
    ["dispatchDeploy", "main"],
    ["updateBranch", 1, "sha-1"],
    ["dispatchCi", "branch-1"],
  ]);
});

test("updates a pull request that waits for the owner while its CI run is in progress", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel })],
    runs: { "sha-1": running },
    files: { 1: protectedChange },
    behind: { "sha-1": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.waiting, [1]);
  assert.deepEqual(summary.updated, [1]);
});

test("does not touch a CI run in progress on an up to date pull request that waits for the owner", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel })],
    runs: { "sha-1": running },
    files: { 1: protectedChange },
  });
  const summary = await run(api);
  assert.deepEqual(summary.waiting, [1]);
  assert.deepEqual(api.calls, []);
});

test("CI on a pull request that waits for the owner does not stop the update of an automatic one", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel }), pull(2)],
    runs: { "sha-1": running, "sha-2": passed },
    files: { 1: protectedChange },
    behind: { "sha-2": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [2]);
});

test("sends a pull request that waits for the owner back when the update has a merge conflict", async () => {
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel })],
    runs: { "sha-1": passed },
    files: { 1: protectedChange },
    comments: { 1: [approvalComment] },
    behind: { "sha-1": 1 },
    update: { 1: "conflict" },
  });
  const summary = await run(api);
  assert.deepEqual(summary.rework, [1]);
  assert.deepEqual(summary.updated, []);
  const comment = api.calls.find(([name]) => name === "createComment");
  assert.match(comment[2], /merge conflict with `main`/);
  assert.deepEqual(api.calls.at(-1), ["addLabel", 1, "needs-rework"]);
});

test("does not try the update again for a known merge conflict while CI runs", async () => {
  const body = conflictReworkBody({ sha: "sha-1", baseBranch: "main" });
  const api = fakeApi({
    pulls: [pull(1, { labels: approvalLabel })],
    runs: { "sha-1": running },
    files: { 1: protectedChange },
    comments: { 1: [{ id: 4, user: bot, body }] },
    behind: { "sha-1": 1 },
  });
  await run(api);
  assert.deepEqual(api.calls, []);
});

test("does not update a draft or a held pull request that changes protected paths", async () => {
  const api = fakeApi({
    pulls: [pull(1, { draft: true }), pull(2, { labels: [{ name: "hold" }] })],
    runs: { "sha-1": passed, "sha-2": running },
    files: { 1: protectedChange, 2: protectedChange },
    behind: { "sha-1": 1, "sha-2": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, []);
  assert.deepEqual(api.calls, []);
});

test("a stale pull request that changes protected paths waits while CI runs on an automatic one", async () => {
  const api = fakeApi({
    pulls: [pull(1), pull(2)],
    runs: { "sha-1": staleRun, "sha-2": running },
    files: { 1: protectedChange },
  });
  const summary = await run(api);
  assert.deepEqual(summary.stale, [1]);
  assert.deepEqual(api.calls, []);
});

test("updates a stale pull request that changes protected paths together with the others that wait", async () => {
  const api = fakeApi({
    pulls: [pull(1), pull(2, { labels: approvalLabel })],
    runs: { "sha-1": staleRun, "sha-2": passed },
    files: { 1: protectedChange, 2: protectedChange },
    comments: { 2: [approvalComment] },
    behind: { "sha-2": 1 },
  });
  const summary = await run(api);
  assert.deepEqual(summary.updated, [1, 2]);
});

const unapproved = {
  id: 8,
  run_number: 31,
  event: "pull_request",
  status: "completed",
  conclusion: "action_required",
  actor: bot,
  run_started_at: "2026-01-01T00:00:10Z",
};

test("removes a CI run that waits for an approval and uses the run that the pipeline started", async () => {
  const started = { ...passed, run_number: 30, run_started_at: "2026-01-01T00:00:05Z" };
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": [unapproved, started] } });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
  assert.deepEqual(names(api)[0], ["deleteRun", 8]);
});

test("a CI run that waits for an approval is not a CI result", async () => {
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": [unapproved] } });
  const summary = await run(api);
  assert.deepEqual(summary.merged, []);
  assert.deepEqual(summary.rework, []);
  assert.deepEqual(names(api), [["deleteRun", 8]]);
});

test("uses the CI run that started last, not the one with the highest number", async () => {
  const cancelled = { ...failed, run_number: 120, run_started_at: "2026-01-01T00:00:00Z" };
  const approved = { ...passed, run_number: 119, run_started_at: "2026-01-01T00:03:00Z" };
  const api = fakeApi({ pulls: [pull(1)], runs: { "sha-1": [cancelled, approved] } });
  const summary = await run(api);
  assert.deepEqual(summary.merged, [1]);
  assert.deepEqual(summary.rework, []);
});
