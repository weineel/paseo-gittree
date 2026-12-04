import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import test from "node:test";
import type { HistoryRow } from "../shared/history.ts";
import { appendGraphRows, createGraphState, GraphModelError, type GraphState, type HistoryGraphRow } from "../client/history-model.ts";

const execute = promisify(execFile);
const oid = (value: number, length = 40) => value.toString(16).padStart(length, "0");
function row(oid: string, parents: string[] = [], boundary = false): HistoryRow {
  return { oid, parents, boundary, subject: oid, author: null, committer: null, metadataState: "ready", encoding: null, encodingWarning: false, refs: [] };
}
function errorCode(code: GraphModelError["code"]) { return (error: unknown) => error instanceof GraphModelError && error.code === code; }

function assertGraph(rows: readonly HistoryRow[], graph: readonly HistoryGraphRow[], finalState: GraphState) {
  assert.equal(rows.length, graph.length);
  for (let index = 0; index < rows.length; index++) {
    const source = rows[index]!, current = graph[index]!;
    assert.equal(current.oid, source.oid);
    assert.deepEqual(current.parents, source.parents, "do not reorder actual Git traversal parents");
    assert.deepEqual(current.inputLanes, index === 0 ? [] : graph[index - 1]!.outputLanes, "each row resumes the preceding frontier");
    assert.equal(new Set(current.outputLanes.map(lane => lane.targetOid)).size, current.outputLanes.length, "a converging parent occupies just one lane");
    assert.equal(new Set(current.outputLanes.map(lane => lane.id)).size, current.outputLanes.length);
    const parents = current.edges.filter(edge => edge.kind === "parent");
    assert.deepEqual(parents.map(edge => edge.parentOid), [...new Set(source.parents)], "parent edges use exactly Git's ordered parents");
    for (const edge of parents) {
      assert.equal(current.outputLanes[edge.toLane]?.targetOid, edge.parentOid);
      assert.equal(edge.fromLane, current.nodeLane);
    }
    if (source.parents.length) {
      const first = current.outputLanes.find(lane => lane.targetOid === source.parents[0]);
      const joinedLane = current.inputLanes.slice(0, current.nodeLane).find(lane => lane.targetOid === source.parents[0]);
      assert.equal(first?.id, joinedLane?.id ?? current.laneId, "rejoining a lane on the left preserves the main line");
      assert.equal(first?.colorIndex, joinedLane?.colorIndex ?? current.colorIndex);
    }
    const expectedTargets = new Set([...current.inputLanes.map(lane => lane.targetOid).filter(target => target !== source.oid), ...source.parents]);
    assert.deepEqual(new Set(current.outputLanes.map(lane => lane.targetOid)), expectedTargets, "unrelated open parent chains are never lost");
    assert.equal(current.termination, source.boundary ? "boundary" : source.parents.length ? null : "root");
    assert.ok(current.laneCount >= current.nodeLane + 1);
    for (const edge of current.edges) {
      assert.ok(edge.fromLane >= 0 && edge.fromLane < current.laneCount);
      assert.ok(edge.toLane >= 0 && edge.toLane < current.laneCount);
      assert.ok(edge.fromY >= 0 && edge.fromY < edge.toY && edge.toY <= 1);
    }
  }
  assert.equal(finalState.rowCount, rows.length);
  assert.equal(finalState.seen.size, rows.length);
}

function paginated(rows: readonly HistoryRow[], size: number, format?: "sha1" | "sha256") {
  let state = createGraphState(format);
  const graphRows: HistoryGraphRow[] = [];
  for (let offset = 0; offset < rows.length; offset += size) {
    const previousRows = structuredClone(graphRows);
    const oldState = { ...state, frontier: structuredClone(state.frontier), seen: new Set(state.seen) };
    const next = appendGraphRows(state, rows.slice(offset, offset + size));
    assert.deepEqual(graphRows, previousRows, "next-page loading must not change returned columns, colors or edges");
    assert.deepEqual(state, oldState, "append must not consume or mutate its input state");
    graphRows.push(...next.graphRows); state = next.state;
  }
  return { state, graphRows };
}

