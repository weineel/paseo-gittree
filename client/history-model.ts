import type { HistoryRow } from "../shared/history.ts";

export type GraphObjectFormat = "sha1" | "sha256";
export interface GraphLane {
  /** Stable identity; the lane's column can change where a row joins tracks. */
  readonly id: number;
  readonly targetOid: string;
  readonly colorIndex: number;
}
export interface GraphEdge {
  readonly fromLane: number;
  /** Fractions of the row height. A boundary stub stops before the next row. */
  readonly fromY: number;
  readonly toLane: number;
  readonly toY: number;
  readonly colorIndex: number;
  readonly laneId: number;
  readonly kind: "incoming" | "continuation" | "parent" | "boundary";
  readonly parentOid?: string;
}
export interface HistoryGraphRow extends HistoryRow {
  readonly inputLanes: readonly GraphLane[];
  readonly nodeLane: number;
  readonly laneId: number;
  readonly outputLanes: readonly GraphLane[];
  readonly edges: readonly GraphEdge[];
  readonly colorIndex: number;
  readonly laneCount: number;
  /** A shallow boundary is deliberately distinct from an actual root. */
  readonly termination: "root" | "boundary" | null;
}
export interface GraphState {
  readonly frontier: readonly GraphLane[];
  readonly seen: ReadonlySet<string>;
  readonly objectFormat: GraphObjectFormat | null;
  readonly nextLaneId: number;
  readonly nextColorIndex: number;
  readonly rowCount: number;
  readonly maxLaneCount: number;
}
export type GraphModelErrorCode = "INVALID_OID" | "DUPLICATE_COMMIT" | "INVALID_TOPOLOGY" | "INVALID_GRAPH_STATE";
export class GraphModelError extends Error {
  constructor(readonly code: GraphModelErrorCode, message: string) { super(message); this.name = "GraphModelError"; }
}

export function createGraphState(objectFormat?: GraphObjectFormat): GraphState {
  if (objectFormat !== undefined && objectFormat !== "sha1" && objectFormat !== "sha256") throw new GraphModelError("INVALID_GRAPH_STATE", "Unknown history object format.");
  return { frontier: [], seen: new Set(), objectFormat: objectFormat ?? null, nextLaneId: 0, nextColorIndex: 0, rowCount: 0, maxLaneCount: 0 };
}

function validateOid(oid: string, format: GraphObjectFormat | null): GraphObjectFormat {
  if (typeof oid !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid) || /^0+$/.test(oid)) throw new GraphModelError("INVALID_OID", "History graph requires a full, nonzero commit object ID.");
  const actual = oid.length === 40 ? "sha1" : "sha256";
  if (format !== null && actual !== format) throw new GraphModelError("INVALID_OID", "History graph cannot mix object formats in one snapshot.");
  return actual;
}

function validateState(state: GraphState) {
  if (!(state.seen instanceof Set) || state.seen.size !== state.rowCount || ![state.nextLaneId, state.nextColorIndex, state.rowCount, state.maxLaneCount].every(value => Number.isSafeInteger(value) && value >= 0) || (state.objectFormat !== null && state.objectFormat !== "sha1" && state.objectFormat !== "sha256") || (state.rowCount > 0 && state.objectFormat === null)) throw new GraphModelError("INVALID_GRAPH_STATE", "History graph state does not match its loaded rows.");
  const ids = new Set<number>(), targets = new Set<string>();
  for (const lane of state.frontier) {
    validateOid(lane.targetOid, state.objectFormat);
    if (!Number.isSafeInteger(lane.id) || lane.id < 0 || lane.id >= state.nextLaneId || !Number.isSafeInteger(lane.colorIndex) || lane.colorIndex < 0 || lane.colorIndex >= state.nextColorIndex || ids.has(lane.id) || targets.has(lane.targetOid) || state.seen.has(lane.targetOid)) throw new GraphModelError("INVALID_GRAPH_STATE", "History frontier has a duplicate, closed, or invalid lane.");
    ids.add(lane.id); targets.add(lane.targetOid);
  }
}

const copyLanes = (lanes: readonly GraphLane[]): GraphLane[] => lanes.map(lane => ({ ...lane }));

/**
 * Consume child-before-parent traversal order without looking beyond the page.
 * No input state, previous graph row, or caller-owned HistoryRow is modified.
 * A rejected page is atomic: callers retain their original state and rows.
 */
