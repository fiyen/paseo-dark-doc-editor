import { useMemo, useRef, useState } from "react";
import { type GestureResponderEvent, Text, View } from "react-native";

export interface ViewportCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const DEFAULT_VIEWPORT_CROP_RECT: ViewportCropRect = {
  x: 0.16,
  y: 0.16,
  w: 0.68,
  h: 0.34,
};

export type CropHandleMode = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e";

interface NativeCropOverlayProps {
  rect: ViewportCropRect;
  containerWidth: number;
  containerHeight: number;
  bottomReservedPx?: number;
  accentColor: string;
  sizeLabel?: string;
  onChange: (next: ViewportCropRect) => void;
  onCommit: (final: ViewportCropRect) => void;
}

const MIN_W = 0.1;
const MIN_H = 0.06;
const EDGE_SAFE_PX = 8;
const CORNER_HIT = 54;
const EDGE_HIT = 46;
const MASK_COLOR = "rgba(15, 23, 42, 0.34)";
// Non-zero alpha ensures Android RN Fabric never flattens or skips hit-testing on transparent touch targets!
const HIT_FILL_IDLE = "rgba(37, 99, 235, 0.015)";
const HIT_FILL_ACTIVE = "rgba(56, 189, 248, 0.22)";

function safeClamp(v: number, lo: number, hi: number): number {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  return Math.max(a, Math.min(b, v));
}

export function computeNextCropRect(
  orig: ViewportCropRect,
  mode: CropHandleMode,
  dxNorm: number,
  dyNorm: number,
  minX: number,
  maxRight: number,
  minY: number,
  maxBottom: number,
): ViewportCropRect {
  let nx = orig.x;
  let ny = orig.y;
  let nw = orig.w;
  let nh = orig.h;

  if (mode === "move") {
    nx = safeClamp(orig.x + dxNorm, minX, Math.max(minX, maxRight - orig.w));
    ny = safeClamp(orig.y + dyNorm, minY, Math.max(minY, maxBottom - orig.h));
    return { x: nx, y: ny, w: nw, h: nh };
  }

  if (mode.includes("w")) {
    const right = orig.x + orig.w;
    nx = safeClamp(orig.x + dxNorm, minX, Math.max(minX, right - MIN_W));
    nw = Math.max(MIN_W, right - nx);
  }
  if (mode.includes("e")) {
    nw = safeClamp(orig.w + dxNorm, MIN_W, Math.max(MIN_W, maxRight - orig.x));
  }
  if (mode.includes("n")) {
    const bottom = orig.y + orig.h;
    ny = safeClamp(orig.y + dyNorm, minY, Math.max(minY, bottom - MIN_H));
    nh = Math.max(MIN_H, bottom - ny);
  }
  if (mode.includes("s")) {
    nh = safeClamp(orig.h + dyNorm, MIN_H, Math.max(MIN_H, maxBottom - orig.y));
  }

  return { x: nx, y: ny, w: nw, h: nh };
}

/**
 * Pure React Native screen-space adjustable crop window (WeChat / iOS Photos style).
 *
 * Uses RAW React Native Responder callbacks directly (no `PanResponder` wrapper and no move-capture
 * re-negotiation, avoiding RN's `_accountsForMovesUpTo` dropped-move bug).
 *
 * Also:
 * - All 9 touch targets (4 corners, 4 full-length edge strips, interior move zone) are direct
 *   children of the full-screen overlay with 100% positive coordinates + `collapsable={false}`
 *   + non-zero alpha `backgroundColor` so Android RN 0.86 Fabric never clips or flattens them.
 * - `onResponderGrant` returns `true` (`blockNativeResponder`) + `onResponderTerminationRequest: () => false`
 *   synchronously locks Android touch dispatch so Paseo's host sidebar drawer never steals drags.
 * - Everything OUTSIDE the box uses `pointerEvents="box-none"` / `"none"` so 1-finger panning
 *   and 2-finger pinch-zoom pass straight through to `<HtmlFrame>`.
 */
