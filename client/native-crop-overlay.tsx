import { useEffect, useMemo, useRef, useState } from "react";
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
  rotated90?: boolean;
  accentColor: string;
  sizeLabel?: string;
  onChange: (next: ViewportCropRect) => void;
  onCommit: (final: ViewportCropRect) => void;
}

const MIN_W = 0.08;
const MIN_H = 0.05;
const EDGE_SAFE_PX = 8;
const CORNER_HIT = 54;
const EDGE_HIT = 46;
const MASK_COLOR = "rgba(15, 23, 42, 0.30)";
// Invisible to the eye yet non-zero alpha so Android RN Fabric never flattens or skips hit-testing!
const HIT_SURFACE_TRANSPARENT = "rgba(0, 0, 0, 0.004)";
const ACTIVE_EDGE_COLOR = "#38bdf8";
const IDLE_EDGE_COLOR = "#ffffff";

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
 * Uses RAW React Native Responder callbacks directly via a per-handle factory function
 * (no loop closure and no `PanResponder` wrapper), and highlights ONLY the dragged edge/corner
 * line & handle pill with ZERO harsh blue background fill over the underlying content.
 */
export function NativeCropOverlay({
  rect,
  containerWidth,
  containerHeight,
  bottomReservedPx = 112,
  rotated90 = false,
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
    rotated90,
    onChange,
    onCommit,
  });
  latestRef.current = {
    rect,
    containerWidth,
    containerHeight,
    bottomReservedPx,
    rotated90,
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

    const buildHandle = (mode: CropHandleMode) => ({
      onStartShouldSetResponder: (evt: GestureResponderEvent) =>
        (evt.nativeEvent.touches?.length ?? 1) <= 1,
      onStartShouldSetResponderCapture: (evt: GestureResponderEvent) =>
        (evt.nativeEvent.touches?.length ?? 1) <= 1,
      onMoveShouldSetResponder: (evt: GestureResponderEvent) =>
        (evt.nativeEvent.touches?.length ?? 1) <= 1,
      onResponderTerminationRequest: () => false,
      onResponderGrant: (evt: GestureResponderEvent) => {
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
      onResponderMove: (evt: GestureResponderEvent) => {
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
        const { containerWidth: cw, containerHeight: ch, bottomReservedPx: br, rotated90: rot } = latestRef.current;
        if (cw <= 10 || ch <= 10) return;
        const rawDx = px - start.pageX;
        const rawDy = py - start.pageY;
        const dxPx = rot ? rawDy : rawDx;
        const dyPx = rot ? -rawDx : rawDy;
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
      onResponderEnd: (evt: GestureResponderEvent) => {
        if ((evt.nativeEvent.touches?.length ?? 0) <= 1) {
          finishDrag();
        }
      },
      onTouchEnd: (evt: GestureResponderEvent) => {
        if ((evt.nativeEvent.touches?.length ?? 0) === 0) {
          finishDrag();
        }
      },
      onTouchCancel: () => finishDrag(),
    });

    return {
      move: buildHandle("move"),
      nw: buildHandle("nw"),
      ne: buildHandle("ne"),
      sw: buildHandle("sw"),
      se: buildHandle("se"),
      n: buildHandle("n"),
      s: buildHandle("s"),
      w: buildHandle("w"),
      e: buildHandle("e"),
    };
  }, []);

  if (containerWidth <= 10 || containerHeight <= 10) return null;

  const cw = containerWidth;
  const ch = containerHeight;
  const leftPx = Math.round(rect.x * cw);
  const topPx = Math.round(rect.y * ch);
  const boxW = Math.max(40, Math.round(rect.w * cw));
  const boxH = Math.max(32, Math.round(rect.h * ch));
  const rightPx = Math.min(cw, leftPx + boxW);
  const bottomPx = Math.min(ch, topPx + boxH);
  const pillInside = topPx < 28;
  const displayLabel = sizeLabel || `${Math.round(rect.w * 100)}% × ${Math.round(rect.h * 100)}%`;

  // Refined edge-only active highlight (NO blue background slab!)
  const nActive = activeMode === "n" || activeMode === "nw" || activeMode === "ne" || activeMode === "move";
  const sActive = activeMode === "s" || activeMode === "sw" || activeMode === "se" || activeMode === "move";
  const wActive = activeMode === "w" || activeMode === "nw" || activeMode === "sw" || activeMode === "move";
  const eActive = activeMode === "e" || activeMode === "ne" || activeMode === "se" || activeMode === "move";
  const nwActive = activeMode === "nw" || activeMode === "move";
  const neActive = activeMode === "ne" || activeMode === "move";
  const swActive = activeMode === "sw" || activeMode === "move";
  const seActive = activeMode === "se" || activeMode === "move";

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

      {/* 2. Purely visual bright crop frame with sleek per-edge active highlight (pointerEvents="none") */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: leftPx,
          top: topPx,
          width: boxW,
          height: boxH,
          zIndex: 10,
        }}
      >
        {/* Subtle dark hairline frame for high contrast on white backgrounds */}
        <View
          style={{
            position: "absolute",
            top: -1,
            left: -1,
            right: -1,
            bottom: -1,
            borderWidth: 1,
            borderColor: "rgba(15, 23, 42, 0.48)",
            borderRadius: 3,
          }}
        />

        {/* 4 individual border edge lines: ONLY the active edge turns crisp sky-blue (3px) */}
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: nActive ? 3 : 2,
            backgroundColor: nActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR,
          }}
        />
        <View
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: sActive ? 3 : 2,
            backgroundColor: sActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR,
          }}
        />
        <View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: wActive ? 3 : 2,
            backgroundColor: wActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR,
          }}
        />
        <View
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            bottom: 0,
            width: eActive ? 3 : 2,
            backgroundColor: eActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR,
          }}
        />

        {/* Subtle rule-of-thirds grid */}
        <View style={{ position: "absolute", left: "33.3%", top: 2, bottom: 2, width: 1, backgroundColor: "rgba(255,255,255,0.22)" }} />
        <View style={{ position: "absolute", left: "66.6%", top: 2, bottom: 2, width: 1, backgroundColor: "rgba(255,255,255,0.22)" }} />
        <View style={{ position: "absolute", top: "33.3%", left: 2, right: 2, height: 1, backgroundColor: "rgba(255,255,255,0.22)" }} />
        <View style={{ position: "absolute", top: "66.6%", left: 2, right: 2, height: 1, backgroundColor: "rgba(255,255,255,0.22)" }} />

        {/* Dimension pill */}
        <View
          style={{
            position: "absolute",
            left: 4,
            top: pillInside ? 5 : -24,
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: 4,
            backgroundColor: "rgba(15, 23, 42, 0.82)",
          }}
        >
          <Text style={{ color: "#ffffff", fontSize: 10.5, fontWeight: "700" }}>{displayLabel}</Text>
        </View>

        {/* Visual Corner L-Brackets: highlight only when that corner (or move) is dragged */}
        <View style={{ position: "absolute", left: -1, top: -1, width: 18, height: 18, borderTopWidth: 3.5, borderLeftWidth: 3.5, borderColor: nwActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderTopLeftRadius: 2 }} />
        <View style={{ position: "absolute", right: -1, top: -1, width: 18, height: 18, borderTopWidth: 3.5, borderRightWidth: 3.5, borderColor: neActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderTopRightRadius: 2 }} />
        <View style={{ position: "absolute", left: -1, bottom: -1, width: 18, height: 18, borderBottomWidth: 3.5, borderLeftWidth: 3.5, borderColor: swActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderBottomLeftRadius: 2 }} />
        <View style={{ position: "absolute", right: -1, bottom: -1, width: 18, height: 18, borderBottomWidth: 3.5, borderRightWidth: 3.5, borderColor: seActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderBottomRightRadius: 2 }} />

        {/* Visual Edge Midpoint Pills: highlight & subtly thicken only the active edge */}
        <View style={{ position: "absolute", top: -2, left: "50%", marginLeft: nActive ? -18 : -14, width: nActive ? 36 : 28, height: nActive ? 5 : 4, borderRadius: 2.5, backgroundColor: nActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.5)" }} />
        <View style={{ position: "absolute", bottom: -2, left: "50%", marginLeft: sActive ? -18 : -14, width: sActive ? 36 : 28, height: sActive ? 5 : 4, borderRadius: 2.5, backgroundColor: sActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.5)" }} />
        <View style={{ position: "absolute", left: -2, top: "50%", marginTop: wActive ? -18 : -14, width: wActive ? 5 : 4, height: wActive ? 36 : 28, borderRadius: 2.5, backgroundColor: wActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.5)" }} />
        <View style={{ position: "absolute", right: -2, top: "50%", marginTop: eActive ? -18 : -14, width: eActive ? 5 : 4, height: eActive ? 36 : 28, borderRadius: 2.5, backgroundColor: eActive ? ACTIVE_EDGE_COLOR : IDLE_EDGE_COLOR, borderWidth: 0.5, borderColor: "rgba(15,23,42,0.5)" }} />
      </View>

      {/* 3. Interior Move Touch Target (completely transparent — zero blue background fill!) */}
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
            backgroundColor: HIT_SURFACE_TRANSPARENT,
            zIndex: 20,
          }}
        />
      ) : null}

      {/* 4. 4 Full-Length Edge Resize Touch Strips (invisible hitboxes, crisp edge-only visual highlight!) */}
      <View
        collapsable={false}
        {...responderMap.n}
        style={{
          position: "absolute",
          left: horizEdgeLeft,
          top: nTop,
          width: horizEdgeW,
          height: EDGE_HIT,
          backgroundColor: HIT_SURFACE_TRANSPARENT,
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
          backgroundColor: HIT_SURFACE_TRANSPARENT,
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
          backgroundColor: HIT_SURFACE_TRANSPARENT,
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
          backgroundColor: HIT_SURFACE_TRANSPARENT,
          zIndex: 25,
        }}
      />

      {/* 5. 4 Huge 54x54dp Corner Resize Touch Targets (invisible hitboxes!) */}
      <View
        collapsable={false}
        {...responderMap.nw}
        style={{
          position: "absolute",
          left: nwLeft,
          top: nwTop,
          width: CORNER_HIT,
          height: CORNER_HIT,
          backgroundColor: HIT_SURFACE_TRANSPARENT,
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
          backgroundColor: HIT_SURFACE_TRANSPARENT,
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
          backgroundColor: HIT_SURFACE_TRANSPARENT,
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
          backgroundColor: HIT_SURFACE_TRANSPARENT,
          zIndex: 30,
        }}
      />
    </View>
  );
}

