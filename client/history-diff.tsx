import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation, formatNumber, issueMessage } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { parseHunks } from "../shared/diff-hunks.ts";
import { historyFileRpc, type HistoryFile } from "../shared/history.ts";
import { FeedbackButton, textButtonStyle } from "./button.tsx";
import { LogNotice, useDiagnostic } from "./diagnostics.tsx";
import type { DisplayDiff } from "./diff-model.ts";
import { DiffCode } from "./diff-code.tsx";
import type { HistoryDiffRequest } from "./diff-navigation.ts";
import { FileImagePreview } from "./image-diff.tsx";
import { ScmIconButton } from "./scm-controls.tsx";

export function HistoryDiffPanel({ request, colors, touch, available, onBack }: {
  request: HistoryDiffRequest; colors: PluginTheme["colors"]; touch: boolean; available: boolean; onBack(): void;
}) {
  const { t: translate, locale } = useGitTreeTranslation();
  const read = useRpc(historyFileRpc);
  const [file, setFile] = useState<HistoryFile | null>(null);
  const [diff, setDiff] = useState<DisplayDiff | null>(null);
  const [error, setError] = useState("");
  const [full, setFull] = useState(true);
  const [retry, setRetry] = useState(0);
  const { workspaceId, repositoryId, snapshotId, fileToken } = request;
  useEffect(() => {
    if (!available) return;
    let live = true;
    setError("");
    void read({ workspaceId, repositoryId, snapshotId, fileToken }).then(result => {
      if (!live) return;
      const display = result.kind === "text" ? { group: "history" as const, path: result.entry.path, originalPath: result.entry.originalPath,
        baseText: result.old.text, hunks: parseHunks(result.patch ?? "") } : null;
      setFile(result);
      setDiff(display);
    }).catch(reason => { if (live) setError(String(reason?.message ?? reason)); });
    return () => { live = false; };
  }, [read, available, workspaceId, repositoryId, snapshotId, fileToken, retry]);
  useDiagnostic(error || file?.warnings.join("\n"), "historyDiff", request.repositoryPath);
  const text = { color: colors.foreground, fontSize: 13 };
  return <View testID="gittree-history-file" style={{ flex: 1, minHeight: 0, padding: 10, gap: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Text selectable style={{ ...text, flex: 1, fontWeight: "600" }}>{file?.entry.originalPath ? file.entry.originalPath + " → " : ""}{request.path}</Text>
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={translate("historyDiff.refreshDiff")} disabled={!available} onPress={() => setRetry(n => n + 1)} />
      <ScmIconButton colors={colors} touch={touch} icon="X" label={translate("historyDiff.closeDiff")} onPress={onBack} />
    </View>
    <GitValue label={`${translate("historyDiff.readOnlyCommitComparison")} ·`} value={`${request.parent?.slice(0, 8) ?? "∅"} → ${request.oid.slice(0, 8)}`} style={{ color: colors.foregroundMuted, fontSize: 12 }} />
    {file && <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>{file.old.mode} → {file.new.mode} · {translate("diffPanel.byteRange", { old: file.old.size === null ? "?" : formatNumber(locale, file.old.size), new: file.new.size === null ? "?" : formatNumber(locale, file.new.size) })}</Text>}
    {error ? <><LogNotice error={error} colors={colors} /><Text style={text}>{translate("historyDiff.ifTheSnapshotExpiredReturnToGraphRefresh")}</Text></> : null}
    {file && <FileImagePreview image={file.image} scope={request} colors={colors} touch={touch}>
      {diff ? <>
        <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 6 }}>{[true, false].map(value =>
          <FeedbackButton key={String(value)} colors={colors} accessibilityRole="tab" aria-selected={full === value} style={textButtonStyle(colors, touch)} onPress={() => setFull(value)}>
            <Text style={text}>{value ? translate("historyDiff.fullFile") : translate("historyDiff.changesOnly")}</Text>
          </FeedbackButton>)}</View>
        <DiffCode diff={diff} full={full} colors={colors} touch={touch} blocked />
      </> : <Text selectable style={text}>{[issueMessage(translate, file.issue) ?? file.reason, file.old.text ?? file.old.oid, file.new.text ?? file.new.oid].filter(Boolean).join("\n")}</Text>}
    </FileImagePreview>}
  </View>;
}
