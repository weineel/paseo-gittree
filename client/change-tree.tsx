import { changeStatus } from "./change-status.ts";
import { ChangeRow, changeRowIndent } from "./change-row.tsx";
import { FileIcon } from "./file-icon.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Change, Repository } from "../shared/discovery.ts";
import { buildChangeTree, changeLabel, groupChanges, pathsForNode, type ChangeGroup, type ChangeTreeNode, type ChangeView } from "./tree-model.ts";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";

export type ChangeAction = "stage" | "unstage" | "discard";
export type PendingFileAction = { action: ChangeAction; group: ChangeGroup; paths: string[] };

export interface ChangeTreeProps {
  colors: PluginTheme["colors"];
  repository: Repository;
  group: ChangeGroup;
  view?: ChangeView;
  compactFolders?: boolean;
  collapsed?: readonly string[];
  search?: string;
  language?: "en" | "zh-CN";
  disabled?: boolean;
  pending?: PendingFileAction | null;
  touch?: boolean;
  onToggleCollapse(id: string): void;
  onOpenFile(change: Change): void;
  /** The parent confirms discard and validates freshness and repository scope. */
  onAction(action: ChangeAction, paths: string[], scope?: { directory: string }): void;
}

const labels = {
  en: {
    groups: { index: "Staged Changes", worktree: "Changes", conflict: "Merge Changes" },
    stage: "Stage", unstage: "Unstage", discard: "Discard", resolve: "Mark resolved",
    files: "shown files", expand: "Expand folder", collapse: "Collapse folder", open: "Open diff", empty: "No changes", noMatches: "No matching changes",
  },
  "zh-CN": {
    groups: { index: "暂存的更改", worktree: "更改", conflict: "合并更改" },
    stage: "暂存", unstage: "取消暂存", discard: "丢弃", resolve: "标记已解决",
    files: "个显示的文件", expand: "展开文件夹", collapse: "折叠文件夹", open: "查看差异", empty: "没有更改", noMatches: "没有匹配的更改",
  },
};

