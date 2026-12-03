import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, View } from "react-native";
import { layoutPreferences } from "../shared/preferences.ts";
import { fitSections, resizeSections } from "./layout-model.ts";
import { useWorkspaceSession } from "./session-context.tsx";

export interface WorkspaceSection { id: string; expanded: boolean; header: ReactNode; content: ReactNode }
function Handle({ id, colors, touch, onStart, onMove, onEnd }: { id: string; colors: PluginTheme["colors"]; touch: boolean; onStart(): void; onMove(delta: number): void; onEnd(): void }) {
  const callbacks = useRef({ onStart, onMove, onEnd }); callbacks.current = { onStart, onMove, onEnd };
  const responder = useMemo(() => PanResponder.create({ onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true, onPanResponderTerminationRequest: () => false, onPanResponderGrant: () => callbacks.current.onStart(), onPanResponderMove: (_, gesture) => callbacks.current.onMove(gesture.dy), onPanResponderRelease: () => callbacks.current.onEnd(), onPanResponderTerminate: () => callbacks.current.onEnd() }), []);
  return <View testID={id} accessibilityLabel="Resize section" {...responder.panHandlers} style={{ height: touch ? 12 : 6, justifyContent: "center", backgroundColor: colors.surface0 }}><View style={{ height: 1, backgroundColor: colors.border }} /></View>;
}
export function WorkspaceLayout({ header, sections, wide, touch, colors }: { header: ReactNode; sections: WorkspaceSection[]; wide: boolean; touch: boolean; colors: PluginTheme["colors"] }) {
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
      if (!ok) session.record({ source: "Layout", title: "Could not save section sizes", level: "error" });
    });
  }, [pending, settings.status, settings.status === "ready" ? settings.revision : "", settings.saving]);
  const row = touch ? 44 : 28, separator = touch ? 12 : 6;
  const visible = wide ? sections.filter(section => section.id !== "graph") : sections;
  const sizes = fitSections(Math.max(0, height - (touch ? 48 : 36)), row, separator, visible.map(section => ({ ...section, desired: desired[section.id] })));
  const left = sections.filter(section => section.id !== "graph");
  const drag = useRef<number[]>([]), current = useRef<Record<string, number>>({});
  const change = (values: Record<string, number>) => { current.current = { ...desired, ...values }; setEdits(previous => ({ ...previous, [key]: current.current })); };
  const finish = () => { intent.current++; setPending(true); };
  const graph = sections.find(section => section.id === "graph");
  const graphIndex = visible.findIndex(section => section.id === "graph");
  const graphTop = wide ? 0 : (touch ? 48 : 36) + sizes.slice(0, graphIndex).reduce((total, section) => total + section.height + separator, 0);
  const graphHeight = wide ? Math.max(row, Math.min(desired.graph ?? height, height)) : sizes[graphIndex]?.height ?? row;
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
          {index < sizes.length - 1 ? <Handle id={`gittree-resize-${section.id}`} colors={colors} touch={touch} onStart={() => { drag.current = sizes.map(size => size.height); }} onMove={delta => adjust(index, delta)} onEnd={finish} /> : null}
          {!wide && section.id === "changes" ? <View style={{ height: graphHeight + separator }} /> : null}
        </View>;
      })}
    </View>
    {graph ? <View style={{ position: "absolute", left: wide ? 380 : 0, top: graphTop, width: wide ? Math.max(0, width - 380) : width, height: graphHeight + separator }}>
      <View testID="gittree-section-graph" style={{ height: Math.max(row, graphHeight - (wide ? separator : 0)), minHeight: row }}><View style={{ height: row }}>{graph.header}</View><View style={{ flex: 1, minHeight: 0, display: graph.expanded ? "flex" : "none" }}>{graph.content}</View></View>
      <Handle id="gittree-resize-graph" colors={colors} touch={touch} onStart={() => { drag.current = wide ? [graphHeight] : sizes.map(size => size.height); }} onMove={delta => { if (wide) change({ graph: Math.max(row + 60, Math.min(height, drag.current[0] + delta)) }); else adjust(graphIndex, delta); }} onEnd={finish} />
    </View> : null}
  </View>;
}
