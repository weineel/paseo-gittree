import type { PluginTheme } from "@getpaseo/plugin";

const labels: Record<"en" | "zh-CN", Record<string, string>> = {
  en: { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict", "?": "Untracked", ".": "Unchanged" },
  "zh-CN": { M: "已修改", A: "新增", D: "已删除", R: "已重命名", C: "已复制", T: "类型已变更", U: "冲突", "?": "未跟踪", ".": "未变更" },
};

export function changeStatus(status: string, colors: PluginTheme["colors"], language: "en" | "zh-CN") {
  const color = status === "U" ? colors.statusWarning : status === "D" ? colors.statusDanger :
    status === "A" || status === "?" ? colors.statusSuccess : colors.foregroundMuted;
  return { name: labels[language][status] ?? status, color };
}
