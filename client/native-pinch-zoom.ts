import { useEffect, useRef, useState } from "react";
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type NativeTouchEvent,
  Platform,
  type ScrollView,
  type View,
} from "react-native";
import { normalizeUiLocale } from "../shared/i18n";

export const ZOOM_STEPS = [1, 1.28, 1.6, 2.2, 3] as const;
export const CROP_MARGIN_ZOOM = 1.28;
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

const PENDING_SCROLL_MS = 500;
const TAP_MS = 280;
const TAP_SLOP_DP = 12;
const DOUBLE_TAP_MS = 270;
const DOUBLE_TAP_SLOP_DP = 32;
const SINGLE_TAP_DELAY_MS = 230;
const FLING_IDLE_MS = 80;
const FLING_SECONDS = 0.28;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));
}

export function nextZoomStep(zoom: number): number {
  const cur = clampZoom(zoom);
  return ZOOM_STEPS.find((s) => s > cur + 0.02) ?? MAX_ZOOM;
}

export function prevZoomStep(zoom: number): number {
  const cur = clampZoom(zoom);
  return [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.02) ?? MIN_ZOOM;
}

export function formatZoomLabel(zoom: number, locale?: string | null): string {
  const cur = clampZoom(zoom);
  const norm = normalizeUiLocale(locale);
  if (Math.abs(cur - 1) < 0.02) {
    if (norm === "zh-CN") return "适屏";
    if (norm === "zh-TW") return "適屏";
    if (norm === "ja") return "画面幅";
    if (norm === "ko") return "맞춤";
    return "Fit";
  }
  if (Math.abs(cur - CROP_MARGIN_ZOOM) < 0.03) {
    if (norm === "zh-CN") return "去白边";
    if (norm === "zh-TW") return "去白邊";
    if (norm === "ja") return "余白カット";
    if (norm === "ko") return "여백 제거";
    return "Crop";
  }
  return `${Math.round(cur * 100)}%`;
}

type Point = { x: number; y: number };
type LiveTransform = { scale: number; shift: Point };
type PinchState = { distance: number; anchor: Point; focal: Point; scale: number };
type TouchStamp = { at: number; point: Point };
type DragState = { start: Point; offset: Point; last: TouchStamp; velocity: Point };

export interface NativeTapPoint {
  nx: number;
  ny: number;
}

const midpoint = (a: NativeTouchEvent, b: NativeTouchEvent): Point => ({
  x: (a.pageX + b.pageX) / 2,
  y: (a.pageY + b.pageY) / 2,
});
const touchDistance = (a: NativeTouchEvent, b: NativeTouchEvent) =>
  Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
const nearPoint = (a: Point, b: Point, slop: number) =>
  Math.abs(a.x - b.x) <= slop && Math.abs(a.y - b.y) <= slop;
const clampOffset = (offset: number, content: number, viewport: number) =>
  Math.min(Math.max(0, offset), Math.max(0, content - viewport));

function scrollSoon(fn: () => void) {
  fn();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fn);
}

