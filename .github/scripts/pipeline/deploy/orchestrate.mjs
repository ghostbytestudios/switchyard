const NETLIFY_FAILED = ["error", "rejected"];
const RENDER_FAILED = ["build_failed", "update_failed", "pre_deploy_failed", "canceled"];

export const defaults = {
  workerPaths: ["backend/engine-rs/", "backend/keyvault-rs/", "backend/worker-rs/"],
  pollMs: 10_000,
  appearMs: 180_000,
  netlifyMs: 900_000,
  renderMs: 1_800_000,
  smokeMs: 240_000,
  smokePaths: { site: ["/login", "/demo"], worker: ["/health"] },
};

class Stale extends Error {}

export async function deploy({ sha, netlify, render, http, git, sleep, now, log = () => {}, options = {} }) {
  const settings = { ...defaults, ...options };
  const ctx = { sha, netlify, render, http, git, sleep, now, log, settings };
  const state = { netlify: null, render: null };
  const steps = [];
  const record = (name, status, detail) => {
    steps.push({ name, status, detail });
    log(`${name}: ${status}. ${detail}`);
  };

  try {
    if (netlify) state.netlify = await snapshotNetlify(ctx);
    if (render) {
      state.render = await ensureRender(ctx);
      record("Render", state.render.skipped ? "skipped" : "live", state.render.detail);
    } else {
      record("Render", "skipped", "No Render configuration.");
    }
    if (netlify) {
      record("Netlify", "published", await ensureNetlify(ctx));
    } else {
      record("Netlify", "skipped", "No Netlify configuration.");
    }
    const failures = await smoke(ctx, state);
    if (failures.length > 0) throw new Error(`The smoke test failed: ${failures.join(", ")}`);
    record("Smoke test", "passed", smokeTargets(ctx, state).join(", ") || "No URL to test.");
    return { ok: true, stale: false, steps, rolledBack: [] };
  } catch (error) {
    if (error instanceof Stale) {
      record("Deploy", "stale", error.message);
      return { ok: true, stale: true, steps, rolledBack: [] };
    }
    record("Deploy", "failed", error.message);
    const rolledBack = await rollBack(ctx, state, record);
    return { ok: false, stale: false, steps, rolledBack, error: error.message };
  }
}

async function ensureRender(ctx) {
  const { sha, render, git, settings } = ctx;
  const service = await render.getService();
  const url = service?.serviceDetails?.url ?? null;
  const state = { url, previous: null, wentLive: false, skipped: false, detail: "" };

  let deploys = await render.listDeploys();
  const live = deploys.find((item) => item.status === "live");
  let mine = deploys.find((item) => item.commit?.id === sha);

  if (!mine) {
    const changed = live?.commit?.id ? await git.changedSince(live.commit.id) : null;
    const needed =
      changed === null ||
      changed.some((file) => settings.workerPaths.some((path) => file.startsWith(path)));
    if (!needed) {
      state.skipped = true;
      state.detail = "No worker path changed after the live deploy.";
      return state;
    }
    mine = await poll(ctx, settings.appearMs, async () => {
      deploys = await render.listDeploys();
      return deploys.find((item) => item.commit?.id === sha) ?? null;
    });
    if (!mine) {
      await requireHead(ctx, "Render");
      const created = await render.createDeploy(sha);
      mine = created?.id ? created : null;
    }
  }

  state.previous =
    live && live.id !== mine?.id
      ? live.id
      : (deploys.find((item) => item.status === "deactivated" && item.commit?.id !== sha)?.id ?? null);

  const final = await poll(ctx, settings.renderMs, async () => {
    const current = (await render.listDeploys()).find((item) =>
      mine?.id ? item.id === mine.id : item.commit?.id === sha,
    );
    if (!current) return null;
    if (current.status === "live") return current;
    if (current.status === "deactivated") throw new Stale("A newer Render deploy replaced this deploy.");
    if (RENDER_FAILED.includes(current.status)) {
      throw new Error(`The Render deploy ${current.id} has the status ${current.status}.`);
    }
    return null;
  });
  if (!final) throw new Error("The Render deploy did not become live in the permitted time.");
  state.wentLive = true;
  state.detail = `Deploy ${final.id} is live.`;
  return state;
}

