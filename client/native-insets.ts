import { useCallback, useEffect, useRef, useState } from "react";
import {
  Dimensions,
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  TurboModuleRegistry,
  useWindowDimensions,
  type View,
} from "react-native";
import { computeAndroidKeyboardInset } from "../shared/keyboard-inset";

const ANDROID_NAV_BAR_DP = 48;

function navBarHeightFrom(constants: unknown): number | null {
  const bottom = (constants as { initialWindowMetrics?: { insets?: { bottom?: unknown } } } | null | undefined)
    ?.initialWindowMetrics?.insets?.bottom;
  return typeof bottom === "number" && Number.isFinite(bottom) && bottom > 0 ? bottom : null;
}

let cachedNavBarHeight: number | null | undefined;

function getAndroidNavBarHeight(): number | null {
  if (Platform.OS !== "android") return null;
  if (cachedNavBarHeight === undefined) {
    try {
      const mod = TurboModuleRegistry.get("RNCSafeAreaContext") as { getConstants?: () => unknown } | null;
      cachedNavBarHeight = navBarHeightFrom(mod?.getConstants?.());
    } catch {
      cachedNavBarHeight = null;
    }
  }
  return cachedNavBarHeight;
}

export function useMobileInsets() {
  const ref = useRef<View>(null);
  const [frameBottom, setFrameBottom] = useState<number | null>(null);
  const [layoutHeight, setLayoutHeight] = useState(0);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [keyboardScreenY, setKeyboardScreenY] = useState(0);
  const restHeightRef = useRef(0);
  const restWidthRef = useRef(0);
  const keyboardVisibleRef = useRef(false);
  const windowDims = useWindowDimensions();

  const measureFrame = useCallback(() => {
    if (Platform.OS !== "android") return;
    ref.current?.measure((_x, _y, _width, height, _pageX, pageY) => {
      if (Number.isFinite(pageY) && Number.isFinite(height)) {
        setFrameBottom(pageY + height);
      }
    });
  }, []);

  const onLayout = useCallback(
    (e?: LayoutChangeEvent) => {
      if (Platform.OS !== "android") return;
      const w = e?.nativeEvent?.layout?.width ?? 0;
      const h = e?.nativeEvent?.layout?.height ?? 0;
      if (Number.isFinite(h) && h > 0) {
        setLayoutHeight(h);
        // Track the tallest container height for the current width while keyboard is closed.
        // Keeping the max for a given width prevents adjustResize pre-shrinks from clobbering
        // restHeight before keyboardDidShow arrives.
        if (Math.abs(w - restWidthRef.current) > 4) {
          restWidthRef.current = w;
          restHeightRef.current = h;
        } else if (!keyboardVisibleRef.current && h > restHeightRef.current) {
          restHeightRef.current = h;
        }
      }
      measureFrame();
    },
    [measureFrame],
  );

  useEffect(() => {
    measureFrame();
  }, [measureFrame, windowDims.width, windowDims.height]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, (e) => {
      const h = e.endCoordinates?.height ?? 0;
      const sy = e.endCoordinates?.screenY ?? 0;
      const nextH = Number.isFinite(h) && h > 0 ? Math.round(h) : 0;
      keyboardVisibleRef.current = nextH > 0;
      setKeyboardHeight(nextH);
      setKeyboardScreenY(Number.isFinite(sy) && sy > 0 ? Math.round(sy) : 0);
      if (Platform.OS === "android") measureFrame();
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      keyboardVisibleRef.current = false;
      setKeyboardHeight(0);
      setKeyboardScreenY(0);
      if (Platform.OS === "android") measureFrame();
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [measureFrame]);

  const screenHeight = Math.max(windowDims.height, Dimensions.get("screen").height);
  let bottomInset = 0;
  if (Platform.OS === "android" && frameBottom !== null && screenHeight > 0) {
    const navBar = getAndroidNavBarHeight() ?? ANDROID_NAV_BAR_DP;
    const overlap = frameBottom - (screenHeight - navBar);
    bottomInset = Math.round(Math.min(navBar, Math.max(0, overlap)));
  }

  const keyboardInset =
    Platform.OS === "android"
      ? computeAndroidKeyboardInset({
          keyboardHeight,
          keyboardScreenY,
          screenHeight,
          restLayoutHeight: restHeightRef.current,
          currentLayoutHeight: layoutHeight,
          bottomInset,
        })
      : 0;

  return {
    ref,
    onLayout,
    bottomInset,
    keyboardHeight,
    keyboardInset,
    keyboardVisible: keyboardHeight > 0,
  };
}
