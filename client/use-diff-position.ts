import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import type { FileDiff } from "../shared/changes.ts";
import type { DiffRow } from "./diff-model.ts";
import { afterHunkOperation, currentHunk, diffLayout, readingPosition, restoreReadingPosition, type AppliedHunk } from "./diff-position.ts";

export function useDiffPosition(diff: FileDiff, full: boolean, rows: readonly DiffRow[], headerHeight: number, applied?: AppliedHunk) {
  const layout = useMemo(() => diffLayout(rows, headerHeight, 22), [rows, headerHeight]);
  const list = useRef<FlatList<DiffRow>>(null);
  const offset = useRef(0);
  const actualOffset = useRef(0);
  const previous = useRef<{ diff: FileDiff; full: boolean; layout: typeof layout } | null>(null);
  const consumed = useRef<AppliedHunk | undefined>(undefined);
  const pending = useRef<number | null>(null);
  const [current, setCurrent] = useState(0);
  const [height, setHeight] = useState(0);
  const viewport = useRef(0);
  const paddingBottom = layout.hunks.length ? Math.max(0, height - headerHeight) : 0;
  const dismissTarget = () => { pending.current = null; };
  const scroll = (requested: number) => {
    const visible = viewport.current;
    const padding = layout.hunks.length ? Math.max(0, visible - headerHeight) : 0;
    const target = visible ? Math.min(requested, Math.max(0, layout.height + padding - visible)) : requested;
    offset.current = target;
    pending.current = Math.abs(actualOffset.current - target) <= 2 ? null : target;
    setCurrent(currentHunk(layout.hunks, target));
    list.current?.scrollToOffset({ offset: target, animated: false });
  };
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { diff, full, layout };
    const operation = applied && consumed.current !== applied && diff !== applied.snapshot ? applied : undefined;
    if (operation) consumed.current = operation;
    let target: number;
    if (!before || full && !before.full) target = layout.hunks[0]?.offset ?? 0;
    else if (operation) {
      target = afterHunkOperation(layout.hunks, operation)?.offset ?? restoreReadingPosition(layout, readingPosition(before.layout, offset.current));
    } else target = restoreReadingPosition(layout, readingPosition(before.layout, offset.current));
    scroll(target);
  }, [diff, full, layout]);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const value = Math.max(0, event.nativeEvent.contentOffset.y);
    actualOffset.current = value;
    if (pending.current !== null && Math.abs(pending.current - value) > 2) return;
    pending.current = null;
    offset.current = value;
    setCurrent(currentHunk(layout.hunks, value));
  };
  const flush = () => { if (pending.current !== null) scroll(pending.current); };
  return { list, layout, current, onScroll, dismissTarget,
    paddingBottom,
    measure(value: number) { viewport.current = value; setHeight(value); flush(); },
    flush,
    navigate(index: number) { const hunk = layout.hunks[index]; if (hunk) scroll(hunk.offset); },
  };
}
