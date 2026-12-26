import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { ViewProps } from "react-native";
import { NativeViewerSurface } from "../client/native-viewer-surface";
import { NativeCropOverlay, NativeDrawOverlay, type ViewportPoint } from "../client/native-crop-overlay";
import { buildLiveHtmlBridgeScript } from "../server/html";
import { mobileHtmlGestureScript } from "../server/mobile-html-gesture";

// Drive the actual responder closures without mounting an Android or iOS renderer.
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ ScrollView: "PaseoScrollView" }));
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: vi.fn(),
  useMemo: (compute: () => unknown) => compute(),
}));

type Responder = Required<Pick<ViewProps, "onResponderGrant" | "onResponderStart" | "onResponderMove" |
  "onResponderEnd" | "onResponderRelease" | "onResponderTerminate" | "onTouchEnd">>;
function surfaces(element: ReactElement | null): Responder[] {
  const { children } = element!.props as { children: ReactElement<ViewProps>[] };
  return children.filter(child => child?.props?.onResponderGrant).map(child => child.props as Responder);
}
function touch(x: number, y: number, fingers = 1) {
  const point = { pageX:x, pageY:y, locationX:x, locationY:y };
  const touches = Array.from({length:fingers}, (_, i) => ({ ...point, pageX:x+i*80 }));
  return { nativeEvent: { ...point, touches } } as Parameters<Responder["onResponderGrant"]>[0];
}
function draw(immediate = false, rotated90 = false, firstCorner?: ViewportPoint) {
  const events = {
    onDrawComplete:vi.fn(), onGestureChange:vi.fn(), onQuickTap:vi.fn(), onObjectPress:vi.fn(),
    onPanBy:vi.fn(), onPinchStart:vi.fn(), onPinchEnd:vi.fn(), onSwipe:vi.fn(), onCancel:vi.fn(),
  };
  const [finger] = surfaces(NativeDrawOverlay({
    containerWidth:800, containerHeight:360, immediate, rotated90, firstCorner, ...events,
  }));
  return { finger, ...events };
}

