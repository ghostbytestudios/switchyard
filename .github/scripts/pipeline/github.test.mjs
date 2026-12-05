import assert from "node:assert/strict";
import { test } from "node:test";
import { createApi } from "./github.mjs";

const config = { baseBranch: "main", ciWorkflow: "ci.yml", deployWorkflow: "deploy.yml", gateJob: "gate", mergeMethod: "squash" };

function fakeFetch(handler) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const path = url.replace("https://api.github.com/repos/owner/app", "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method, path, body });
    const { status = 200, data = null } = handler({ method: init.method, path, body }) ?? {};
    return {
      status,
      ok: status >= 200 && status < 300,
      text: async () => (data === null ? "" : JSON.stringify(data)),
    };
  };
  return { fetchImpl, requests };
}

function api(handler) {
  const { fetchImpl, requests } = fakeFetch(handler);
  return { client: createApi({ token: "t", repo: "owner/app", config, fetchImpl, retryDelayMs: 0 }), requests };
}

test("reads all pages of a list", async () => {
  const { client, requests } = api(({ path }) => ({
    data: path.endsWith("page=1")
      ? Array.from({ length: 100 }, (_, index) => ({ filename: `a-${index}` }))
      : [{ filename: "new.ts", previous_filename: "old.ts" }],
  }));
  const files = await client.changedFiles(7);
  assert.equal(files.length, 102);
  assert.deepEqual(files.slice(-2), ["new.ts", "old.ts"]);
  assert.deepEqual(
    requests.map((request) => request.path),
    ["/pulls/7/files?per_page=100&page=1", "/pulls/7/files?per_page=100&page=2"],
  );
});

test("reads the CI runs for a commit", async () => {
  const { client, requests } = api(() => ({
    data: { workflow_runs: [{ id: 1, run_number: 4 }, { id: 2, run_number: 9 }, { id: 3, run_number: 6 }] },
  }));
  assert.deepEqual((await client.ciRuns("abc")).map((run) => run.id), [1, 2, 3]);
  assert.equal(requests[0].path, "/actions/workflows/ci.yml/runs?head_sha=abc&per_page=100&page=1");
});

test("deleteRun reports a refusal and does not stop", async () => {
  const removed = api(() => ({ status: 204 }));
  assert.equal(await removed.client.deleteRun(9), true);
  assert.deepEqual(removed.requests[0], { method: "DELETE", path: "/actions/runs/9", body: undefined });
  const refused = api(() => ({ status: 403, data: { message: "Forbidden" } }));
  assert.equal(await refused.client.deleteRun(9), false);
});

test("reads the jobs of the latest attempt of a run", async () => {
  const { client, requests } = api(() => ({
    data: { jobs: [{ name: "check", status: "completed" }, { name: "gate", status: "completed", conclusion: "success" }] },
  }));
  assert.deepEqual((await client.runJobs(5)).map((job) => job.name), ["check", "gate"]);
  assert.equal(requests[0].path, "/actions/runs/5/jobs?filter=latest&per_page=100&page=1");
});

test("merge sends the method and the commit, and reports a refusal", async () => {
  const accepted = api(() => ({ status: 200, data: { merged: true } }));
  assert.equal(await accepted.client.merge(3, "abc"), true);
  assert.deepEqual(accepted.requests[0], {
    method: "PUT",
    path: "/pulls/3/merge",
    body: { merge_method: "squash", sha: "abc" },
  });
  for (const status of [405, 409, 422]) {
    const refused = api(() => ({ status, data: { message: "no" } }));
    assert.equal(await refused.client.merge(3, "abc"), false);
  }
  const broken = api(() => ({ status: 500, data: { message: "down" } }));
  await assert.rejects(broken.client.merge(3, "abc"));
});

test("updateBranch tells a conflict from other refusals", async () => {
  const updated = api(() => ({ status: 202, data: { message: "Updating" } }));
  assert.equal(await updated.client.updateBranch(3, "abc"), "updated");
  const conflict = api(() => ({ status: 422, data: { message: "merge conflict between base and head" } }));
  assert.equal(await conflict.client.updateBranch(3, "abc"), "conflict");
  const stale = api(() => ({ status: 422, data: { message: "expected head sha didn't match current head ref." } }));
  assert.equal(await stale.client.updateBranch(3, "abc"), "skipped");
  const forbidden = api(() => ({ status: 403, data: { message: "Resource not accessible by integration" } }));
  assert.equal(await forbidden.client.updateBranch(3, "abc"), "skipped");
  const broken = api(() => ({ status: 500, data: { message: "down" } }));
  await assert.rejects(broken.client.updateBranch(3, "abc"));
});

test("removeLabel accepts a label that is not there", async () => {
  const { client, requests } = api(() => ({ status: 404, data: { message: "Label does not exist" } }));
  await client.removeLabel(3, "needs rework");
  assert.equal(requests[0].path, "/issues/3/labels/needs%20rework");
});

test("dispatchCi starts the CI workflow on a ref", async () => {
  const { client, requests } = api(() => ({ status: 204 }));
  await client.dispatchCi("main");
  assert.deepEqual(requests[0], {
    method: "POST",
    path: "/actions/workflows/ci.yml/dispatches",
    body: { ref: "main" },
  });
});

test("dispatchDeploy starts the deploy workflow on a ref", async () => {
  const { client, requests } = api(() => ({ status: 204 }));
  await client.dispatchDeploy("main");
  assert.deepEqual(requests[0], {
    method: "POST",
    path: "/actions/workflows/deploy.yml/dispatches",
    body: { ref: "main" },
  });
});

test("a failed request gives an error", async () => {
  const { client } = api(() => ({ status: 403, data: { message: "Forbidden" } }));
  await assert.rejects(client.listComments(1), /403/);
});

test("a read tries again after a server error", async () => {
  let count = 0;
  const { client, requests } = api(() => {
    count += 1;
    return count < 3 ? { status: 500 } : { data: { jobs: [{ name: "gate" }] } };
  });
  assert.deepEqual((await client.runJobs(5)).map((job) => job.name), ["gate"]);
  assert.equal(requests.length, 3);
});

test("a read stops after four server errors", async () => {
  const { client, requests } = api(() => ({ status: 502 }));
  await assert.rejects(client.runJobs(5), /502/);
  assert.equal(requests.length, 4);
});

test("a write does not try again after a server error", async () => {
  const { client, requests } = api(() => ({ status: 500, data: { message: "down" } }));
  await assert.rejects(client.dispatchCi("main"), /500/);
  assert.equal(requests.length, 1);
});
