import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Text, View, type ViewStyle } from "react-native";
import type { HistoryRef, HistoryRow } from "../shared/history.ts";
import { FeedbackButton } from "./button.tsx";
import type { GraphEdge, HistoryGraphRow } from "./history-model.ts";
import { ScmIconButton } from "./scm-controls.tsx";
import { useTooltip } from "./tooltip.tsx";
import { pointerMenuEvents, type MenuPosition } from "./action-menu.tsx";

type Colors = PluginTheme["colors"];
const palette = ["#d79350", "#49a8ee", "#c169de", "#42b5be", "#75af65", "#d97b98"];
const laneColor = (index: number) => palette[index % palette.length]!;
const x = (lane: number) => 12 + lane * 13;
export const trackWidth = (row?: HistoryGraphRow) => row ? x(row.laneCount) + 2 : 8;
export const visibleGitText = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, character => "\\x" + character.charCodeAt(0).toString(16).padStart(2, "0"));

function Edge({ edge, height }: { edge: GraphEdge; height: number }) {
  const left = x(edge.fromLane), right = x(edge.toLane);
  const top = edge.fromY * height, bottom = edge.toY * height;
  const color = laneColor(edge.colorIndex);
  if (left === right) return <View style={{ position: "absolute", left: left - .75, top, width: 1.5, height: bottom - top, backgroundColor: color }} />;
  // Sample the curve in logical pixels. The host renders native Views on all platforms.
  const steps = 8;
  const points = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const progress = edge.kind === "parent" ? Math.sin(t * Math.PI / 2) : t * t * (3 - 2 * t);
    return [left + (right - left) * progress, top + (bottom - top) * t] as const;
  });
  return <>{points.slice(1).map(([bx, by], i) => {
    const [ax, ay] = points[i]!;
    const length = Math.hypot(bx - ax, by - ay);
    return <View key={i} style={{ position: "absolute", left: (ax + bx - length) / 2, top: (ay + by) / 2 - .75, width: length + .5, height: 1.5, backgroundColor: color, transform: [{ rotate: Math.atan2(by - ay, bx - ax) + "rad" }] }} />;
  })}</>;
}

export function ThroughTracks({ row }: { row?: HistoryGraphRow }) {
  return <View accessible={false} pointerEvents="none" style={{ alignSelf: "stretch", width: trackWidth(row) }}>
    {row?.outputLanes.map((lane, column) => {
      const width = lane.id === row.laneId ? 3 : 1.5;
      return <View key={lane.id} style={{ position: "absolute", left: x(column) - width / 2, top: 0, bottom: 0, width, backgroundColor: laneColor(lane.colorIndex) }} />;
    })}
  </View>;
}

function GraphCell({ row, head, expanded, colors, height }: { row: HistoryGraphRow; head: boolean; expanded: boolean; colors: Colors; height: number }) {
  const merge = row.parents.length > 1, hollow = head || merge || row.boundary;
  const size = head ? 13 : merge ? 11 : 9;
  const color = laneColor(row.colorIndex);
  return <View accessible={false} pointerEvents="none" style={{ width: trackWidth(row), height }}>
    {row.edges.map((edge, i) => <Edge key={i} edge={edge} height={height} />)}
    {expanded && row.outputLanes[row.nodeLane]?.id === row.laneId && <View style={{ position: "absolute", top: height / 2, bottom: 0, left: x(row.nodeLane) - 1.5, width: 3, backgroundColor: color }} />}
    <View testID={head ? "gittree-graph-head" : merge ? "gittree-graph-merge" : "gittree-graph-node"} style={{ position: "absolute", alignItems: "center", justifyContent: "center", left: x(row.nodeLane) - size / 2, top: (height - size) / 2, width: size, height: size, borderRadius: row.boundary ? 2 : size / 2, borderWidth: head ? 2.5 : 1.5, borderColor: color, backgroundColor: hollow ? colors.surface0 : color }}>
      {merge && !head && <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: color }} />}
    </View>
  </View>;
}

