import { useGitTreeTranslation, formatNumber, type Translate } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Image, PanResponder, Text, View, useWindowDimensions } from "react-native";
import { imageFrameRpc, IMAGE_MAX_BYTES, IMAGE_MAX_PIXELS, type ImageComparison, type ImageSide } from "../shared/images.ts";
import { FeedbackButton, textButtonStyle } from "./button.tsx";
import { useDiagnostic } from "./diagnostics.tsx";

type Colors = PluginTheme["colors"];
type Scope = { workspaceId: string; repositoryId: string };
type Props = { image: ImageComparison; scope: Scope; colors: Colors; touch: boolean; embedded?: boolean };
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function pngUri(bytes: Uint8Array): string {
  const output: string[] = [];
  let chunk = "";
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const first = bytes[offset], second = bytes[offset + 1], third = bytes[offset + 2];
    const value = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    chunk += alphabet[value >>> 18] + alphabet[(value >>> 12) & 63]
      + (second === undefined ? "=" : alphabet[(value >>> 6) & 63]) + (third === undefined ? "=" : alphabet[value & 63]);
    if (chunk.length >= 16_384) { output.push(chunk); chunk = ""; }
  }
  output.push(chunk);
  return "data:image/png;base64," + output.join("");
}

function frameAt(delays: number[], elapsed: number): number {
  let end = 0;
  for (let frame = 0; frame < delays.length; frame++) {
    end += delays[frame];
    if (elapsed < end) return frame;
  }
  return Math.max(0, delays.length - 1);
}

function unavailable(side: ImageSide, translate: Translate) {
  if (side.state === "large") {
    if (side.size > IMAGE_MAX_BYTES) return translate("imageDiff.exceedsThe8MibPreviewLimit");
    return translate("imageDiff.pixelLimit", { pixels: IMAGE_MAX_PIXELS });
  }
  if (side.state === "lfs") return translate("imageDiff.thisVersionContainsAGitLfsPointer");
  if (side.state === "invalid") return translate("imageDiff.theImageIsDamagedOrCannotBeDecoded");
  return translate("imageDiff.imageContentIsUnavailable");
}

export function FileImagePreview({ image, children, ...props }: Omit<Props, "image"> & { image?: ImageComparison | null; children: ReactNode }) {
  const { t: translate } = useGitTreeTranslation();
  const svg = image?.old?.format === "svg" || image?.new?.format === "svg";
  const [mode, setMode] = useState<"source" | "image">("source");
  const text = { color: props.colors.foreground };
  if (!image) return <>{children}</>;
  return <View style={{ flex: props.embedded ? undefined : 1, minHeight: 0, gap: 8 }}>
    {svg ? <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 4 }}>
      {(["source", "image"] as const).map(value => <FeedbackButton key={value} colors={props.colors} accessibilityRole="tab" aria-selected={mode === value}
        onPress={() => setMode(value)} style={textButtonStyle(props.colors, props.touch)}>
        <Text style={text}>{translate(`imageDiff.${value}`)}</Text>
      </FeedbackButton>)}
    </View> : null}
    {svg && mode === "source" ? children : <ImageDiff key={JSON.stringify([image.old?.id, image.new?.id, image.old?.state, image.new?.state])} image={image} {...props} />}
  </View>;
}