export function ChangeTree({ colors, repository, group, view = "tree", compactFolders = true, collapsed = [], search = "", language = "en", disabled = false, pending, touch = false, onToggleCollapse, onOpenFile, onAction }: ChangeTreeProps) {
  const t = labels[language];
  const nodes = useMemo(() => buildChangeTree(repository, group, { view, compactFolders, search }), [repository, group, view, compactFolders, search]);
  const collapsedIds = new Set(collapsed);
  const count = nodes.reduce((total, node) => total + node.count, 0);
  const total = groupChanges(repository.status?.changes ?? [])[group].length;
  const groupLabel = t.groups[group];
  const text = { color: colors.foreground };
  const muted = { color: colors.foregroundMuted };
  const actions: ChangeAction[] = group === "index" ? ["unstage"] : group === "conflict" ? ["stage"] : ["discard", "stage"];
  const statusWidth = Math.max(26, (search ? `${count}/${total}`.length : String(repository.status?.changes.length ?? 0).length) * 7 + 12);
  const actionLabel = (action: ChangeAction) => group === "conflict" && action === "stage" ? t.resolve : t[action];
  const groupId = JSON.stringify([repository.id, group, "group"]);
  const expandedGroup = !collapsedIds.has(groupId);

  const buttons = (node: ChangeTreeNode) => actions.map((action) => {
    const name = actionLabel(action);
    const scope = `${repository.path} · ${groupLabel} · ${node.path}`;
    return <ScmIconButton key={action} colors={colors} icon={action === "discard" ? "Undo2" : action === "unstage" ? "Minus" : group === "conflict" ? "Check" : "Plus"}
      label={`${name}: ${scope} (${node.count} ${t.files})`} touch={touch} busy={node.kind === "file" && pending?.group === group && pending.action === action && pending.paths.includes(node.path)} disabled={disabled} danger={action === "discard"}
      onPress={() => onAction(action, pathsForNode(node), node.kind === "directory" ? { directory: node.path } : undefined)} />;
  });

  const renderNode = (node: ChangeTreeNode, depth: number): ReactNode => {
    const indentation = changeRowIndent(3 + depth);
    if (node.kind === "directory") {
      const expanded = !collapsedIds.has(node.id);
      return <View key={node.id} testID={`gittree-directory-${node.id}`}>
        <ChangeRow row={[repository.id, group, "directory", node.path]} colors={colors} indent={indentation} expanded={expanded} label={`${expanded ? t.collapse : t.expand}: ${repository.path} · ${groupLabel} · ${node.path}`}
          onPress={() => onToggleCollapse(node.id)} actions={buttons(node)} trailing={countBadge(node.count)}>
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
          <Icon name={expanded ? "FolderOpen" : "Folder"} size={16} color={colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ ...text, fontSize: 13, flexShrink: 1 }}>{node.name}</Text>
        </ChangeRow>
        {expanded ? renderChildren(node.children, depth + 1) : null}
      </View>;
    }
    const { name: statusName, color: statusColor } = changeStatus(node.change.kind === "conflict" ? "U" : node.status, colors, language);
    return <ChangeRow row={[repository.id, group, "file", node.path]} key={node.id} testID={`gittree-file-${node.id}`} colors={colors} indent={indentation + 18}
      label={`${t.open}: ${repository.path} · ${groupLabel} · ${changeLabel(node.change)} · ${statusName}`}
      onPress={() => onOpenFile(node.change)} actions={buttons(node)}
      trailing={<Text aria-hidden style={{ color: statusColor, width: statusWidth, textAlign: "center", fontSize: 12, fontWeight: "600" }}>{node.status}</Text>}>
      <FileIcon path={node.path} />
      <Text numberOfLines={1} style={{ ...text, fontSize: 13, flexShrink: 1 }}>{changeLabel(node.change, node.name)}</Text>
    </ChangeRow>;
  };

  const renderChildren = (children: ChangeTreeNode[], depth: number): ReactNode => {
    const rows = children.map(node => renderNode(node, depth));
    if (view === "list") return rows;
    // Center one continuous guide beneath the parent row's 13px chevron.
    const left = changeRowIndent(2 + depth) + 6;
    return <View>
      <View testID="gittree-indent-guide" pointerEvents="none" aria-hidden
        style={{ position: "absolute", top: 0, bottom: 0, left, width: 1, backgroundColor: colors.border }} />
      {rows}
    </View>;
  };

  const countBadge = (value: string | number) => <View style={{ width: statusWidth, alignItems: "center" }}><ScmCount count={value} colors={colors} /></View>;
  const groupActions = count ? actions.map(action => <ScmIconButton key={action} colors={colors} touch={touch} disabled={disabled} icon={action === "discard" ? "Undo2" : action === "unstage" ? "Minus" : group === "conflict" ? "Check" : "Plus"} label={`${actionLabel(action)}: ${repository.path} · ${groupLabel} (${count} ${t.files})`} danger={action === "discard"} onPress={() => onAction(action, nodes.flatMap(pathsForNode), { directory: "." })} />) : null;
  return <View testID={`gittree-change-tree-${group}`}>
    <ChangeRow row={[repository.id, group, "group"]} colors={colors} indent={changeRowIndent(2)} expanded={expandedGroup} label={`${expandedGroup ? t.collapse : t.expand}: ${repository.path} · ${groupLabel}`}
      onPress={() => onToggleCollapse(groupId)} actions={groupActions} trailing={countBadge(search ? `${count}/${total}` : count)}>
      <Icon name={expandedGroup ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
      <Text style={{ ...text, fontSize: 12, fontWeight: "600" }}>{groupLabel}</Text>
    </ChangeRow>
    {expandedGroup ? nodes.length ? renderChildren(nodes, 0) : <Text style={{ ...muted, fontSize: 12, padding: 8, paddingLeft: changeRowIndent(3) }}>{search ? t.noMatches : t.empty}</Text> : null}
  </View>;
}
