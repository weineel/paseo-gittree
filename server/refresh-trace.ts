/** Opt-in timing for local host acceptance. Never include paths, Git operands or RPC payloads. */
export const tracingRefresh = process.env.GITTREE_REFRESH_TRACE === "1";
export function refreshTrace(event: string, fields: Record<string, number | string>) {
  if (tracingRefresh) console.info("gittree-timing", JSON.stringify({ time: Date.now(), event, ...fields }));
}