function HistoryLabel({ text, style, children, testID }: { text: string; style: ViewStyle; children: ReactNode; testID?: string }) {
  const tip = useTooltip(text);
  return <View ref={tip.anchor} collapsable={false} testID={testID}
    onPointerEnter={event => { if (event.nativeEvent.pointerType !== "touch") tip.show(); }} onPointerLeave={tip.hide} onPointerDown={tip.hide}
    style={style}>{children}</View>;
}

function RefBadge({ gitRef, head, color }: { gitRef: HistoryRef; head: boolean; color: string }) {
  const name = visibleGitText(gitRef.name.replace(/^refs\/(heads|remotes|tags)\//, ""));
  return <HistoryLabel text={name} testID="gittree-history-ref"
    style={{ marginLeft: 4, minWidth: 0, flexShrink: 1, flexDirection: "row", alignItems: "center", paddingHorizontal: 5, gap: 3, borderRadius: 12, backgroundColor: color }}>
    <Icon name={gitRef.kind === "remote" ? "Cloud" : gitRef.kind === "tag" ? "Tag" : head ? "CircleDot" : "GitBranch"} size={12} color="#171b22" />
    <Text selectable={false} numberOfLines={1} style={{ color: "#171b22", fontSize: 11, flexShrink: 1 }}>{name}</Text>
  </HistoryLabel>;
}

export function CommitRow({ row, tracks, head, expanded, selected, information, height, colors, touch, toggle, toggleInfo, openMenu }: {
  row: HistoryRow; tracks?: HistoryGraphRow; head: boolean; expanded: boolean; selected: boolean; information: boolean; height: number; colors: Colors;
  touch: boolean; toggle(): void; toggleInfo(): void; openMenu?(position: MenuPosition): void;
}) {
  const { t: translate } = useGitTreeTranslation();
  const refs = row.refs.filter(ref => ref.kind !== "head" || row.refs.length === 1);
  const subject = visibleGitText(row.subject) || (row.metadataState === "ready" ? translate("historyGraph.noSubject") : translate("historyGraph.commitMetadataUnavailable"));
  const author = visibleGitText(row.author?.name ?? "");
  return <View {...pointerMenuEvents(openMenu)} style={{ height, justifyContent: "center", borderRadius: 4, backgroundColor: selected ? colors.surface2 : undefined }}>
    <FeedbackButton colors={colors} testID={`gittree-history-commit-${row.oid}`} accessibilityRole="button" accessibilityLabel={`${translate("historyGraph.inspectCommit")}: ${subject} · ${row.oid}`}
      aria-expanded={expanded} onPress={toggle} style={{ height, alignSelf: "stretch", flexDirection: "row", alignItems: "center", paddingRight: expanded ? touch ? 48 : 28 : 6 }}>
      {tracks ? <GraphCell row={tracks} height={height} head={head} expanded={expanded} colors={colors} /> : <View style={{ width: trackWidth() }} />}
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "baseline" }}>
        <HistoryLabel text={subject} style={{ flexShrink: 1, minWidth: 0 }}>
          <Text selectable={false} numberOfLines={1} style={{ fontSize: 13, color: colors.foreground, fontWeight: head ? "700" : "400" }}>{subject}</Text>
        </HistoryLabel>
        {author ? <HistoryLabel text={author} style={{ marginLeft: 6, maxWidth: "32%" }}>
          <Text selectable={false} numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>{author}</Text>
        </HistoryLabel> : null}
      </View>
      <View style={{ maxWidth: "43%", flexDirection: "row", alignItems: "center" }}>{refs.slice(0, 3).map(ref =>
        <RefBadge key={ref.name} gitRef={ref} head={head} color={laneColor(tracks?.colorIndex ?? 0)} />)}</View>
    </FeedbackButton>
    {expanded && <View style={{ position: "absolute", right: 2 }}>
      <ScmIconButton colors={colors} touch={touch} icon="Info" label={translate("historyGraph.commitInformation")} active={information} onPress={toggleInfo} />
    </View>}
  </View>;
}
