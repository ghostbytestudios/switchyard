import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvalBody,
  ciReworkBody,
  ciState,
  hasReworkComment,
  isApprovalComment,
  isProtected,
  isReworkComment,
  isStaleRun,
  latestRun,
  protectedFiles,
  unapprovedBotRuns,
} from "./decide.mjs";

const bot = { login: "github-actions[bot]" };
const paths = [".github/", "infra/db/migrations/", "frontend/src/auth.ts"];

test("ciState maps run status and conclusion", () => {
  assert.equal(ciState(null), "none");
  assert.equal(ciState({ status: "queued" }), "running");
  assert.equal(ciState({ status: "in_progress" }), "running");
  assert.equal(ciState({ status: "completed", conclusion: "success" }), "passed");
  assert.equal(ciState({ status: "completed", conclusion: "failure" }), "failed");
  assert.equal(ciState({ status: "completed", conclusion: "timed_out" }), "failed");
  assert.equal(ciState({ status: "completed", conclusion: "cancelled" }), "other");
});

test("ciState uses the gate job before the run completes", () => {
  const run = { status: "in_progress", conclusion: null };
  assert.equal(ciState(run, null), "running");
  assert.equal(ciState(run, { status: "in_progress", conclusion: null }), "running");
  assert.equal(ciState(run, { status: "completed", conclusion: "success" }), "passed");
  assert.equal(ciState(run, { status: "completed", conclusion: "failure" }), "failed");
  assert.equal(ciState(run, { status: "completed", conclusion: "cancelled" }), "running");
  assert.equal(
    ciState({ status: "completed", conclusion: "cancelled" }, { status: "completed", conclusion: "skipped" }),
    "other",
  );
});

test("isProtected matches directories by prefix and files exactly", () => {
  assert.equal(isProtected(["infra/db/migrations/0006_x.sql"], paths), true);
  assert.equal(isProtected([".github/workflows/ci.yml"], paths), true);
  assert.equal(isProtected(["frontend/src/auth.ts"], paths), true);
  assert.equal(isProtected(["frontend/src/auth.tsx"], paths), false);
  assert.equal(isProtected(["frontend/src/app/page.tsx", "README.md"], paths), false);
  assert.deepEqual(protectedFiles(["README.md", ".github/pipeline.json"], paths), [
    ".github/pipeline.json",
  ]);
});

test("rework comments are found only when the pipeline wrote them", () => {
  const body = ciReworkBody({
    sha: "abcdef1234",
    run: { html_url: "https://example.test/run" },
    jobs: [{ name: "rust", html_url: "https://example.test/job" }],
  });
  assert.match(body, /\[rust\]\(https:\/\/example\.test\/job\)/);
  assert.equal(isReworkComment({ user: bot, body }), true);
  assert.equal(isReworkComment({ user: { login: "someone" }, body }), false);
  assert.equal(hasReworkComment([{ user: bot, body }], "abcdef1234", "ci"), true);
  assert.equal(hasReworkComment([{ user: bot, body }], "abcdef1234", "conflict"), false);
  assert.equal(hasReworkComment([{ user: bot, body }], "0000000000", "ci"), false);
});

test("ciReworkBody links the run when no job is known", () => {
  const body = ciReworkBody({ sha: "abcdef1234", run: { html_url: "https://example.test/run" }, jobs: [] });
  assert.match(body, /\[CI run\]\(https:\/\/example\.test\/run\)/);
});

test("approvalBody lists at most 20 files", () => {
  const files = Array.from({ length: 23 }, (_, index) => `.github/file-${index}`);
  const body = approvalBody({ files });
  assert.equal(isApprovalComment({ user: bot, body }), true);
  assert.match(body, /and 3 more/);
  assert.equal(body.includes(".github/file-20"), false);
});

test("isStaleRun finds the failed stale job", () => {
  const stale = [{ name: "changes", conclusion: "success" }, { name: "stale", conclusion: "failure" }, { name: "gate", conclusion: "failure" }];
  assert.equal(isStaleRun(stale, "stale"), true);
  assert.equal(isStaleRun([{ name: "stale", conclusion: "skipped" }, { name: "gate", conclusion: "failure" }], "stale"), false);
  assert.equal(isStaleRun([{ name: "stale", conclusion: "cancelled" }], "stale"), false);
  assert.equal(isStaleRun([], "stale"), false);
  assert.equal(isStaleRun(stale, undefined), false);
});

test("latestRun takes the run that started last and ignores a run that waits for an approval", () => {
  const first = { id: 1, run_number: 5, run_started_at: "2026-01-01T00:00:00Z", conclusion: "failure" };
  const second = { id: 2, run_number: 4, run_started_at: "2026-01-01T00:05:00Z", conclusion: "success" };
  const waiting = { id: 3, run_number: 6, run_started_at: "2026-01-01T00:09:00Z", conclusion: "action_required" };
  assert.equal(latestRun([first, second, waiting]).id, 2);
  assert.equal(latestRun([waiting]), null);
  assert.equal(latestRun([]), null);
  const sameTime = [
    { id: 4, run_number: 7, run_started_at: "2026-01-01T00:00:00Z" },
    { id: 5, run_number: 8, run_started_at: "2026-01-01T00:00:00Z" },
  ];
  assert.equal(latestRun(sameTime).id, 5);
  assert.equal(latestRun([{ id: 6, run_number: 1, created_at: "2026-01-01T00:00:00Z" }, { id: 7, run_number: 2 }]).id, 6);
});

test("unapprovedBotRuns finds only pull request runs of the Actions bot that wait for an approval", () => {
  const base = { event: "pull_request", conclusion: "action_required", actor: { login: "github-actions[bot]" } };
  const runs = [
    { id: 1, ...base },
    { id: 2, ...base, actor: { login: "stranger" } },
    { id: 3, ...base, conclusion: "success" },
    { id: 4, ...base, event: "workflow_dispatch" },
    { id: 5, ...base, actor: null },
  ];
  assert.deepEqual(unapprovedBotRuns(runs).map((run) => run.id), [1]);
});
