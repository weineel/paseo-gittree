import type { Page } from "@playwright/test";

/** Correlate host traffic to filesystem writes and painted feedback using wall time.
 * Only protocol method names, timestamps and sizes leave the private fixture. */
export function observeRefreshTraffic(page: Page) {
  const trace: { time: number; type: string; method: string; bytes: number; durationMs?: number; sequence?: number; scanned?: number; phase?: string; eventBytes?: number; repositoryIds?: string[] }[] = [];
  page.on("websocket", socket => {
    const requests = new Map<string, { method: string; time: number }>();
    const subscriptions = new Map<string, string>();
    const inspect = (data: string | Buffer) => {
      const bytes = Buffer.byteLength(data);
      const visit = (value: unknown, depth: number) => {
        if (!value || depth > 9) return;
        if (typeof value === "string" && /^[\[{]/.test(value)) {
          try { visit(JSON.parse(value), depth + 1); } catch { /* host transport also carries plain text */ }
        } else if (Array.isArray(value)) value.forEach(child => visit(child, depth + 1));
        else if (typeof value === "object") {
          const item = value as Record<string, unknown>;
          const type = String(item.type);
          if (type.startsWith("plugin.rpc.")) {
            const time = Date.now();
            const payload = item.payload as { requestId?: string; subscriptionId?: string; event?: { sequence?: number; scannedDirectories?: number; phase?: string; repositories?: { id: string }[] } } | undefined;
            if (typeof item.requestId === "string" && typeof item.method === "string" && /^[a-z.]+$/i.test(item.method)) {
              requests.set(item.requestId, { method: item.method, time });
              trace.push({ time, type, method: item.method, bytes });
            } else if (payload) {
              const request = requests.get(payload.requestId ?? "");
              const method = request?.method ?? subscriptions.get(payload.subscriptionId ?? "");
              if (method) {
                if (type === "plugin.rpc.subscribe.response" && payload.subscriptionId) subscriptions.set(payload.subscriptionId, method);
                const event = method === "workspace.watch" ? payload.event : undefined;
                trace.push({ time, type, method, bytes, ...(request ? { durationMs: time - request.time } : {}),
                  ...(event ? { sequence: event.sequence, scanned: event.scannedDirectories, phase: event.phase,
                    eventBytes: Buffer.byteLength(JSON.stringify(event)), repositoryIds: event.repositories?.map(tree => tree.id) } : {}) });
                if (request && payload.requestId) requests.delete(payload.requestId);
              }
            }
            return;
          }
          Object.values(item).forEach(child => visit(child, depth + 1));
        }
      };
      try { visit(JSON.parse(data.toString()), 0); } catch { /* binary or non-RPC frame */ }
    };
    socket.on("framesent", frame => inspect(frame.payload));
    socket.on("framereceived", frame => inspect(frame.payload));
  });
  return trace;
}
