const PAGE_SIZE = 100;
const READ_ATTEMPTS = 4;

export function createApi({ token, repo, config, fetchImpl = fetch, retryDelayMs = 1000 }) {
  const root = `https://api.github.com/repos/${repo}`;

  async function send(method, path, body) {
    const response = await fetchImpl(`${root}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    const data = text ? safeParse(text) : null;
    return { status: response.status, ok: response.ok, data };
  }

  async function request(method, path, body) {
    const attempts = method === "GET" ? READ_ATTEMPTS : 1;
    for (let attempt = 1; ; attempt += 1) {
      const result = await send(method, path, body);
      if (result.status < 500 || attempt >= attempts) return result;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }

  async function expect(method, path, body) {
    const result = await request(method, path, body);
    if (!result.ok) {
      throw new Error(`${method} ${path} gave ${result.status}: ${JSON.stringify(result.data)}`);
    }
    return result.data;
  }

  async function paged(path, pick = (data) => data) {
    const items = [];
    for (let page = 1; ; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const batch = pick(await expect("GET", `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`));
      items.push(...batch);
      if (batch.length < PAGE_SIZE) return items;
    }
  }

  return {
    listOpenPulls: () => paged(`/pulls?state=open&base=${encodeURIComponent(config.baseBranch)}`),

    getPull: (number) => expect("GET", `/pulls/${number}`),

    async latestCiRun(sha) {
      const runs = await paged(
        `/actions/workflows/${config.ciWorkflow}/runs?head_sha=${sha}`,
        (data) => data.workflow_runs,
      );
      runs.sort((a, b) => b.run_number - a.run_number);
      return runs[0] ?? null;
    },

    runJobs: (runId) => paged(`/actions/runs/${runId}/jobs?filter=latest`, (data) => data.jobs),

    async changedFiles(number) {
      const files = await paged(`/pulls/${number}/files`);
      return files.flatMap((file) =>
        file.previous_filename ? [file.filename, file.previous_filename] : [file.filename],
      );
    },

    async behindBy(sha) {
      const data = await expect("GET", `/compare/${encodeURIComponent(config.baseBranch)}...${sha}`);
      return data.behind_by;
    },

    listComments: (number) => paged(`/issues/${number}/comments`),

    createComment: (number, body) => expect("POST", `/issues/${number}/comments`, { body }),

    deleteComment: (id) => expect("DELETE", `/issues/comments/${id}`),

    addLabel: (number, label) => expect("POST", `/issues/${number}/labels`, { labels: [label] }),

    async removeLabel(number, label) {
      const path = `/issues/${number}/labels/${encodeURIComponent(label)}`;
      const result = await request("DELETE", path);
      if (!result.ok && result.status !== 404) {
        throw new Error(`DELETE ${path} gave ${result.status}`);
      }
    },

    async merge(number, sha) {
      const result = await request("PUT", `/pulls/${number}/merge`, {
        merge_method: config.mergeMethod,
        sha,
      });
      if (result.ok) return true;
      if ([405, 409, 422].includes(result.status)) return false;
      throw new Error(`Merge of #${number} gave ${result.status}: ${JSON.stringify(result.data)}`);
    },

    async updateBranch(number, sha) {
      const result = await request("PUT", `/pulls/${number}/update-branch`, {
        expected_head_sha: sha,
      });
      if (result.ok) return "updated";
      if (result.status === 422) {
        return /conflict/i.test(result.data?.message ?? "") ? "conflict" : "skipped";
      }
      if (result.status === 403) return "skipped";
      throw new Error(`Update of #${number} gave ${result.status}: ${JSON.stringify(result.data)}`);
    },

    dispatchCi: (ref) =>
      expect("POST", `/actions/workflows/${config.ciWorkflow}/dispatches`, { ref }),

    dispatchDeploy: (ref) =>
      expect("POST", `/actions/workflows/${config.deployWorkflow}/dispatches`, { ref }),
  };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}
