import { randomBytes, randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { authResponseRpc, type AuthPrompt } from "../shared/auth.ts";
import type { JobTicket } from "../shared/jobs.ts";
import { GitProcess, redactGitDiagnostic } from "./git-process.ts";
import { JobService } from "./jobs.ts";

export interface AuthOptions {
  attachTimeoutMs?: number;
  promptTimeoutMs?: number;
  operationTimeoutMs?: number;
}
export interface AuthSession {
  gitProcess: GitProcess;
  signal: AbortSignal;
  /** Private runtime files only. Never expose this directory or its IPC environment over RPC. */
  directory: string;
  close(): Promise<void>;
}

export class AuthError extends Error {
  constructor(readonly code: "UNAVAILABLE" | "INVALID_RESPONSE" | "EXPIRED" | "DISCONNECTED" | "CANCELLED", message: string) { super(message); this.name = "AuthError"; }
}

interface PendingPrompt {
  id: string;
  kind: AuthPrompt["kind"];
  expiresAt: number;
  resolve(answer: string): void;
  reject(error: Error): void;
}
interface Session extends AuthSession {
  ticket: JobTicket;
  capabilityHash: Buffer;
  server: Server;
  sockets: Set<Socket>;
  pending?: PendingPrompt;
  tail: Promise<void>;
  ownerAttached: boolean;
  stopObserving?: () => void;
  stopSignal?: () => void;
  closed: boolean;
  closing?: Promise<void>;
}

const helperSource = String.raw`const net = require("node:net");
let completed = false;
let received = "";
const fail = () => {
  if (completed) return;
  completed = true;
  process.stderr.write("GitTree authentication was not completed in the current client.\n");
  process.exit(1);
};
const timer = setTimeout(fail, Math.min(600000, Number(process.env.GITTREE_ASKPASS_TIMEOUT) || 65000));
const socket = net.createConnection(process.env.GITTREE_ASKPASS_SOCKET || "");
socket.setEncoding("utf8");
socket.on("error", fail);
socket.on("connect", () => socket.write(JSON.stringify({ cap: process.env.GITTREE_ASKPASS_CAP || "", prompt: process.argv.slice(2).join(" "), transport: process.env.GITTREE_ASKPASS_TYPE, sshPrompt: process.env.GITTREE_ASKPASS_TYPE === "ssh" ? process.env.SSH_ASKPASS_PROMPT || null : null }) + "\n"));
socket.on("data", chunk => {
  received += chunk;
  if (Buffer.byteLength(received) > 32768) return fail();
  const end = received.indexOf("\n");
  if (end < 0 || completed) return;
  try {
    const reply = JSON.parse(received.slice(0, end));
    if (!reply.ok || typeof reply.answer !== "string" || /[\r\n\0]/.test(reply.answer)) {
      if (typeof reply.error === "string") process.stderr.write("GitTree authentication: " + reply.error + "\n");
      return fail();
    }
    completed = true;
    clearTimeout(timer);
    socket.end();
    const answer = reply.answer;
    received = "";
    process.stdout.write(answer + "\n", () => process.exit(0));
  } catch { fail(); }
});
socket.on("close", () => { if (!completed) fail(); });
`;

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const hash = (value: string) => createHash("sha256").update(value).digest();
const closedError = () => new AuthError("UNAVAILABLE", "Authentication session is unavailable. Retry the operation from its current client.");

function duration(value: number | undefined, fallback: number, name: string) {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result <= 0 || result > 600_000) throw new Error(`${name} must be between 1 and 600000 milliseconds.`);
  return result;
}