export function useNativePinchZoom(
  zoom: number,
  setZoom: (next: number) => void,
  enabled: boolean,
  gutter: number,
  opts?: {
    onSingleTap?: (pt: NativeTapPoint) => void;
    singleTapImmediate?: boolean;
  },
) {
  const [live, setLive] = useState<LiveTransform | null>(null);
  const frame = useRef<View>(null);
  const outer = useRef<ScrollView>(null);
  const pan = useRef<ScrollView>(null);
  const bodyRef = useRef<View>(null);
  const origin = useRef<Point>({ x: 0, y: 0 });
  const bodyScreen = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const viewport = useRef({ width: 0, height: 0 });
  const body = useRef({ width: 0, height: 0 });
  const scroll = useRef<Point>({ x: 0, y: 0 });
  const pending = useRef<{ x?: number; y?: number; centerX?: boolean }>({});
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const singleTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinch = useRef<PinchState | null>(null);
  const drag = useRef<DragState | null>(null);
  const claim = useRef<"pan" | "pinch" | null>(null);
  const outerContent = useRef(0);
  const touchStart = useRef<TouchStamp | null>(null);
  const lastTap = useRef<TouchStamp | null>(null);
  const multiTouch = useRef(false);
  const movedBeyondTap = useRef(false);
  const onSingleTapRef = useRef(opts?.onSingleTap);
  onSingleTapRef.current = opts?.onSingleTap;
  const immediateTapRef = useRef(Boolean(opts?.singleTapImmediate));
  immediateTapRef.current = Boolean(opts?.singleTapImmediate);
  const pinchable = enabled && Platform.OS !== "web";

  useEffect(() => {
    return () => {
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      if (singleTapTimer.current) clearTimeout(singleTapTimer.current);
    };
  }, []);

  const cancelPendingSingleTap = () => {
    if (singleTapTimer.current) {
      clearTimeout(singleTapTimer.current);
      singleTapTimer.current = null;
    }
  };

  const measureOrigin = () => {
    frame.current?.measure((_x, _y, _w, _h, pageX, pageY) => {
      if (Number.isFinite(pageX) && Number.isFinite(pageY)) {
        origin.current = { x: pageX, y: pageY };
      }
    });
    bodyRef.current?.measure((_x, _y, width, height, pageX, pageY) => {
      if (Number.isFinite(pageX) && Number.isFinite(pageY) && width > 0 && height > 0) {
        bodyScreen.current = { x: pageX, y: pageY, width, height };
      }
    });
  };

  const resolveNormalizedTap = (tapPt: Point, done: (norm: NativeTapPoint | null) => void) => {
    const computeFallback = () => {
      const bw = body.current.width;
      const bh = body.current.height;
      if (!(bw > 0) || !(bh > 0)) return null;
      const leftPad = zoom <= 1.02 ? Math.max(gutter, (viewport.current.width - bw) / 2) : gutter;
      const lx = scroll.current.x + (tapPt.x - origin.current.x - leftPad);
      const ly = scroll.current.y + (tapPt.y - origin.current.y - gutter);
      if (lx < 0 || ly < 0 || lx > bw || ly > bh) return null;
      return {
        nx: Math.max(0.01, Math.min(0.99, lx / bw)),
        ny: Math.max(0.01, Math.min(0.99, ly / bh)),
      };
    };

    if (bodyRef.current?.measure) {
      bodyRef.current.measure((_x, _y, width, height, pageX, pageY) => {
        if (Number.isFinite(pageX) && Number.isFinite(pageY) && width > 0 && height > 0) {
          bodyScreen.current = { x: pageX, y: pageY, width, height };
          const lx = tapPt.x - pageX;
          const ly = tapPt.y - pageY;
          if (lx < 0 || ly < 0 || lx > width || ly > height) {
            done(null);
            return;
          }
          done({
            nx: Math.max(0.01, Math.min(0.99, lx / width)),
            ny: Math.max(0.01, Math.min(0.99, ly / height)),
          });
          return;
        }
        done(computeFallback());
      });
      return;
    }

    const bs = bodyScreen.current;
    if (bs && bs.width > 0 && bs.height > 0) {
      const lx = tapPt.x - bs.x;
      const ly = tapPt.y - bs.y;
      if (lx >= 0 && ly >= 0 && lx <= bs.width && ly <= bs.height) {
        done({
          nx: Math.max(0.01, Math.min(0.99, lx / bs.width)),
          ny: Math.max(0.01, Math.min(0.99, ly / bs.height)),
        });
        return;
      }
    }
    done(computeFallback());
  };

  const anchorAt = (pt: Point): Point => ({
    x: pt.x - origin.current.x - gutter,
    y: pt.y - origin.current.y - gutter,
  });

  const commit = (target: number, anchor: Point | null, centerHorizontally = false) => {
    const next = clampZoom(target);
    setLive(null);
    if (Math.abs(next - zoom) < 0.01) return;
    const ratio = next / zoom;
    if (centerHorizontally) {
      pending.current = { centerX: true };
    } else if (anchor) {
      pending.current = {
        x: Math.max(0, (scroll.current.x + anchor.x) * ratio - anchor.x),
        y: Math.max(0, (scroll.current.y + anchor.y) * ratio - anchor.y),
      };
    } else {
      pending.current = { centerX: next > MIN_ZOOM, x: next <= MIN_ZOOM ? 0 : undefined };
    }
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = setTimeout(() => {
      pending.current = {};
    }, PENDING_SCROLL_MS);
    setZoom(next);
  };

  const claimFor = (event: GestureResponderEvent): "pan" | "pinch" | null => {
    if (!pinchable) return null;
    const touches = event.nativeEvent.touches.length;
    if (touches >= 2) return "pinch";
    return touches === 1 && zoom > MIN_ZOOM ? "pan" : null;
  };

  const startPinch = (a: NativeTouchEvent, b: NativeTouchEvent) => {
    cancelPendingSingleTap();
    const anchor = anchorAt(midpoint(a, b));
    claim.current = "pinch";
    drag.current = null;
    pinch.current = {
      distance: Math.max(1, touchDistance(a, b)),
      anchor,
      focal: { x: scroll.current.x + anchor.x, y: scroll.current.y + anchor.y },
      scale: 1,
    };
  };

  const movePinch = (a: NativeTouchEvent, b: NativeTouchEvent) => {
    const cur = pinch.current;
    if (!cur) return;
    const rawScale = touchDistance(a, b) / cur.distance;
    const scale = Math.min(MAX_ZOOM / zoom, Math.max(MIN_ZOOM / zoom, rawScale));
    cur.scale = scale;
    setLive({
      scale,
      shift: {
        x: (cur.focal.x - body.current.width / 2) * (1 - scale),
        y: (cur.focal.y - body.current.height / 2) * (1 - scale),
      },
    });
  };

  const startPan = (touch: NativeTouchEvent) => {
    const point = { x: touch.pageX, y: touch.pageY };
    claim.current = "pan";
    drag.current = {
      start: point,
      offset: { ...scroll.current },
      last: { at: Date.now(), point },
      velocity: { x: 0, y: 0 },
    };
  };

  const scrollBoth = (x: number, y: number, animated: boolean) => {
    pan.current?.scrollTo({ x, animated });
    outer.current?.scrollTo({ y, animated });
  };

  const movePan = (touch: NativeTouchEvent) => {
    const cur = drag.current;
    if (!cur) return;
    const point = { x: touch.pageX, y: touch.pageY };
    if (!nearPoint(point, cur.start, TAP_SLOP_DP)) {
      movedBeyondTap.current = true;
      cancelPendingSingleTap();
    }
    const at = Date.now();
    const elapsed = at - cur.last.at;
    if (elapsed > 0) {
      cur.velocity = {
        x: (point.x - cur.last.point.x) / elapsed,
        y: (point.y - cur.last.point.y) / elapsed,
      };
    }
    cur.last = { at, point };
    scrollBoth(
      clampOffset(cur.offset.x - (point.x - cur.start.x), body.current.width, viewport.current.width),
      clampOffset(cur.offset.y - (point.y - cur.start.y), outerContent.current, viewport.current.height),
      false,
    );
  };

  const endGesture = (fling: boolean) => {
    const curPinch = pinch.current;
    const curDrag = drag.current;
    pinch.current = null;
    drag.current = null;
    claim.current = null;
    if (curPinch) commit(zoom * curPinch.scale, curPinch.anchor);
    if (!fling || !curDrag || Date.now() - curDrag.last.at > FLING_IDLE_MS) return;
    if (Math.abs(curDrag.velocity.x) < 0.05 && Math.abs(curDrag.velocity.y) < 0.05) return;
    scrollBoth(
      clampOffset(
        scroll.current.x - curDrag.velocity.x * 1000 * FLING_SECONDS,
        body.current.width,
        viewport.current.width,
      ),
      clampOffset(
        scroll.current.y - curDrag.velocity.y * 1000 * FLING_SECONDS,
        outerContent.current,
        viewport.current.height,
      ),
      true,
    );
  };

  const frameProps = {
    ref: frame,
    style: { flex: 1 },
    onLayout: (event: LayoutChangeEvent) => {
      viewport.current.height = event.nativeEvent.layout.height;
      measureOrigin();
    },
    onTouchStart: (event: GestureResponderEvent) => {
      measureOrigin();
      const { touches, pageX, pageY } = event.nativeEvent;
      if (touches.length > 1) {
        multiTouch.current = true;
        cancelPendingSingleTap();
      } else if (!multiTouch.current) {
        movedBeyondTap.current = false;
        touchStart.current = { at: Date.now(), point: { x: pageX, y: pageY } };
      }
    },
    onTouchMove: (event: GestureResponderEvent) => {
      const start = touchStart.current;
      if (!start || movedBeyondTap.current) return;
      const { pageX, pageY } = event.nativeEvent;
      if (!nearPoint({ x: pageX, y: pageY }, start.point, TAP_SLOP_DP)) {
        movedBeyondTap.current = true;
        cancelPendingSingleTap();
      }
    },
    onTouchEnd: (event: GestureResponderEvent) => {
      if (event.nativeEvent.touches.length > 0) return;
      const start = touchStart.current;
      const wasMulti = multiTouch.current;
      const wasDrag = movedBeyondTap.current;
      touchStart.current = null;
      multiTouch.current = false;
      movedBeyondTap.current = false;
      if (!pinchable || wasMulti || wasDrag || !start) return;
      const tap = { at: Date.now(), point: { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY } };
      if (tap.at - start.at > TAP_MS || !nearPoint(tap.point, start.point, TAP_SLOP_DP)) {
        lastTap.current = null;
        return;
      }

      // Immediate tap mode (e.g., pin drop mode): fire right away without waiting for double-tap
      if (immediateTapRef.current && onSingleTapRef.current) {
        lastTap.current = null;
        cancelPendingSingleTap();
        resolveNormalizedTap(tap.point, (norm) => {
          if (norm) onSingleTapRef.current?.(norm);
        });
        return;
      }

      const prev = lastTap.current;
      if (prev && tap.at - prev.at <= DOUBLE_TAP_MS && nearPoint(tap.point, prev.point, DOUBLE_TAP_SLOP_DP)) {
        lastTap.current = null;
        cancelPendingSingleTap();
        const nextZoom = zoom > 1.05 ? 1 : 1.6;
        commit(nextZoom, anchorAt(tap.point));
      } else {
        lastTap.current = tap;
        if (onSingleTapRef.current) {
          cancelPendingSingleTap();
          singleTapTimer.current = setTimeout(() => {
            singleTapTimer.current = null;
            resolveNormalizedTap(tap.point, (norm) => {
              if (norm) onSingleTapRef.current?.(norm);
            });
          }, SINGLE_TAP_DELAY_MS);
        }
      }
    },
    onStartShouldSetResponderCapture: (event: GestureResponderEvent) => claimFor(event) !== null,
    onMoveShouldSetResponderCapture: (event: GestureResponderEvent) => claimFor(event) !== null,
    onResponderGrant: (event: GestureResponderEvent) => {
      const [a, b] = event.nativeEvent.touches;
      if (a && b) startPinch(a, b);
      else if (a && claimFor(event) === "pan") startPan(a);
      return true;
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const [a, b] = event.nativeEvent.touches;
      if (a && b && pinchable) {
        if (claim.current === "pinch") movePinch(a, b);
        else startPinch(a, b);
      } else if (a && claim.current === "pan") {
        movePan(a);
      }
    },
    onResponderRelease: () => endGesture(true),
    onResponderTerminate: () => endGesture(false),
    onResponderTerminationRequest: () => claim.current === null,
  };

  const outerProps = {
    ref: outer,
    scrollEnabled: live === null,
    scrollEventThrottle: 16,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scroll.current.y = event.nativeEvent.contentOffset.y;
    },
    onContentSizeChange: (_w: number, height: number) => {
      outerContent.current = height;
      const y = pending.current.y;
      if (y === undefined) return;
      pending.current.y = undefined;
      scrollSoon(() => outer.current?.scrollTo({ y: clampOffset(y, height, viewport.current.height), animated: false }));
    },
  };

  const panProps = {
    ref: pan,
    scrollEnabled: zoom > 1 && live === null,
    scrollEventThrottle: 16,
    onLayout: (event: LayoutChangeEvent) => {
      viewport.current.width = event.nativeEvent.layout.width;
    },
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scroll.current.x = event.nativeEvent.contentOffset.x;
    },
    onContentSizeChange: (width: number) => {
      if (pending.current.centerX) {
        pending.current.centerX = false;
        const cx = Math.max(0, Math.round((width - viewport.current.width) / 2));
        scrollSoon(() => pan.current?.scrollTo({ x: cx, animated: false }));
        return;
      }
      const x = pending.current.x;
      if (x === undefined) return;
      pending.current.x = undefined;
      scrollSoon(() => pan.current?.scrollTo({ x: clampOffset(x, width, viewport.current.width), animated: false }));
    },
  };

  const bodyProps = {
    ref: bodyRef,
    onLayout: (event: LayoutChangeEvent) => {
      body.current = { width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height };
      measureOrigin();
    },
    style: live
      ? { transform: [{ translateX: live.shift.x }, { translateY: live.shift.y }, { scale: live.scale }] }
      : undefined,
  };

  return {
    zoomTo: (next: number, centerHorizontally = false) => commit(next, null, centerHorizontally),
    frameProps,
    outerProps,
    panProps,
    bodyProps,
  };
}
