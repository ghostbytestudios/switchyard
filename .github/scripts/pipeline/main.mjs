import { readFile } from "node:fs/promises";
import { createApi } from "./github.mjs";
import { reconcile } from "./reconcile.mjs";

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (!token || !repo) {
  console.error("GITHUB_TOKEN and GITHUB_REPOSITORY are necessary.");
  process.exit(1);
}

const config = JSON.parse(await readFile(new URL("../../pipeline.json", import.meta.url), "utf8"));
const api = createApi({ token, repo, config });
const summary = await reconcile({ api, config, repo, log: (line) => console.log(line) });
console.log(JSON.stringify(summary));
