import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

interface RepositoryFixture { path: string; marker: string; partial: string; sibling: string; outside: string; untracked: string }
interface UiFixture {
  root: string; home: string; output: string; baseURL: string; workspaceURL: string;
  workspaceId: string; serverId: string; workspace: string; title: string;
  cliVersion: string; daemonVersion: string; appDist: string;
  sourceFingerprint: string;
  repositories: { alpha: RepositoryFixture; beta: RepositoryFixture };
}

export function loadFixture(): UiFixture {
  const path = process.env.GITTREE_UI_FIXTURE;
  if (!path || !isAbsolute(path)) throw new Error("Run UI tests with node scripts/ui-host.mjs; an isolated real-host fixture is required.");
  const fixture: UiFixture = JSON.parse(readFileSync(path, "utf8"));
  if (!fixture.root || !fixture.home?.startsWith(`${fixture.root}${sep}`) || !fixture.cliVersion || fixture.daemonVersion !== fixture.cliVersion) throw new Error("The UI fixture must use an isolated Paseo daemon matching its CLI version.");
  return fixture;
}

const execute = promisify(execFile);

async function assertFixtureRepository(fixture: UiFixture, repository: RepositoryFixture) {
  if (![fixture.repositories.alpha.path, fixture.repositories.beta.path].includes(repository.path)) throw new Error("UI tests may operate only on their own fixture repositories.");
  const canonical = await realpath(repository.path);
  const suffix = relative(await realpath(fixture.workspace), canonical);
  if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith(`..${sep}`)) throw new Error("A UI repository escaped its temporary workspace.");
}

export async function git(fixture: UiFixture, repository: RepositoryFixture, ...args: string[]): Promise<string> {
  await assertFixtureRepository(fixture, repository);
  // Status polling must observe the UI operation without competing for its
  // index lock. Explicit fixture mutations still take Git's required locks.
  const environment: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) delete environment[key];
  return (await execute("git", ["-C", repository.path, ...args], { env: environment, timeout: 15_000 })).stdout;
}

export async function readWorkingFile(fixture: UiFixture, repository: RepositoryFixture, path: string): Promise<string> {
  await assertFixtureRepository(fixture, repository);
  return readFile(join(repository.path, path), "utf8");
}

export async function editWorkingFile(fixture: UiFixture, repository: RepositoryFixture, path: string, content: string): Promise<void> {
  await assertFixtureRepository(fixture, repository);
  if (![repository.partial, repository.sibling, repository.outside, repository.untracked].includes(path)) throw new Error("Only declared UI fixture files may be edited.");
  await writeFile(join(repository.path, path), content);
}

export const repositoryId = (repository: RepositoryFixture) => createHash("sha256").update(repository.path).digest("hex");
export const fileId = (repository: RepositoryFixture, group: "index" | "worktree", path: string) => `gittree-file-${JSON.stringify([repositoryId(repository), group, "file", path])}`;
export const folderId = (repository: RepositoryFixture, group: "index" | "worktree", path: string) => `gittree-directory-${JSON.stringify([repositoryId(repository), group, "directory", path])}`;

export async function createSlowCleanFixture(fixture: UiFixture, repository: RepositoryFixture) {
  await assertFixtureRepository(fixture, repository);
  const directory = "slow-clean";
  const paths = ["one", "two", "three", "four"].map((name) => `${directory}/${name}.txt`);
  const filter = join(repository.path, ".git", "ui-slow-clean.cjs");
  await writeFile(filter, "const chunks=[];process.stdin.on('data',chunk=>chunks.push(chunk));process.stdin.on('end',()=>setTimeout(()=>process.stdout.write(Buffer.concat(chunks)),8000));\n", { mode: 0o600 });
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  await git(fixture, repository, "config", "filter.gittree-ui-slow.clean", `${quote(process.execPath)} ${quote(filter)}`);
  await git(fixture, repository, "config", "filter.gittree-ui-slow.required", "true");
  await writeFile(join(repository.path, ".gitattributes"), `${directory}/*.txt filter=gittree-ui-slow\n`);
  await mkdir(join(repository.path, directory));
  for (const path of paths) await writeFile(join(repository.path, path), `REAL_SLOW_GIT_FILTER ${path}\n`);
  return { directory, paths };
}
