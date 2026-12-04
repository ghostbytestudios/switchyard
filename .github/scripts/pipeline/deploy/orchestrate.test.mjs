import assert from "node:assert/strict";
import { test } from "node:test";
import { deploy } from "./orchestrate.mjs";

const SHA = "new-sha";
const OLD = "old-sha";

function clock() {
  let time = 0;
  return { now: () => time, sleep: async (ms) => void (time += ms) };
}

function fakeNetlify({ timeline, published = { id: "n-old", commit_ref: OLD }, history = [] }) {
  const calls = [];
  let tick = 0;
  let current = published;
  const netlify = {
    calls,
    getSite: async () => ({ ssl_url: "https://site.test", published_deploy: current }),
    listDeploys: async () => {
      const mine = timeline[Math.min(tick, timeline.length - 1)];
      tick += 1;
      if (mine?.autoPublish) current = { id: mine.id, commit_ref: SHA };
      return [
        ...(mine ? [{ id: mine.id, context: "production", commit_ref: SHA, state: mine.state }] : []),
        { id: "n-preview", context: "deploy-preview", commit_ref: SHA, state: "ready" },
        ...history,
        { id: "n-old", context: "production", commit_ref: OLD, state: "ready", published_at: "2026-01-01" },
      ];
    },
    restore: async (id) => {
      calls.push(["restore", id]);
      current = { id, commit_ref: id === "n-new" ? SHA : OLD };
    },
  };
  return netlify;
}

function fakeRender({ timeline, liveCommit = OLD, createGivesId = true }) {
  const calls = [];
  let tick = 0;
  let created = false;
  return {
    calls,
    getService: async () => ({ serviceDetails: { url: "https://worker.test" } }),
    listDeploys: async () => {
      const mine = timeline[Math.min(tick, timeline.length - 1)];
      tick += 1;
      const visible = mine && (!mine.needsCreate || created);
      const mineLive = visible && mine.status === "live";
      return [
        ...(visible ? [{ id: "r-new", commit: { id: SHA }, status: mine.status }] : []),
        { id: "r-old", commit: { id: liveCommit }, status: mineLive ? "deactivated" : "live" },
      ];
    },
    createDeploy: async (commitId) => {
      calls.push(["createDeploy", commitId]);
      created = true;
      return createGivesId ? { id: "r-new", commit: { id: commitId }, status: "created" } : null;
    },
    rollback: async (id) => void calls.push(["rollback", id]),
  };
}

function run({ netlify = null, render = null, http = async () => 200, isHead = true, changed = ["backend/worker-rs/src/main.rs"] }) {
  const { now, sleep } = clock();
  return deploy({
    sha: SHA,
    netlify,
    render,
    http,
    git: { isHead: async () => isHead, changedSince: async () => changed },
    now,
    sleep,
  });
}

test("waits for the two deploys and passes the smoke test", async () => {
  const netlify = fakeNetlify({ timeline: [null, { id: "n-new", state: "building" }, { id: "n-new", state: "ready", autoPublish: true }] });
  const render = fakeRender({ timeline: [{ status: "build_in_progress" }, { status: "build_in_progress" }, { status: "live" }] });
  const seen = [];
  const result = await run({ netlify, render, http: async (url) => (seen.push(url), 200) });
  assert.equal(result.ok, true);
  assert.equal(result.stale, false);
  assert.deepEqual(seen, ["https://site.test/login", "https://site.test/demo", "https://worker.test/health"]);
  assert.deepEqual(netlify.calls, []);
  assert.deepEqual(render.calls, []);
});

test("publishes the Netlify deploy when auto publishing is off", async () => {
  const netlify = fakeNetlify({ timeline: [{ id: "n-new", state: "ready" }] });
  const result = await run({ netlify });
  assert.equal(result.ok, true);
  assert.deepEqual(netlify.calls, [["restore", "n-new"]]);
});

test("does not publish an old commit", async () => {
  const netlify = fakeNetlify({ timeline: [{ id: "n-new", state: "ready" }] });
  const result = await run({ netlify, isHead: false });
  assert.equal(result.ok, true);
  assert.equal(result.stale, true);
  assert.deepEqual(netlify.calls, []);
});

