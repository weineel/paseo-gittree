import { formatMessage, issueMessage, messages, type Language } from "./i18n/index.ts";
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

export function HistoryDiffPanel({ request, colors, language, touch, available, onBack }: {
  request: HistoryDiffRequest; colors: PluginTheme["colors"]; language: Language; touch: boolean; available: boolean; onBack(): void;
}) {
  const copy = messages(language).historyDiff;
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
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={copy.refreshDiff} disabled={!available} onPress={() => setRetry(n => n + 1)} />
      <ScmIconButton colors={colors} touch={touch} icon="X" label={copy.closeDiff} onPress={onBack} />
    </View>
    <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>{copy.readOnlyCommitComparison} · {request.parent?.slice(0, 8) ?? "∅"} → {request.oid.slice(0, 8)}</Text>
    {file && <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>{file.old.mode} → {file.new.mode} · {formatMessage(language, messages(language).diffPanel.byteRange, { old: file.old.size ?? "?", new: file.new.size ?? "?" })}</Text>}
    {error ? <><LogNotice error={error} colors={colors} language={language} /><Text style={text}>{copy.ifTheSnapshotExpiredReturnToGraphRefresh}</Text></> : null}
    {file && <FileImagePreview image={file.image} scope={request} colors={colors} language={language} touch={touch}>
      {diff ? <>
        <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 6 }}>{[true, false].map(value =>
          <FeedbackButton key={String(value)} colors={colors} accessibilityRole="tab" aria-selected={full === value} style={textButtonStyle(colors, touch)} onPress={() => setFull(value)}>
            <Text style={text}>{value ? copy.fullFile : copy.changesOnly}</Text>
          </FeedbackButton>)}</View>
        <DiffCode diff={diff} full={full} colors={colors} language={language} touch={touch} blocked />
      </> : <Text selectable style={text}>{[issueMessage(language, file.issue) ?? file.reason, file.old.text ?? file.old.oid, file.new.text ?? file.new.oid].filter(Boolean).join("\n")}</Text>}
    </FileImagePreview>}
  </View>;
}
