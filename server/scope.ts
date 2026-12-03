import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";
import type { Repository } from "./discovery.ts";
import { runGit } from "./git-process.ts";

/** Only repositories discovered by a live workspace subscription can be addressed by RPC. */
export class RepositoryScopes {
  private readonly leases = new Map<string, { workspaceId: string; root: string; exclusions: string[]; repositories: Map<string, Repository> }>();

  open(workspaceId: string, root: string, exclusions: readonly string[] = []) {
    const key = randomUUID();
    this.leases.set(key, { workspaceId, root, exclusions: exclusions.map(path => resolve(root, path)), repositories: new Map() });
    return {
      register: (repository: Repository) => {
        const entries = this.leases.get(key)?.repositories;
        if (entries && !entries.has(repository.id)) {
          const { id, path, gitDirectory, commonDirectory, source, kind, superproject } = repository;
          entries.set(id, { id, path, gitDirectory, commonDirectory, source, kind, superproject });
        }
      },
      remove: (id: string) => { this.leases.get(key)?.repositories.delete(id); },
      update: (repositories: readonly Repository[]) => {
        const lease = this.leases.get(key);
        if (lease) lease.repositories = new Map(repositories.map(repository => [repository.id, repository]));
      },
      close: () => { this.leases.delete(key); },
    };
  }

  async resolve(workspaceId: string, repositoryId: string, currentDirectory: string): Promise<Repository> {
    const root = await realpath(currentDirectory);
    const repository = [...this.leases.values()].filter(lease => lease.workspaceId === workspaceId && lease.root === root)
      .map(lease => lease.repositories.get(repositoryId)).find(value => value !== undefined);
    if (!repository) throw new Error("Repository is outside the current discovered workspace scope. Refresh GitTree and try again.");
    const policies = [...this.leases.values()].filter(lease => lease.workspaceId === workspaceId && lease.root === root);
    if (policies.some(lease => lease.exclusions.some(path => { const suffix = relative(path, repository.path); return !suffix || !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`); }))) throw new Error("Repository is excluded by the current workspace policy.");
    const [topResult, gitResult, commonResult] = await Promise.all([
      runGit(repository.path, ["rev-parse", "--show-toplevel"]),
      runGit(repository.path, ["rev-parse", "--absolute-git-dir"]),
      runGit(repository.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    ]);
    // Paths may contain newlines. Each command has exactly one trailing record terminator.
    const top = topResult.stdout.toString("utf8").replace(/\n$/, "");
    const git = gitResult.stdout.toString("utf8").replace(/\n$/, "");
    const common = commonResult.stdout.toString("utf8").replace(/\n$/, "");
    if (await realpath(top) !== repository.path || await realpath(git) !== repository.gitDirectory || await realpath(common) !== repository.commonDirectory) {
      throw new Error("Repository identity changed. Refresh GitTree before operating on it.");
    }
    return repository;
  }

  close() { this.leases.clear(); }
}