function ImageDiff({ image, scope, colors, touch, embedded }: Props) {
  const { t: translate, locale } = useGitTreeTranslation();
  const window = useWindowDimensions();
  const readFrame = useRpc(imageFrameRpc);
  const entries = image.identical ? [{ side: image.new ?? image.old!, label: translate("imageDiff.image"), key: "new" }]
    : [{ side: image.old, label: translate("imageDiff.oldImage"), key: "old" }, { side: image.new, label: translate("imageDiff.newImage"), key: "new" }].filter(entry => entry.side !== null);
  const ready = entries.flatMap(entry => entry.side?.id ? [entry.side] : []);
  const [frames, setFrames] = useState<Record<string, Record<number, string>>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [preparing, setPreparing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [played, setPlayed] = useState(false);
  const [fit, setFit] = useState(true);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const dragStart = useRef(position);
  const currentPosition = useRef(position);
  currentPosition.current = position;
  const live = useRef(true);
  const animated = ready.some(side => side.delays.length > 1);
  useDiagnostic(Object.values(errors).join("\n"), "imageDiff", scope.repositoryId);
  const load = async (side: ImageSide, frame: number) => {
    const uri = pngUri(await readFrame({ ...scope, id: side.id!, frame }));
    await Image.prefetch(uri);
    return uri;
  };
  useEffect(() => {
    live.current = true;
    let cancelled = false;
    for (const side of ready) {
      if (frames[side.id!]?.[0] && !errors[side.id!]) continue;
      setErrors(previous => { const next = { ...previous }; delete next[side.id!]; return next; });
      void load(side, 0).then(uri => {
        if (!cancelled) setFrames(previous => ({ ...previous, [side.id!]: { 0: uri } }));
      }, error => { if (!cancelled) setErrors(previous => ({ ...previous, [side.id!]: String(error.message ?? error) })); });
    }
    return () => { cancelled = true; live.current = false; };
  }, [readFrame, scope.workspaceId, scope.repositoryId, image]);
  useEffect(() => {
    if (!playing) return;
    const started = Date.now();
    const boundaries = [...new Set(ready.flatMap(side => {
      let end = 0;
      return side.delays.map(delay => { end += delay; return end; });
    }))].sort((first, second) => first - second);
    const duration = boundaries.at(-1) ?? 0;
    const buffers = new Map(ready.map(side => [side.id!, new Map(Object.entries(frames[side.id!]).map(([index, uri]) => [Number(index), Promise.resolve(uri)]))]));
    const bufferedFrame = (side: ImageSide, index: number) => {
      const buffer = buffers.get(side.id!)!;
      let pending = buffer.get(index);
      if (!pending) {
        pending = load(side, index);
        buffer.set(index, pending);
        void pending.catch(() => {});
      }
      return pending;
    };
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const run = async () => {
      try {
        while (!cancelled) {
          const time = Math.min(duration, Date.now() - started);
          const next: typeof frames = {};
          for (const side of ready) {
            const index = frameAt(side.delays, time);
            const uri = await bufferedFrame(side, index);
            if (cancelled) return;
            next[side.id!] = { 0: frames[side.id!][0], [index]: uri };
            const buffer = buffers.get(side.id!)!;
            for (const key of buffer.keys()) if (key !== 0 && key !== index && key !== index + 1) buffer.delete(key);
            if (index + 1 < side.delays.length) void bufferedFrame(side, index + 1);
          }
          const now = Math.min(duration, Date.now() - started);
          if (ready.some(side => frameAt(side.delays, time) !== frameAt(side.delays, now))) continue;
          setFrames(next); setElapsed(now);
          if (now >= duration) break;
          const boundary = boundaries.find(value => value > now) ?? duration;
          await new Promise<void>(resolve => { wake = resolve; timer = setTimeout(resolve, Math.max(0, started + boundary - Date.now())); });
        }
      } catch (error) {
        if (!cancelled) setErrors(previous => ({ ...previous, playback: String(error instanceof Error ? error.message : error) }));
      } finally { if (!cancelled) setPlaying(false); }
    };
    void run();
    return () => { cancelled = true; clearTimeout(timer); wake?.(); };
  }, [playing]);
  const play = async () => {
    setPreparing(true);
    setErrors(previous => { const next = { ...previous }; delete next.playback; return next; });
    try {
      const loaded: typeof frames = {};
      for (const side of ready) {
        const first = frames[side.id!][0];
        const next = side.delays.length > 1 ? frames[side.id!][1] ?? await load(side, 1) : first;
        if (!live.current) return;
        loaded[side.id!] = { 0: first, 1: next };
      }
      if (live.current) { setFrames(loaded); setElapsed(0); setPlayed(true); setPlaying(true); }
    } catch (error) {
      if (live.current) setErrors(previous => ({ ...previous, playback: String(error instanceof Error ? error.message : error) }));
    } finally { if (live.current) setPreparing(false); }
  };
  const width = Math.max(1, ...ready.map(side => side.width ?? 1));
  const height = Math.max(1, ...ready.map(side => side.height ?? 1));
  const paneWidth = Math.max(1, (size.width - (entries.length - 1) * 8) / entries.length - 2);
  const paneHeight = Math.max(1, size.height - 2);
  const scale = fit ? Math.min(1, paneWidth / width, paneHeight / height) : 1;
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !fit,
    onMoveShouldSetPanResponder: () => !fit,
    onPanResponderGrant: () => { dragStart.current = currentPosition.current; },
    onPanResponderMove: (_event, gesture) => setPosition({
      x: Math.max(Math.min(0, paneWidth - width), Math.min(0, dragStart.current.x + gesture.dx)),
      y: Math.max(Math.min(0, paneHeight - height), Math.min(0, dragStart.current.y + gesture.dy)),
    }),
  }), [fit, paneWidth, width, height, paneHeight]);
  const text = { color: colors.foreground, fontSize: 12 };
  return <View testID="gittree-image-diff" style={{ flex: embedded ? undefined : 1, height: embedded ? Math.min(440, window.height * 0.6) : undefined, minHeight: 0, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
      {[true, false].map(value => <FeedbackButton key={String(value)} colors={colors} accessibilityRole="button" aria-pressed={fit === value}
        style={textButtonStyle(colors, touch)} onPress={() => { setFit(value); setPosition({ x: 0, y: 0 }); }}>
        <Text style={text}>{value ? translate("imageDiff.fit") : "100%"}</Text>
      </FeedbackButton>)}
      {animated ? <FeedbackButton colors={colors} accessibilityRole="button" aria-busy={preparing} disabled={preparing || playing || ready.some(side => !frames[side.id!]?.[0])}
        style={textButtonStyle(colors, touch)} onPress={() => void play()}>
        <Text style={text}>{preparing ? translate("imageDiff.preparing") : played ? translate("imageDiff.replay") : translate("imageDiff.play")}</Text>
      </FeedbackButton> : null}
      {animated ? <Text style={{ ...text, color: colors.foregroundMuted }}>{translate("imageDiff.animated")}</Text> : null}
    </View>
    {errors.playback ? <Text style={{ ...text, color: colors.statusDanger }}>{errors.playback}</Text> : null}
    <View style={{ flexDirection: "row", gap: 8 }}>
      {entries.map(({ side, label, key }) => <View key={key} style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={text}>{label}</Text>
        <Text selectable style={{ ...text, color: colors.foregroundMuted }}>
          {side!.width !== null ? `${formatNumber(locale, side!.width)} × ${formatNumber(locale, side!.height!)} · ` : ""}{translate("quantities.bytes", { count: side!.size })}
        </Text>
      </View>)}
    </View>
    <View onLayout={event => setSize(event.nativeEvent.layout)} style={{ flexDirection: "row", gap: 8, flex: 1, minHeight: 0 }}>
      {entries.map(({ side, label, key }) => {
        const uri = side?.id ? frames[side.id]?.[played ? frameAt(side.delays, elapsed) : 0] : undefined;
        const error = side?.id ? errors[side.id] : undefined;
        const imageWidth = (side?.width ?? 0) * scale, imageHeight = (side?.height ?? 0) * scale;
        return <View key={key} testID={`gittree-image-pane-${key}`} {...pan.panHandlers}
          style={{ flex: 1, minWidth: 0, overflow: "hidden", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
          {side?.state !== "ready" || error ? <Text selectable style={{ ...text, padding: 10 }}>{error ?? unavailable(side!, translate)}</Text> : null}
          {uri && !error ? <View style={{ position: "absolute", width: imageWidth, height: imageHeight, left: fit ? (paneWidth - imageWidth) / 2 : position.x, top: fit ? (paneHeight - imageHeight) / 2 : position.y, backgroundColor: colors.surface0 }}>
            <Checkerboard colors={colors} />
            <Image accessibilityLabel={label} source={{ uri }} resizeMode="contain" style={{ width: imageWidth, height: imageHeight }}
              onError={() => setErrors(previous => ({ ...previous, [side!.id!]: translate("imageDiff.imageDisplayFailed") }))} />
          </View> : null}
        </View>;
      })}
    </View>
  </View>;
}

function Checkerboard({ colors }: { colors: Colors }) {
  // A tiny repeating PNG works in both React Native and the Web host.
  const tile = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAKUlEQVQoz2Nk+M+ADhiROUwMBMDwUMCIJRxwBwoDAwMDuobB4AvKFQAACHADHFwtzHAAAAAASUVORK5CYII=";
  return <Image accessible={false} source={{ uri: tile }} resizeMode="repeat"
    style={{ position: "absolute", width: "100%", height: "100%", tintColor: colors.foreground, opacity: 0.12 }} />;
}
