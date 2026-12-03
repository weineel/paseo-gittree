import type { PluginClientContext } from "@getpaseo/plugin/client";
import { GitTreePanel } from "./client/panel.tsx";
import { createDiffNavigation } from "./client/diff-navigation.ts";
import { DiffView } from "./client/diff-view.tsx";
import { createClientSession, SessionProvider } from "./client/session-context.tsx";

export default function contribute(client: PluginClientContext) {
  const requests = createDiffNavigation();
  const runtime = createClientSession(client);
  const remove = [
    client.addWorkspacePanel({ id: "source-control", title: "GitTree", icon: "GitBranch", locations: ["workspace", "explorer"], Component: props => <SessionProvider runtime={runtime} hostId={props.host.id} workspaceId={props.workspaceId}><GitTreePanel {...props} onOpenDiff={request => {
      if (!requests.select(props.host.id, request)) return false;
      client.openPanel("file-diff", { workspaceId: props.workspaceId, location: "workspace" });
      return true;
    }} /></SessionProvider> }),
    client.addWorkspacePanel({ id: "file-diff", title: "GitTree Diff", icon: "GitCompareArrows", locations: ["workspace"], Component: props => <SessionProvider runtime={runtime} hostId={props.host.id} workspaceId={props.workspaceId}><DiffView {...props} requests={requests} onBack={() => client.openPanel("source-control", { workspaceId: props.workspaceId })} /></SessionProvider> }),
    client.addCommandCenterItem({ id: "open", title: "Open GitTree", icon: "GitBranch", context: "workspace", keywords: ["git", "source control", "仓库", "变更"], onSelect: ({ openPanel }) => openPanel("source-control") }),
    client.addCommandCenterItem({ id: "open-explorer", title: "Open GitTree in Explorer", icon: "GitBranch", context: "workspace", onSelect: ({ openPanel }) => openPanel("source-control", { location: "explorer" }) }),
  ];
  return () => { remove.forEach(dispose => dispose()); runtime.close(); };
}
