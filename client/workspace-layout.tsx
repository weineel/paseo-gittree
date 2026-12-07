import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, Platform, View, type ViewStyle } from "react-native";
import { layoutPreferences } from "../shared/preferences.ts";
import { canResizeSections, fitSections, resizeSections } from "./layout-model.ts";
import { useWorkspaceSession } from "./session-context.tsx";
import { useGitTreeTranslation } from "./i18n/index.ts";

export interface WorkspaceSection { id: string; expanded: boolean; header: ReactNode; content: ReactNode }
// React Native's cursor type only includes native cursors; React Native Web accepts CSS cursors.
const resizeCursor = (Platform.OS === "web" ? { cursor: "row-resize" } : {}) as ViewStyle;
const dragOverlay = { ...resizeCursor, position: "fixed", inset: 0, zIndex: 2000 } as unknown as ViewStyle;
function Handle({ id, label, colors, touch, enabled, active, onStart, onMove, onEnd }: { id: string; label: string; colors: PluginTheme["colors"]; touch: boolean; enabled: boolean; active: boolean; onStart(): void; onMove(delta: number): void; onEnd(): void }) {
  const [hovered, setHovered] = useState(false);
  const callbacks = useRef({ onStart, onMove, onEnd }); callbacks.current = { onStart, onMove, onEnd };
  const responder = useMemo(() => PanResponder.create({ onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true, onPanResponderTerminationRequest: () => false, onPanResponderGrant: () => callbacks.current.onStart(), onPanResponderMove: (_, gesture) => callbacks.current.onMove(gesture.dy), onPanResponderRelease: () => callbacks.current.onEnd(), onPanResponderTerminate: () => callbacks.current.onEnd() }), []);
  const highlighted = enabled && (hovered || active);
  return <View testID={id} accessibilityLabel={label} accessibilityState={{ disabled: !enabled }}
    {...(enabled ? responder.panHandlers : {})} onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    style={[{ height: touch ? 12 : 8, justifyContent: "center", backgroundColor: colors.surface0 }, enabled ? resizeCursor : undefined]}>
    <View testID="gittree-resize-highlight" pointerEvents="none" style={{ height: highlighted ? 2 : 1, backgroundColor: highlighted ? colors.accent : colors.border }} />
  </View>;
}
export function WorkspaceLayout({ header, sections, wide, touch, colors }: { header: ReactNode; sections: WorkspaceSection[]; wide: boolean; touch: boolean; colors: PluginTheme["colors"] }) {
  const { t: translate } = useGitTreeTranslation();
  const resizeLabel = translate("layout.resize");
  const { hostId, workspaceId, session } = useWorkspaceSession();
  const settings = useSettings(layoutPreferences);
  const key = JSON.stringify([hostId, workspaceId, wide ? "wide" : "narrow"]);
  const [area, setArea] = useState({ height: 0, width: 0 });
  const { height, width } = area;
  const [edits, setEdits] = useState<Record<string, Record<string, number>>>({});
  const [pending, setPending] = useState(false);
  const intent = useRef(0), attempt = useRef("");
  const saved = settings.status === "ready" ? settings.values.layouts[key] ?? {} : {};
  const desired = edits[key] ?? saved;
  useEffect(() => {
    if (!pending || settings.status !== "ready" || settings.saving) return;
    const token = `${intent.current}:${settings.revision}`;
    if (attempt.current === token) return;
    attempt.current = token; const generation = intent.current;
    void settings.save({ layouts: { ...settings.values.layouts, ...edits } }, settings.revision).then(ok => {
      if (ok && generation === intent.current) { setPending(false); setEdits({}); }
      if (!ok) session.record({ source: { key: "layout" }, title: { key: "layoutSaveFailed" }, level: "error" });
    });
  }, [pending, settings.status, settings.status === "ready" ? settings.revision : "", settings.saving]);
  const [resizing, setResizing] = useState<string | null>(null);
  const row = touch ? 44 : 28, separator = touch ? 12 : 8;
  const visible = wide ? sections.filter(section => section.id !== "graph") : sections;
  const sizes = fitSections(Math.max(0, height - (touch ? 48 : 36)), row, separator, visible.map(section => ({ ...section, desired: desired[section.id] })));
  const resizable = (index: number) => canResizeSections(sizes.map(size => size.height), visible.map(section => section.expanded), index, row);
  const left = sections.filter(section => section.id !== "graph");
  const drag = useRef<number[]>([]), current = useRef<Record<string, number>>({});
  const change = (values: Record<string, number>) => { current.current = { ...desired, ...values }; setEdits(previous => ({ ...previous, [key]: current.current })); };
  const finish = () => { setResizing(null); intent.current++; setPending(true); };
  const graph = sections.find(section => section.id === "graph");
  const graphIndex = visible.findIndex(section => section.id === "graph");
  const graphTop = wide ? 0 : (touch ? 48 : 36) + sizes.slice(0, graphIndex).reduce((total, section) => total + section.height + separator, 0);
  const graphHeight = wide ? graph?.expanded ? Math.max(row, Math.min(desired.graph ?? height, height)) : row : sizes[graphIndex]?.height ?? row;
  const adjust = (index: number, delta: number) => {
    const next = resizeSections(drag.current, visible.map(section => section.expanded), index, delta, row);
    change(Object.fromEntries(visible.filter(section => section.expanded).map(section => [section.id, next[visible.indexOf(section)]])));
  };

  return <View onLayout={event => setArea(event.nativeEvent.layout)} style={{ flex: 1, minHeight: 0, position: "relative" }}>
    <View testID="gittree-source-control" style={{ width: wide ? 380 : undefined, height, minHeight: 0, borderRightWidth: wide ? 1 : 0, borderColor: colors.border }}>
      {header}
      {left.map(section => {
        const index = sizes.findIndex(size => size.id === section.id);
        return <View key={section.id} style={{ flexShrink: 0 }}>
          <View testID={`gittree-section-${section.id}`} aria-busy={pending} style={{ height: sizes[index]?.height ?? row, minHeight: row, overflow: "hidden" }}>
            <View style={{ height: row }}>{section.header}</View>
            <View style={{ flex: 1, minHeight: 0, display: section.expanded ? "flex" : "none" }}>{section.content}</View>
          </View>
          {index < sizes.length - 1 ? <Handle id={`gittree-resize-${section.id}`} label={resizeLabel} colors={colors} touch={touch} enabled={resizable(index)} active={resizing === section.id} onStart={() => { setResizing(section.id); drag.current = sizes.map(size => size.height); }} onMove={delta => adjust(index, delta)} onEnd={finish} /> : null}
          {!wide && section.id === "changes" ? <View style={{ height: graphHeight + separator }} /> : null}
        </View>;
      })}
    </View>
    {graph ? <View style={{ position: "absolute", left: wide ? 380 : 0, top: graphTop, width: wide ? Math.max(0, width - 380) : width, height: graphHeight + separator }}>
      <View testID="gittree-section-graph" style={{ height: Math.max(row, graphHeight - (wide ? separator : 0)), minHeight: row }}><View style={{ height: row }}>{graph.header}</View><View style={{ flex: 1, minHeight: 0, display: graph.expanded ? "flex" : "none" }}>{graph.content}</View></View>
      <Handle id="gittree-resize-graph" label={resizeLabel} colors={colors} touch={touch} enabled={wide ? graph.expanded && height > row + 60 : resizable(graphIndex)} active={resizing === "graph"} onStart={() => { setResizing("graph"); drag.current = wide ? [graphHeight] : sizes.map(size => size.height); }} onMove={delta => { if (wide) change({ graph: Math.max(row + 60, Math.min(height, drag.current[0] + delta)) }); else adjust(graphIndex, delta); }} onEnd={finish} />
    </View> : null}
    {resizing && Platform.OS === "web" ? <View testID="gittree-resize-overlay" style={dragOverlay} /> : null}
  </View>;
}
