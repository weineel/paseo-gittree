import test from "node:test";
import assert from "node:assert/strict";
import { applyWorkspaceUpdate, workspaceDelivery } from "../shared/workspace-updates.ts";
import { type Repository, type ScanState } from "../shared/discovery.ts";

test("coalesced delivery retains removals, preserves unchanged identities and detects gaps", () => {
  const tree = (id: string): Repository => ({id, path: id, gitDirectory: id + "/.git", commonDirectory: id + "/.git", source:"descendant",kind:"repository",status:null,statusError:null,ready:false});
  const a = tree("a"), b = tree("b"), c = tree("c");
  const send = workspaceDelivery(true, false);
  const snapshot: Omit<ScanState,"sequence"> = {root:"root",phase:"scanning",complete:false,reason:"test",issues:[],scannedDirectories:42,repositories:[a,b,c]};
  const first = send(snapshot, 1);
  let client = applyWorkspaceUpdate(null, first);
  for (let n=2; n<=11; n++) {
    const progress = send({...snapshot,scannedDirectories:n+42},n);
    assert.deepEqual(progress.repositories,[]);
    client = applyWorkspaceUpdate(client,progress);
    assert.equal(client?.repositories[1],b);
  }
  const last = send({...snapshot,repositories:[{...a,ready:true},b]},12);
  assert.deepEqual(last.removed,["c"]); assert.deepEqual(last.repositories.map(tree=>tree.id),["a"]);
  assert.equal(applyWorkspaceUpdate(first,last), null);
  assert.deepEqual(applyWorkspaceUpdate(client,last)?.repositories.map(tree=>tree.id),["a","b"]);
});
