import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const [transcript, release] = process.argv.slice(2);
const write = payload => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
const metadata = {
  models: { currentModelId: "fixture", availableModels: [{ modelId: "fixture", name: "Fixture" }] },
  modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
};

const input = createInterface({ input: process.stdin });
let closed = false;
input.once("close", () => { closed = true; });
input.on("line", async line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  try {
    switch (method) {
      case "initialize":
        write({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [], agentInfo: { name: "gittree-fixture", version: "1.0.0" } } });
        break;
      case "session/new":
        write({ id, result: { sessionId: randomUUID(), ...metadata } });
        break;
      case "session/load":
        write({ id, result: metadata });
        break;
      case "session/set_mode":
      case "session/set_model":
      case "session/close":
        write({ id, result: {} });
        break;
      case "session/prompt": {
        const text = params.prompt.filter(part => part.type === "text").map(part => part.text).join("\n");
        await appendFile(transcript, `${JSON.stringify({ sessionId: params.sessionId, text })}\n`);
        if (text === "Hold the fixture turn") {
          const deadline = Date.now() + 90_000;
          while (!closed && !existsSync(release) && Date.now() < deadline) await delay(25);
          if (closed) return;
        }
        write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fixture reply" } } } });
        write({ id, result: { stopReason: "end_turn" } });
        break;
      }
      default:
        write({ id, error: { code: -32601, message: `Unknown fixture method ${method}` } });
    }
  } catch (error) {
    write({ id, error: { code: -32603, message: String(error) } });
  }
});