export interface NativeDrawOverlayProps {
  containerWidth: number;
  containerHeight: number;
  bottomReservedPx?: number;
  rotated90?: boolean;
  anchorReadyLabel: string;
  onDrawComplete: (rect: ViewportCropRect) => void;
  onPanStart?: () => void;
  onPanBy?: (dx: number, dy: number) => void;
  onPanEnd?: (vx: number, vy: number) => void;
  onQuickTap?: (rx: number, ry: number) => void;
  onPinchStart?: (rx: number, ry: number) => void;
  onPinchMove?: (rx: number, ry: number, ratio: number) => void;
  onPinchEnd?: () => void;
}

const LONG_PRESS_MS = 220;
const MOVE_SLOP_PX = 12;
const MIN_DRAG_W_PX = 18;
const MIN_DRAG_H_PX = 14;

type DrawGestureState =
  | {
      kind: "pending";
      startPageX: number;
      startPageY: number;
      startLocalX: number;
      startLocalY: number;
      lastPageX: number;
      lastPageY: number;
    }
  | {
      kind: "drawing";
      startPageX: number;
      startPageY: number;
      startLocalX: number;
      startLocalY: number;
      curLocalX: number;
      curLocalY: number;
    }
  | {
      kind: "panning";
      lastPageX: number;
      lastPageY: number;
      pendingDx: number;
      pendingDy: number;
      velX: number;
      velY: number;
      lastMoveAt: number;
      lastFlushAt: number;
    }
  | {
      kind: "pinch";
      startDist: number;
      lastFlushAt: number;
    };

