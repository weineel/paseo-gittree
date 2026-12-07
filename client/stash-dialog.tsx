import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { ScmCheckbox } from "./scm-controls.tsx";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import type { WorkflowAction, WorkflowCatalog } from "../shared/workflow-data.ts";
import { FeedbackButton, useTouchControls } from "./button.tsx";
import { DialogButton, DialogFrame } from "./confirm-dialog.tsx";

type Props = {
  colors: PluginTheme["colors"]; repositoryName: string; testID: string;
  busy: boolean; ready: boolean; onClose(): void; onAction(action: WorkflowAction): void;
};

export function SaveStashDialog({ colors, repositoryName, testID, busy, ready, onClose, onAction }: Props) {
  const { t: translate } = useGitTreeTranslation();
  const input = useRef<TextInput>(null);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(false);
  return <DialogFrame colors={colors} title={translate("workflow.actions.stash-save")} onShow={() => requestAnimationFrame(() => input.current?.focus())} subtitle={repositoryName} closeLabel={translate("stashDialog.close")} onClose={onClose} busy={busy} testID={testID} footer={<>
    <DialogButton colors={colors} label={translate("workflow.cancel")} onPress={onClose} disabled={busy} />
    <DialogButton colors={colors} label={translate("workflow.actions.stash-save")} primary disabled={!ready || busy} onPress={() => onAction({ kind: "stash.save", message, includeUntracked })} />
  </>}>
    <Text style={{ color: colors.foreground, fontSize: 13 }}>{translate("stashDialog.messageOptional")}</Text>
    <TextInput ref={input} autoFocus accessibilityLabel={translate("workflow.stashMessage")} editable={!busy} value={message} onChangeText={setMessage}
      style={{ minHeight: 34, paddingHorizontal: 8, borderRadius: 4, borderWidth: 1, borderColor: colors.border, color: colors.foreground }} />
    <ScmCheckbox colors={colors} label={translate("workflow.includeUntracked")} checked={includeUntracked} onPress={() => setIncludeUntracked(!includeUntracked)} disabled={busy} />
  </DialogFrame>;
}

type Selection = { selector: string; oid: string; listToken: string };
export function ManageStashesDialog({ colors, repositoryName, testID, busy, ready, onClose, onAction, catalog, visible, readError, retry, running, cancelJob }: Props & {
  catalog: WorkflowCatalog | null; visible: boolean; readError: string | null; retry(): void; running: boolean; cancelJob?: () => void;
}) {
  const { t: translate } = useGitTreeTranslation();

  const touch = useTouchControls();
  const { height } = useWindowDimensions();
  const [selection, select] = useState<Selection | null>(null);
  const [restoreIndex, setRestoreIndex] = useState(false);
  const list = useRef<ScrollView>(null);
  const offset = useRef(0);
  const selected = selection && selection.listToken === catalog?.stashToken
    ? catalog.stashes.find(stash => stash.selector === selection.selector && stash.oid === selection.oid) : undefined;
  useEffect(() => {
    if (ready && catalog) select(previous => previous?.listToken === catalog.stashToken ? previous : null);
  }, [ready, catalog?.stashToken]);
  const disabled = busy || !ready || !selected;
  const apply = (kind: "stash.restore" | "stash.drop") => {
    if (disabled || !selection) return;
    onAction(kind === "stash.restore" ? { kind, ...selection, restoreIndex } : { kind, ...selection });
  };
  return <DialogFrame colors={colors} title={translate("stashDialog.manageStashes")} subtitle={repositoryName} closeLabel={translate("stashDialog.close")} onClose={onClose} busy={busy && !running} visible={visible} testID={testID} scroll={false}
    footer={<>
      <DialogButton colors={colors} label={translate("stashDialog.drop")} danger disabled={disabled} onPress={() => apply("stash.drop")} />
      <View style={{ flex: 1 }} />
      {cancelJob ? <DialogButton colors={colors} label={translate("workflow.cancel")} onPress={cancelJob} /> : null}
      <DialogButton colors={colors} label={translate("stashDialog.restore")} primary disabled={disabled} onPress={() => apply("stash.restore")} />
    </>}>
    <View style={{ flexShrink: 1, minHeight: 0 }}>
      <ScrollView testID="gittree-stash-list" ref={list} accessibilityRole="radiogroup" style={{ height: Math.min(228, height * 0.35), flexShrink: 1, minHeight: 0 }}
        contentContainerStyle={{ padding: 4 }} onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}
        onContentSizeChange={() => { if (offset.current > 0) list.current?.scrollTo({ y: offset.current, animated: false }); }}>
        {catalog?.stashes.map(stash => {
          const checked = selected === stash;
          return <FeedbackButton colors={colors} key={stash.selector + stash.oid} accessibilityRole="radio" accessibilityLabel={stash.selector + ": " + stash.subject} aria-checked={checked} disabled={!ready || busy}
            onPress={() => select({ selector: stash.selector, oid: stash.oid, listToken: catalog.stashToken })}
            style={{ minHeight: touch ? 44 : 30, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontFamily: "monospace" }}>{stash.selector}</Text>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, color: checked ? colors.accent : colors.foreground }}>{stash.subject}</Text>
          </FeedbackButton>;
        })}
        {!catalog?.stashes.length && !readError ? <Text style={{ color: colors.foregroundMuted, fontSize: 13, padding: 8 }}>{ready ? translate("workflow.noStashes") : translate("workflow.loading")}</Text> : null}
      </ScrollView>
      <View testID="gittree-stash-detail" style={{ height: 92, paddingHorizontal: 12, paddingVertical: 7, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, gap: 3 }}>
        {readError ? <>
          <ScrollView style={{ flex: 1, minHeight: 0 }}><Text selectable accessibilityRole="alert" style={{ fontSize: 12, color: colors.statusDanger }}>{readError}</Text></ScrollView>
          <View style={{ alignItems: "flex-start" }}><DialogButton colors={colors} label={translate("workflow.retry")} onPress={retry} disabled={busy} /></View>
        </> : selected ? <>
          <Text selectable style={{ color: colors.foreground, fontSize: 12, fontFamily: "monospace", fontWeight: "600" }}>{selected.selector}</Text>
          <ScrollView testID="gittree-stash-subject" key={selected.selector + selected.oid} style={{ flex: 1, minHeight: 0 }}><Text selectable style={{ color: colors.foreground, fontSize: 13 }}>{selected.subject}</Text></ScrollView>
          <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: 11, lineHeight: 15 }}>{selected.oid}</Text>
        </> : <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{translate("stashDialog.selectAStashToViewItsDetails")}</Text>}
      </View>
      <View style={{ paddingHorizontal: 6, paddingVertical: 3 }}><ScmCheckbox colors={colors} label={translate("stashDialog.restoreStagedState")} checked={restoreIndex} onPress={() => setRestoreIndex(!restoreIndex)} disabled={busy} /></View>
    </View>
  </DialogFrame>;
}
