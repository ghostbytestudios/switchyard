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
    latestCiRun: async (sha) => runs[sha] ?? null,
    gateJob: async (runId) => gates[runId] ?? null,
    failedJobs: async () => [
      { name: "rust", html_url: "https://example.test/job/rust" },
      { name: "gate", html_url: "https://example.test/job/gate" },
    ],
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
  assert.deepEqual(summary, { merged: [], rework: [], approval: [], updated: [], waiting: [] });
  assert.deepEqual(api.calls, []);
});
