import type { LiveCapture } from "./types";
import { MAX_REGIONS, type PageBox, type Region } from "./types";

// Native previews and live HTML must agree on when browsing becomes a selection.
export const BOX_LONG_PRESS_MS = 1000;

export interface MobileSelection {
  page: number;
  x: number;
  y: number;
  w?: number;
  h?: number;
  saveX?: number;
  saveY?: number;
  saveW?: number;
  saveH?: number;
  coordSpace?: "viewport" | "stage" | "element" | "element_box";
  anchorSelector?: string;
  anchorTargets?: string[];
  anchorText?: string;
  timingStep?: number;
  selectorHint?: string;
  htmlHash?: string;
  htmlPageSig?: string;
  scrollRatio?: number;
  blockIds: string[];
  boxes: PageBox[];
  selectedText?: string;
  quote: string;
  isFree?: boolean;
  isRegion?: boolean;
  regions?: Region[];
  capture?: LiveCapture;
}

function nativeObjects(boxes: readonly PageBox[]) {
  // The renderer appends native shapes after the PDF text rows. Keep the last copy per ID.
  const objects = new Map<string, PageBox>();
  for (const b of boxes) {
    if (b.elementId && b.w > 0.003 && b.h > 0.003) objects.set(b.elementId, b);
  }
  return [...objects.values()];
}

export function pickObject(boxes: readonly PageBox[], x: number, y: number) {
  const hits = nativeObjects(boxes).filter(b => b.x <= x && b.y <= y && x <= b.x+b.w && y <= b.y+b.h &&
    (b.elementKind !== "shape" || b.text.trim() || (b.elementName && b.w*b.h < 0.65 && b.w*b.h > 0.002)));
  return hits.sort((a,b) => a.w*a.h - b.w*b.h)[0];
}

export function objectSelection(page: number, b: PageBox, fallback: string): MobileSelection {
  const quote = (b.text || b.elementName || fallback).trim();
  return {
    page, x:b.x, y:b.y, w:b.w, h:b.h, saveX:0, saveY:0, saveW:1, saveH:1,
    isRegion:true, coordSpace:"element", anchorSelector:b.elementId,
    anchorText:quote.slice(0,180), timingStep:b.timingStep,
    blockIds:b.blockId ? [b.blockId] : [], boxes:[b], selectedText:quote, quote,
  };
}

function unit(n:number) { return Math.max(0, Math.min(1,n)); }
export function asRegion(sel:MobileSelection): Region {
  const boxes = sel.boxes;
  const x = unit(boxes.length ? Math.min(...boxes.map(b => b.x)) : sel.x);
  const y = unit(boxes.length ? Math.min(...boxes.map(b => b.y)) : sel.y);
  const endX = boxes.length ? Math.max(...boxes.map(b => b.x + b.w)) : sel.x + (sel.w ?? 0.01);
  const endY = boxes.length ? Math.max(...boxes.map(b => b.y + b.h)) : sel.y + (sel.h ?? 0.01);
  const w = Math.max(0.0001,unit(endX)-x), h = Math.max(0.0001,unit(endY)-y);
  const ids = [...new Set([sel.anchorSelector,...(sel.anchorTargets ?? [])].filter((v):v is string=>!!v))];
  return {
    page:sel.page,x,y,w,h,visual:!!sel.isRegion,capture:sel.capture,ids:ids.slice(0,8).map(id=>id.slice(0,400)),
    blockIds:sel.blockIds.slice(0,32).map(id=>id.slice(0,240)), quote:(sel.selectedText || sel.quote).slice(0,250),
    binding:{
      coordSpace:sel.coordSpace ?? "viewport", x:unit(sel.saveX ?? x), y:unit(sel.saveY ?? y),
      w:unit(sel.saveW ?? w),h:unit(sel.saveH ?? h),anchorSelector:sel.anchorSelector?.slice(0,400),
      anchorText:sel.anchorText?.slice(0,200),htmlHash:sel.htmlHash?.slice(0,240),htmlPageSig:sel.htmlPageSig?.slice(0,260),
      scrollRatio:sel.scrollRatio == null ? undefined : unit(sel.scrollRatio),timingStep:sel.timingStep,
    },
  };
}

export function dispatchRegions(s: MobileSelection, version: string): Region[] | undefined {
  const areas = s.regions ?? (s.isRegion ? [asRegion(s)] : undefined);
  return areas?.map(r => r.visual ? { ...r, version: r.version ?? version } : r);
}

export function selectionKey(s: MobileSelection):string {
  const r=asRegion(s);
  return JSON.stringify([r.page,r.binding?.htmlHash,r.binding?.htmlPageSig,r.binding?.timingStep,
    r.binding?.anchorSelector,r.binding?.coordSpace,
    s.coordSpace === "element" && s.anchorSelector ? null :
      s.anchorSelector && r.binding && (s.coordSpace === "element_box" || s.coordSpace === "stage")
        ? [r.binding.x,r.binding.y,r.binding.w,r.binding.h].map(n=>Math.round(n*10000))
        : [r.x,r.y,r.w,r.h,r.binding?.scrollRatio ?? 0].map(n=>Math.round(n*10000)),
    s.isFree ? s.selectedText : null, r.blockIds]);
}

export function distinctSelections(list: readonly MobileSelection[]): MobileSelection[] {
  return [...new Map(list.map(s=>[selectionKey(s),s])).values()];
}

export function groupSelections(items: readonly MobileSelection[]): MobileSelection | null {
  const all = distinctSelections(items);
  if (all.length === 0 || all.length > MAX_REGIONS) return null;
  if (all.length === 1) {
    const sel = all[0]!;
    // Taps and keyboard selections have a focus point, not a rectangle origin.
    // Use precisely the rows highlighted on THIS page, including free text ranges.
    if (sel.isRegion || !sel.boxes.length) return sel;
    const { x, y, w, h } = asRegion(sel);
    return { ...sel, x, y, w, h };
  }
  const regions = all.map(asRegion);
  const {page,x,y,w,h}=regions[0]!;
  const quote=regions.map((r,i)=>"#"+(i+1)+" "+(r.quote || r.ids?.[0] || "")).join(" / ").slice(0,980);
  // No primary paragraph or shape: the request must include every region.
  return {page,x,y,w,h,coordSpace:"viewport",isRegion:true,regions,blockIds:[],boxes:[],quote,selectedText:quote};
}