test("incremental graph preserves parent order, lane identity, joins and disconnected roots without future lookahead", () => {
  const [merge, left, right, base, unrelated] = [1, 2, 3, 4, 5].map(value => oid(value));
  const rows = [row(merge, [left!, right!]), row(right!, [base!]), row(left!, [base!]), row(base!), row(unrelated!)];
  const all = appendGraphRows(createGraphState(), rows);
  assertGraph(rows, all.graphRows, all.state);
  assert.equal(all.graphRows[0]!.nodeLane, 0);
  assert.deepEqual(all.graphRows[0]!.outputLanes.map(lane => lane.targetOid), [left, right]);
  assert.equal(all.graphRows[1]!.nodeLane, 1);
  assert.equal(all.graphRows[2]!.outputLanes.length, 1);
  assert.equal(all.graphRows[3]!.termination, "root");
  assert.equal(all.graphRows[3]!.outputLanes.length, 0);
  assert.equal(all.graphRows[4]!.nodeLane, 0);
  assert.notEqual(all.graphRows[4]!.colorIndex, all.graphRows[3]!.colorIndex, "a disconnected tip receives its own stable color identity");
  for (const size of [1, 2, 50]) assert.deepEqual(paginated(rows, size), all);
});

test("a shallow boundary retains an explicit short stub and never becomes an invented root", () => {
  const rows = [row(oid(1), [oid(2)]), row(oid(2), [], true)];
  const graph = appendGraphRows(createGraphState(), rows);
  const boundary = graph.graphRows[1]!;
  assert.equal(boundary.termination, "boundary");
  assert.equal(boundary.edges.some(edge => edge.kind === "parent"), false);
  assert.deepEqual(boundary.outputLanes, []);
  const stub = boundary.edges.find(edge => edge.kind === "boundary")!;
  assert.equal(stub.fromLane, boundary.nodeLane); assert.equal(stub.toLane, boundary.nodeLane);
  assert.ok(stub.toY < 1, "a boundary line ends before the next row's frontier");
  const partialBoundary = appendGraphRows(createGraphState(), [row(oid(3), [oid(4)], true)]).graphRows[0]!;
  assert.equal(partialBoundary.termination, "boundary");
  assert.equal(partialBoundary.edges.filter(edge => edge.kind === "parent").length, 1, "known traversal parents are not suppressed by a boundary flag");
  assert.equal(partialBoundary.edges.filter(edge => edge.kind === "boundary").length, 1);
});

test("duplicate commit rows, invalid object IDs and non-topological cycles are rejected atomically", () => {
  const initial = appendGraphRows(createGraphState(), [row(oid(1), [oid(2)])]);
  const savedState = structuredClone(initial.state), savedRows = structuredClone(initial.graphRows);
  assert.throws(() => appendGraphRows(initial.state, [row(oid(3)), row(oid(1))]), errorCode("DUPLICATE_COMMIT"));
  assert.throws(() => appendGraphRows(initial.state, [row(oid(2), [oid(1)])]), errorCode("INVALID_TOPOLOGY"));
  assert.throws(() => appendGraphRows(createGraphState(), [row(oid(1), [oid(1)])]), errorCode("INVALID_TOPOLOGY"));
  assert.throws(() => appendGraphRows(createGraphState(), [row(oid(1)), row(oid(2), [oid(1)])]), errorCode("INVALID_TOPOLOGY"));
  for (const invalid of ["", "HEAD", "--all", "a".repeat(39), "0".repeat(40), "Z".repeat(40)]) assert.throws(() => appendGraphRows(createGraphState(), [row(invalid)]), errorCode("INVALID_OID"));
  assert.throws(() => appendGraphRows(createGraphState("sha1"), [row(oid(1, 64))]), errorCode("INVALID_OID"));
  assert.throws(() => appendGraphRows(createGraphState(), [row(oid(1), [oid(2, 64)])]), errorCode("INVALID_OID"));
  assert.deepEqual(initial.state, savedState);
  assert.deepEqual(initial.graphRows, savedRows);
  assert.deepEqual(appendGraphRows(initial.state, []).state, initial.state);
});

test("repeated raw parent headers preserve Git data without allocating duplicate frontier tracks", () => {
  const rows = [row(oid(1), [oid(2), oid(3), oid(2)]), row(oid(2), [oid(4)]), row(oid(3), [oid(4)]), row(oid(4))];
  const graph = appendGraphRows(createGraphState(), rows);
  assertGraph(rows, graph.graphRows, graph.state);
  assert.deepEqual(graph.graphRows[0]!.parents, [oid(2), oid(3), oid(2)]);
  assert.equal(graph.graphRows[0]!.outputLanes.length, 2);
  assert.deepEqual(paginated(rows, 1), graph);
});