function promptKind(message: string, transport: "git" | "ssh", hint: "confirm" | "none" | null): AuthPrompt["kind"] {
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  // Independent parser for the pinned OpenSSH 9.9 sshconnect.c contract. An
  // SSH-specific launcher plus complete target/algorithm/SHA256/confirmation
  // framing is required; a keyword alone never creates a trust-approval UI.
  const hostKey = (lines.length === 3 || lines.length === 4) &&
    /^The authenticity of host '[^'\x00-\x1f]{1,512}' can't be established\.$/.test(lines[0]!) &&
    /^(?:ED25519|ECDSA|RSA|DSA|ED25519-SK|ECDSA-SK) key fingerprint is SHA256:[A-Za-z0-9+/]{43}\.$/.test(lines[1]!) &&
    (lines.length === 3 || lines[2] === "This key is not known by any other names.") &&
    /^Are you sure you want to continue connecting \(yes\/no\/\[fingerprint\]\)\? *$/.test(lines.at(-1)!);
  if (transport === "ssh" && hostKey && hint !== "none") return "confirm";
  if (hint || /authenticity of host|continue connecting|yes\/no|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(message)) {
    throw new AuthError("UNAVAILABLE", "This SSH confirmation is not a verified complete host-key prompt. Verify its host and fingerprint on the daemon and retry with trusted known_hosts.");
  }
  if (/passphrase/i.test(message)) return "passphrase";
  if (/password|\bpin\b|verification code|one.time|\botp\b|authentication code|security code|two.factor/i.test(message)) return "password";
  if (/username|user name|login/i.test(message)) return "username";
  if (transport === "ssh") throw new AuthError("UNAVAILABLE", "This SSH challenge has an unverified type or localized format. Authenticate on the daemon and retry; the plugin will not infer a trust approval.");
  // Unknown prompts are secure text inputs, never an inferred host-key approval.
  return "text";
}

export class AuthBroker {
  private readonly sessions = new Map<string, Session>();
  private readonly creations = new Set<Promise<AuthSession>>();
  private readonly initializing = new Set<string>();
  private readonly attachTimeoutMs: number;
  private readonly promptTimeoutMs: number;
  private readonly operationTimeoutMs: number;
  private closed = false;

  constructor(private readonly jobs: JobService, options: AuthOptions = {}) {
    this.attachTimeoutMs = duration(options.attachTimeoutMs, 3_000, "attachTimeoutMs");
    this.promptTimeoutMs = duration(options.promptTimeoutMs, 60_000, "promptTimeoutMs");
    this.operationTimeoutMs = duration(options.operationTimeoutMs, 600_000, "operationTimeoutMs");
  }

  async createAuthSession(ticket: JobTicket, signal: AbortSignal): Promise<AuthSession> {
    if (process.platform === "win32") throw new AuthError("UNAVAILABLE", "The current-client authentication bridge requires verified POSIX socket permissions. Windows named-pipe authentication has not been verified; configure a daemon credential helper or SSH agent.");
    if (this.closed || signal.aborted || this.jobs.get(ticket).status !== "running" || this.sessions.has(ticket.id) || this.initializing.has(ticket.id)) throw closedError();
    this.initializing.add(ticket.id);
    const creation = this.initialize(ticket, signal);
    this.creations.add(creation);
    try { return await creation; }
    finally { this.creations.delete(creation); this.initializing.delete(ticket.id); }
  }

  respond(ticket: JobTicket, promptId: string, answer: string | null): { accepted: true } {
    const job = this.jobs.get(ticket);
    const session = this.sessions.get(ticket.id);
    const pending = session?.pending;
    if (job.status !== "running" || job.cancelRequested || !this.jobs.isObserved(ticket) || !session || session.closed || !pending || pending.id !== promptId || pending.expiresAt <= Date.now()) throw new AuthError("INVALID_RESPONSE", "Authentication prompt expired, was cancelled, or belongs to another operation.");
    if (answer !== null && (Buffer.byteLength(answer) > 8192 || /[\r\n\0]/.test(answer))) throw new AuthError("INVALID_RESPONSE", "Authentication answers must be a single line within the supported size.");
    if (pending.kind === "confirm" && answer !== null && answer !== "yes" && answer !== "no") throw new AuthError("INVALID_RESPONSE", "Explicitly accept or reject this verified SSH host-key confirmation.");
    session.pending = undefined;
    this.jobs.setPrompt(ticket, null);
    if (answer === null) {
      this.jobs.cancel(ticket);
      pending.reject(new AuthError("CANCELLED", "Authentication was cancelled by the current client."));
    } else {
      // Register before the answer can reach Git or a credential helper's diagnostics.
      if (pending.kind !== "confirm") {
        session.gitProcess.addSecret(answer);
        this.jobs.addSecret(ticket, answer);
      }
      pending.resolve(answer);
    }
    return { accepted: true };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.allSettled([...this.sessions.values()].map(session => this.closeSession(session, closedError())));
    await Promise.allSettled([...this.creations]);
  }

