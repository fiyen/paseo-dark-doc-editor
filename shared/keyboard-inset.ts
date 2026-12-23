export interface AndroidKeyboardInsetInput {
  keyboardHeight: number;
  keyboardScreenY: number;
  screenHeight: number;
  restLayoutHeight: number;
  currentLayoutHeight: number;
  bottomInset: number;
}

/**
 * Computes the extra bottom padding (dp) needed on Android so bottom composers stay flush
 * above the soft keyboard across both edge-to-edge (`adjustNothing`, RN 0.86 / Android 15+)
 * and resized (`adjustResize`) windows, without double-padding or clipping.
 */
export function computeAndroidKeyboardInset(input: AndroidKeyboardInsetInput): number {
  const kbH = Number.isFinite(input.keyboardHeight) ? Math.max(0, input.keyboardHeight) : 0;
  if (kbH <= 0) return 0;

  const alreadyShrunk =
    input.restLayoutHeight > 0 && input.currentLayoutHeight > 0
      ? Math.max(0, input.restLayoutHeight - input.currentLayoutHeight)
      : 0;

  // On Android setups where endCoordinates.height excludes the bottom system nav bar while
  // an edge-to-edge root view extends under it (bottomInset > 0), add the uncounted overlap.
  const uncountedNavOverlap =
    input.keyboardScreenY > 0 && input.screenHeight > 0 && input.bottomInset > 0
      ? Math.max(
          0,
          Math.min(input.bottomInset, Math.round(input.screenHeight - (input.keyboardScreenY + kbH))),
        )
      : 0;

  return Math.max(0, Math.round(kbH + uncountedNavOverlap - alreadyShrunk));
}
