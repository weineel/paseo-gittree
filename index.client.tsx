import type { PluginClientContext } from "@getpaseo/plugin/client";
import { GitTreePanel } from "./client/panel.tsx";
import { createDiffNavigation } from "./client/diff-navigation.ts";
import { DiffView } from "./client/diff-view.tsx";
import { useEffect, useRef } from "react";

export default function contribute(client: PluginClientContext) {
  const requests = createDiffNavigation();
  const remove = [
    client.addWorkspacePanel({ id: "source-control", title: "GitTree", icon: "GitBranch", locations: ["workspace", "explorer"], Component: props => {
      const owner = useRef({});
      useEffect(() => () => requests.removeSource(props.host.id, props.workspaceId, owner.current), [props.host.id, props.workspaceId]);
      return <GitTreePanel {...props} onSourceScan={scan => requests.publishSource(props.host.id, props.workspaceId, owner.current, scan)} onOpenDiff={request => {
      if (!requests.select(props.host.id, request)) return false;
      client.openPanel("file-diff", { workspaceId: props.workspaceId, location: "workspace" });
      return true;
    }} />; } }),
    client.addWorkspacePanel({ id: "file-diff", title: "GitTree Diff", icon: "GitCompareArrows", locations: ["workspace"], Component: props => <DiffView {...props} requests={requests} onBack={() => client.openPanel("source-control", { workspaceId: props.workspaceId })} /> }),
    client.addCommandCenterItem({ id: "open", title: "Open GitTree", icon: "GitBranch", context: "workspace", keywords: ["git", "source control", "仓库", "变更"], onSelect: ({ openPanel }) => openPanel("source-control") }),
    client.addCommandCenterItem({ id: "open-explorer", title: "Open GitTree in Explorer", icon: "GitBranch", context: "workspace", onSelect: ({ openPanel }) => openPanel("source-control", { location: "explorer" }) }),
  ];
  return () => remove.forEach(dispose => dispose());
}
