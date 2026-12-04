function matches(file, path) {
  return path.endsWith("/") ? file.startsWith(path) : file === path;
}

function matchesAny(file, paths) {
  return paths.some((path) => matches(file, path));
}

export function selectLanes(files, ci) {
  const names = Object.keys(ci.lanes);
  const everything = Object.fromEntries(names.map((name) => [name, true]));
  if (files === null) return everything;

  const selected = Object.fromEntries(names.map((name) => [name, false]));
  for (const file of files) {
    if (matchesAny(file, ci.all)) return everything;
    if (matchesAny(file, ci.ignore)) continue;
    if (ci.ignoreSuffixes.some((suffix) => file.endsWith(suffix))) continue;
    const hits = names.filter((name) => matchesAny(file, ci.lanes[name]));
    if (hits.length === 0) return everything;
    for (const name of hits) selected[name] = true;
  }
  return selected;
}

export function noLanes(ci) {
  return Object.fromEntries(Object.keys(ci.lanes).map((name) => [name, false]));
}

export function staleCheckApplies({ event, baseRef, baseBranch, sameRepo, draft, labels, holdLabel }) {
  if (event !== "pull_request") return false;
  if (baseRef !== baseBranch) return false;
  if (!sameRepo || draft) return false;
  return !labels.includes(holdLabel);
}
