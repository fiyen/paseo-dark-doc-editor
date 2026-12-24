import { useMemo, useRef } from "react";
import { PanResponder, Text, View } from "react-native";

export interface ViewportCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const DEFAULT_VIEWPORT_CROP_RECT: ViewportCropRect = {
  x: 0.14,
  y: 0.16,
  w: 0.72,
  h: 0.34,
};

type CropHandleMode = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e";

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
const EDGE_SAFE_PX = 6;
const MASK_COLOR = "rgba(15, 23, 42, 0.34)";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function computeNextRect(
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
    nx = clamp(orig.x + dxNorm, minX, Math.max(minX, maxRight - orig.w));
    ny = clamp(orig.y + dyNorm, minY, Math.max(minY, maxBottom - orig.h));
    return { x: nx, y: ny, w: nw, h: nh };
  }

  if (mode.includes("w")) {
    const right = orig.x + orig.w;
    nx = clamp(orig.x + dxNorm, minX, right - MIN_W);
    nw = right - nx;
  }
  if (mode.includes("e")) {
    nw = clamp(orig.w + dxNorm, MIN_W, maxRight - orig.x);
  }
  if (mode.includes("n")) {
    const bottom = orig.y + orig.h;
    ny = clamp(orig.y + dyNorm, minY, bottom - MIN_H);
    nh = bottom - ny;
  }
  if (mode.includes("s")) {
    nh = clamp(orig.h + dyNorm, MIN_H, maxBottom - orig.y);
  }

  return { x: nx, y: ny, w: nw, h: nh };
}

