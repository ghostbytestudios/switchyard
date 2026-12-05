import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { noLanes, selectLanes, staleCheckApplies } from "./lanes.mjs";

const config = JSON.parse(await readFile(new URL("../../pipeline.json", import.meta.url), "utf8"));
const ci = config.ci;

function on(lanes) {
  return Object.keys(lanes).filter((name) => lanes[name]).sort();
}

const all = Object.keys(ci.lanes).sort();

test("runs all lanes when the changed files are not known", () => {
  assert.deepEqual(on(selectLanes(null, ci)), all);
});

test("runs no lane for docs only", () => {
  assert.deepEqual(on(selectLanes(["docs/deployment.md", "README.md", "backend/engine-rs/README.md"], ci)), []);
});

test("runs no lane for an empty change", () => {
  assert.deepEqual(on(selectLanes([], ci)), []);
});

test("a frontend change runs the Node lane and the browser tests", () => {
  assert.deepEqual(on(selectLanes(["frontend/src/app/page.tsx"], ci)), ["e2e", "node"]);
});

test("a worker change runs the Rust lanes and the browser tests", () => {
  assert.deepEqual(on(selectLanes(["backend/worker-rs/src/runner.rs"], ci)), ["e2e", "rust", "worker"]);
});

test("a code runner change runs the Rust lane, the browser tests and the self-host lane", () => {
  assert.deepEqual(on(selectLanes(["backend/runner-rs/src/exec.rs"], ci)), ["e2e", "rust", "selfhost"]);
});

test("a client package change runs the Node lane and the browser tests", () => {
  assert.deepEqual(on(selectLanes(["sdk/python/switchyard_client/client.py"], ci)), ["e2e", "node"]);
});

test("a Rust engine change also runs the schema check", () => {
  assert.deepEqual(on(selectLanes(["backend/engine-rs/src/lib.rs"], ci)), ["e2e", "rust", "schema", "worker"]);
});

test("a TypeScript engine change runs the schema check but not the Rust lanes", () => {
  assert.deepEqual(on(selectLanes(["backend/engine/src/index.ts"], ci)), ["e2e", "node", "schema"]);
});

test("a migration runs the Node lane, the worker tests and the browser tests", () => {
  assert.deepEqual(on(selectLanes(["infra/db/migrations/0006_new.sql"], ci)), ["e2e", "node", "worker"]);
});

test("a change to the self-host package runs only the self-host lane", () => {
  assert.deepEqual(on(selectLanes(["infra/selfhost/docker-compose.yml", ".dockerignore"], ci)), ["selfhost"]);
});

test("a change to the pipeline runs all lanes", () => {
  assert.deepEqual(on(selectLanes(["docs/a.md", ".github/workflows/ci.yml"], ci)), all);
});

test("a file that no lane knows runs all lanes", () => {
  assert.deepEqual(on(selectLanes(["frontend/src/app/page.tsx", "infra/render/render.yaml"], ci)), all);
});

test("the lock file runs all lanes that install packages", () => {
  assert.deepEqual(on(selectLanes(["package-lock.json"], ci)), ["e2e", "node", "schema", "worker"]);
});

test("a mixed change runs the union of the lanes", () => {
  assert.deepEqual(
    on(selectLanes(["docs/a.md", "frontend/src/auth.ts", "backend/keyvault-rs/src/lib.rs"], ci)),
    ["e2e", "node", "rust", "worker"],
  );
});

test("noLanes turns off all lanes", () => {
  assert.deepEqual(on(noLanes(ci)), []);
  assert.deepEqual(Object.keys(noLanes(ci)).sort(), all);
});

test("the stale check applies only to a pull request that the pipeline can update", () => {
  const input = {
    event: "pull_request",
    baseRef: "main",
    baseBranch: "main",
    sameRepo: true,
    draft: false,
    labels: ["needs-rework"],
    holdLabel: "hold",
  };
  assert.equal(staleCheckApplies(input), true);
  assert.equal(staleCheckApplies({ ...input, event: "workflow_dispatch" }), false);
  assert.equal(staleCheckApplies({ ...input, event: "push" }), false);
  assert.equal(staleCheckApplies({ ...input, baseRef: "release" }), false);
  assert.equal(staleCheckApplies({ ...input, sameRepo: false }), false);
  assert.equal(staleCheckApplies({ ...input, draft: true }), false);
  assert.equal(staleCheckApplies({ ...input, labels: ["hold"] }), false);
});