describe("mobile selection gestures", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("registers the host panel gesture boundary without giving it scroll or JS touch ownership", () => {
    const visual = NativeViewerSurface({visual:true,children:null});
    expect(visual.type).toBe("PaseoScrollView");
    expect(visual.props).toMatchObject({
      horizontal:true, scrollEnabled:false, disableScrollViewPanResponder:true,
      removeClippedSubviews:false, contentContainerStyle:{width:"100%",height:"100%"},
    });
    expect(NativeViewerSurface({visual:false, children:null}).type).toBe("View");
  });

  it("selects the opposite corner without a swipe in either orientation", () => {
    for (const rotated of [true, false]) {
      const d = draw(true, rotated, { x:0.75, y:0.75 });
      d.finger.onResponderGrant(touch(200,90));
      d.finger.onResponderRelease(touch(200,90,0));
      expect(d.onDrawComplete).toHaveBeenCalledWith({x:0.25,y:0.25,w:0.5,h:0.5});
      expect(d.onQuickTap).not.toHaveBeenCalled();
      expect(d.onSwipe).not.toHaveBeenCalled();
    }
  });

  it("a tap on the first corner cancels, a fresh drag uses its own starting point", () => {
    const d = draw(true, false, { x:0.75,y:0.75 });
    d.finger.onResponderGrant(touch(604,268));
    d.finger.onResponderRelease(touch(604,268,0));
    expect(d.onCancel).toHaveBeenCalledTimes(1);
    expect(d.onDrawComplete).not.toHaveBeenCalled();
    const other = draw(true, false, { x:0.75,y:0.75 });
    other.finger.onResponderGrant(touch(0,0));
    other.finger.onResponderMove(touch(400,180));
    other.finger.onResponderRelease(touch(400,180,0));
    expect(other.onDrawComplete).toHaveBeenCalledWith({x:0,y:0,w:0.5,h:0.5});
  });

  it("Add and Redraw take the first drag immediately, including the entire bottom edge", () => {
    const d = draw(true);
    d.finger.onResponderGrant(touch(0,0));
    d.finger.onResponderMove(touch(800,360));
    d.finger.onTouchEnd(touch(800,360,0));
    d.finger.onResponderRelease(touch(800,360,0));
    expect(d.onGestureChange.mock.calls).toEqual([[true],[false]]);
    expect(d.onDrawComplete.mock.calls).toEqual([[{x:0,y:0,w:1,h:1}]]);
    expect(d.onPanBy).not.toHaveBeenCalled();
  });

  it("supports a first long press and reverse drag in a rotated viewport", () => {
    const d = draw(false,true);
    d.finger.onResponderGrant(touch(600,270));
    vi.advanceTimersByTime(999);
    expect(d.onGestureChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(d.onGestureChange).toHaveBeenCalledWith(true);
    d.finger.onResponderMove(touch(780,-600));
    d.finger.onResponderRelease(touch(780,-600,0));
    expect(d.onDrawComplete).toHaveBeenCalledWith({x:0,y:0.25,w:0.75,h:0.5});
    expect(d.onSwipe).not.toHaveBeenCalled();
  });

  it("a partial hold neither turns a slide nor selects anything, including after release", () => {
    const d = draw();
    d.finger.onResponderGrant(touch(750,90));
    vi.advanceTimersByTime(999);
    d.finger.onResponderRelease(touch(750,90,0));
    vi.advanceTimersByTime(1000);
    expect(d.onGestureChange).not.toHaveBeenCalled();
    expect(d.onQuickTap).not.toHaveBeenCalled();
    expect(d.onObjectPress).not.toHaveBeenCalled();
    expect(d.onDrawComplete).not.toHaveBeenCalled();
    d.finger.onResponderGrant(touch(200,90));
    vi.advanceTimersByTime(120);
    d.finger.onResponderRelease(touch(200,90,0));
    expect(d.onQuickTap).toHaveBeenCalledWith(0.25,0.25);
  });

  it("a swipe that starts before one second stays a swipe even if it finishes later", () => {
    const d = draw();
    d.finger.onResponderGrant(touch(400,90));
    vi.advanceTimersByTime(920);
    d.finger.onResponderMove(touch(490,90));
    vi.advanceTimersByTime(500);
    d.finger.onResponderRelease(touch(490,90,0));
    expect(d.onGestureChange).not.toHaveBeenCalled();
    expect(d.onSwipe).toHaveBeenCalledWith(90,0);
    expect(d.onDrawComplete).not.toHaveBeenCalled();
  });

  it("keeps casual swipes, short taps and stationary holds distinct", () => {
    const d = draw();
    d.finger.onResponderGrant(touch(400,60));
    d.finger.onResponderMove(touch(260,60));
    vi.advanceTimersByTime(300);
    d.finger.onResponderRelease(touch(260,60,0));
    expect(d.onSwipe).toHaveBeenCalledWith(-140,0);
    expect(d.onPanBy).toHaveBeenCalledTimes(1);
    d.finger.onResponderGrant(touch(200,180));
    vi.advanceTimersByTime(1000);
    d.finger.onResponderRelease(touch(200,180,0));
    expect(d.onObjectPress).toHaveBeenCalledWith(0.25,0.5);
    expect(d.onDrawComplete).not.toHaveBeenCalled();
    const next = draw(true);
    next.finger.onResponderGrant(touch(200,90));
    next.finger.onResponderRelease(touch(200,90,0));
    vi.advanceTimersByTime(300);
    expect(next.onQuickTap).toHaveBeenCalledWith(0.25,0.25);
    expect(next.onGestureChange).not.toHaveBeenCalled();
    expect(next.onDrawComplete).not.toHaveBeenCalled();
  });

  it("a second finger cancels the hold and hands over to pinch", () => {
    const d = draw();
    d.finger.onResponderGrant(touch(150,70));
    vi.advanceTimersByTime(900);
    d.finger.onResponderStart(touch(150,70,2));
    vi.advanceTimersByTime(1100);
    d.finger.onResponderEnd(touch(150,70,1));
    d.finger.onResponderRelease(touch(150,70,0));
    expect(d.onPinchStart).toHaveBeenCalledTimes(1);
    expect(d.onPinchEnd).toHaveBeenCalledTimes(1);
    expect(d.onDrawComplete).not.toHaveBeenCalled();
    expect(d.onObjectPress).not.toHaveBeenCalled();
  });

  it("ignores responderEnd on cancellation and restores the toolbar", () => {
    const d = draw(true);
    d.finger.onResponderGrant(touch(50,100));
    d.finger.onResponderMove(touch(520,300));
    d.finger.onResponderEnd(touch(520,300,0));
    d.finger.onResponderTerminate(touch(520,300,0));
    expect(d.onGestureChange.mock.calls).toEqual([[true],[false]]);
    expect(d.onCancel).toHaveBeenCalledTimes(1);
    expect(d.onDrawComplete).not.toHaveBeenCalled();
  });

  it("resizes to the viewport edge and rolls back a cancelled corner drag", () => {
    const rect = {x:0.25,y:0.25,w:0.5,h:0.5};
    const onChange = vi.fn(), onCommit = vi.fn(), onGestureChange = vi.fn();
    const handles = surfaces(NativeCropOverlay({
      rect, containerWidth:800, containerHeight:360, onGestureChange, onChange, onCommit,
    }));
    const se = handles[handles.length-1]!;
    se.onResponderGrant(touch(600,270));
    se.onResponderMove(touch(800,360));
    expect(onChange).toHaveBeenLastCalledWith({...rect,w:0.75,h:0.75});
    se.onResponderTerminate(touch(800,360,0));
    expect(onChange).toHaveBeenLastCalledWith(rect);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onGestureChange.mock.calls).toEqual([[true],[false]]);
  });

  it("arms a native drag only after a stationary one-second HTML hold and a real release", () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const send = vi.fn();
    const frame = {
      getSelection: () => ({ isCollapsed: true }),
      addEventListener: (type: string, fn: (event: unknown) => void) => { listeners[type] = fn; },
    };
    const install = new Function("window", "document", "innerWidth", "innerHeight",
      "send", "stopMom", "clearQuickBox", "showFixedBox", mobileHtmlGestureScript);
    install(frame, frame, 400, 800, send, vi.fn(), vi.fn(), vi.fn());
    const start = () => listeners.touchstart({
      target: { closest: () => null }, touches: [{ identifier: 1, clientX: 20, clientY: 30 }],
    });
    const release = { touches: [], cancelable: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    start();
    vi.advanceTimersByTime(999);
    listeners.touchend(release);
    vi.advanceTimersByTime(50);
    expect(send).not.toHaveBeenCalled();
    expect(release.preventDefault).not.toHaveBeenCalled();

    start();
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith({ type: "touch-draw-start" });
    listeners.touchcancel(release);
    expect(send).toHaveBeenLastCalledWith({ type: "touch-draw-end", rect: null, armNext: false });

    start();
    vi.advanceTimersByTime(1000);
    listeners.touchend(release);
    expect(send).toHaveBeenLastCalledWith({
      type: "touch-draw-end", rect: null, armNext: true, startX:20/400, startY:30/800,
    });
    expect(release.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("keeps all retained HTML outlines visible and inert while adding or resizing", () => {
    type Child = { tag: string; style: { cssText: string } };
    const children: Child[] = [];
    const layer = {
      id: "", parentNode: {}, style: { visibility: "", cssText: "" },
      set innerHTML(_value: string) { children.length = 0; },
      setAttribute: vi.fn(), appendChild: (child: Child) => children.push(child),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 360 }),
    };
    const viewport = { clientWidth: 800, clientHeight: 360, scrollHeight: 360, scrollTop: 0 };
    const doc = {
      documentElement: viewport, scrollingElement: viewport,
      body: { appendChild: vi.fn(), querySelectorAll: () => [] },
      querySelector: () => null, querySelectorAll: () => [], addEventListener: vi.fn(),
      createElement: (tag: string) => tag === "div" && !layer.id ? layer :
        { tag, style: { cssText: "" }, setAttribute: vi.fn(), addEventListener: vi.fn() },
    };
    const messages: ((event: { data: unknown }) => void)[] = [];
    const win = {
      innerWidth: 800, innerHeight: 360, location: { hash: "#slide" },
      parent: { postMessage: vi.fn() },
      addEventListener(type: string, fn: (event: { data: unknown }) => void) {
        if (type === "message") messages.push(fn);
      },
    };
    const script = buildLiveHtmlBridgeScript().replace(/^[\s\S]*?<script[^>]*>/, "").replace(/<\/script>[\s\S]*$/, "");
    new Function("window", "document", "MutationObserver", script)(win, doc, class { observe() {} });
    const post = (data: Record<string, unknown>) => messages.forEach(fn => fn({ data: { source: "dark-doc-editor-paseo", ...data } }));
    const areas = [0.1, 0.3, 0.5, 0.7].map(x => ({
      x, y: 0.25, w: 0.15, h: 0.5, coordSpace: "viewport", htmlHash: "#slide", status: "selected",
    }));
    const note = { ...areas[0], status: "open", number: 1 };
    const otherSlide = { ...areas[0], htmlHash: "#other" };
    const refresh = (count: number) => post({ type: "set-markers", markers: [note, otherSlide, ...areas.slice(0, count)] });

    refresh(3);
    expect(children.some(el => el.tag === "button")).toBe(true);
    post({ type: "set-drawing", active: true });
    for (const count of [3, 4]) {
      expect(layer.style.visibility).not.toBe("hidden");
      expect(children).toHaveLength(count);
      children.forEach(({ tag, style }, i) => {
        expect(tag).toBe("div");
        expect(style.cssText).toContain("pointer-events:none");
        expect(style.cssText).toContain("background:transparent");
        expect(style.cssText).toContain("left:" + (80 + 160 * i) + "px");
      });
      if (count === 3) refresh(4);
    }
    post({ type: "set-drawing", active: false });
    expect(children.filter(el => el.tag === "button")).toHaveLength(1);
    expect(children.filter(el => el.style.cssText.includes("background:transparent"))).toHaveLength(4);
    post({ type: "set-drawing", active: true });
    post({ type: "set-markers", markers: [] });
    expect(children).toHaveLength(0);
  });

  it("only installs the touch recognizer in the mobile HTML bridge", () => {
    expect(buildLiveHtmlBridgeScript()).toContain("touch-draw-start");
    expect(buildLiveHtmlBridgeScript({sourceTag:"dark-doc-editor-oo"})).not.toContain("touch-draw-start");
  });
});
