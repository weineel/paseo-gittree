import { FeedbackButton } from "./button.tsx";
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
    statuses: { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict", "?": "Untracked", ".": "Unchanged" },
  },
  "zh-CN": {
    groups: { index: "暂存的更改", worktree: "更改", conflict: "合并更改" },
    stage: "暂存", unstage: "取消暂存", discard: "丢弃", resolve: "标记已解决",
    files: "个显示的文件", expand: "展开文件夹", collapse: "折叠文件夹", open: "查看差异", empty: "没有更改", noMatches: "没有匹配的更改",
    statuses: { M: "已修改", A: "新增", D: "已删除", R: "已重命名", C: "已复制", T: "类型已变更", U: "冲突", "?": "未跟踪", ".": "未变更" },
  },
};

export function ChangeTree({ colors, repository, group, view = "tree", compactFolders = true, collapsed = [], search = "", language = "en", disabled = false, pending, touch = false, onToggleCollapse, onOpenFile, onAction }: ChangeTreeProps) {
  const t = labels[language];
  const nodes = useMemo(() => buildChangeTree(repository, group, { view, compactFolders, search }), [repository, group, view, compactFolders, search]);
  const collapsedIds = new Set(collapsed);
  const count = nodes.reduce((total, node) => total + node.count, 0);
  const total = groupChanges(repository.status?.changes ?? [])[group].length;
  const groupLabel = t.groups[group];
  const statusLabels: Record<string, string> = t.statuses;
  const text = { color: colors.foreground };
  const muted = { color: colors.foregroundMuted };
  const actions: ChangeAction[] = group === "index" ? ["unstage"] : group === "conflict" ? ["stage"] : ["discard", "stage"];
  const statusWidth = Math.max(26, (search ? `${count}/${total}`.length : String(repository.status?.changes.length ?? 0).length) * 7 + 12);
  const actionLabel = (action: ChangeAction) => group === "conflict" && action === "stage" ? t.resolve : t[action];
  const height = touch ? 44 : 26;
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
    const indentation = 12 + depth * 12;
    if (node.kind === "directory") {
      const expanded = !collapsedIds.has(node.id);
      return <View key={node.id} testID={`gittree-directory-${node.id}`}>
        <View style={{ paddingLeft: indentation, flexDirection: "row", alignItems: "center", minHeight: height }}>
          <FeedbackButton colors={colors} variant="navigation" accessibilityRole="button" accessibilityLabel={`${expanded ? t.collapse : t.expand}: ${repository.path} · ${groupLabel} · ${node.path}`}
            accessibilityState={{ expanded }} aria-expanded={expanded}
            style={{ minHeight: height, flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5 }}
            onPress={() => onToggleCollapse(node.id)}>
            <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
            <Icon name={expanded ? "FolderOpen" : "Folder"} size={15} color={colors.foregroundMuted} />
            <Text numberOfLines={1} style={{ ...text, fontSize: 13, flexShrink: 1 }}>{node.name}</Text>
          </FeedbackButton>
          <View style={{ flexDirection: "row", alignItems: "center" }}>{buttons(node)}<View style={{ width: statusWidth, alignItems: "center" }}><ScmCount count={node.count} colors={colors} /></View></View>
        </View>
        {expanded ? node.children.map((child) => renderNode(child, depth + 1)) : null}
      </View>;
    }
    const statusName = node.change.kind === "conflict" ? t.statuses.U : statusLabels[node.status] ?? node.status;
    const statusColor = node.change.kind === "conflict" ? colors.statusWarning : node.status === "D" ? colors.statusDanger : node.status === "A" || node.status === "?" ? colors.statusSuccess : colors.foregroundMuted;
    return <View key={node.id} testID={`gittree-file-${node.id}`} style={{ paddingLeft: indentation + 18, flexDirection: "row", alignItems: "center", minHeight: height }}>
      <FeedbackButton colors={colors} variant="navigation" accessibilityRole="button" accessibilityLabel={`${t.open}: ${repository.path} · ${groupLabel} · ${changeLabel(node.change)} · ${statusName}`}
        style={{ minHeight: height, flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, gap: 5 }}
        onPress={() => onOpenFile(node.change)}>
        <Icon name="FileText" size={15} color={statusColor} />
        <Text numberOfLines={1} style={{ ...text, fontSize: 13, flexShrink: 1 }}>{changeLabel(node.change, node.name)}</Text>
      </FeedbackButton>
      <View style={{ flexDirection: "row", alignItems: "center" }}>{buttons(node)}<Text accessibilityLabel={statusName} style={{ color: statusColor, width: statusWidth, textAlign: "center", fontSize: 12, fontWeight: "600" }}>{node.status}</Text></View>
    </View>;
  };

  return <View testID={`gittree-change-tree-${group}`}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: height, backgroundColor: colors.surface1 }}>
      <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={`${expandedGroup ? t.collapse : t.expand}: ${repository.path} · ${groupLabel}`} aria-expanded={expandedGroup} accessibilityState={{ expanded: expandedGroup }} onPress={() => onToggleCollapse(groupId)} style={{ flex: 1, minHeight: height, flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Icon name={expandedGroup ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
        <Text style={{ ...text, fontSize: 12, fontWeight: "600" }}>{groupLabel}</Text>
      </FeedbackButton>
      {count ? actions.map(action => <ScmIconButton key={action} colors={colors} touch={touch} disabled={disabled} icon={action === "discard" ? "Undo2" : action === "unstage" ? "Minus" : group === "conflict" ? "Check" : "Plus"} label={`${actionLabel(action)}: ${repository.path} · ${groupLabel} (${count} ${t.files})`} danger={action === "discard"} onPress={() => onAction(action, nodes.flatMap(pathsForNode), { directory: "." })} />) : null}
      <View style={{ width: statusWidth, alignItems: "center" }}><ScmCount count={search ? `${count}/${total}` : count} colors={colors} /></View>
    </View>
    {expandedGroup ? nodes.length ? nodes.map((node) => renderNode(node, 0)) : <Text style={{ ...muted, fontSize: 12, padding: 8 }}>{search ? t.noMatches : t.empty}</Text> : null}
  </View>;
}