export function appendGraphRows(state: GraphState, rows: readonly HistoryRow[]): { state: GraphState; graphRows: HistoryGraphRow[] } {
  validateState(state);
  let frontier = copyLanes(state.frontier);
  const seen = new Set(state.seen);
  let objectFormat = state.objectFormat;
  let nextLaneId = state.nextLaneId, nextColorIndex = state.nextColorIndex, maxLaneCount = state.maxLaneCount;
  const allocate = (targetOid: string): GraphLane => ({ id: nextLaneId++, targetOid, colorIndex: nextColorIndex++ });
  const graphRows: HistoryGraphRow[] = [];
  for (const row of rows) {
    objectFormat = validateOid(row.oid, objectFormat);
    if (seen.has(row.oid)) throw new GraphModelError("DUPLICATE_COMMIT", "A history page repeated an already loaded commit. Refresh the history snapshot.");
    const parents = new Set<string>();
    for (const parent of row.parents) {
      validateOid(parent, objectFormat);
      if (parent === row.oid || seen.has(parent)) throw new GraphModelError("INVALID_TOPOLOGY", "History traversal is not child-before-parent or contains a cycle. Refresh the history snapshot.");
      // A Git object can contain the same parent header more than once. Keep
      // its actual parent list on the row, but never create duplicate tracks.
      parents.add(parent);
    }
    const inputLanes = copyLanes(frontier);
    const existing = frontier.findIndex(lane => lane.targetOid === row.oid);
    const nodeLane = existing < 0 ? frontier.length : existing;
    const node = existing < 0 ? allocate(row.oid) : frontier[existing]!;
    const working = copyLanes(frontier);
    if (existing < 0) working.push(node);
    let outputLanes: GraphLane[];
    const orderedParents = [...parents];
    const firstParent = orderedParents[0];
    if (firstParent === undefined) {
      outputLanes = working.filter(lane => lane.id !== node.id);
    } else {
      // Rejoining an older lane keeps its position and colour down the main line.
      const existingParent = working.findIndex(lane => lane.targetOid === firstParent);
      const joinsLeft = existingParent >= 0 && existingParent < nodeLane;
      outputLanes = working.flatMap(lane => {
        if (lane.id === node.id) return joinsLeft ? [] : [{ ...node, targetOid: firstParent }];
        return !joinsLeft && lane.targetOid === firstParent ? [] : [lane];
      });
      for (const parent of orderedParents.slice(1)) if (!outputLanes.some(lane => lane.targetOid === parent)) outputLanes.push(allocate(parent));
    }
    const edges: GraphEdge[] = [];
    for (let column = 0; column < inputLanes.length; column++) {
      const lane = inputLanes[column]!;
      if (lane.targetOid === row.oid) edges.push({ fromLane: column, fromY: 0, toLane: nodeLane, toY: 0.5, colorIndex: node.colorIndex, laneId: node.id, kind: "incoming" });
      else {
        const destination = outputLanes.findIndex(output => output.targetOid === lane.targetOid);
        if (destination < 0) throw new GraphModelError("INVALID_GRAPH_STATE", "An open history lane disappeared without reaching a commit.");
        edges.push({ fromLane: column, fromY: 0, toLane: destination, toY: 1, colorIndex: lane.colorIndex, laneId: lane.id, kind: "continuation", parentOid: lane.targetOid });
      }
    }
    for (const parentOid of orderedParents) {
      const destination = outputLanes.findIndex(lane => lane.targetOid === parentOid);
      const parent = outputLanes[destination]!;
      edges.push({ fromLane: nodeLane, fromY: 0.5, toLane: destination, toY: 1, colorIndex: parentOid === firstParent ? node.colorIndex : parent.colorIndex, laneId: parent.id, kind: "parent", parentOid });
    }
    // `parents` is the traversal parent list. In a shallow clone it can be
    // empty while the actual commit object still has parents. The stub must
    // not imply a true root or invent an unavailable parent OID.
    if (row.boundary) edges.push({ fromLane: nodeLane, fromY: 0.5, toLane: nodeLane, toY: 0.85, colorIndex: node.colorIndex, laneId: node.id, kind: "boundary" });
    const laneCount = Math.max(inputLanes.length, nodeLane + 1, outputLanes.length);
    maxLaneCount = Math.max(maxLaneCount, laneCount);
    graphRows.push({
      ...row, parents: [...row.parents], refs: row.refs.map(ref => ({ ...ref })), author: row.author ? { ...row.author } : null, committer: row.committer ? { ...row.committer } : null,
      inputLanes, nodeLane, laneId: node.id, outputLanes: copyLanes(outputLanes), edges, colorIndex: node.colorIndex, laneCount,
      termination: row.boundary ? "boundary" : orderedParents.length === 0 ? "root" : null,
    });
    seen.add(row.oid);
    frontier = outputLanes;
  }
  return { state: { frontier: copyLanes(frontier), seen, objectFormat, nextLaneId, nextColorIndex, rowCount: seen.size, maxLaneCount }, graphRows };
}