test("caller-owned parent and decoration arrays cannot change already returned graph geometry", () => {
  const input = row(oid(1), [oid(2)]);
  input.refs.push({ name: "refs/heads/main", oid: input.oid, kind: "local" });
  const first = appendGraphRows(createGraphState(), [input]);
  const expected = structuredClone(first.graphRows);
  input.parents.push(oid(3)); input.refs[0]!.name = "changed";
  appendGraphRows(first.state, [row(oid(2))]);
  assert.deepEqual(first.graphRows, expected);
});

async function repositoryFixture(work: (fixture: { root: string; repo: string; git: (directory: string, args: string[], date?: string) => Promise<string> }) => Promise<void>, format: "sha1" | "sha256" = "sha1") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-history-graph-")));
  const repo = join(root, "repo"); await mkdir(repo);
  const rules = join(root, "empty-config"); await writeFile(rules, "");
  const hooks = join(root, "hooks"); await mkdir(hooks);
  const environment: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: rules, GIT_CONFIG_SYSTEM: rules, GIT_TERMINAL_PROMPT: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX", "GIT_AUTHOR_DATE", "GIT_COMMITTER_DATE"]) delete environment[key];
  const git = async (directory: string, args: string[], date?: string) => {
    const actual = await realpath(directory);
    if (actual !== root && !actual.startsWith(`${root}/`)) throw new Error("Graph fixtures must stay in their temporary root.");
    return (await execute("git", ["-C", actual, ...args], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024, env: { ...environment, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } })).stdout;
  };
  try {
    await git(repo, ["init", "--quiet", "--initial-branch=main", "--template=", `--object-format=${format}`]);
    for (const [key, value] of [["user.name", "GitTree graph oracle"], ["user.email", "graph@example.invalid"], ["commit.gpgsign", "false"], ["core.hooksPath", hooks], ["core.attributesFile", rules], ["core.excludesFile", rules]]) await git(repo, ["config", key, value]);
    await work({ root, repo, git });
  } finally { await rm(root, { recursive: true, force: true }); }
}

function oracleRows(output: string, boundaries: ReadonlySet<string> = new Set()): HistoryRow[] {
  return output.trim().split("\n").filter(Boolean).map(line => { const [commit, ...parents] = line.split(" "); return row(commit!, parents, boundaries.has(commit!)); });
}

async function realBranchHistory(fixture: { repo: string; git: (directory: string, args: string[], date?: string) => Promise<string> }) {
  const { repo, git } = fixture;
  const commit = async (path: string, title: string, date: string) => {
    await writeFile(join(repo, path), `${title}\n`); await git(repo, ["add", "--", path]);
    await git(repo, ["commit", "--quiet", "--message", title], date);
    return (await git(repo, ["rev-parse", "HEAD"])).trim();
  };
  const base = await commit("base.txt", "base root", "2020-01-01T00:00:00+00:00");
  await git(repo, ["switch", "--quiet", "--create", "topic"]);
  await commit("topic.txt", "future-dated topic", "2035-01-01T00:00:00+00:00");
  await git(repo, ["switch", "--quiet", "main"]);
  await commit("main.txt", "past-dated main", "2001-01-01T00:00:00+00:00");
  await git(repo, ["merge", "--quiet", "--no-ff", "--no-edit", "topic"], "2000-01-01T00:00:00+00:00");
  const mergeBase = (await git(repo, ["rev-parse", "HEAD"])).trim();
  for (const [name, date] of [["octopus-one", "2040-01-01T00:00:00+00:00"], ["octopus-two", "2010-01-01T00:00:00+00:00"], ["octopus-three", "1995-01-01T00:00:00+00:00"]]) {
    await git(repo, ["switch", "--quiet", "--create", name!, mergeBase]); await commit(`${name}.txt`, name!, date!);
  }
  await git(repo, ["switch", "--quiet", "main"]);
  await commit("trunk.txt", "trunk before octopus", "2005-01-01T00:00:00+00:00");
  await git(repo, ["merge", "--quiet", "--no-ff", "--no-edit", "octopus-one", "octopus-two", "octopus-three"], "1990-01-01T00:00:00+00:00");
  const octopus = (await git(repo, ["rev-parse", "HEAD"])).trim();
  await git(repo, ["switch", "--quiet", "--create", "unmerged", base]);
  await commit("unmerged.txt", "independent branch tip", "1985-01-01T00:00:00+00:00");
  await git(repo, ["switch", "--quiet", "--orphan", "disconnected"]);
  const disconnected = await commit("disconnected.txt", "disconnected root", "2025-01-01T00:00:00+00:00");
  await git(repo, ["switch", "--quiet", "main"]);
  return { base, octopus, disconnected };
}

