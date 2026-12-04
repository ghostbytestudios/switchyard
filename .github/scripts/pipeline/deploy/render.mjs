import { createClient } from "./http.mjs";

export function createRender({ token, serviceId, fetchImpl }) {
  const request = createClient({ root: "https://api.render.com/v1", token, fetchImpl });
  const service = `/services/${encodeURIComponent(serviceId)}`;
  return {
    getService: () => request("GET", service),
    async listDeploys() {
      const items = await request("GET", `${service}/deploys?limit=50`);
      return items.map((item) => item.deploy ?? item);
    },
    async createDeploy(commitId) {
      const data = await request("POST", `${service}/deploys`, { commitId });
      return data?.deploy ?? data;
    },
    rollback: (deployId) => request("POST", `${service}/rollback`, { deployId }),
  };
}