test("starts a Render deploy when Render did not start one", async () => {
  const render = fakeRender({ timeline: [{ needsCreate: true, status: "build_in_progress" }, { needsCreate: true, status: "live" }] });
  const result = await run({ render });
  assert.equal(result.ok, true);
  assert.deepEqual(render.calls, [["createDeploy", SHA]]);
});

test("finds the new Render deploy by its commit when the API gives no id", async () => {
  const render = fakeRender({ timeline: [{ needsCreate: true, status: "live" }], createGivesId: false });
  const result = await run({ render });
  assert.equal(result.ok, true);
});

test("does not deploy the worker when no worker path changed", async () => {
  const render = fakeRender({ timeline: [null] });
  const result = await run({ render, changed: ["frontend/src/app/page.tsx"] });
  assert.equal(result.ok, true);
  assert.deepEqual(render.calls, []);
  assert.equal(result.steps[0].status, "skipped");
});

test("deploys the worker when the changed files are not known", async () => {
  const render = fakeRender({ timeline: [{ needsCreate: true, status: "live" }] });
  const result = await run({ render, changed: null });
  assert.equal(result.ok, true);
  assert.deepEqual(render.calls, [["createDeploy", SHA]]);
});

test("rolls back the two services when the smoke test fails", async () => {
  const netlify = fakeNetlify({ timeline: [{ id: "n-new", state: "ready", autoPublish: true }] });
  const render = fakeRender({ timeline: [{ status: "live" }] });
  const result = await run({ netlify, render, http: async (url) => (url.endsWith("/demo") ? 500 : 200) });
  assert.equal(result.ok, false);
  assert.match(result.error, /https:\/\/site\.test\/demo gave 500/);
  assert.deepEqual(netlify.calls, [["restore", "n-old"]]);
  assert.deepEqual(render.calls, [["rollback", "r-old"]]);
  assert.deepEqual(result.rolledBack, ["Netlify deploy n-old", "Render deploy r-old"]);
});

test("rolls back Netlify when the Render build fails after Netlify published", async () => {
  const netlify = fakeNetlify({ timeline: [{ id: "n-new", state: "ready", autoPublish: true }] });
  const render = fakeRender({ timeline: [{ status: "build_in_progress" }, { status: "build_failed" }] });
  const { now, sleep } = clock();
  await netlify.listDeploys();
  const result = await deploy({
    sha: SHA,
    netlify,
    render,
    http: async () => 200,
    git: { isHead: async () => true, changedSince: async () => ["backend/worker-rs/x"] },
    now,
    sleep,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /build_failed/);
  assert.deepEqual(netlify.calls, [["restore", "n-old"]]);
  assert.deepEqual(render.calls, []);
});

test("does not roll back Netlify when the new deploy was not published", async () => {
  const netlify = fakeNetlify({ timeline: [{ id: "n-new", state: "building" }, { id: "n-new", state: "error" }] });
  const result = await run({ netlify });
  assert.equal(result.ok, false);
  assert.match(result.error, /state error/);
  assert.deepEqual(netlify.calls, []);
});

test("fails when Netlify has no deploy for the commit", async () => {
  const netlify = fakeNetlify({ timeline: [null] });
  const result = await run({ netlify });
  assert.equal(result.ok, false);
  assert.match(result.error, /no production deploy/);
});

test("stops without an error when a newer Render deploy replaced this one", async () => {
  const render = fakeRender({ timeline: [{ status: "build_in_progress" }, { status: "deactivated" }] });
  const result = await run({ render });
  assert.equal(result.ok, true);
  assert.equal(result.stale, true);
  assert.deepEqual(render.calls, []);
});

test("fails when the Render deploy is too slow", async () => {
  const render = fakeRender({ timeline: [{ status: "build_in_progress" }] });
  const result = await run({ render });
  assert.equal(result.ok, false);
  assert.match(result.error, /did not become live/);
});

test("retries the smoke test until the worker answers", async () => {
  const render = fakeRender({ timeline: [{ status: "live" }] });
  let attempts = 0;
  const result = await run({ render, http: async () => ((attempts += 1) < 4 ? 0 : 200) });
  assert.equal(result.ok, true);
  assert.equal(attempts, 4);
});

test("does nothing when no service is configured", async () => {
  const result = await run({});
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map((step) => step.status), ["skipped", "skipped", "passed"]);
});
