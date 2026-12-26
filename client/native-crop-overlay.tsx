import { useEffect, useMemo, useRef, useState } from "react";
import { type GestureResponderEvent, View } from "react-native";
import { BOX_LONG_PRESS_MS } from "../shared/mobile-selection";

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
  onGestureChange?: (active: boolean) => void;
  rotated90?: boolean;
  onChange: (next: ViewportCropRect) => void;
  onCommit: (final: ViewportCropRect) => void;
}

const MIN_W = 0.08;
const MIN_H = 0.05;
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

/** Use the same minimum touch target and viewport bounds in live HTML and RN. */
export function fitDrawRect(left: number, top: number, width: number, height: number): ViewportCropRect {
  const w = safeClamp(width, MIN_W, 1);
  const h = safeClamp(height, MIN_H, 1);
  return { x: safeClamp(left, 0, 1 - w), y: safeClamp(top, 0, 1 - h), w, h };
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
  onGestureChange,
  rotated90 = false,
  onChange,
  onCommit,
}: NativeCropOverlayProps) {
  const [activeMode, setActiveMode] = useState<CropHandleMode | null>(null);

  const latestRef = useRef({
    rect,
    containerWidth,
    containerHeight,
    onGestureChange,
    rotated90,
    onChange,
    onCommit,
  });
  latestRef.current = {
    rect,
    containerWidth,
    containerHeight,
    onGestureChange,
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

  useEffect(() => () => {
    if (dragStartRef.current) latestRef.current.onGestureChange?.(false);
  }, []);

  const responderMap = useMemo(() => {
    const finishDrag = (commit = true) => {
      const start = dragStartRef.current;
      if (!start) return;
      dragStartRef.current = null;
      setActiveMode(null);
      latestRef.current.onGestureChange?.(false);
      if (commit) latestRef.current.onCommit(currentDraftRef.current);
      else latestRef.current.onChange(start.orig);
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
        latestRef.current.onGestureChange?.(true);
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
        const { containerWidth: cw, containerHeight: ch, rotated90: rot } = latestRef.current;
        if (cw <= 10 || ch <= 10) return;
        const rawDx = px - start.pageX;
        const rawDy = py - start.pageY;
        const dxPx = rot ? rawDy : rawDx;
        const dyPx = rot ? -rawDx : rawDy;
        const next = computeNextCropRect(start.orig, mode, dxPx / cw, dyPx / ch, 0, 1, 0, 1);
        currentDraftRef.current = next;
        latestRef.current.onChange(next);
      },
      onResponderRelease: () => finishDrag(),
      onResponderTerminate: () => finishDrag(false),
      onTouchEnd: (evt: GestureResponderEvent) => {
        if ((evt.nativeEvent.touches?.length ?? 0) === 0) {
          finishDrag();
        }
      },
      onTouchCancel: () => finishDrag(false),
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
  const boxW = Math.max(1, Math.round(rect.w * cw));
  const boxH = Math.max(1, Math.round(rect.h * ch));
  const rightPx = Math.min(cw, leftPx + boxW);
  const bottomPx = Math.min(ch, topPx + boxH);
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

export type ViewportPoint = Pick<ViewportCropRect, "x" | "y">;

export interface NativeDrawOverlayProps {
  /** A previous stationary hold pinned this corner. Tapping the opposite corner completes the box. */
  firstCorner?: ViewportPoint | null;
  containerWidth: number;
  containerHeight: number;
  onGestureChange?: (active: boolean) => void;
  rotated90?: boolean;
  /** An explicit Box, Redraw or Add action arms the next drag without a hold. */
  immediate?: boolean;
  onSwipe?: (rawDx: number, rawDy: number) => void;
  onCancel?: () => void;
  onDrawComplete: (rect: ViewportCropRect) => void;
  onPanStart?: () => void;
  onPanBy?: (dx: number, dy: number) => void;
  onPanEnd?: (vx: number, vy: number) => void;
  onObjectPress?: (rx: number, ry: number) => void;
  onQuickTap?: (rx: number, ry: number) => void;
  onPinchStart?: (rx: number, ry: number) => void;
  onPinchMove?: (rx: number, ry: number, ratio: number) => void;
  onPinchEnd?: () => void;
}

// Keep the tap window short even though a deliberate hold takes a full second.
const MAX_TAP_MS = 280;
const MOVE_SLOP_PX = 12;
const MIN_DRAG_W_PX = 18;
const MIN_DRAG_H_PX = 14;

type DrawGestureState =
  | {
      kind: "pending";
      pressedAt: number;
      startPageX: number;
      startPageY: number;
      startLocalX: number;
      startLocalY: number;
      lastPageX: number;
      lastPageY: number;
    }
  | {
      kind: "drawing";
      fromHold: boolean;
      startPageX: number;
      startPageY: number;
      startLocalX: number;
      startLocalY: number;
      curLocalX: number;
      curLocalY: number;
    }
  | {
      kind: "panning";
      startPageX: number;
      startPageY: number;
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
 * - Box Select, Add and Redraw arm the next drag immediately.
 * - In browse mode a stationary one-second hold sets the origin. Moving first pans
 *   the page or navigates slides. Releasing midway must not trigger a slide tap.
 * - 2-finger pinch smoothly zooms around the pinch midpoint via `onPinchStart`/`Move`/`End`.
 */
export function NativeDrawOverlay(props: NativeDrawOverlayProps) {
  const { containerWidth, containerHeight, firstCorner } = props;
  const [gestureVisual, setDrawVisual] = useState<DrawVisualState | null>(null);
  const latestRef = useRef(props);
  latestRef.current = props;

  const lpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureRef = useRef<DrawGestureState | null>(null);

  useEffect(() => {
    return () => {
      if (gestureRef.current?.kind === "drawing") latestRef.current.onGestureChange?.(false);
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

    const beginDraw = (g: Extract<DrawGestureState, { kind: "pending" }>, fromHold: boolean): Extract<DrawGestureState, { kind: "drawing" }> => {
      clearTimer();
      latestRef.current.onGestureChange?.(true);
      const { startLocalX: x, startLocalY: y } = g;
      setDrawVisual({ status: "anchored", startX: x, startY: y, curX: x, curY: y });
      return { ...g, kind: "drawing", fromHold, curLocalX: x, curLocalY: y };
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
      if (gestureRef.current?.kind === "drawing") latestRef.current.onGestureChange?.(false);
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
      if (g.kind === "drawing") latestRef.current.onGestureChange?.(false);
      if (!commitDraw) {
        if (g.kind === "pinch") latestRef.current.onPinchEnd?.();
        if (latestRef.current.immediate) latestRef.current.onCancel?.();
        return;
      }
      const {
        containerWidth: cw,
        containerHeight: ch,
        onDrawComplete: completeFn,
        onPanBy: panFn,
        onPanEnd: panEndFn,
        onQuickTap: quickTapFn,
        onPinchEnd: pinchEndFn,
      } = latestRef.current;
      if (g.kind === "pending") {
        if (cw <= 10 || ch <= 10) return;
        const { firstCorner: origin, immediate, onCancel } = latestRef.current;
        const x = safeClamp(g.startLocalX / cw, 0, 1);
        const y = safeClamp(g.startLocalY / ch, 0, 1);
        if (origin && immediate) {
          const w = Math.abs(x - origin.x);
          const h = Math.abs(y - origin.y);
          if (w * cw < MIN_DRAG_W_PX && h * ch < MIN_DRAG_H_PX) onCancel?.();
          else completeFn(fitDrawRect(Math.min(x, origin.x), Math.min(y, origin.y), w, h));
        } else if (immediate || Date.now() - g.pressedAt <= MAX_TAP_MS) {
          quickTapFn?.(x, y);
        }
        return;
      }
      if (g.kind === "panning") {
        latestRef.current.onSwipe?.(g.lastPageX - g.startPageX, g.lastPageY - g.startPageY);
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
      if (g.kind === "drawing" && cw > 10 && ch > 10) {
        const rawW = Math.abs(g.curLocalX - g.startLocalX);
        const rawH = Math.abs(g.curLocalY - g.startLocalY);
        if (rawW >= MIN_DRAG_W_PX || rawH >= MIN_DRAG_H_PX) {
          const left = Math.min(g.startLocalX, g.curLocalX);
          const top = Math.min(g.startLocalY, g.curLocalY);
          completeFn(fitDrawRect(left / cw, top / ch, rawW / cw, rawH / ch));
        } else if (g.fromHold) {
          latestRef.current.onObjectPress?.(safeClamp(g.startLocalX / cw, 0, 1), safeClamp(g.startLocalY / ch, 0, 1));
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
        const { containerWidth: cw, containerHeight: ch } = latestRef.current;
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
        const startLocalX = safeClamp(rawLocX, 0, cw);
        const startLocalY = safeClamp(rawLocY, 0, ch);
        gestureRef.current = {
          kind: "pending",
          pressedAt: Date.now(),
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
          gestureRef.current = beginDraw(cur, true);
        }, BOX_LONG_PRESS_MS);
        return true;
      },
      onResponderStart: (evt: GestureResponderEvent) => {
        const touches = evt.nativeEvent.touches ?? [];
        if (touches.length >= 2 && gestureRef.current?.kind !== "pinch") beginPinch(touches);
      },
      onResponderMove: (evt: GestureResponderEvent) => {
        const touches = evt.nativeEvent.touches ?? [];
        const {
          containerWidth: cw,
          containerHeight: ch,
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
        let g = gestureRef.current;
        if (!g || g.kind === "pinch") return;
        const pt = touches.length > 0 ? touches[0]! : evt.nativeEvent;
        const px = Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX;
        const py = Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY;
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;

        if (g.kind === "pending" && latestRef.current.immediate &&
            Math.hypot(px - g.startPageX, py - g.startPageY) >= 6) {
          g = beginDraw(g, false);
          gestureRef.current = g;
        }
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
              startPageX: g.startPageX,
              startPageY: g.startPageY,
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
          const rawDx = px - g.startPageX;
          const rawDy = py - g.startPageY;
          const dxLocal = rot ? rawDy : rawDx;
          const dyLocal = rot ? -rawDx : rawDy;
          const curX = safeClamp(g.startLocalX + dxLocal, 0, cw);
          const curY = safeClamp(g.startLocalY + dyLocal, 0, ch);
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
      onResponderTerminate: () => finishGesture(false),
      // RN also emits responderEnd before responderTerminate on cancellation.
      // Only a pinch ends with one remaining finger. Commit boxes on real releases.
      onResponderEnd: (evt: GestureResponderEvent) => {
        if (gestureRef.current?.kind === "pinch" && evt.nativeEvent.touches?.length === 1) finishGesture(true);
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

  const anchorX = (firstCorner?.x ?? 0) * cw;
  const anchorY = (firstCorner?.y ?? 0) * ch;
  const drawVisual = gestureVisual ?? (firstCorner ? {
    status: "anchored", startX: anchorX, startY: anchorY, curX: anchorX, curY: anchorY,
  } : null);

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
      {/* The native responder supplies local coordinates. NativeViewerSurface handles panel arbitration. */}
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
              </View>
            </>
          ) : null}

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