export function NativeCropOverlay({
  rect,
  containerWidth,
  containerHeight,
  bottomReservedPx = 112,
  accentColor,
  sizeLabel,
  onChange,
  onCommit,
}: NativeCropOverlayProps) {
  const [activeMode, setActiveMode] = useState<CropHandleMode | null>(null);

  const latestRef = useRef({
    rect,
    containerWidth,
    containerHeight,
    bottomReservedPx,
    onChange,
    onCommit,
  });
  latestRef.current = {
    rect,
    containerWidth,
    containerHeight,
    bottomReservedPx,
    onChange,
    onCommit,
  };

  const dragStartRef = useRef<{
    mode: CropHandleMode;
    orig: ViewportCropRect;
    pageX: number;
    pageY: number;
  } | null>(null);
  const currentDraftRef = useRef<ViewportCropRect>(rect);
  currentDraftRef.current = rect;

  const responderMap = useMemo(() => {
    const finishDrag = () => {
      setActiveMode(null);
      if (dragStartRef.current) {
        dragStartRef.current = null;
        latestRef.current.onCommit(currentDraftRef.current);
      }
    };

    const modes: CropHandleMode[] = ["move", "nw", "ne", "sw", "se", "n", "s", "w", "e"];
    const map = {} as Record<
      CropHandleMode,
      {
        onStartShouldSetResponder: (evt: GestureResponderEvent) => boolean;
        onStartShouldSetResponderCapture: (evt: GestureResponderEvent) => boolean;
        onMoveShouldSetResponder: (evt: GestureResponderEvent) => boolean;
        onResponderTerminationRequest: () => boolean;
        onResponderGrant: (evt: GestureResponderEvent) => boolean;
        onResponderMove: (evt: GestureResponderEvent) => void;
        onResponderRelease: () => void;
        onResponderTerminate: () => void;
        onResponderEnd: (evt: GestureResponderEvent) => void;
        onTouchCancel: () => void;
      }
    >;

    for (const mode of modes) {
      map[mode] = {
        onStartShouldSetResponder: (evt) => (evt.nativeEvent.touches?.length ?? 1) <= 1,
        onStartShouldSetResponderCapture: (evt) => (evt.nativeEvent.touches?.length ?? 1) <= 1,
        onMoveShouldSetResponder: (evt) => (evt.nativeEvent.touches?.length ?? 1) <= 1,
        onResponderTerminationRequest: () => false,
        onResponderGrant: (evt) => {
          const pt =
            evt.nativeEvent.touches && evt.nativeEvent.touches.length > 0
              ? evt.nativeEvent.touches[0]!
              : evt.nativeEvent;
          const px = Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX;
          const py = Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY;
          dragStartRef.current = {
            mode,
            orig: { ...latestRef.current.rect },
            pageX: px,
            pageY: py,
          };
          currentDraftRef.current = { ...latestRef.current.rect };
          setActiveMode(mode);
          return true;
        },
        onResponderMove: (evt) => {
          if ((evt.nativeEvent.touches?.length ?? 1) > 1) return;
          const start = dragStartRef.current;
          if (!start || start.mode !== mode) return;
          const pt =
            evt.nativeEvent.touches && evt.nativeEvent.touches.length > 0
              ? evt.nativeEvent.touches[0]!
              : evt.nativeEvent;
          const px = Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX;
          const py = Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY;
          if (!Number.isFinite(px) || !Number.isFinite(py)) return;
          const { containerWidth: cw, containerHeight: ch, bottomReservedPx: br } = latestRef.current;
          if (cw <= 10 || ch <= 10) return;
          const dxPx = px - start.pageX;
          const dyPx = py - start.pageY;
          const minX = Math.min(0.06, EDGE_SAFE_PX / cw);
          const maxRight = Math.max(minX + MIN_W, 1 - minX);
          const minY = Math.min(0.05, EDGE_SAFE_PX / ch);
          const maxBottom = Math.max(minY + MIN_H + 0.06, Math.min(0.98, (ch - br) / ch));
          const next = computeNextCropRect(
            start.orig,
            mode,
            dxPx / cw,
            dyPx / ch,
            minX,
            maxRight,
            minY,
            maxBottom,
          );
          currentDraftRef.current = next;
          latestRef.current.onChange(next);
        },
        onResponderRelease: () => finishDrag(),
        onResponderTerminate: () => finishDrag(),
        onResponderEnd: (evt) => {
          if ((evt.nativeEvent.touches?.length ?? 0) === 0) {
            finishDrag();
          }
        },
        onTouchCancel: () => finishDrag(),
      };
    }
    return map;
  }, []);

  if (containerWidth <= 10 || containerHeight <= 10) return null;

  const cw = containerWidth;
  const ch = containerHeight;
  const leftPx = Math.round(rect.x * cw);
  const topPx = Math.round(rect.y * ch);
  const boxW = Math.max(44, Math.round(rect.w * cw));
  const boxH = Math.max(36, Math.round(rect.h * ch));
  const rightPx = Math.min(cw, leftPx + boxW);
  const bottomPx = Math.min(ch, topPx + boxH);
  const pillInside = topPx < 28;
  const displayLabel = sizeLabel || `${Math.round(rect.w * 100)}% × ${Math.round(rect.h * 100)}%`;
  const frameBorderColor = activeMode ? "#38bdf8" : "#ffffff";

  // Full-screen-relative positive coordinates for all 9 touch hitboxes (NEVER clipped by inner parent!)
  const halfC = CORNER_HIT / 2;
  const halfE = EDGE_HIT / 2;
  const nwLeft = safeClamp(leftPx - halfC, 0, cw - CORNER_HIT);
  const nwTop = safeClamp(topPx - halfC, 0, ch - CORNER_HIT);
  const neLeft = safeClamp(rightPx - halfC, 0, cw - CORNER_HIT);
  const neTop = safeClamp(topPx - halfC, 0, ch - CORNER_HIT);
  const swLeft = safeClamp(leftPx - halfC, 0, cw - CORNER_HIT);
  const swTop = safeClamp(bottomPx - halfC, 0, ch - CORNER_HIT);
  const seLeft = safeClamp(rightPx - halfC, 0, cw - CORNER_HIT);
  const seTop = safeClamp(bottomPx - halfC, 0, ch - CORNER_HIT);

  const horizEdgeLeft = Math.min(cw - 24, leftPx + halfC);
  const horizEdgeW = Math.max(24, boxW - CORNER_HIT);
  const vertEdgeTop = Math.min(ch - 24, topPx + halfC);
  const vertEdgeH = Math.max(24, boxH - CORNER_HIT);

  const nTop = safeClamp(topPx - halfE, 0, ch - EDGE_HIT);
  const sTop = safeClamp(bottomPx - halfE, 0, ch - EDGE_HIT);
  const wLeft = safeClamp(leftPx - halfE, 0, cw - EDGE_HIT);
  const eLeft = safeClamp(rightPx - halfE, 0, cw - EDGE_HIT);

  const moveInset = 24;
  const moveW = Math.max(0, boxW - moveInset * 2);
  const moveH = Math.max(0, boxH - moveInset * 2);

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 15,
      }}
    >
      {/* 1. 4 non-blocking translucent dim masks around the bright crop window */}
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: 0, left: 0, right: 0, height: Math.max(0, topPx), backgroundColor: MASK_COLOR, zIndex: 5 }}
      />
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: bottomPx, left: 0, right: 0, bottom: 0, backgroundColor: MASK_COLOR, zIndex: 5 }}
      />
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: topPx, left: 0, width: Math.max(0, leftPx), height: boxH, backgroundColor: MASK_COLOR, zIndex: 5 }}
      />
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: topPx, left: rightPx, right: 0, height: boxH, backgroundColor: MASK_COLOR, zIndex: 5 }}
      />

      {/* 2. Purely visual bright crop frame + grid + L-brackets + edge bars (pointerEvents="none") */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: leftPx,
          top: topPx,
          width: boxW,
          height: boxH,
          borderWidth: 2,
          borderColor: frameBorderColor,
          borderRadius: 3,
          zIndex: 10,
        }}
      >
        <View
          style={{
            position: "absolute",
            top: -3,
            left: -3,
            right: -3,
            bottom: -3,
            borderWidth: 1,
            borderColor: accentColor,
            borderRadius: 4,
            opacity: 0.9,
          }}
        />
        <View style={{ position: "absolute", left: "33.3%", top: 0, bottom: 0, width: 1, backgroundColor: "rgba(255,255,255,0.28)" }} />
        <View style={{ position: "absolute", left: "66.6%", top: 0, bottom: 0, width: 1, backgroundColor: "rgba(255,255,255,0.28)" }} />
        <View style={{ position: "absolute", top: "33.3%", left: 0, right: 0, height: 1, backgroundColor: "rgba(255,255,255,0.28)" }} />
        <View style={{ position: "absolute", top: "66.6%", left: 0, right: 0, height: 1, backgroundColor: "rgba(255,255,255,0.28)" }} />

        {/* Dimension pill */}
        <View
          style={{
            position: "absolute",
            left: 4,
            top: pillInside ? 4 : -24,
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: 4,
            backgroundColor: "rgba(15, 23, 42, 0.84)",
          }}
        >
          <Text style={{ color: "#ffffff", fontSize: 10.5, fontWeight: "700" }}>{displayLabel}</Text>
        </View>

        {/* Visual Corner L-Brackets */}
        <View style={{ position: "absolute", left: -2, top: -2, width: 20, height: 20, borderTopWidth: 4, borderLeftWidth: 4, borderColor: frameBorderColor, borderTopLeftRadius: 2 }} />
        <View style={{ position: "absolute", right: -2, top: -2, width: 20, height: 20, borderTopWidth: 4, borderRightWidth: 4, borderColor: frameBorderColor, borderTopRightRadius: 2 }} />
        <View style={{ position: "absolute", left: -2, bottom: -2, width: 20, height: 20, borderBottomWidth: 4, borderLeftWidth: 4, borderColor: frameBorderColor, borderBottomLeftRadius: 2 }} />
        <View style={{ position: "absolute", right: -2, bottom: -2, width: 20, height: 20, borderBottomWidth: 4, borderRightWidth: 4, borderColor: frameBorderColor, borderBottomRightRadius: 2 }} />

        {/* Visual Edge Midpoint Pills */}
        <View style={{ position: "absolute", top: -3, left: "50%", marginLeft: -15, width: 30, height: 5, borderRadius: 2.5, backgroundColor: frameBorderColor, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        <View style={{ position: "absolute", bottom: -3, left: "50%", marginLeft: -15, width: 30, height: 5, borderRadius: 2.5, backgroundColor: frameBorderColor, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        <View style={{ position: "absolute", left: -3, top: "50%", marginTop: -15, width: 5, height: 30, borderRadius: 2.5, backgroundColor: frameBorderColor, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        <View style={{ position: "absolute", right: -3, top: "50%", marginTop: -15, width: 5, height: 30, borderRadius: 2.5, backgroundColor: frameBorderColor, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
      </View>

      {/* 3. Interior Move Touch Target (direct child of full-screen overlay, raw RN Responder!) */}
      {moveW > 12 && moveH > 12 ? (
        <View
          collapsable={false}
          {...responderMap.move}
          style={{
            position: "absolute",
            left: leftPx + moveInset,
            top: topPx + moveInset,
            width: moveW,
            height: moveH,
            backgroundColor: activeMode === "move" ? "rgba(56, 189, 248, 0.10)" : HIT_FILL_IDLE,
            zIndex: 20,
          }}
        />
      ) : null}

      {/* 4. 4 Full-Length Edge Resize Touch Strips (46dp thick across entire edge!) */}
      <View
        collapsable={false}
        {...responderMap.n}
        style={{
          position: "absolute",
          left: horizEdgeLeft,
          top: nTop,
          width: horizEdgeW,
          height: EDGE_HIT,
          backgroundColor: activeMode === "n" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 25,
        }}
      />
      <View
        collapsable={false}
        {...responderMap.s}
        style={{
          position: "absolute",
          left: horizEdgeLeft,
          top: sTop,
          width: horizEdgeW,
          height: EDGE_HIT,
          backgroundColor: activeMode === "s" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 25,
        }}
      />
      <View
        collapsable={false}
        {...responderMap.w}
        style={{
          position: "absolute",
          left: wLeft,
          top: vertEdgeTop,
          width: EDGE_HIT,
          height: vertEdgeH,
          backgroundColor: activeMode === "w" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 25,
        }}
      />
      <View
        collapsable={false}
        {...responderMap.e}
        style={{
          position: "absolute",
          left: eLeft,
          top: vertEdgeTop,
          width: EDGE_HIT,
          height: vertEdgeH,
          backgroundColor: activeMode === "e" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 25,
        }}
      />

      {/* 5. 4 Huge 54x54dp Corner Resize Touch Targets (highest zIndex, 100% inside screen bounds!) */}
      <View
        collapsable={false}
        {...responderMap.nw}
        style={{
          position: "absolute",
          left: nwLeft,
          top: nwTop,
          width: CORNER_HIT,
          height: CORNER_HIT,
          borderRadius: 10,
          backgroundColor: activeMode === "nw" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 30,
        }}
      />
      <View
        collapsable={false}
        {...responderMap.ne}
        style={{
          position: "absolute",
          left: neLeft,
          top: neTop,
          width: CORNER_HIT,
          height: CORNER_HIT,
          borderRadius: 10,
          backgroundColor: activeMode === "ne" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 30,
        }}
      />
      <View
        collapsable={false}
        {...responderMap.sw}
        style={{
          position: "absolute",
          left: swLeft,
          top: swTop,
          width: CORNER_HIT,
          height: CORNER_HIT,
          borderRadius: 10,
          backgroundColor: activeMode === "sw" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 30,
        }}
      />
      <View
        collapsable={false}
        {...responderMap.se}
        style={{
          position: "absolute",
          left: seLeft,
          top: seTop,
          width: CORNER_HIT,
          height: CORNER_HIT,
          borderRadius: 10,
          backgroundColor: activeMode === "se" ? HIT_FILL_ACTIVE : HIT_FILL_IDLE,
          zIndex: 30,
        }}
      />
    </View>
  );
}
