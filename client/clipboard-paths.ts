/** The roots are canonical paths from the daemon. Git reports entries using slash separators. */
export function clipboardPaths(workspace: string, repository: string, path: string) {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(repository);
  const separator = windows ? "\\" : "/";
  const normalizeRoot = (root: string) => windows ? root.replaceAll("/", "\\") : root;
  const base = normalizeRoot(repository);
  const absolute = base + (base.endsWith(separator) ? "" : separator) + path.replaceAll("/", separator);
  const from = normalizeRoot(workspace).split(separator).filter(Boolean);
  const to = absolute.split(separator).filter(Boolean);
  const comparable = (part: string) => windows ? part.toLowerCase() : part;
  let common = 0;
  while (common < from.length && common < to.length && comparable(from[common]) === comparable(to[common])) common++;
  const relative = [...Array(from.length - common).fill(".."), ...to.slice(common)].join(separator) || ".";
  return { absolute, relative: path.endsWith("/") ? relative + separator : relative };
}
