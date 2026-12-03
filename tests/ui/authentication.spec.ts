import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAuthenticatedGitTransport } from "./auth-transport.ts";
import { loadFixture } from "./fixture.ts";
import { closeWorkflowMenu, createUiRepository, gitInFixture, openRealGitTree, openWorkflowMenu, selectUiRepository } from "./host-helpers.ts";

test("real trusted TLS Git publish authenticates only its owner and leaves no persisted credentials", async ({ page, browser }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "auth-ui");
  const transport = await createAuthenticatedGitTransport(fixture);
  const observerContext = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const observer = await observerContext.newPage();
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const completed: string[] = [];
  const step = async (name: string, work: () => Promise<void>) => { console.log(`Authentication step: ${name}`); await test.step(name, work); completed.push(name); };
  const auth = page.getByTestId("gittree-auth-prompt");
  const answer = auth.getByTestId("gittree-auth-answer");
  const workflow = page.getByTestId(`gittree-workflow-${repository.id}`);
  const review = page.getByTestId(`gittree-workflow-review-${repository.id}`);
  const ownerKinds = new Set<string>();
  const observerKinds = new Set<string>();
  let ownerReceivedCredential = false, observerReceivedCredential = false, ownerFrames = 0, observerFrames = 0;
  let homeInspection: { files: number; leaked: boolean } | null = null;
  let expected = "";

  // Inspect frames in memory only. Never attach raw frames, answers, capabilities,
  // full-page DOM, traces or a screenshot of a live authentication prompt.
  const observeWire = (target: Page, kinds: Set<string>, owner: boolean) => {
    target.on("websocket", socket => socket.on("framereceived", frame => {
      if (owner) ownerFrames++; else observerFrames++;
      const raw = typeof frame.payload === "string" ? frame.payload : frame.payload.toString();
      if (transport.containsCredential(raw)) { if (owner) ownerReceivedCredential = true; else observerReceivedCredential = true; }
      const visit = (value: unknown, depth: number) => {
        if (depth > 12 || value === null) return;
        if (typeof value === "string" && /^[\[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch {} }
        else if (Array.isArray(value)) value.forEach(item => visit(item, depth + 1));
        else if (typeof value === "object") {
          const record = value as Record<string, unknown>;
          if (record.authPrompt && typeof record.authPrompt === "object") {
            const kind = (record.authPrompt as Record<string, unknown>).kind;
            if (typeof kind === "string") kinds.add(kind);
          }
          for (const item of Object.values(record)) visit(item, depth + 1);
        }
      };
      try { visit(JSON.parse(raw), 0); } catch { /* Binary host streams are unrelated to this JSON job contract. */ }
    }));
  };
  observeWire(page, ownerKinds, true);
  observeWire(observer, observerKinds, false);

  // Native browser text input avoids putting a controlled credential in a
  // Playwright locator action's failure log or an assertion's expected value.
  const enterAnswer = async (value: string) => {
    await answer.focus();
    const nativeInput = await page.context().newCDPSession(page);
    try { await nativeInput.send("Input.insertText", { text: value }); }
    finally { await nativeInput.detach(); }
    expect(await answer.evaluate((node: HTMLInputElement) => node.value.length)).toBe(value.length);
    await auth.getByRole("button", { name: "Submit authentication answer", exact: true }).click();
  };
  const publish = async () => {
    const menu = await openWorkflowMenu(page, repository.id, "Remote operations");
    await menu.getByRole("button", { name: "Publish branch…", exact: true }).click();
    await review.getByRole("button", { name: "Confirm operation", exact: true }).click();
    await expect(auth).toBeVisible();
  };

  try {
    await step("configures a real CA-trusted HTTPS remote and an independent observer client", async () => {
      expect(/^(1|true|yes|on)$/i.test(process.env.GIT_SSL_NO_VERIFY ?? "")).toBe(false);
      await writeFile(join(repository.path, "content.txt"), "UI_TLS_AUTHENTICATED_PUBLISH\n");
      await git("add", "--", "content.txt");
      await git("commit", "--quiet", "--message", "Authentication UI fixture");
      expected = (await git("rev-parse", "HEAD")).trim();
      await git("config", "http.sslCAInfo", transport.certificate);
      await git("config", "http.sslVerify", "true");
      // An empty local helper resets inherited helpers; this case has no
      // credential store and cannot write to the user's real helper.
      await git("config", "credential.helper", "");
      await git("remote", "add", "tls-fixture", transport.url);
      expect((await git("config", "--get", "http.sslVerify")).trim()).toBe("true");
      expect(await git("config", "--get", "credential.helper")).toBe("\n");
      await openRealGitTree(page, fixture);
      await selectUiRepository(page, repository);
      await openRealGitTree(observer, fixture);
      await selectUiRepository(observer, repository);
      const menu = await openWorkflowMenu(page, repository.id, "Remote operations");
      await menu.getByRole("radio", { name: "tls-fixture", exact: true }).click();
      await closeWorkflowMenu(page, repository.id);
    });

    await step("cancels authentication and the actual Git operation without publishing a ref", async () => {
      await publish();
      await expect(answer).toHaveJSProperty("type", "text");
      await expect(observer.getByTestId("gittree-auth-prompt")).toHaveCount(0);
      await auth.getByRole("button", { name: "Cancel authentication and operation", exact: true }).click();
      await expect(auth).toHaveCount(0);
      await expect(workflow.getByRole("button", { name: "Cancel Git operation", exact: true })).toHaveCount(0);
      await expect(workflow.getByRole("button", { name: "Publish", exact: true })).toBeEnabled();
      expect(await gitInFixture(fixture, transport.remote, "for-each-ref", "--format=%(refname)")).toBe("");
    });

    await step("username then masked password are delivered only to the initiating browser context", async () => {
      await publish();
      await expect(answer).toHaveJSProperty("type", "text");
      await expect(observer.getByTestId("gittree-auth-prompt")).toHaveCount(0);
      await enterAnswer(transport.username());
      await expect(answer).toHaveAttribute("type", "password");
      expect(await answer.evaluate((node: HTMLInputElement) => node.value.length)).toBe(0);
      await expect(observer.getByTestId("gittree-auth-prompt")).toHaveCount(0);
      await enterAnswer(transport.password());
      await expect(auth).toHaveCount(0);
      await expect.poll(async () => (await gitInFixture(fixture, transport.remote, "for-each-ref", "--format=%(objectname)", "refs/heads/main")).trim()).toBe(expected);
      await expectWorkflowCompleted(page, workflow, repository.path);
      expect((await git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")).trim()).toBe("tls-fixture/main");
      expect(transport.counts.challenges > 0 && transport.counts.authenticated > 0).toBe(true);
      expect(transport.counts.backendErrors).toBe(0);
      expect(ownerFrames > 0 && observerFrames > 0).toBe(true);
      expect([...ownerKinds].sort()).toEqual(["password", "username"]);
      expect([...observerKinds]).toEqual([]);
      expect(ownerReceivedCredential).toBe(false);
      expect(observerReceivedCredential).toBe(false);
    });

    await step("plugin settings and daemon logs contain no controlled credential", async () => {
      homeInspection = await transport.inspectHomeForCredentials();
      expect(homeInspection.files > 0).toBe(true);
      expect(homeInspection.leaked).toBe(false);
      // Reload the observer to also inspect its real host replay stream after
      // auth.respond. The existing second connection alone would miss replay.
      await observer.reload({ waitUntil: "domcontentloaded" });
      await expect(observer.getByTestId("gittree-panel")).toBeVisible();
      await expect(observer.getByTestId("gittree-auth-prompt")).toHaveCount(0);
      expect([...observerKinds]).toEqual([]);
      expect(observerReceivedCredential).toBe(false);
    });
  } finally {
    await observerContext.close();
    await transport.close();
    await writeFile(join(fixture.output, "authentication-ui-summary.json"), JSON.stringify({
      completed, repository: repository.path, sourceFingerprint: fixture.sourceFingerprint,
      hostVersion: fixture.daemonVersion, browser: browser.version(),
      tls: { verified: true, ca: transport.certificate, transport: "real Node HTTPS + git-http-backend", credentialsStoredByHelper: false },
      remoteMainOid: (await gitInFixture(fixture, transport.remote, "for-each-ref", "--format=%(objectname)", "refs/heads/main")).trim(),
      transportCounts: transport.counts, ownerKinds: [...ownerKinds], observerKinds: [...observerKinds],
      ownerFrames, observerFrames, ownerReceivedCredential, observerReceivedCredential, homeInspection,
      coverage: "Real Paseo Web clients and real Git TLS transport; no mocked RPC or physical-device claim. Controlled answers and raw network frames stayed in memory; TLS private key was removed.",
    }, null, 2), { mode: 0o600 });
  }
});
