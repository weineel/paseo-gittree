import { expect, test, type Locator } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, focusPluginPanel, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

const exec = promisify(execFile);
const providerFile = fileURLToPath(new URL("./history-session-provider.mjs", import.meta.url));
const provider = "gittree-session-fixture";

function draftText(input: Locator) {
  return input.evaluate(element => element instanceof HTMLTextAreaElement ? element.value : (element as HTMLElement).innerText);
}

test("Graph appends to a selected session draft and queues an explanation without sending the draft", async ({ page }) => {
  const fixture = loadFixture();
  const area = join(fixture.root, "history-session-provider");
  const transcript = join(area, "messages.jsonl");
  const release = join(area, "release");
  const configPath = join(fixture.home, "config.json");
  const originalConfig = await readFile(configPath, "utf8");
  const config = JSON.parse(originalConfig);
  const cli = process.env.GITTREE_PASEO_CLI ?? "paseo";
  const environment: NodeJS.ProcessEnv = { ...process.env, PASEO_HOME: fixture.home };
  for (const key of ["PASEO_AGENT_ID", "PASEO_AGENT_SERVER_ID", "PASEO_HOST"]) delete environment[key];
  const command = async (...args: string[]) => JSON.parse((await exec(cli, [...args, "--home", fixture.home, "--json"], { env: environment, timeout: 30_000 })).stdout);
  const agents: string[] = [];
  const create = async (title: string, prompt: string) => {
    const result = await command("agent", "run", "--workspace", fixture.workspaceId, "--provider", provider, "--title", title, "--wait-timeout", "15s", prompt);
    const id = result.agentId ?? result.id ?? result.agent?.id;
    if (typeof id !== "string") throw new Error(`The private Paseo fixture did not return the ID of ${title}.`);
    agents.push(id);
    return id;
  };
  const messages = async (): Promise<{ sessionId: string; text: string }[]> => (await readFile(transcript, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

  const repo = await createUiRepository(fixture, "commit-menu-session");
  const git = (...args: string[]) => gitInFixture(fixture, repo.path, ...args);
  await git("commit", "-qm", "Fixture root", "--allow-empty");
  await git("switch", "-qc", "side");
  await writeFile(join(repo.path, "side.txt"), "side change\n");
  await git("add", "side.txt");
  await git("commit", "-qm", "Second parent");
  const secondParent = (await git("rev-parse", "HEAD")).trim();
  await git("switch", "-q", "main");
  await writeFile(join(repo.path, "main.txt"), "main change\n");
  await git("add", "main.txt");
  await git("commit", "-qm", "First parent");
  await git("merge", "--no-ff", "-m", "Merge fixture", "side");
  const oid = (await git("rev-parse", "HEAD")).trim();

  await mkdir(area);
  await writeFile(transcript, "");
  const attachmentPath = join(area, "keep-this-attachment.txt");
  await writeFile(attachmentPath, "Keep me in the draft.\n");
  config.agents = { ...config.agents, providers: { ...config.agents?.providers, [provider]: {
    extends: "acp", label: "GitTree Session Fixture", command: [process.execPath, providerFile, transcript, release],
  } } };
  await writeFile(configPath, JSON.stringify(config));

  try {
    const panel = await openRealGitTree(page, fixture);
    await command("daemon", "reload");
    const target = await create("Target Chat", "Initialize target chat");
    const other = await create("Other Chat", "Initialize other chat");

    // Open a real chat and leave an unsent draft with an actual host attachment.
    await page.goto(`${fixture.workspaceURL}?open=${encodeURIComponent(`agent:${target}`)}`, { waitUntil: "domcontentloaded" });
    const root = page.getByTestId("message-input-root").filter({ visible: true });
    const input = root.locator("textarea, [contenteditable='true']").filter({ visible: true });
    await expect(input).toBeEditable();
    await input.fill("Draft before Graph");
    await root.getByTestId("message-input-attach-button").click();
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByTestId("message-input-attachment-menu-item-file").click();
    await (await chooserPromise).setFiles(attachmentPath);
    const attachment = root.getByTestId("composer-file-attachment-pill");
    await expect(attachment).toContainText("keep-this-attachment.txt");

    await focusPluginPanel(page, "source-control");
    const card = await selectUiRepository(page, repo);
    await card.getByTestId(`gittree-commit-message-${repo.id}`).click();
    const row = panel.getByTestId(`gittree-history-commit-${oid}`);
    const menu = page.getByRole("menu", { name: "Commit actions" });
    const picker = page.getByTestId("gittree-history-session-picker");
    const choose = async (label: string) => {
      await row.click({ button: "right" });
      await menu.getByRole("menuitem", { name: label, exact: true }).click();
      await expect(picker).toBeVisible();
      await expect(picker.getByTestId(`gittree-history-session-${other}`)).toBeVisible();
      await picker.getByTestId(`gittree-history-session-${target}`).click();
    };

    await choose("Add to Session");
    const appended = `Draft before Graph\n\nRepository ${JSON.stringify(repo.path)}\nCommit ${oid}\nSubject "Merge fixture"`;
    await expect.poll(() => draftText(input)).toBe(appended);
    await expect(input).toBeFocused();
    await expect(attachment).toContainText("keep-this-attachment.txt");
    expect((await messages()).map(message => message.text)).toEqual(["Initialize target chat", "Initialize other chat"]);

    await command("agent", "send", target, "Hold the fixture turn", "--no-wait");
    await expect.poll(async () => (await messages()).at(-1)?.text).toBe("Hold the fixture turn");
    await focusPluginPanel(page, "source-control");
    await row.click();
    const compare = panel.getByRole("button", { name: /^Compared with parent 2/ });
    await compare.click();
    await expect(compare).toHaveAttribute("aria-pressed", "true");
    await choose("Explain Changes in Session");
    await expect(page.getByText("Explanation request submitted.", { exact: true })).toBeVisible();
    await expect(input).toBeVisible();
    expect((await messages()).at(-1)?.text).toBe("Hold the fixture turn");
    await writeFile(release, "");
    await expect.poll(async () => (await messages()).at(-1)?.text).toContain(`Commit ${oid}\nComparison base ${secondParent}`);
    const sent = (await messages()).at(-1)!;
    expect(sent.sessionId).toBe((await messages())[0]?.sessionId);
    expect(sent.text).toContain(`Repository ${JSON.stringify(repo.path)}`);
    expect(sent.text).not.toContain("Draft before Graph");
    expect(sent.text).not.toContain("keep-this-attachment.txt");
    await expect.poll(() => draftText(input)).toBe(appended);
    await expect(attachment).toContainText("keep-this-attachment.txt");
  } finally {
    await writeFile(release, "");
    await Promise.allSettled(agents.map(id => command("agent", "delete", id)));
    await writeFile(configPath, originalConfig);
    try { await command("daemon", "reload"); }
    finally { await rm(area, { recursive: true, force: true }); }
  }
});
