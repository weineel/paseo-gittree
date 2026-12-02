import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createUiRepository, gitInFixture, type UiHostFixture } from "./host-helpers.ts";

/** All commits, refs and worktrees are real Git data below this run's /tmp root. */
export async function createHistoryUiFixture(fixture: UiHostFixture) {
  const repository = await createUiRepository(fixture, "history-ui");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  await writeFile(join(repository.path, "history.txt"), "HISTORY_ROOT_CONTENT\n");
  await git("add", "--", "history.txt");
  await git("commit", "--quiet", "--message", "History root fixture");
  const root = (await git("rev-parse", "HEAD")).trim();
  for (let index = 1; index <= 120; index++) await git("commit", "--quiet", "--allow-empty", "--message", `History linear ${String(index).padStart(3, "0")}`);
  await git("switch", "--quiet", "--create", "ui/history-side");
  await mkdir(join(repository.path, "bulk"));
  for (let index = 0; index < 130; index++) await writeFile(join(repository.path, "bulk", `${String(index).padStart(3, "0")}.txt`), `HISTORY_BULK_${index}\n`);
  await writeFile(join(repository.path, "side.txt"), "HISTORY_SIDE_CONTENT\n");
  await git("add", "--", "bulk", "side.txt");
  await git("commit", "--quiet", "--message", "History side with paged files");
  const side = (await git("rev-parse", "HEAD")).trim();
  await git("switch", "--quiet", "main");
  await writeFile(join(repository.path, "main.txt"), "HISTORY_MAIN_CONTENT\n");
  await git("add", "--", "main.txt");
  await git("commit", "--quiet", "--message", "History main before merge");
  const firstParent = (await git("rev-parse", "HEAD")).trim();
  await git("merge", "--quiet", "--no-ff", "ui/history-side", "--message", "History merge fixture");
  const merge = (await git("rev-parse", "HEAD")).trim();
  await git("switch", "--quiet", "--create", "ui/history-unmerged", root);
  await writeFile(join(repository.path, "unmerged.txt"), "HISTORY_UNMERGED_CONTENT\n");
  await git("add", "--", "unmerged.txt");
  await git("commit", "--quiet", "--message", "History unmerged reference");
  const unmerged = (await git("rev-parse", "HEAD")).trim();
  await git("switch", "--quiet", "main");
  await git("tag", "--annotate", "ui-history-root", "--message", "History UI annotated tag", root);
  const originalOids = (await git("rev-list", "--all")).trim().split("\n");

  const twin = await createUiRepository(fixture, "history-twin");
  await gitInFixture(fixture, twin.path, "-c", "protocol.file.allow=always", "fetch", "--quiet", "--no-tags", repository.path, merge);
  await gitInFixture(fixture, twin.path, "switch", "--quiet", "--detach", "FETCH_HEAD");
  await gitInFixture(fixture, twin.path, "switch", "--quiet", "--create", "twin/main");
  await writeFile(join(twin.path, "twin-only.txt"), "TWIN_ONLY_HISTORY_DATA\n");
  await gitInFixture(fixture, twin.path, "add", "--", "twin-only.txt");
  await gitInFixture(fixture, twin.path, "commit", "--quiet", "--message", "History twin exclusive commit");
  const twinHead = (await gitInFixture(fixture, twin.path, "rev-parse", "HEAD")).trim();
  await gitInFixture(fixture, twin.path, "branch", "ui/twin-static", root);
  await gitInFixture(fixture, twin.path, "branch", "ui/twin-observed", root);
  const empty = await createUiRepository(fixture, "history-empty");

  // Historical content must come from its blob, even when the live file differs.
  await writeFile(join(repository.path, "side.txt"), "LIVE_WORKTREE_NOT_HISTORICAL_BLOB\n");
  const unchangedState = async () => ({
    status: await git("status", "--porcelain=v2", "-z"),
    indexTree: (await git("write-tree")).trim(),
    liveFile: await readFile(join(repository.path, "side.txt"), "utf8"),
  });
  return { repository, twin, empty, git, root, merge, side, firstParent, unmerged, originalOids, twinHead, unchangedState };
}
