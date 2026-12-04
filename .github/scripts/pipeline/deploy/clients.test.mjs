import assert from "node:assert/strict";
import { test } from "node:test";
import { createNetlify } from "./netlify.mjs";
import { createRender } from "./render.mjs";

function fakeFetch(handler) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method, url, body, authorization: init.headers.authorization });
    const { status = 200, data = null } = handler({ method: init.method, url, body }) ?? {};
    return {
      status,
      ok: status >= 200 && status < 300,
      text: async () => (data === null ? "" : typeof data === "string" ? data : JSON.stringify(data)),
    };
  };
  return { fetchImpl, requests };
}

test("the Netlify client calls the site, deploy list and restore endpoints", async () => {
  const { fetchImpl, requests } = fakeFetch(() => ({ data: [] }));
  const netlify = createNetlify({ token: "nt", siteId: "site-1", fetchImpl });
  await netlify.getSite();
  await netlify.listDeploys();
  await netlify.restore("d1");
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.url}`),
    [
      "GET https://api.netlify.com/api/v1/sites/site-1",
      "GET https://api.netlify.com/api/v1/sites/site-1/deploys?per_page=100",
      "POST https://api.netlify.com/api/v1/sites/site-1/deploys/d1/restore",
    ],
  );
  assert.equal(requests[0].authorization, "Bearer nt");
});

test("the Render client removes the cursor wrapper from the deploy list", async () => {
  const { fetchImpl, requests } = fakeFetch(() => ({
    data: [{ deploy: { id: "a", status: "live", commit: { id: "c1" } }, cursor: "x" }],
  }));
  const render = createRender({ token: "rt", serviceId: "srv-1", fetchImpl });
  assert.deepEqual(await render.listDeploys(), [{ id: "a", status: "live", commit: { id: "c1" } }]);
  assert.equal(requests[0].url, "https://api.render.com/v1/services/srv-1/deploys?limit=50");
  assert.equal(requests[0].authorization, "Bearer rt");
});

test("the Render client sends the commit for a deploy and the deploy for a rollback", async () => {
  const { fetchImpl, requests } = fakeFetch(({ url }) => ({
    status: 201,
    data: url.endsWith("/deploys") ? { id: "new", status: "created" } : { id: "rb" },
  }));
  const render = createRender({ token: "rt", serviceId: "srv-1", fetchImpl });
  assert.equal((await render.createDeploy("abc")).id, "new");
  await render.rollback("old");
  assert.deepEqual(requests[0].body, { commitId: "abc" });
  assert.equal(requests[1].url, "https://api.render.com/v1/services/srv-1/rollback");
  assert.deepEqual(requests[1].body, { deployId: "old" });
});

test("a client error includes the status and a response that is not JSON", async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 502, data: "Bad Gateway" }));
  const render = createRender({ token: "rt", serviceId: "srv-1", fetchImpl });
  await assert.rejects(render.getService(), /502.*Bad Gateway/);
});