  private async initialize(ticket: JobTicket, operationSignal: AbortSignal): Promise<AuthSession> {
    const directory = await mkdtemp(join(process.env.GITTREE_AUTH_TMPDIR ?? "/tmp", "gt-auth-"));
    const socketPath = join(directory, "ipc.sock");
    const capability = randomBytes(32).toString("base64url");
    const lifetime = AbortSignal.any([operationSignal, AbortSignal.timeout(this.operationTimeoutMs)]);
    let session: Session | undefined;
    let server: Server | undefined;
    try {
      await chmod(directory, 0o700);
      const helperPath = join(directory, "helper.cjs");
      const launcher = join(directory, "askpass");
      await writeFile(helperPath, helperSource, { mode: 0o600 });
      const sshLauncher = join(directory, "ssh-askpass");
      const launch = (transport: "git" | "ssh") => `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexport GITTREE_ASKPASS_TYPE=${transport}\n${transport === "git" ? "unset SSH_ASKPASS_PROMPT\n" : ""}exec ${shellQuote(process.execPath)} ${shellQuote(helperPath)} "$@"\n`;
      await writeFile(launcher, launch("git"), { mode: 0o700 });
      await writeFile(sshLauncher, launch("ssh"), { mode: 0o700 });
      const gitProcess = new GitProcess({ interactiveAskpass: true, timeoutMs: this.operationTimeoutMs, env: {
        GIT_ASKPASS: launcher, SSH_ASKPASS: sshLauncher,
        GITTREE_ASKPASS_SOCKET: socketPath, GITTREE_ASKPASS_CAP: capability,
        GITTREE_ASKPASS_TIMEOUT: String(this.operationTimeoutMs),
      } });
      gitProcess.addSecret(capability);
      server = createServer(socket => {
        if (!session || session.closed || session.sockets.size >= 8) { socket.destroy(); return; }
        const current = session;
        current.sockets.add(socket);
        socket.setEncoding("utf8");
        let incoming = "";
        let handled = false;
        socket.setTimeout(5_000, () => socket.destroy());
        socket.on("error", () => {});
        socket.on("close", () => current.sockets.delete(socket));
        socket.on("data", (chunk: string) => {
          if (handled) { socket.destroy(); return; }
          incoming += chunk;
          if (Buffer.byteLength(incoming) > 8192) { socket.destroy(); return; }
          const end = incoming.indexOf("\n");
          if (end < 0) return;
          handled = true;
          socket.setTimeout(0);
          try {
            const request: unknown = JSON.parse(incoming.slice(0, end));
            incoming = "";
            if (!request || typeof request !== "object" || !("cap" in request) || typeof request.cap !== "string" || !timingSafeEqual(hash(request.cap), current.capabilityHash) || !("prompt" in request) || typeof request.prompt !== "string" || Buffer.byteLength(request.prompt) > 4096 || !("transport" in request) || request.transport !== "git" && request.transport !== "ssh" || !("sshPrompt" in request) || request.sshPrompt !== null && request.sshPrompt !== "confirm" && request.sshPrompt !== "none") { socket.destroy(); return; }
            void this.ask(current, request.prompt, socket, request.transport, request.sshPrompt).then(answer => {
              if (!current.closed && !current.signal.aborted && !socket.destroyed) socket.end(JSON.stringify({ ok: true, answer }) + "\n");
            }, error => {
              if (!socket.destroyed) socket.end(JSON.stringify({ ok: false, error: error instanceof AuthError ? error.message : "Authentication could not be completed in the current client." }) + "\n");
            });
          } catch { socket.destroy(); }
        });
      });
      server.on("error", () => { if (session) void this.closeSession(session, new AuthError("UNAVAILABLE", "The local authentication channel failed.")); });
      await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(socketPath, resolve); });
      await chmod(socketPath, 0o600);
      session = { directory, gitProcess, signal: lifetime, ticket, server, sockets: new Set(), capabilityHash: hash(capability), tail: Promise.resolve(), ownerAttached: false, closed: false, close: () => this.closeSession(session!, closedError()) };
      if (this.closed || lifetime.aborted) throw closedError();
      this.sessions.set(ticket.id, session);
      const current = session;
      current.stopObserving = this.jobs.onObservers(ticket, count => {
        if (count > 0) current.ownerAttached = true;
        else if (current.ownerAttached) void this.closeSession(current, new AuthError("DISCONNECTED", "The initiating client's authentication subscription disconnected. Retry from that client."));
      });
      const abort = () => { void this.closeSession(current, new AuthError("CANCELLED", current.signal.reason?.name === "TimeoutError" ? "The authentication session timed out." : "The operation was cancelled.")); };
      lifetime.addEventListener("abort", abort, { once: true });
      current.stopSignal = () => lifetime.removeEventListener("abort", abort);
      return current;
    } catch (error) {
      if (session) await this.closeSession(session, closedError());
      else {
        if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); });
        await rm(directory, { recursive: true, force: true });
      }
      throw error;
    }
  }

  private async waitForOwner(session: Session, signal: AbortSignal): Promise<void> {
    if (this.jobs.isObserved(session.ticket)) return;
    await new Promise<void>((resolve, reject) => {
      let stop = () => {};
      const cleanup = () => { clearTimeout(timer); stop(); signal.removeEventListener("abort", abort); };
      const abort = () => { cleanup(); reject(closedError()); };
      const timer = setTimeout(() => { cleanup(); reject(new AuthError("UNAVAILABLE", "No active initiating client attached for authentication. Reopen the operation in that client.")); }, this.attachTimeoutMs);
      signal.addEventListener("abort", abort, { once: true });
      stop = this.jobs.onObservers(session.ticket, count => { if (count > 0) { cleanup(); resolve(); } });
      if (signal.aborted) abort();
    });
  }

  private async ask(session: Session, message: string, socket: Socket, transport: "git" | "ssh", hint: "confirm" | "none" | null): Promise<string> {
    let release!: () => void;
    const previous = session.tail;
    session.tail = new Promise<void>(resolve => { release = resolve; });
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    socket.once("close", onClose);
    const signal = AbortSignal.any([session.signal, disconnected.signal]);
    try {
      await previous;
      if (session.closed || signal.aborted) throw closedError();
      await this.waitForOwner(session, signal);
      if (session.closed || signal.aborted) throw closedError();
      const kind = promptKind(message, transport, hint);
      return await new Promise<string>((resolve, reject) => {
        const id = randomUUID();
        const expiresAt = Date.now() + this.promptTimeoutMs;
        const cleanup = () => {
          clearTimeout(timer); signal.removeEventListener("abort", abort);
          if (session.pending?.id === id) {
            session.pending = undefined;
            try { this.jobs.setPrompt(session.ticket, null); } catch { /* job already ended */ }
          }
        };
        const abort = () => { cleanup(); reject(new AuthError("CANCELLED", "Authentication was cancelled or its helper disconnected.")); };
        const timer = setTimeout(() => { cleanup(); reject(new AuthError("EXPIRED", "The current-client authentication prompt expired without a response.")); }, this.promptTimeoutMs);
        session.pending = { id, kind, expiresAt, resolve: answer => { cleanup(); resolve(answer); }, reject: error => { cleanup(); reject(error); } };
        signal.addEventListener("abort", abort, { once: true });
        this.jobs.setPrompt(session.ticket, { id, expiresAt, kind, message: redactGitDiagnostic(message), transport, sshPrompt: hint });
        if (signal.aborted) abort();
      });
    } finally { socket.removeListener("close", onClose); release(); }
  }

  private closeSession(session: Session, reason: Error): Promise<void> {
    if (session.closing) return session.closing;
    session.closed = true;
    this.sessions.delete(session.ticket.id);
    session.stopObserving?.();
    session.stopSignal?.();
    session.pending?.reject(reason);
    try { this.jobs.setPrompt(session.ticket, null); } catch { /* job already ended */ }
    session.gitProcess.disableAskpass();
    for (const socket of session.sockets) {
      if (!socket.destroyed) { socket.end(JSON.stringify({ ok: false, error: reason.message }) + "\n"); socket.destroySoon(); }
    }
    session.closing = (async () => {
      await new Promise<void>(resolve => session.server.close(() => resolve()));
      await rm(session.directory, { recursive: true, force: true });
      session.sockets.clear();
    })();
    return session.closing;
  }
}

export function registerAuthHandlers(server: PluginServerContext, broker: AuthBroker): () => Promise<void> {
  server.handle(authResponseRpc, async ({ ticket, promptId, answer }) => broker.respond(ticket, promptId, answer));
  return () => broker.close();
}