for (const format of ["sha1", "sha256"] as const) test(`real Git ${format} branch, merge and octopus graph matches topo parent oracle for page sizes 1, 2 and 50`, () => repositoryFixture(async fixture => {
  const { repo, git } = fixture;
  const commits = await realBranchHistory(fixture);
  const rows = oracleRows(await git(repo, ["rev-list", "--topo-order", "--parents", "--all"]));
  assert.equal(rows.find(row => row.oid === commits.octopus)?.parents.length, 4, "fixture must contain an actual four-parent octopus merge");
  assert.equal(rows.find(row => row.oid === commits.disconnected)?.parents.length, 0);
  const positions = new Map(rows.map((row, index) => [row.oid, index]));
  for (let index = 0; index < rows.length; index++) for (const parent of rows[index]!.parents) assert.ok(positions.get(parent)! > index, "Git topo oracle itself is child-before-parent");
  const dates = new Map((await git(repo, ["log", "--all", "--format=%H %ct"])).trim().split("\n").map(line => { const [commit, timestamp] = line.split(" "); return [commit!, Number(timestamp)] as const; }));
  assert.ok(rows.some(row => row.parents.some(parent => dates.get(row.oid)! < dates.get(parent)!)), "fixture must include a child dated earlier than its parent");
  const all = appendGraphRows(createGraphState(format), rows);
  assertGraph(rows, all.graphRows, all.state);
  assert.equal(all.state.frontier.length, 0, "all reachable real roots close their lanes");
  assert.ok(all.state.maxLaneCount >= 4);
  for (const size of [1, 2, 50]) assert.deepEqual(paginated(rows, size, format), all, "pagination cannot change any row's lanes, colors or edges");
}, format));

test("real file-transport shallow clone keeps traversal boundaries separate from commit object parents", () => repositoryFixture(async fixture => {
  const { repo, root, git } = fixture;
  await realBranchHistory(fixture);
  const shallow = join(root, "shallow");
  await git(root, ["clone", "--quiet", "--no-local", "--depth=2", "--single-branch", "--branch=main", pathToFileURL(repo).href, shallow]);
  const boundaries = new Set((await readFile(join(shallow, ".git/shallow"), "utf8")).trim().split("\n"));
  assert.ok(boundaries.size > 0);
  const rows = oracleRows(await git(shallow, ["rev-list", "--topo-order", "--parents", "--all"]), boundaries);
  const graph = appendGraphRows(createGraphState(), rows);
  assertGraph(rows, graph.graphRows, graph.state);
  for (const boundary of graph.graphRows.filter(row => row.boundary)) {
    assert.deepEqual(boundary.parents, [], "Git traversal stops at its recorded shallow boundary");
    assert.match(await git(shallow, ["cat-file", "-p", boundary.oid]), /^parent [a-f0-9]+$/m, "the actual object still has a parent; do not call this a root");
    assert.equal(boundary.termination, "boundary"); assert.ok(boundary.edges.some(edge => edge.kind === "boundary"));
  }
  for (const size of [1, 2, 50]) assert.deepEqual(paginated(rows, size), graph);
}));

test("large loaded history keeps a bounded frontier and earlier geometry when pages arrive", () => {
  const count = 10_000;
  const rows = Array.from({ length: count }, (_, index) => row(oid(index + 1), index + 1 < count ? [oid(index + 2)] : []));
  const all = appendGraphRows(createGraphState(), rows);
  let state = createGraphState();
  const collected: HistoryGraphRow[] = [];
  for (let offset = 0; offset < rows.length; offset += 50) {
    const page = appendGraphRows(state, rows.slice(offset, offset + 50));
    state = page.state; collected.push(...page.graphRows);
    assert.ok(state.frontier.length <= 1);
  }
  assert.deepEqual(collected, all.graphRows);
  assert.equal(state.seen.size, count); assert.equal(state.maxLaneCount, 1);
});