/**
 * Pure React Native screen-space adjustable crop window (WeChat / iOS Photos style).
 *
 * Key gesture design:
 * - Outer container uses `pointerEvents="box-none"` and all 4 dim mask strips use `pointerEvents="none"`,
 *   so 1-finger drags OUTSIDE the box and 2-finger pinch-zoom pass straight through to `<HtmlFrame>`.
 * - The crop interior and all 8 handles claim 1-finger touches synchronously via native `PanResponder`
 *   with `onStartShouldSetPanResponderCapture`, `onPanResponderTerminationRequest: () => false`, and
 *   `onShouldBlockNativeResponder: () => true`, which calls Android `requestDisallowInterceptTouchEvent(true)`
 *   immediately on touch-down so Paseo's host sidebar drawer / swipe navigation NEVER pops out when dragging
 *   handles left or right!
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

  const dragOriginRef = useRef<ViewportCropRect | null>(null);
  const currentDraftRef = useRef<ViewportCropRect>(rect);
  currentDraftRef.current = rect;

  const responders = useMemo(() => {
    const modes: CropHandleMode[] = ["move", "nw", "ne", "sw", "se", "n", "s", "w", "e"];
    const map = {} as Record<CropHandleMode, ReturnType<typeof PanResponder.create>>;
    for (const mode of modes) {
      map[mode] = PanResponder.create({
        onStartShouldSetPanResponder: (evt) => evt.nativeEvent.touches.length === 1,
        onStartShouldSetPanResponderCapture: (evt) => evt.nativeEvent.touches.length === 1,
        onMoveShouldSetPanResponder: (evt) => evt.nativeEvent.touches.length === 1,
        onMoveShouldSetPanResponderCapture: (evt) => evt.nativeEvent.touches.length === 1,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          dragOriginRef.current = { ...latestRef.current.rect };
          currentDraftRef.current = { ...latestRef.current.rect };
        },
        onPanResponderMove: (evt, gestureState) => {
          if (evt.nativeEvent.touches.length > 1) return;
          const orig = dragOriginRef.current;
          if (!orig) return;
          const { containerWidth: cw, containerHeight: ch, bottomReservedPx: br } = latestRef.current;
          if (cw <= 10 || ch <= 10) return;
          const minX = Math.min(0.08, EDGE_SAFE_PX / cw);
          const maxRight = Math.max(minX + MIN_W, 1 - minX);
          const minY = Math.min(0.06, EDGE_SAFE_PX / ch);
          const maxBottom = Math.max(minY + MIN_H + 0.08, Math.min(0.98, (ch - br) / ch));
          const next = computeNextRect(
            orig,
            mode,
            gestureState.dx / cw,
            gestureState.dy / ch,
            minX,
            maxRight,
            minY,
            maxBottom,
          );
          currentDraftRef.current = next;
          latestRef.current.onChange(next);
        },
        onPanResponderRelease: () => {
          if (dragOriginRef.current) {
            dragOriginRef.current = null;
            latestRef.current.onCommit(currentDraftRef.current);
          }
        },
        onPanResponderTerminate: () => {
          if (dragOriginRef.current) {
            dragOriginRef.current = null;
            latestRef.current.onCommit(currentDraftRef.current);
          }
        },
      });
    }
    return map;
  }, []);

  if (containerWidth <= 10 || containerHeight <= 10) return null;

  const leftPx = Math.round(rect.x * containerWidth);
  const topPx = Math.round(rect.y * containerHeight);
  const boxW = Math.max(36, Math.round(rect.w * containerWidth));
  const boxH = Math.max(28, Math.round(rect.h * containerHeight));
  const rightPx = Math.min(containerWidth, leftPx + boxW);
  const bottomPx = Math.min(containerHeight, topPx + boxH);
  const pillInside = topPx < 28;
  const displayLabel = sizeLabel || `${Math.round(rect.w * 100)}% × ${Math.round(rect.h * 100)}%`;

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
      {/* 4 non-blocking translucent dim masks around the bright crop window */}
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: 0, left: 0, right: 0, height: Math.max(0, topPx), backgroundColor: MASK_COLOR }}
      />
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: bottomPx, left: 0, right: 0, bottom: 0, backgroundColor: MASK_COLOR }}
      />
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: topPx, left: 0, width: Math.max(0, leftPx), height: boxH, backgroundColor: MASK_COLOR }}
      />
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: topPx, left: rightPx, right: 0, height: boxH, backgroundColor: MASK_COLOR }}
      />

      {/* Bright adjustable crop window */}
      <View
        pointerEvents="box-none"
        style={{
          position: "absolute",
          left: leftPx,
          top: topPx,
          width: boxW,
          height: boxH,
          borderWidth: 2,
          borderColor: "#ffffff",
          borderRadius: 3,
        }}
      >
        {/* Subtle outer accent outline + rule-of-thirds grid */}
        <View
          pointerEvents="none"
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
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: "33.3%", top: 0, bottom: 0, width: 1, backgroundColor: "rgba(255,255,255,0.28)" }}
        />
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: "66.6%", top: 0, bottom: 0, width: 1, backgroundColor: "rgba(255,255,255,0.28)" }}
        />
        <View
          pointerEvents="none"
          style={{ position: "absolute", top: "33.3%", left: 0, right: 0, height: 1, backgroundColor: "rgba(255,255,255,0.28)" }}
        />
        <View
          pointerEvents="none"
          style={{ position: "absolute", top: "66.6%", left: 0, right: 0, height: 1, backgroundColor: "rgba(255,255,255,0.28)" }}
        />

        {/* Compact dimension pill */}
        <View
          pointerEvents="none"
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

        {/* Interior drag-to-move zone (synchronous RN responder blocks host sidebar swipe!) */}
        <View
          {...responders.move.panHandlers}
          style={{
            position: "absolute",
            top: 14,
            left: 14,
            right: 14,
            bottom: 14,
          }}
        />

        {/* 4 Edge Midpoint Handles */}
        <View
          {...responders.n.panHandlers}
          style={{
            position: "absolute",
            top: -12,
            left: "50%",
            marginLeft: -24,
            width: 48,
            height: 28,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View style={{ width: 26, height: 4, borderRadius: 2, backgroundColor: "#ffffff", borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        </View>
        <View
          {...responders.s.panHandlers}
          style={{
            position: "absolute",
            bottom: -12,
            left: "50%",
            marginLeft: -24,
            width: 48,
            height: 28,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View style={{ width: 26, height: 4, borderRadius: 2, backgroundColor: "#ffffff", borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        </View>
        <View
          {...responders.w.panHandlers}
          style={{
            position: "absolute",
            left: -12,
            top: "50%",
            marginTop: -24,
            width: 28,
            height: 48,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View style={{ width: 4, height: 26, borderRadius: 2, backgroundColor: "#ffffff", borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        </View>
        <View
          {...responders.e.panHandlers}
          style={{
            position: "absolute",
            right: -12,
            top: "50%",
            marginTop: -24,
            width: 28,
            height: 48,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View style={{ width: 4, height: 26, borderRadius: 2, backgroundColor: "#ffffff", borderWidth: 0.5, borderColor: "rgba(15,23,42,0.55)" }} />
        </View>

        {/* 4 Corner L-Bracket Handles (44x44dp touch targets, synchronous RN responder) */}
        <View
          {...responders.nw.panHandlers}
          style={{ position: "absolute", left: -14, top: -14, width: 44, height: 44 }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 12,
              top: 12,
              width: 18,
              height: 18,
              borderTopWidth: 3.5,
              borderLeftWidth: 3.5,
              borderColor: "#ffffff",
              borderTopLeftRadius: 2,
            }}
          />
        </View>
        <View
          {...responders.ne.panHandlers}
          style={{ position: "absolute", right: -14, top: -14, width: 44, height: 44 }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              right: 12,
              top: 12,
              width: 18,
              height: 18,
              borderTopWidth: 3.5,
              borderRightWidth: 3.5,
              borderColor: "#ffffff",
              borderTopRightRadius: 2,
            }}
          />
        </View>
        <View
          {...responders.sw.panHandlers}
          style={{ position: "absolute", left: -14, bottom: -14, width: 44, height: 44 }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 12,
              bottom: 12,
              width: 18,
              height: 18,
              borderBottomWidth: 3.5,
              borderLeftWidth: 3.5,
              borderColor: "#ffffff",
              borderBottomLeftRadius: 2,
            }}
          />
        </View>
        <View
          {...responders.se.panHandlers}
          style={{ position: "absolute", right: -14, bottom: -14, width: 44, height: 44 }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              right: 12,
              bottom: 12,
              width: 18,
              height: 18,
              borderBottomWidth: 3.5,
              borderRightWidth: 3.5,
              borderColor: "#ffffff",
              borderBottomRightRadius: 2,
            }}
          />
        </View>
      </View>
    </View>
  );
}