interface DrawVisualState {
  status: "anchored" | "drawing";
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

/**
 * Pure React Native long-press-to-draw canvas for mobile Box Mode (before a box is formed).
 *
 * - Holding still (~200ms) locks a crisp start-point anchor dot right under the finger, then dragging
 *   in ANY direction (including rightward!) draws a border-only box with ZERO sidebar drawer conflict
 *   and ZERO blue background slab; releasing forms the box and hands off to `NativeCropOverlay`.
 * - Quick 1-finger swipe (< 200ms) smoothly pans the underlying HtmlFrame via `onPanBy`.
 * - 2-finger pinch smoothly zooms around the pinch midpoint via `onPinchStart`/`Move`/`End`.
 */
export function NativeDrawOverlay({
  containerWidth,
  containerHeight,
  bottomReservedPx = 14,
  rotated90 = false,
  anchorReadyLabel,
  onDrawComplete,
  onPanStart,
  onPanBy,
  onPanEnd,
  onQuickTap,
  onPinchStart,
  onPinchMove,
  onPinchEnd,
}: NativeDrawOverlayProps) {
  const [drawVisual, setDrawVisual] = useState<DrawVisualState | null>(null);

  const latestRef = useRef({
    containerWidth,
    containerHeight,
    bottomReservedPx,
    rotated90,
    onDrawComplete,
    onPanStart,
    onPanBy,
    onPanEnd,
    onQuickTap,
    onPinchStart,
    onPinchMove,
    onPinchEnd,
  });
  latestRef.current = {
    containerWidth,
    containerHeight,
    bottomReservedPx,
    rotated90,
    onDrawComplete,
    onPanStart,
    onPanBy,
    onPanEnd,
    onQuickTap,
    onPinchStart,
    onPinchMove,
    onPinchEnd,
  };

  const lpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureRef = useRef<DrawGestureState | null>(null);

  useEffect(() => {
    return () => {
      if (lpTimerRef.current) {
        clearTimeout(lpTimerRef.current);
        lpTimerRef.current = null;
      }
    };
  }, []);

  const drawResponder = useMemo(() => {
    const clearTimer = () => {
      if (lpTimerRef.current) {
        clearTimeout(lpTimerRef.current);
        lpTimerRef.current = null;
      }
    };

    const beginPinch = (
      touches: readonly {
        pageX: number;
        pageY: number;
        locationX?: number;
        locationY?: number;
      }[],
    ) => {
      clearTimer();
      setDrawVisual(null);
      const { containerWidth: cw, containerHeight: ch, onPinchStart: startFn } = latestRef.current;
      if (touches.length < 2 || cw <= 10 || ch <= 10) return;
      const t0 = touches[0]!;
      const t1 = touches[1]!;
      const dist = Math.max(10, Math.hypot(t0.pageX - t1.pageX, t0.pageY - t1.pageY));
      const l0x = Number.isFinite(t0.locationX) ? (t0.locationX as number) : cw * 0.5;
      const l0y = Number.isFinite(t0.locationY) ? (t0.locationY as number) : ch * 0.5;
      const l1x = Number.isFinite(t1.locationX) ? (t1.locationX as number) : cw * 0.5;
      const l1y = Number.isFinite(t1.locationY) ? (t1.locationY as number) : ch * 0.5;
      const rx = safeClamp(((l0x + l1x) * 0.5) / cw, 0.05, 0.95);
      const ry = safeClamp(((l0y + l1y) * 0.5) / ch, 0.05, 0.95);
      gestureRef.current = { kind: "pinch", startDist: dist, lastFlushAt: 0 };
      startFn?.(rx, ry);
    };

    const finishGesture = (commitDraw: boolean) => {
      clearTimer();
      const g = gestureRef.current;
      gestureRef.current = null;
      setDrawVisual(null);
      if (!g) return;
      const {
        containerWidth: cw,
        containerHeight: ch,
        bottomReservedPx: br,
        onDrawComplete: completeFn,
        onPanBy: panFn,
        onPanEnd: panEndFn,
        onQuickTap: quickTapFn,
        onPinchEnd: pinchEndFn,
      } = latestRef.current;
      if (g.kind === "pending") {
        if (commitDraw && cw > 10 && ch > 10) {
          quickTapFn?.(safeClamp(g.startLocalX / cw, 0, 1), safeClamp(g.startLocalY / ch, 0, 1));
        }
        return;
      }
      if (g.kind === "panning") {
        if (Math.abs(g.pendingDx) > 0.1 || Math.abs(g.pendingDy) > 0.1) {
          panFn?.(g.pendingDx, g.pendingDy);
        }
        if (Date.now() - g.lastMoveAt <= 75) {
          const frameVx = safeClamp(g.velX * 16, -85, 85);
          const frameVy = safeClamp(g.velY * 16, -85, 85);
          if (Math.hypot(frameVx, frameVy) >= 1.5) {
            panEndFn?.(frameVx, frameVy);
          }
        }
        return;
      }
      if (g.kind === "pinch") {
        pinchEndFn?.();
        return;
      }
      if (g.kind === "drawing" && commitDraw && cw > 10 && ch > 10) {
        const minX = Math.min(0.06, EDGE_SAFE_PX / cw);
        const maxRight = Math.max(minX + MIN_W, 1 - minX);
        const minY = Math.min(0.05, EDGE_SAFE_PX / ch);
        const maxBottom = Math.max(minY + MIN_H + 0.06, Math.min(0.98, (ch - br) / ch));
        const rawW = Math.abs(g.curLocalX - g.startLocalX);
        const rawH = Math.abs(g.curLocalY - g.startLocalY);
        if (rawW >= MIN_DRAG_W_PX || rawH >= MIN_DRAG_H_PX) {
          const left = Math.min(g.startLocalX, g.curLocalX);
          const top = Math.min(g.startLocalY, g.curLocalY);
          const x = safeClamp(left / cw, minX, maxRight - MIN_W);
          const y = safeClamp(top / ch, minY, maxBottom - MIN_H);
          const w = safeClamp(Math.max(rawW / cw, MIN_W), MIN_W, maxRight - x);
          const h = safeClamp(Math.max(rawH / ch, MIN_H), MIN_H, maxBottom - y);
          completeFn({ x, y, w, h });
        }
      }
    };

    return {
      onStartShouldSetResponder: () => true,
      onStartShouldSetResponderCapture: () => true,
      onMoveShouldSetResponder: () => true,
      onResponderTerminationRequest: () => false,
      onResponderGrant: (evt: GestureResponderEvent) => {
        clearTimer();
        latestRef.current.onPanStart?.();
        const touches = evt.nativeEvent.touches ?? [];
        if (touches.length >= 2) {
          beginPinch(touches);
          return true;
        }
        const { containerWidth: cw, containerHeight: ch, bottomReservedPx: br } = latestRef.current;
        if (cw <= 10 || ch <= 10) return true;
        const pt = touches.length > 0 ? touches[0]! : evt.nativeEvent;
        const pageX = Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX;
        const pageY = Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY;
        const rawLocX = Number.isFinite(evt.nativeEvent.locationX)
          ? evt.nativeEvent.locationX
          : Number.isFinite(pt.locationX)
            ? pt.locationX
            : cw * 0.5;
        const rawLocY = Number.isFinite(evt.nativeEvent.locationY)
          ? evt.nativeEvent.locationY
          : Number.isFinite(pt.locationY)
            ? pt.locationY
            : ch * 0.35;
        const maxY = Math.max(EDGE_SAFE_PX + 24, ch - Math.min(br, ch * 0.45));
        const startLocalX = safeClamp(rawLocX, EDGE_SAFE_PX, cw - EDGE_SAFE_PX);
        const startLocalY = safeClamp(rawLocY, EDGE_SAFE_PX, maxY);
        gestureRef.current = {
          kind: "pending",
          startPageX: pageX,
          startPageY: pageY,
          startLocalX,
          startLocalY,
          lastPageX: pageX,
          lastPageY: pageY,
        };
        lpTimerRef.current = setTimeout(() => {
          lpTimerRef.current = null;
          const cur = gestureRef.current;
          if (!cur || cur.kind !== "pending") return;
          gestureRef.current = {
            kind: "drawing",
            startPageX: cur.startPageX,
            startPageY: cur.startPageY,
            startLocalX: cur.startLocalX,
            startLocalY: cur.startLocalY,
            curLocalX: cur.startLocalX,
            curLocalY: cur.startLocalY,
          };
          setDrawVisual({
            status: "anchored",
            startX: cur.startLocalX,
            startY: cur.startLocalY,
            curX: cur.startLocalX,
            curY: cur.startLocalY,
          });
        }, LONG_PRESS_MS);
        return true;
      },
      onResponderMove: (evt: GestureResponderEvent) => {
        const touches = evt.nativeEvent.touches ?? [];
        const {
          containerWidth: cw,
          containerHeight: ch,
          bottomReservedPx: br,
          rotated90: rot,
          onPanBy: panFn,
          onPinchMove: pinchMoveFn,
        } = latestRef.current;
        if (cw <= 10 || ch <= 10) return;
        if (touches.length >= 2) {
          const curG = gestureRef.current;
          if (!curG || curG.kind !== "pinch") {
            beginPinch(touches);
            return;
          }
          const now = Date.now();
          if (now - curG.lastFlushAt < 16) return;
          curG.lastFlushAt = now;
          const t0 = touches[0]!;
          const t1 = touches[1]!;
          const dist = Math.max(10, Math.hypot(t0.pageX - t1.pageX, t0.pageY - t1.pageY));
          const l0x = Number.isFinite(t0.locationX) ? t0.locationX : cw * 0.5;
          const l0y = Number.isFinite(t0.locationY) ? t0.locationY : ch * 0.5;
          const l1x = Number.isFinite(t1.locationX) ? t1.locationX : cw * 0.5;
          const l1y = Number.isFinite(t1.locationY) ? t1.locationY : ch * 0.5;
          const rx = safeClamp(((l0x + l1x) * 0.5) / cw, 0.05, 0.95);
          const ry = safeClamp(((l0y + l1y) * 0.5) / ch, 0.05, 0.95);
          pinchMoveFn?.(rx, ry, dist / curG.startDist);
          return;
        }
        const g = gestureRef.current;
        if (!g || g.kind === "pinch") return;
        const pt = touches.length > 0 ? touches[0]! : evt.nativeEvent;
        const px = Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX;
        const py = Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY;
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;

        if (g.kind === "pending") {
          const moved = Math.hypot(px - g.startPageX, py - g.startPageY);
          if (moved > MOVE_SLOP_PX) {
            clearTimer();
            const now = Date.now();
            const rawDx = px - g.lastPageX;
            const rawDy = py - g.lastPageY;
            const dx = -(rot ? rawDy : rawDx);
            const dy = -(rot ? -rawDx : rawDy);
            gestureRef.current = {
              kind: "panning",
              lastPageX: px,
              lastPageY: py,
              pendingDx: 0,
              pendingDy: 0,
              velX: 0,
              velY: 0,
              lastMoveAt: now,
              lastFlushAt: now,
            };
            panFn?.(dx, dy);
          }
          return;
        }

        if (g.kind === "panning") {
          const now = Date.now();
          const dt = Math.max(1, now - g.lastMoveAt);
          const rawDx = px - g.lastPageX;
          const rawDy = py - g.lastPageY;
          const dx = -(rot ? rawDy : rawDx);
          const dy = -(rot ? -rawDx : rawDy);
          g.lastPageX = px;
          g.lastPageY = py;
          g.velX = g.velX * 0.45 + (dx / dt) * 0.55;
          g.velY = g.velY * 0.45 + (dy / dt) * 0.55;
          g.lastMoveAt = now;
          g.pendingDx += dx;
          g.pendingDy += dy;
          if (now - g.lastFlushAt >= 16) {
            const sendDx = g.pendingDx;
            const sendDy = g.pendingDy;
            g.pendingDx = 0;
            g.pendingDy = 0;
            g.lastFlushAt = now;
            panFn?.(sendDx, sendDy);
          }
          return;
        }

        if (g.kind === "drawing") {
          const maxY = Math.max(EDGE_SAFE_PX + 24, ch - Math.min(br, ch * 0.45));
          const rawDx = px - g.startPageX;
          const rawDy = py - g.startPageY;
          const dxLocal = rot ? rawDy : rawDx;
          const dyLocal = rot ? -rawDx : rawDy;
          const curX = safeClamp(g.startLocalX + dxLocal, EDGE_SAFE_PX, cw - EDGE_SAFE_PX);
          const curY = safeClamp(g.startLocalY + dyLocal, EDGE_SAFE_PX, maxY);
          g.curLocalX = curX;
          g.curLocalY = curY;
          const dragged = Math.hypot(curX - g.startLocalX, curY - g.startLocalY) >= 8;
          setDrawVisual({
            status: dragged ? "drawing" : "anchored",
            startX: g.startLocalX,
            startY: g.startLocalY,
            curX,
            curY,
          });
        }
      },
      onResponderRelease: () => finishGesture(true),
      onResponderTerminate: () => finishGesture(true),
      onResponderEnd: (evt: GestureResponderEvent) => {
        if ((evt.nativeEvent.touches?.length ?? 0) <= 1) {
          finishGesture(true);
        }
      },
      onTouchEnd: (evt: GestureResponderEvent) => {
        if ((evt.nativeEvent.touches?.length ?? 0) === 0) {
          finishGesture(true);
        }
      },
      onTouchCancel: () => finishGesture(false),
    };
  }, []);

  if (containerWidth <= 10 || containerHeight <= 10) return null;

  const cw = containerWidth;
  const ch = containerHeight;

  let drawLeft = 0;
  let drawTop = 0;
  let drawW = 0;
  let drawH = 0;
  if (drawVisual && drawVisual.status === "drawing") {
    drawLeft = Math.round(Math.min(drawVisual.startX, drawVisual.curX));
    drawTop = Math.round(Math.min(drawVisual.startY, drawVisual.curY));
    drawW = Math.max(2, Math.round(Math.abs(drawVisual.curX - drawVisual.startX)));
    drawH = Math.max(2, Math.round(Math.abs(drawVisual.curY - drawVisual.startY)));
  }
  const drawRight = Math.min(cw, drawLeft + drawW);
  const drawBottom = Math.min(ch, drawTop + drawH);
  const pctW = Math.max(1, Math.round((drawW / cw) * 100));
  const pctH = Math.max(1, Math.round((drawH / ch) * 100));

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
      {/* Empty full-screen invisible RN Responder surface (blocks host sidebar drawer; exact locationX/Y) */}
      <View
        collapsable={false}
        {...drawResponder}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: HIT_SURFACE_TRANSPARENT,
          zIndex: 10,
        }}
      />

      {/* Purely visual feedback layer (pointerEvents="none") */}
      {drawVisual ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 20,
          }}
        >
          {drawVisual.status === "drawing" ? (
            <>
              {/* Subtle 4-side dim masks around the live drawn window (zero fill inside!) */}
              <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: Math.max(0, drawTop), backgroundColor: MASK_COLOR }} />
              <View style={{ position: "absolute", top: drawBottom, left: 0, right: 0, bottom: 0, backgroundColor: MASK_COLOR }} />
              <View style={{ position: "absolute", top: drawTop, left: 0, width: Math.max(0, drawLeft), height: drawH, backgroundColor: MASK_COLOR }} />
              <View style={{ position: "absolute", top: drawTop, left: drawRight, right: 0, height: drawH, backgroundColor: MASK_COLOR }} />

              {/* Crisp border-only sky-blue live drawing box (ZERO blue interior fill!) */}
              <View
                style={{
                  position: "absolute",
                  left: drawLeft,
                  top: drawTop,
                  width: drawW,
                  height: drawH,
                  borderWidth: 2.5,
                  borderColor: ACTIVE_EDGE_COLOR,
                  borderRadius: 2,
                }}
              >
                {/* Neutral outer hairline for contrast on light pages */}
                <View
                  style={{
                    position: "absolute",
                    top: -3.5,
                    left: -3.5,
                    right: -3.5,
                    bottom: -3.5,
                    borderWidth: 1,
                    borderColor: "rgba(15, 23, 42, 0.45)",
                    borderRadius: 3,
                  }}
                />
                {/* Crisp corner brackets when large enough */}
                {drawW >= 32 && drawH >= 28 ? (
                  <>
                    <View style={{ position: "absolute", left: -2.5, top: -2.5, width: 14, height: 14, borderTopWidth: 3.5, borderLeftWidth: 3.5, borderColor: IDLE_EDGE_COLOR, borderTopLeftRadius: 2 }} />
                    <View style={{ position: "absolute", right: -2.5, top: -2.5, width: 14, height: 14, borderTopWidth: 3.5, borderRightWidth: 3.5, borderColor: IDLE_EDGE_COLOR, borderTopRightRadius: 2 }} />
                    <View style={{ position: "absolute", left: -2.5, bottom: -2.5, width: 14, height: 14, borderBottomWidth: 3.5, borderLeftWidth: 3.5, borderColor: IDLE_EDGE_COLOR, borderBottomLeftRadius: 2 }} />
                    <View style={{ position: "absolute", right: -2.5, bottom: -2.5, width: 14, height: 14, borderBottomWidth: 3.5, borderRightWidth: 3.5, borderColor: IDLE_EDGE_COLOR, borderBottomRightRadius: 2 }} />
                  </>
                ) : null}
                {/* Live percentage pill */}
                <View
                  style={{
                    position: "absolute",
                    left: 2,
                    top: drawTop < 28 ? 4 : -24,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: 4,
                    backgroundColor: "rgba(15, 23, 42, 0.85)",
                  }}
                >
                  <Text style={{ color: "#ffffff", fontSize: 10.5, fontWeight: "700" }}>
                    {`${pctW}% × ${pctH}%`}
                  </Text>
                </View>
              </View>
            </>
          ) : (
            /* Long-press anchored cue pill above start point */
            <View
              style={{
                position: "absolute",
                left: safeClamp(Math.round(drawVisual.startX - 72), 8, Math.max(8, cw - 152)),
                top: drawVisual.startY < 54 ? Math.round(drawVisual.startY + 24) : Math.round(drawVisual.startY - 46),
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 999,
                backgroundColor: "rgba(15, 23, 42, 0.88)",
                borderWidth: 1,
                borderColor: ACTIVE_EDGE_COLOR,
              }}
            >
              <Text style={{ color: "#ffffff", fontSize: 11, fontWeight: "700" }}>{anchorReadyLabel}</Text>
            </View>
          )}

          {/* Glowing start-point anchor dot right at the long-press origin */}
          {drawVisual.status === "anchored" ? (
            <View
              style={{
                position: "absolute",
                left: Math.round(drawVisual.startX - 18),
                top: Math.round(drawVisual.startY - 18),
                width: 36,
                height: 36,
                borderRadius: 18,
                borderWidth: 2,
                borderColor: ACTIVE_EDGE_COLOR,
                backgroundColor: "rgba(56, 189, 248, 0.14)",
              }}
            />
          ) : null}
          <View
            style={{
              position: "absolute",
              left: Math.round(drawVisual.startX - 6),
              top: Math.round(drawVisual.startY - 6),
              width: 12,
              height: 12,
              borderRadius: 6,
              backgroundColor: ACTIVE_EDGE_COLOR,
              borderWidth: 2,
              borderColor: "#ffffff",
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