async function snapshotNetlify(ctx) {
  const { sha, netlify } = ctx;
  const site = await netlify.getSite();
  const published = site.published_deploy ?? null;
  const previous =
    published && published.commit_ref !== sha
      ? published.id
      : ((await netlify.listDeploys()).find(
          (item) => isProduction(item) && item.state === "ready" && item.commit_ref !== sha && item.published_at,
        )?.id ?? null);
  return { url: site.ssl_url || site.url || null, previous };
}

async function ensureNetlify(ctx) {
  const { sha, netlify, settings } = ctx;
  let seen = false;
  const appearBy = ctx.now() + settings.appearMs;
  const ready = await poll(ctx, settings.netlifyMs, async () => {
    const mine = (await netlify.listDeploys()).find((item) => isProduction(item) && item.commit_ref === sha);
    if (!mine) {
      if (!seen && ctx.now() >= appearBy) throw new Error("Netlify has no production deploy for this commit.");
      return null;
    }
    seen = true;
    if (mine.state === "ready") return mine;
    if (NETLIFY_FAILED.includes(mine.state)) {
      throw new Error(`The Netlify deploy ${mine.id} has the state ${mine.state}.`);
    }
    return null;
  });
  if (!ready) throw new Error("The Netlify deploy did not become ready in the permitted time.");

  const current = await netlify.getSite();
  if (current.published_deploy?.id === ready.id) return `Deploy ${ready.id} is published.`;
  await requireHead(ctx, "Netlify");
  await netlify.restore(ready.id);
  return `Deploy ${ready.id} was ready and the pipeline published it.`;
}

function isProduction(item) {
  return item.context === "production";
}

async function requireHead(ctx, name) {
  if (!(await ctx.git.isHead(ctx.sha))) {
    throw new Stale(`A newer commit is on the base branch. The pipeline did not continue with ${name}.`);
  }
}

function smokeTargets(ctx, state) {
  const { smokePaths } = ctx.settings;
  const targets = [];
  if (state.netlify?.url) targets.push(...smokePaths.site.map((path) => `${trim(state.netlify.url)}${path}`));
  if (state.render?.url) targets.push(...smokePaths.worker.map((path) => `${trim(state.render.url)}${path}`));
  return targets;
}

function trim(url) {
  return url.replace(/\/+$/, "");
}

async function smoke(ctx, state) {
  const failures = [];
  for (const url of smokeTargets(ctx, state)) {
    let last = 0;
    const ok = await poll(ctx, ctx.settings.smokeMs, async () => {
      last = await ctx.http(url);
      return last === 200 ? true : null;
    });
    if (!ok) failures.push(`${url} gave ${last}`);
  }
  return failures;
}

async function rollBack(ctx, state, record) {
  const rolledBack = [];
  if (state.netlify?.previous) {
    try {
      const site = await ctx.netlify.getSite();
      if (site.published_deploy?.commit_ref === ctx.sha) {
        await ctx.netlify.restore(state.netlify.previous);
        rolledBack.push(`Netlify deploy ${state.netlify.previous}`);
        record("Netlify rollback", "done", `Deploy ${state.netlify.previous} is published again.`);
      }
    } catch (error) {
      record("Netlify rollback", "failed", error.message);
    }
  }
  if (state.render?.wentLive && state.render.previous) {
    try {
      await ctx.render.rollback(state.render.previous);
      rolledBack.push(`Render deploy ${state.render.previous}`);
      record("Render rollback", "done", `The rollback to deploy ${state.render.previous} started.`);
    } catch (error) {
      record("Render rollback", "failed", error.message);
    }
  }
  return rolledBack;
}

async function poll(ctx, timeoutMs, attempt) {
  const deadline = ctx.now() + timeoutMs;
  for (;;) {
    const result = await attempt();
    if (result) return result;
    if (ctx.now() >= deadline) return null;
    await ctx.sleep(ctx.settings.pollMs);
  }
}
