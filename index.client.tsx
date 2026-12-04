import type { PluginClientContext } from "@getpaseo/plugin/client";
import { defineTranslations } from "@getpaseo/plugin/client";
import { GitTreePanel } from "./client/panel.tsx";
import { createDiffNavigation } from "./client/diff-navigation.ts";
import { DiffView } from "./client/diff-view.tsx";
import { createClientSession, SessionProvider } from "./client/session-context.tsx";
import { catalogs } from "./client/i18n/index.ts";

const titles = defineTranslations({ resources: {
  ...Object.fromEntries(Object.entries(catalogs).map(([locale, catalog]) => [locale, catalog.host])),
  en: catalogs.en.host,
} });
const keywords = [...new Set([
  "git", "source control", "仓库", "变更",
  ...Object.values(catalogs).flatMap(catalog => [catalog.common.repositories, catalog.changeTree.groups.worktree]),
])];

export default function contribute(client: PluginClientContext) {
  const requests = createDiffNavigation();
  const runtime = createClientSession(client);
  const remove = [
    client.addWorkspacePanel({ id: "source-control", title: titles.message("panel"), icon: "GitBranch", locations: ["workspace", "explorer"], Component: props => <SessionProvider runtime={runtime} hostId={props.host.id} workspaceId={props.workspaceId}><GitTreePanel {...props} onOpenDiff={request => {
      if (!requests.select(props.host.id, request)) return false;
      client.openPanel("file-diff", { workspaceId: props.workspaceId, location: "workspace" });
      return true;
    }} /></SessionProvider> }),
    client.addWorkspacePanel({ id: "file-diff", title: titles.message("diff"), icon: "GitCompareArrows", locations: ["workspace"], Component: props => <SessionProvider runtime={runtime} hostId={props.host.id} workspaceId={props.workspaceId}><DiffView {...props} requests={requests} onBack={() => client.openPanel("source-control", { workspaceId: props.workspaceId })} /></SessionProvider> }),
    client.addCommandCenterItem({ id: "open", title: titles.message("open"), icon: "GitBranch", context: "workspace", keywords, onSelect: ({ openPanel }) => openPanel("source-control") }),
    client.addCommandCenterItem({ id: "open-explorer", title: titles.message("explorer"), icon: "GitBranch", context: "workspace", onSelect: ({ openPanel }) => openPanel("source-control", { location: "explorer" }) }),
  ];
  return () => { remove.forEach(dispose => dispose()); runtime.close(); };
}
