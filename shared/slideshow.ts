import type { DocBlock } from "./types";

export interface SlideFitRect {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

/** Clamp a 1-based slide page index cleanly within [1, max(1, totalPages)]. */
export function clampSlidePage(page: number, totalPages: number): number {
  const maxPage = Math.max(1, Math.floor(totalPages || 1));
  if (!Number.isFinite(page)) return 1;
  return Math.max(1, Math.min(maxPage, Math.round(page)));
}

/**
 * Aspect-fit a slide inside an arbitrary container (portrait, 90°-rotated landscape,
 * or desktop fullscreen stage), returning exact rendered pixel dimensions and centered offsets.
 */
export function computeSlideFitRect(
  containerW: number,
  containerH: number,
  slideW: number,
  slideH: number,
  paddingX = 0,
  paddingY = 0,
): SlideFitRect {
  const availW = Math.max(1, containerW - paddingX * 2);
  const availH = Math.max(1, containerH - paddingY * 2);
  const ratio = slideW > 0 && slideH > 0 ? slideW / slideH : 16 / 9;

  let width = availW;
  let height = width / ratio;
  if (height > availH) {
    height = availH;
    width = height * ratio;
  }

  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return {
    width: w,
    height: h,
    offsetX: Math.max(0, Math.round((containerW - w) / 2)),
    offsetY: Math.max(0, Math.round((containerH - h) / 2)),
  };
}

/**
 * Classify a horizontal swipe gesture in slideshow mode.
 * When `rotated90` is true (software 90° clockwise rotation on portrait-locked mobile),
 * physical vertical screen delta maps to visual horizontal slide delta (`dx = rawDy`, `dy = -rawDx`).
 */
export function classifySlideshowSwipe(
  rawDx: number,
  rawDy: number,
  rotated90: boolean,
  thresholdPx = 42,
): "next" | "prev" | null {
  if (!Number.isFinite(rawDx) || !Number.isFinite(rawDy)) return null;
  const dx = rotated90 ? rawDy : rawDx;
  const dy = rotated90 ? -rawDx : rawDy;
  if (Math.abs(dx) < thresholdPx) return null;
  if (Math.abs(dx) <= Math.abs(dy) * 1.15) return null;
  return dx < 0 ? "next" : "prev";
}

/** Classify a tap's normalized X position [0..1] along the visual slide width. */
export function classifySlideshowTapZone(normX: number): "prev" | "toggle-hud" | "next" {
  if (!Number.isFinite(normX)) return "toggle-hud";
  if (normX <= 0.25) return "prev";
  if (normX >= 0.75) return "next";
  return "toggle-hud";
}

/** Collect all non-empty speaker notes (`kind === "slide_note"`) for a given 1-based slide number. */
export function collectSlideSpeakerNotes(
  blocks: readonly Pick<DocBlock, "kind" | "slideNumber" | "text">[],
  slideNumber: number,
): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind === "slide_note" && b.slideNumber === slideNumber) {
      const trimmed = b.text.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

/** Return unique, clamped 1-based slide numbers to prefetch around `currentPage` for instant turns. */
export function computePrefetchSlidePages(currentPage: number, totalPages: number): number[] {
  const total = Math.max(0, Math.floor(totalPages || 0));
  if (total <= 0) return [];
  const cur = clampSlidePage(currentPage, total);
  const candidates = [cur, cur + 1, cur - 1, cur + 2];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const p of candidates) {
    if (p >= 1 && p <= total && !seen.has(p)) {
      seen.add(p);
      result.push(p);
    }
  }
  return result;
}
