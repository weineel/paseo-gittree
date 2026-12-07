import type { PluginTheme } from "@getpaseo/plugin";
import { FlatList, Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import type { WorkflowAction, WorkflowCatalog } from "../shared/workflow-data.ts";
import { FeedbackButton, useTouchControls } from "./button.tsx";
import { DialogButton, DialogFrame } from "./confirm-dialog.tsx";
import { useGitTreeTranslation } from "./i18n/index.ts";
import { ScmCheckbox } from "./scm-controls.tsx";

type Branch = WorkflowCatalog["branches"][number];
type ListItem = { key: string; heading: string } | { key: string; branch: Branch };
type Form = { kind: "create"; head: string } | { kind: "rename"; branch: Branch };

export function BranchesDialog({ colors, repositoryName, testID, catalog, busy, ready, visible, readError, retry, onClose, onAction }: {
  colors: PluginTheme["colors"]; repositoryName: string; testID: string;
  catalog: WorkflowCatalog | null; busy: boolean; ready: boolean; visible: boolean; readError: string | null;
  retry(): void; onClose(): void; onAction(action: WorkflowAction): void;
}) {
  const { t: translate } = useGitTreeTranslation();
  const touch = useTouchControls();
  const { height } = useWindowDimensions();
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [selectedRef, select] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [name, setName] = useState("");
  const [checkout, setCheckout] = useState(true);
  const branches = catalog?.branches ?? [];
  const head = catalog?.head;
  const disabled = busy || !ready;
  const query = search.trim().toLowerCase();
  const matches = (branch: Branch) => branch.name.toLowerCase().includes(query);
  const selected = readError ? undefined : branches.find(branch => (selectedRef === null ? branch.current : branch.ref === selectedRef) && matches(branch));
  const local = selected && !selected.remote ? selected : undefined;
  const canSwitch = !!local && !local.current;
  const rowHeight = touch ? 44 : 32;
  const headingHeight = 26;
  const sectionCount = Number(branches.some(branch => !branch.remote)) + Number(branches.some(branch => branch.remote));
  const listHeight = Math.min(300, height * 0.39, Math.max(96, branches.length * rowHeight + sectionCount * headingHeight + 10));
  const text = { color: colors.foreground, fontSize: 13 };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const sha = { ...muted, fontFamily: "monospace", fontSize: 11 };
  const input = { ...text, minHeight: touch ? 44 : 34, minWidth: 0, paddingHorizontal: 8 };
  const border = { borderWidth: 1, borderColor: colors.border, borderRadius: 4 };

  if (!visible) return null;

  if (form) {
    const action = form.kind === "create" ? translate("workflow.actions.branch-create") : translate("workflow.actions.branch-rename");
    const label = form.kind === "create" ? translate("workflow.newBranch") : translate("workflow.renameBranch");
    const stale = form.kind === "rename"
      ? !branches.some(branch => branch.ref === form.branch.ref && branch.oid === form.branch.oid) && translate("issues.STALE_REF")
      : form.head !== head && translate("issues.STALE_HEAD");
    const canSubmit = !disabled && !stale && !!name.trim() && (form.kind === "create" || name !== form.branch.name);
    const submit = () => {
      if (!canSubmit) return;
      if (form.kind === "rename") onAction({ kind: "branch.rename", branch: form.branch.name, expectedOid: form.branch.oid, name });
      else onAction({ kind: "branch.create", name, startOid: form.head, expectedHead: form.head, checkout });
    };
    return <DialogFrame colors={colors} title={action} subtitle={repositoryName} closeLabel={translate("workflow.close")} onClose={onClose} busy={busy} testID={testID}
      footer={<><DialogButton colors={colors} label={translate("branchesDialog.backToBranches")} onPress={() => setForm(null)} disabled={busy} />
        <DialogButton colors={colors} label={action} primary onPress={submit} disabled={!canSubmit} /></>}>
      {form.kind === "rename" ? <Text selectable style={muted}>{form.branch.name}</Text> : <>
        <Text style={muted}>{translate("workflow.startAtHead")}</Text>
        <Text selectable style={sha}>{form.head}</Text>
      </>}
      <Text style={text}>{label}</Text>
      <TextInput autoFocus accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} editable={!busy} value={name}
        onChangeText={setName} onSubmitEditing={submit} style={{ ...input, ...border, backgroundColor: colors.surface0 }} />
      {form.kind === "create" ? <ScmCheckbox colors={colors} label={translate("workflow.checkoutNew")} checked={checkout} disabled={busy} onPress={() => setCheckout(!checkout)} /> : null}
      {readError || stale ? <Text accessibilityRole="alert" style={{ ...muted, color: colors.statusDanger }}>{readError || stale}</Text> : null}
      {readError ? <View style={{ alignItems: "flex-start" }}><DialogButton colors={colors} label={translate("workflow.retry")} onPress={retry} disabled={busy} /></View> : null}
    </DialogFrame>;
  }

  const locals: ListItem[] = [], remotes: ListItem[] = [];
  for (const branch of branches) {
    if (!matches(branch)) continue;
    const item = { key: branch.ref, branch };
    if (branch.current) locals.unshift(item);
    else (branch.remote ? remotes : locals).push(item);
  }
  const items = [
    ...(locals.length ? [{ key: "local", heading: translate("branchesDialog.localBranches") }, ...locals] : []),
    ...(remotes.length ? [{ key: "remote", heading: translate("branchesDialog.remoteBranches") }, ...remotes] : []),
  ];
  return <DialogFrame colors={colors} title={translate("workflow.branches")} subtitle={repositoryName} closeLabel={translate("workflow.close")} onClose={onClose} busy={busy} testID={testID} scroll={false}
    footer={<>
      <DialogButton colors={colors} label={translate("branchesDialog.newBranch")} disabled={disabled || !head} onPress={() => {
        if (!head) return;
        setName(""); setCheckout(true); setForm({ kind: "create", head });
      }} />
      <View style={{ flex: 1 }} />
      <DialogButton colors={colors} label={translate("workflow.actions.branch-switch")} primary disabled={disabled || !canSwitch}
        onPress={() => { if (local && canSwitch) onAction({ kind: "branch.switch", branch: local.name, expectedOid: local.oid }); }} />
    </>}>
    <View style={{ flexShrink: 1, minHeight: 0, gap: 8, padding: 12 }}>
      <View style={{ ...border, borderColor: searchFocused ? colors.accent : colors.border, backgroundColor: colors.surface0, flexDirection: "row", alignItems: "center", paddingLeft: 8 }}>
        <Icon name="Search" size={15} color={colors.foregroundMuted} />
        <TextInput accessibilityLabel={translate("branchesDialog.findBranch")} placeholder={translate("branchesDialog.findBranch")} placeholderTextColor={colors.foregroundMuted} autoFocus={!touch}
          autoCapitalize="none" autoCorrect={false} editable={!busy} value={search} onChangeText={setSearch}
          onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} style={{ ...input, flex: 1, outlineWidth: 0 }} />
      </View>
      <FlatList testID="gittree-branch-list" data={readError ? [] : items} keyExtractor={item => item.key} keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup" accessibilityLabel={translate("workflow.branches")} style={{ height: listHeight, minHeight: 0, flexShrink: 1, ...border, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ padding: 4 }} renderItem={({ item }) => {
          if ("heading" in item) return <View style={{ minHeight: headingHeight, justifyContent: "center", paddingHorizontal: 8 }}>
            <Text accessibilityRole="header" style={{ ...muted, fontWeight: "600" }}>{item.heading}</Text>
          </View>;
          const { branch } = item;
          const checked = selected === branch;
          return <FeedbackButton colors={colors} accessibilityRole="radio" aria-checked={checked} disabled={disabled}
            accessibilityLabel={`${branch.name}${branch.remote ? ` (${translate("workflow.remoteRef")})` : ""}`} accessibilityHint={branch.current ? translate("workflow.current") : undefined} onPress={() => select(branch.ref)}
            style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8 }}>
            <Icon name={branch.remote ? "Cloud" : "GitBranch"} size={14} color={checked ? colors.accent : colors.foregroundMuted} />
            <Text numberOfLines={1} style={{ ...text, flex: 1, minWidth: 0, fontWeight: checked ? "600" : "400" }}>{branch.name}</Text>
            {branch.current ? <Text style={{ ...muted, fontSize: 11, paddingHorizontal: 5, borderRadius: 4, backgroundColor: colors.surface2 }}>{translate("workflow.current")}</Text> : null}
            <Text style={sha}>{branch.oid.slice(0, 8)}</Text>
          </FeedbackButton>;
        }} ListEmptyComponent={<View style={{ alignItems: "flex-start", gap: 8, padding: 8 }}>
          <Text accessibilityRole={readError ? "alert" : undefined} style={{ ...muted, color: readError ? colors.statusDanger : colors.foregroundMuted }}>
            {readError ?? (!ready ? translate("workflow.loading") : query ? translate("branchesDialog.noMatches") : translate("workflow.noBranches"))}
          </Text>
          {readError ? <DialogButton colors={colors} label={translate("workflow.retry")} onPress={retry} disabled={busy} /> : null}
        </View>} />
      <View style={{ ...border, backgroundColor: colors.surface0, paddingHorizontal: 10, paddingVertical: 8, gap: 6 }}>
        <View testID="gittree-branch-detail" style={{ height: 65, gap: 3 }}>
          {selected ? <>
            <ScrollView key={selected.ref} style={{ height: 34, flexGrow: 0 }}>
              <Text selectable style={{ ...text, lineHeight: 17, fontWeight: "600" }}>{selected.name}</Text>
            </ScrollView>
            <Text selectable style={{ ...sha, lineHeight: 14 }}>{selected.oid}</Text>
          </> : <Text style={muted}>{ready && !head ? translate("workflow.needHead") : translate("workflow.chooseBranch")}</Text>}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
          <DialogButton colors={colors} label={translate("branchesDialog.rename")} disabled={disabled || !local} onPress={() => {
            if (local) { setName(local.name); setForm({ kind: "rename", branch: local }); }
          }} />
          <DialogButton colors={colors} label={translate("workflow.actions.branch-delete")} danger disabled={disabled || !canSwitch}
            onPress={() => { if (local && canSwitch) onAction({ kind: "branch.delete", branch: local.name, expectedOid: local.oid }); }} />
        </View>
      </View>
    </View>
  </DialogFrame>;
}
