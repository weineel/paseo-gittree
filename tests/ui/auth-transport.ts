import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";
import { promisify } from "node:util";
import { fixtureGitEnvironment, gitInFixture, type UiHostFixture } from "./host-helpers.ts";

const execute = promisify(execFile);

/** A real TLS Git smart-HTTP endpoint. Credentials stay in this process only. */
export async function createAuthenticatedGitTransport(fixture: UiHostFixture, name = "authenticated-git-transport") {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("The private TLS fixture needs a literal directory name.");
  const directory = join(fixture.root, name);
  await mkdir(directory, { mode: 0o700 });
  const key = join(directory, "tls-private.key");
  const certificate = join(directory, "tls-ca.crt");
  await execute("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", certificate, "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-days", "1"], { timeout: 10_000 });
  await chmod(key, 0o600);
  const remote = join(directory, "remote.git");
  await gitInFixture(fixture, directory, "init", "--quiet", "--bare", "--initial-branch=main", "--template=", remote);
  const hooks = join(remote, "ui-empty-hooks");
  await mkdir(hooks);
  await gitInFixture(fixture, remote, "config", "core.hooksPath", hooks);
  await gitInFixture(fixture, remote, "config", "http.receivepack", "true");
  const backend = join((await gitInFixture(fixture, directory, "--exec-path")).trim(), "git-http-backend");
  const username = `ui-${randomBytes(12).toString("hex")}`;
  const password = randomBytes(32).toString("base64url");
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const children = new Set<ChildProcess>();
  const counts = { challenges: 0, authenticated: 0, backendErrors: 0 };
  const server = createServer({ key: await readFile(key), cert: await readFile(certificate) }, (request, response) => {
    void (async () => {
      if (request.headers.authorization !== authorization) {
        counts.challenges++;
        request.resume();
        response.writeHead(401, { "WWW-Authenticate": "Basic realm=GitTree UI fixture" });
        response.end("Authentication required");
        return;
      }
      counts.authenticated++;
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) throw new Error("Controlled Git request exceeded its fixture limit.");
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const url = new URL(request.url ?? "/", "https://127.0.0.1");
      const child = spawn(backend, [], { env: {
        ...fixtureGitEnvironment(), GIT_PROJECT_ROOT: directory, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method ?? "GET", CONTENT_TYPE: String(request.headers["content-type"] ?? ""),
        CONTENT_LENGTH: String(body.length), REMOTE_USER: username, REMOTE_ADDR: "127.0.0.1", HTTP_GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
      }, stdio: ["pipe", "pipe", "pipe"] });
      children.add(child);
      const output: Buffer[] = [];
      let size = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) child.kill();
        else output.push(chunk);
      });
      child.stderr.resume();
      child.stdin.on("error", () => {});
      child.stdin.end(body);
      try {
        await new Promise<void>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", code => code === 0 ? resolve() : reject(new Error("Controlled Git backend failed.")));
        });
      } finally { children.delete(child); }
      const raw = Buffer.concat(output);
      const separator = raw.indexOf("\r\n\r\n");
      if (separator < 0) throw new Error("Controlled Git backend omitted its CGI headers.");
      for (const line of raw.subarray(0, separator).toString().split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon < 1) continue;
        const name = line.slice(0, colon), value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === "status") response.statusCode = Number(value.split(" ")[0]);
        else response.setHeader(name, value);
      }
      response.end(raw.subarray(separator + 4));
    })().catch(() => {
      counts.backendErrors++;
      if (!response.headersSent) response.statusCode = 500;
      response.end("Controlled fixture backend failure");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The private Git TLS fixture has no TCP port.");
  const needles = [username, password, authorization, Buffer.from(`${username}:${password}`).toString("base64")].map(value => Buffer.from(value));
  return {
    remote, certificate, url: `https://127.0.0.1:${address.port}/remote.git`, counts,
    // Only use these with native browser input; never put them in assertions or artifacts.
    username: () => username, password: () => password,
    containsCredential(value: string | Buffer) { const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value); return needles.some(needle => bytes.includes(needle)); },
    async inspectHomeForCredentials() {
      let files = 0, leaked = false;
      const visit = async (path: string) => {
        const stat = await lstat(path);
        if (stat.isSymbolicLink()) return;
        if (stat.isDirectory()) { for (const entry of await readdir(path)) await visit(join(path, entry)); }
        else if (stat.isFile()) { files++; const bytes = await readFile(path); if (needles.some(needle => bytes.includes(needle))) leaked = true; }
      };
      await visit(fixture.home);
      return { files, leaked };
    },
    async close() {
      for (const child of children) child.kill();
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
      await rm(key, { force: true });
    },
  };
}
