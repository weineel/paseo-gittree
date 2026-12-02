import type { PluginClientContext } from "@getpaseo/plugin/client";
import { GitTreePanel } from "./client/panel.tsx";

export default function contribute(client: PluginClientContext) {
  const remove = [
    client.addWorkspacePanel({ id: "source-control", title: "GitTree", icon: "GitBranch", locations: ["workspace", "explorer"], Component: GitTreePanel }),
    client.addCommandCenterItem({ id: "open", title: "Open GitTree", icon: "GitBranch", context: "workspace", keywords: ["git", "source control", "仓库", "变更"], onSelect: ({ openPanel }) => openPanel("source-control") }),
    client.addCommandCenterItem({ id: "open-explorer", title: "Open GitTree in Explorer", icon: "GitBranch", context: "workspace", onSelect: ({ openPanel }) => openPanel("source-control", { location: "explorer" }) }),
  ];
  return () => remove.forEach(dispose => dispose());
}
