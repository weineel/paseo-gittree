export interface SectionSize { id: string; expanded: boolean; desired?: number }

/** Saved desired sizes never change when a small window temporarily compresses them. */
export function fitSections(height: number, header: number, separator: number, sections: readonly SectionSize[]) {
  const room = Math.max(0, height - header * sections.length - separator * Math.max(0, sections.length - 1));
  const expanded = sections.filter(section => section.expanded);
  const preferred = sections.map(section => !section.expanded ? 0 : Math.max(0, (section.desired ?? (section.id === "changes" ? Math.max(120, room - expanded.filter(value => value.id !== "changes").reduce((sum, value) => sum + (value.desired ?? (value.id === "repositories" ? 130 : 240)), 0)) : section.id === "repositories" ? 130 : 240)) - header));
  const total = preferred.reduce((sum, value) => sum + value, 0);
  const fill = sections.findIndex(section => section.id === "changes" && section.expanded);
  if (total < room && fill >= 0) preferred[fill] += room - total;
  return sections.map((section, index) => ({ ...section, height: header + (total > room ? preferred[index] * room / Math.max(1, total) : preferred[index]) }));
}
export function resizeSections(sizes: readonly number[], expanded: readonly boolean[], index: number, delta: number, header: number) {
  const next = [...sizes];
  const following = expanded.findIndex((value, position) => position > index && value);
  if (!expanded[index] || following < 0) return next;
  const floor = header + Math.min(60, Math.max(0, (sizes[index] + sizes[following] - 2 * header) / 4));
  const change = Math.max(floor - sizes[index], Math.min(delta, sizes[following] - floor));
  next[index] += change; next[following] -= change;
  return next;
}

/** A boundary can move only when its two expanded neighbours have content space. */
export function canResizeSections(sizes: readonly number[], expanded: readonly boolean[], index: number, header: number) {
  const following = expanded.findIndex((value, position) => position > index && value);
  return expanded[index] && following >= 0 && sizes[index] + sizes[following] > 2 * header;
}
