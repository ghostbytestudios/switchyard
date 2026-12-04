import { createClient } from "./http.mjs";

export function createNetlify({ token, siteId, fetchImpl }) {
  const request = createClient({ root: "https://api.netlify.com/api/v1", token, fetchImpl });
  const site = `/sites/${encodeURIComponent(siteId)}`;
  return {
    getSite: () => request("GET", site),
    listDeploys: () => request("GET", `${site}/deploys?per_page=100`),
    restore: (deployId) => request("POST", `${site}/deploys/${deployId}/restore`),
  };
}
