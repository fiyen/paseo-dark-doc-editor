import { normalizeUiLocale, tr, type UiLocale } from "./i18n";
import type { DocBlock, PageBox } from "./types";

export interface MobileFrameTheme {
  surface0: string;
  surface1: string;
  surface2: string;
  foreground: string;
  foregroundMuted: string;
  border: string;
  accent: string;
  accentForeground: string;
  statusSuccess: string;
  statusWarning: string;
  statusDanger: string;
}

export interface MobileReadBlockItem {
  id: string;
  kind: DocBlock["kind"];
  level?: number;
  text: string;
  tag: string;
  page?: number;
  hasMath?: boolean;
  hasImage?: boolean;
  annNum?: number;
  hasComment?: boolean;
  hasEdit?: boolean;
}

export interface MobilePagePinItem {
  id: string;
  number: number;
  x: number;
  y: number;
  w?: number;
  h?: number;
  paragraph?: { x: number; y: number; w: number; h: number };
  textBox?: boolean;
  status: "open" | "sent" | "resolved" | "selected";
}

export interface MobilePageCommentMarker {
  id: string;
  x: number;
  y: number;
  count: number;
  isAi: boolean;
}

export interface MobilePageSummaryItem {
  page: number;
  aspectRatio: number;
  pins: MobilePagePinItem[];
  comments: MobilePageCommentMarker[];
}

export type MobilePageHostMessage =
  | {
      type: "init-pages";
      docKey: string;
      pages: MobilePageSummaryItem[];
      initialPage: number;
      zoom: number;
      centerOnZoom?: boolean;
      pinMode: boolean;
      boxMode?: boolean;
      visualMode?: boolean;
      initialScrollRatio?: number;
      highlightPage?: number;
      highlightBlockIds?: string[];
      highlightBoxes?: PageBox[];
    }
  | {
      type: "page-content";
      page: number;
      imageUri: string | null;
      boxes?: PageBox[];
      errorText?: string;
    }
  | {
      type: "update-overlays";
      pages: Array<{
        page: number;
        pins: MobilePagePinItem[];
        comments: MobilePageCommentMarker[];
      }>;
      pinMode: boolean;
      boxMode?: boolean;
      visualMode?: boolean;
      highlightPage?: number;
      highlightBlockIds?: string[];
      highlightBoxes?: PageBox[];
    }
  | { type: "scroll-to-page"; page: number; pin?: { x: number; y: number } }
  | { type: "set-zoom"; zoom: number; center?: boolean }
  | { type: "set-pin-mode"; pinMode: boolean }
  | { type: "set-drawing"; active: boolean }
  | { type: "set-box-mode"; boxMode: boolean }
  | { type: "center-crop-box" }
  | { type: "pick-point"; rx: number; ry: number; requestId: number }
  | { type: "resolve-viewport-box"; requestId?: number; left: number; top: number; width: number; height: number }
  | { type: "pan-start" }
  | { type: "pan-by"; dx: number; dy: number }
  | { type: "pan-end"; vx: number; vy: number }
  | { type: "tap-at"; rx: number; ry: number }
  | { type: "pinch-start"; rx: number; ry: number }
  | { type: "pinch-move"; rx: number; ry: number; ratio: number }
  | { type: "pinch-end" }
  | { type: "set-highlight"; page?: number; blockIds: string[]; boxes?: PageBox[] }
  | { type: "clear-selection" };

export type MobilePageFrameEvent =
  | { type: "ready" }
  | {
      type: "visible-pages";
      currentPage: number;
      needPages: number[];
      scrollRatio?: number;
    }
  | {
      type: "free-selection";
      page: number;
      selectedText: string;
      blockIds: string[];
      nx: number;
      ny: number;
    }
  | { type:"picked-point"; page:number; x:number; y:number; docKey:string; requestId:number }
  | { type:"empty-box"; docKey:string; requestId:number }
  | {
      type: "box-select";
      docKey?: string;
      requestId?: number;
      page: number;
      x: number;
      y: number;
      w: number;
      h: number;
      selectedText: string;
      blockIds: string[];
    }
  | {
      type: "tap-page";
      page: number;
      nx: number;
      ny: number;
      blockId: string | null;
    }
  | {
      type: "pin-drop";
      page: number;
      nx: number;
      ny: number;
      blockId: string | null;
    }
  | { type: "pin-tap"; page: number; id: string }
  | { type: "comment-tap"; page: number; id: string }
  | { type: "clear-selection" }
  | { type: "zoom-change"; zoom: number }
  | { type: "viewport-changed" };

export type MobileReadHostMessage =
  | {
      type: "render-blocks";
      blocks: MobileReadBlockItem[];
      filter: string;
      selectedBlockId: string | null;
    }
  | { type: "set-filter"; filter: string }
  | { type: "set-selected"; blockId: string | null }
  | { type: "clear-selection" };

export type MobileReadFrameEvent =
  | { type: "ready" }
  | { type: "free-selection"; selectedText: string; blockIds: string[] }
  | { type: "tap-block"; blockId: string }
  | { type: "clear-selection" };

function escCssColor(val: string, fallback: string): string {
  return /^#[0-9a-fA-F]{3,8}$|^rgba?\([^)]+\)$/.test(val.trim()) ? val.trim() : fallback;
}

/**
 * Self-contained HTML for the Android/iOS "原版" continuous vertical Word page viewer.
 * Stacks all pages vertically with lazy image hydration + far-page bitmap eviction (keeping memory
 * flat on 80+ page documents), overlaid with a PDF.js-style aligned transparent text layer so
 * native Android/iOS long-press blue selection handles can freely select any sentence, and
 * clickable Word comment ("评") and annotation pin markers sit directly on every page.
 */
export function buildMobilePageFrameHtml(
  theme: MobileFrameTheme,
  locale: UiLocale | string = "zh-CN",
): string {
  const norm = normalizeUiLocale(locale);
  const bg = escCssColor(theme.surface0, "#111315");
  const fg = escCssColor(theme.foreground, "#e5e7eb");
  const muted = escCssColor(theme.foregroundMuted, "#9ca3af");
  const accent = escCssColor(theme.accent, "#2e7d32");
  const accentFg = escCssColor(theme.accentForeground, "#ffffff");
  const labels = {
    pinBadge: tr(norm, "mobile.tapToPinBadge"),
    boxBadge: tr(norm, "mobile.boxModeBanner"),
    emptyTip: tr(norm, "mobile.noPreview"),
    commentSingle: tr(norm, "mobile.commentChipSingle"),
    commentMultiTpl: tr(norm, "mobile.commentChipMulti", { count: "__N__" }),
    pageTpl: tr(norm, "block.pageLabel", { page: "__N__" }),
    retry: tr(norm, "review.retry"),
    loadingPageTpl: tr(norm, "mobile.loadingPage", { page: "__N__" }),
  };

  return `<!doctype html>
<html lang="${norm}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: ${bg};
    color: ${fg};
    overflow: hidden;
    overscroll-behavior: contain;
    font-family: "Noto Serif CJK SC", "Songti SC", "SimSun", -apple-system, sans-serif;
  }
  #scroller {
    width: 100%;
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding: 6px 4px 28px 4px;
  }
  #pages-col {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    transform-origin: 0 0;
  }
  #scroller.centered #pages-col {
    align-items: center;
  }
  .page-card {
    position: relative;
    background: #ffffff;
    border-radius: 4px;
    overflow: hidden;
    flex-shrink: 0;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
  }
  .page-img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    user-select: none;
    -webkit-user-select: none;
    pointer-events: none;
  }
  .loading-mask {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #64748b;
    font-size: 13px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    background: #f8fafc;
    z-index: 2;
    user-select: none;
    -webkit-user-select: none;
  }
  .loading-mask.failed { color: #1d4ed8; font-weight: 600; cursor: pointer; z-index: 10; padding: 24px; text-align:center; }
  .drawing .page-num-pill, .drawing .pin-dot, .drawing .comment-chip,
  .drawing .pin-box:not(.selected), .drawing #pin-badge, .drawing .highlight-layer {
    visibility: hidden; pointer-events: none;
  }
  .pin-layer .pin-box.selected {
    border: 0; outline: 1.5px solid #1867dc; outline-offset: 1px;
    background: transparent; pointer-events: none;
  }
  .pin-layer .pin-dot.selected {
    width: 17px; height: 17px; margin-left: -8px; margin-top: -8px;
    font-size: 10px; border-width: 1px; border-radius: 5px;
    background: #1867dc; color: white; pointer-events: none;
  }
  .loading-mask.hidden { display: none; }
  .highlight-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 3;
  }
  .hl-box {
    position: absolute;
    background: rgba(37, 99, 235, 0.22);
    border: 1px solid rgba(37, 99, 235, 0.65);
    border-radius: 2px;
  }
  .text-layer {
    position: absolute;
    inset: 0;
    z-index: 4;
    overflow: hidden;
    line-height: 1;
    user-select: text;
    -webkit-user-select: text;
  }
  .text-layer.pin-mode,
  .text-layer.box-mode,
  .text-layer.visual-mode {
    user-select: none;
    -webkit-user-select: none;
  }
  .text-layer.visual-mode,
  .text-layer.box-mode {
    pointer-events: none;
  }
  .box-drag-rect {
    position: absolute;
    border: 2px dashed ${accent};
    background: rgba(37, 99, 235, 0.16);
    border-radius: 4px;
    pointer-events: none;
    z-index: 8;
  }
  /* Mature mobile adjustable crop-frame (WeChat / iOS Photos style):
     handles & interior move cleanly; everything OUTSIDE passes straight through to native scroll/pan! */
  .crop-frame {
    position: absolute;
    z-index: 8;
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.95), 0 0 0 9999px rgba(15, 23, 42, 0.34);
    border-radius: 3px;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .crop-grid {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background-image:
      linear-gradient(to right, transparent 33.2%, rgba(255,255,255,0.28) 33.3%, rgba(255,255,255,0.28) 33.7%, transparent 33.8%, transparent 66.5%, rgba(255,255,255,0.28) 66.6%, rgba(255,255,255,0.28) 67%, transparent 67.1%),
      linear-gradient(to bottom, transparent 33.2%, rgba(255,255,255,0.28) 33.3%, rgba(255,255,255,0.28) 33.7%, transparent 33.8%, transparent 66.5%, rgba(255,255,255,0.28) 66.6%, rgba(255,255,255,0.28) 67%, transparent 67.1%);
  }
  .crop-move-area {
    position: absolute;
    inset: 14px;
    z-index: 1;
    pointer-events: auto;
    touch-action: none;
    cursor: move;
  }
  .crop-size-pill {
    position: absolute;
    left: 4px;
    top: -24px;
    padding: 2px 6px;
    border-radius: 4px;
    background: rgba(15, 23, 42, 0.84);
    color: #ffffff;
    font-size: 10.5px;
    font-weight: 700;
    font-family: -apple-system, sans-serif;
    white-space: nowrap;
    pointer-events: none;
    z-index: 3;
  }
  .crop-size-pill.inside { top: 4px; }
  .crop-handle {
    position: absolute;
    z-index: 2;
    pointer-events: auto;
    touch-action: none;
  }
  .crop-handle::after {
    content: "";
    position: absolute;
    pointer-events: none;
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.65));
  }
  .crop-handle-nw, .crop-handle-ne, .crop-handle-sw, .crop-handle-se {
    width: 42px;
    height: 42px;
  }
  .crop-handle-nw { left: -14px; top: -14px; }
  .crop-handle-ne { right: -14px; top: -14px; }
  .crop-handle-sw { left: -14px; bottom: -14px; }
  .crop-handle-se { right: -14px; bottom: -14px; }
  .crop-handle-nw::after { left: 14px; top: 14px; width: 16px; height: 16px; border-top: 3.5px solid #ffffff; border-left: 3.5px solid #ffffff; border-top-left-radius: 2px; }
  .crop-handle-ne::after { right: 14px; top: 14px; width: 16px; height: 16px; border-top: 3.5px solid #ffffff; border-right: 3.5px solid #ffffff; border-top-right-radius: 2px; }
  .crop-handle-sw::after { left: 14px; bottom: 14px; width: 16px; height: 16px; border-bottom: 3.5px solid #ffffff; border-left: 3.5px solid #ffffff; border-bottom-left-radius: 2px; }
  .crop-handle-se::after { right: 14px; bottom: 14px; width: 16px; height: 16px; border-bottom: 3.5px solid #ffffff; border-right: 3.5px solid #ffffff; border-bottom-right-radius: 2px; }
  .crop-handle-n, .crop-handle-s {
    left: 50%;
    width: 48px;
    height: 28px;
    margin-left: -24px;
  }
  .crop-handle-n { top: -8px; }
  .crop-handle-s { bottom: -8px; }
  .crop-handle-n::after { left: 12px; top: 8px; width: 24px; height: 4px; border-radius: 2px; background: #ffffff; }
  .crop-handle-s::after { left: 12px; bottom: 8px; width: 24px; height: 4px; border-radius: 2px; background: #ffffff; }
  .crop-handle-w, .crop-handle-e {
    top: 50%;
    width: 28px;
    height: 48px;
    margin-top: -24px;
  }
  .crop-handle-w { left: -8px; }
  .crop-handle-e { right: -8px; }
  .crop-handle-w::after { left: 8px; top: 12px; width: 4px; height: 24px; border-radius: 2px; background: #ffffff; }
  .crop-handle-e::after { right: 8px; top: 12px; width: 4px; height: 24px; border-radius: 2px; background: #ffffff; }
  .pin-box {
    position: absolute;
    border: 1.5px dashed #f59e0b;
    background: rgba(245, 158, 11, 0.10);
    border-radius: 3px;
    pointer-events: none;
  }
  .pin-box.sent {
    border-color: #2563eb;
    background: rgba(37, 99, 235, 0.10);
  }
  .pin-box.resolved {
    border-color: #22c55e;
    background: rgba(34, 197, 94, 0.08);
  }
  .tl {
    position: absolute;
    white-space: pre;
    color: rgba(0, 0, 0, 0.01);
    cursor: text;
    transform-origin: 0 0;
    user-select: text;
    -webkit-user-select: text;
    line-height: 1;
    margin: 0;
    padding: 0;
  }
  .tl::selection {
    background: rgba(37, 99, 235, 0.34);
    color: rgba(0, 0, 0, 0.01);
  }
  .pin-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 5;
  }
  .page-num-pill {
    position: absolute;
    right: 6px;
    bottom: 6px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.45);
    color: #ffffff;
    font-size: 10px;
    font-weight: 600;
    font-family: -apple-system, sans-serif;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    z-index: 6;
  }
  .pin-range {
    position: absolute;
    pointer-events: none;
    width: 5px;
    border: 2px solid #f59e0b;
    border-left: 0;
    border-radius: 0 3px 3px 0;
  }
  .pin-range.sent { border-color: #2563eb; }
  .pin-range.left { transform: scaleX(-1); }
  .pin-dot {
    position: absolute;
    width: 26px;
    height: 26px;
    margin-left: -13px;
    margin-top: -13px;
    border-radius: 50%;
    border: 2px solid #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    font-family: -apple-system, sans-serif;
    pointer-events: auto;
    user-select: none;
    -webkit-user-select: none;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
  }
  .pin-dot.open { background: #f59e0b; color: #111827; }
  .pin-dot.sent { background: #2563eb; color: #ffffff; }
  .pin-dot.resolved { background: #22c55e; color: #111827; }
  .comment-chip {
    position: absolute;
    height: 22px;
    padding: 0 7px;
    margin-top: -11px;
    border-radius: 999px;
    border: 1.5px solid #ffffff;
    background: #d97706;
    color: #ffffff;
    font-size: 10.5px;
    font-weight: 700;
    font-family: -apple-system, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: auto;
    user-select: none;
    -webkit-user-select: none;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
    transform: translateX(-100%);
  }
  .comment-chip.ai { background: #2563eb; }
  #pin-badge {
    position: fixed;
    top: 10px;
    right: 10px;
    padding: 4px 10px;
    border-radius: 999px;
    background: ${accent};
    color: ${accentFg};
    font-size: 11px;
    font-weight: 700;
    font-family: -apple-system, sans-serif;
    z-index: 9;
    pointer-events: none;
    display: none;
  }
  #pin-badge.show { display: block; }
  #empty-tip {
    color: ${muted};
    font-size: 13px;
    padding: 28px;
    text-align: center;
    width: 100%;
    display: none;
  }
</style>
</head>
<body>
  <div id="pin-badge">${labels.pinBadge}</div>
  <div id="scroller" class="centered">
    <div id="pages-col"></div>
    <div id="empty-tip">${labels.emptyTip}</div>
  </div>
<script>
(function () {
  var L = ${JSON.stringify(labels)};
  var scroller = document.getElementById("scroller");
  var pagesCol = document.getElementById("pages-col");
  var emptyTip = document.getElementById("empty-tip");
  var pinBadge = document.getElementById("pin-badge");

  var PREFETCH_RADIUS = 2;
  var KEEP_RADIUS = 4;

  var state = {
    docKey: "",
    pages: [],
    pageMap: {},
    currentPage: 1,
    pinMode: false,
    boxMode: false,
    visualMode: false,
    cropBox: null,
    zoom: 1,
    highlightPage: 0,
    highlightBlockIds: [],
    highlightBoxes: [],
    hasFreeSelection: false,
    lastScrollerWidth: 0,
    lastReportedPage: 0,
  };

  function syncModeBadges() {
    if (state.pinMode && !state.boxMode) {
      pinBadge.textContent = L.pinBadge;
      pinBadge.className = "show";
    } else {
      pinBadge.className = "";
    }
    var cls = "text-layer" + (state.boxMode ? " box-mode" : state.visualMode ? " visual-mode" : state.pinMode ? " pin-mode" : "");
    for (var i = 0; i < state.pages.length; i++) {
      state.pages[i].textEl.className = cls;
    }
  }

  function post(msg) {
    try { window.parent.postMessage(msg, "*"); } catch (e) {}
  }

  function joinSelectedText(raw) {
    if (!raw) return "";
    return raw
      .replace(/\\r/g, "")
      .replace(/([\\u4e00-\\u9fff，。；：！？、“”‘’（）《》、])\\s*\\n+\\s*([\\u4e00-\\u9fff，。；：！？、“”‘’（）《》、])/g, "$1$2")
      .replace(/\\s*\\n+\\s*/g, " ")
      .replace(/[ \\t]{2,}/g, " ")
      .trim();
  }

  function getBaseWidth() {
    return Math.max(240, scroller.clientWidth - 8);
  }

  function layoutPageTextLayer(entry, pw, ph) {
    if (!entry.loaded) return;
    var spans = entry.textEl.children;
    for (var i = 0; i < spans.length; i++) {
      var el = spans[i];
      var x = parseFloat(el.dataset.x || "0");
      var y = parseFloat(el.dataset.y || "0");
      var w = parseFloat(el.dataset.w || "0.1");
      var h = parseFloat(el.dataset.h || "0.015");
      var targetW = Math.max(4, w * pw);
      var targetH = Math.max(6, h * ph);
      el.style.left = (x * pw) + "px";
      el.style.top = (y * ph) + "px";
      el.style.fontSize = "16px";
      el.style.height = "";
      el.style.transform = "none";
      var nat = el.getBoundingClientRect();
      if (nat.width > 0.5 && nat.height > 0.5) {
        var sx = Math.max(0.1, Math.min(4, targetW / nat.width));
        var sy = Math.max(0.1, Math.min(4, targetH / nat.height));
        el.style.transform = "scale(" + sx.toFixed(4) + "," + sy.toFixed(4) + ")";
      }
    }
  }

  function buildPageTextLayer(entry) {
    entry.textEl.innerHTML = "";
    entry.textEl.className = "text-layer" + (state.pinMode ? " pin-mode" : "");
    var boxes = entry.boxes || [];
    if (boxes.length === 0) return;
    var sorted = boxes.slice().sort(function (a, b) {
      return Math.abs(a.y - b.y) > 0.008 ? a.y - b.y : a.x - b.x;
    });
    var frag = document.createDocumentFragment();
    for (var i = 0; i < sorted.length; i++) {
      var b = sorted[i];
      var span = document.createElement("span");
      span.className = "tl";
      span.textContent = b.text || "";
      span.dataset.x = String(b.x);
      span.dataset.y = String(b.y);
      span.dataset.w = String(b.w);
      span.dataset.h = String(b.h);
      span.dataset.page = String(entry.page);
      if (b.blockId) span.dataset.blockId = b.blockId;
      frag.appendChild(span);
    }
    entry.textEl.appendChild(frag);
    var pw = entry.cardEl.clientWidth || Math.round(getBaseWidth() * state.zoom);
    var ph = entry.cardEl.clientHeight || Math.round(pw / (entry.aspectRatio || 595 / 842));
    layoutPageTextLayer(entry, pw, ph);
  }

  function positionTextRect(div, b) {
      div.style.left = Math.max(0, b.x * 100 - 0.3) + "%";
      div.style.top = Math.max(0, b.y * 100 - 0.15) + "%";
      div.style.width = Math.min(100, b.w * 100 + 0.6) + "%";
      div.style.height = Math.max(1.2, b.h * 100 + 0.3) + "%";
  }

  function renderPageHighlights(entry) {
    entry.hlEl.innerHTML = "";
    if (state.boxMode) return;
    if (state.highlightPage !== entry.page) return;
    var list = [];
    if (state.highlightBoxes && state.highlightBoxes.length > 0) {
      list = state.highlightBoxes;
    } else if (state.highlightBlockIds && state.highlightBlockIds.length > 0 && entry.boxes) {
      var set = {};
      for (var i = 0; i < state.highlightBlockIds.length; i++) set[state.highlightBlockIds[i]] = true;
      for (var j = 0; j < entry.boxes.length; j++) {
        if (entry.boxes[j].blockId && set[entry.boxes[j].blockId]) list.push(entry.boxes[j]);
      }
    }
    if (list.length === 0) return;
    var frag = document.createDocumentFragment();
    for (var k = 0; k < list.length; k++) {
      var b = list[k];
      var div = document.createElement("div");
      div.className = "hl-box";
      positionTextRect(div, b);
      frag.appendChild(div);
    }
    entry.hlEl.appendChild(frag);
  }

  function renderAllHighlights() {
    for (var i = 0; i < state.pages.length; i++) {
      renderPageHighlights(state.pages[i]);
    }
  }

  function renderPageOverlays(entry) {
    entry.pinEl.innerHTML = "";
    var frag = document.createDocumentFragment();
    var pins = entry.pins || [];
    var height = pins.some(function (p) { return p.status === "selected"; }) ? entry.cardEl.clientHeight : 0;
    for (var i = 0; i < pins.length; i++) {
      var p = pins[i];
      if (p.w && p.h && (p.status === "selected" || (p.w > 0.005 && p.h > 0.005))) {
        var boxDiv = document.createElement("div");
        boxDiv.className = "pin-box " + (p.status || "open");
        if (p.textBox) positionTextRect(boxDiv, p);
        else {
          boxDiv.style.left = (p.x * 100) + "%";
          boxDiv.style.top = (p.y * 100) + "%";
          boxDiv.style.width = (p.w * 100) + "%";
          boxDiv.style.height = (p.h * 100) + "%";
        }
        frag.appendChild(boxDiv);
        // Tiny labels need all their pixels. Their number is still in the list.
        if (p.status === "selected" && p.h * height < 18) continue;
      }
      // Show the paragraph extent in the margin without tinting tracked changes.
      var r = p.paragraph;
      if (r && (p.x < r.x || p.x > r.x + r.w)) {
        var left = p.x < r.x;
        var range = document.createElement("div");
        range.className = "pin-range " + p.status + (left ? " left" : "");
        range.style.left = ((left ? Math.max(p.x, r.x - 0.04) : Math.min(p.x, r.x + r.w + 0.02)) * 100) + "%";
        range.style.top = (r.y * 100) + "%";
        range.style.height = (r.h * 100) + "%";
        frag.appendChild(range);
      }
      var dot = document.createElement("div");
      dot.className = "pin-dot " + (p.status || "open");
      // Keep the badge outside the first word, including when zoomed or panned.
      dot.style.left = p.textBox ? "max(14px, calc(" + (p.x * 100) + "% - 17px))" : (p.x * 100) + "%";
      dot.style.top = (p.y * 100) + "%";
      dot.textContent = String(p.number);
      (function (pg, pinId) {
        dot.addEventListener("click", function (ev) {
          ev.stopPropagation();
          post({ type: "pin-tap", page: pg, id: pinId });
        });
      })(entry.page, p.id);
      frag.appendChild(dot);
    }
    var comments = entry.comments || [];
    for (var c = 0; c < comments.length; c++) {
      var cm = comments[c];
      var chip = document.createElement("div");
      chip.className = "comment-chip" + (cm.isAi ? " ai" : "");
      chip.style.left = Math.min(99, Math.max(12, cm.x * 100)) + "%";
      chip.style.top = (cm.y * 100) + "%";
      chip.textContent = cm.count > 1 ? L.commentMultiTpl.replace("__N__", String(cm.count)) : L.commentSingle;
      (function (pg, cid) {
        chip.addEventListener("click", function (ev) {
          ev.stopPropagation();
          post({ type: "comment-tap", page: pg, id: cid });
        });
      })(entry.page, cm.id);
      frag.appendChild(chip);
    }
    entry.pinEl.appendChild(frag);
  }

  function applyLayout(centerHorizontally, preserveScroll) {
    if (state.pages.length === 0) return;
    var vh = scroller.clientHeight || 600;
    var scrollRatio = null;
    if (preserveScroll && scroller.scrollHeight > 0) {
      scrollRatio = (scroller.scrollTop + vh * 0.35) / scroller.scrollHeight;
    }
    var pw = Math.round(getBaseWidth() * state.zoom);
    state.lastScrollerWidth = scroller.clientWidth;
    scroller.className = state.zoom <= 1.02 ? "centered" : "";
    for (var i = 0; i < state.pages.length; i++) {
      var entry = state.pages[i];
      var ph = Math.round(pw / (entry.aspectRatio || 595 / 842));
      entry.cardEl.style.width = pw + "px";
      entry.cardEl.style.height = ph + "px";
      if (entry.loaded) {
        layoutPageTextLayer(entry, pw, ph);
      }
    }
    if (scrollRatio !== null && scroller.scrollHeight > 0) {
      scroller.scrollTop = Math.max(0, Math.round(scrollRatio * scroller.scrollHeight - vh * 0.35));
    }
    if (centerHorizontally && state.zoom > 1.02) {
      var cx = Math.max(0, Math.round((pw - scroller.clientWidth) / 2));
      scroller.scrollLeft = cx;
    } else if (state.zoom <= 1.02) {
      scroller.scrollLeft = 0;
    }
  }

  function evictFarPages(centerPage) {
    for (var i = 0; i < state.pages.length; i++) {
      var entry = state.pages[i];
      if (!entry.loaded) continue;
      if (Math.abs(entry.page - centerPage) > KEEP_RADIUS) {
        entry.loaded = false;
        entry.requestedAt = 0;
        entry.imgEl.removeAttribute("src");
        entry.loadingEl.textContent = L.pageTpl.replace("__N__", String(entry.page));
        entry.loadingEl.className = "loading-mask";
        entry.textEl.innerHTML = "";
      }
    }
  }

  function findDominantPage() {
    if (state.pages.length === 0) return 1;
    var top = scroller.scrollTop;
    var vh = scroller.clientHeight || 600;
    var bot = top + vh;
    var anchor = top + vh * 0.35;
    var bestPage = state.currentPage;
    var bestScore = -1;
    var closestPage = state.pages[0].page;
    var closestDist = Infinity;
    for (var i = 0; i < state.pages.length; i++) {
      var entry = state.pages[i];
      var cTop = entry.cardEl.offsetTop;
      var cBot = cTop + entry.cardEl.offsetHeight;
      var overlap = Math.min(bot, cBot) - Math.max(top, cTop);
      if (overlap > bestScore) {
        bestScore = overlap;
        bestPage = entry.page;
      }
      var mid = (cTop + cBot) * 0.5;
      var dist = Math.abs(mid - anchor);
      if (dist < closestDist) {
        closestDist = dist;
        closestPage = entry.page;
      }
    }
    return bestScore > 0 ? bestPage : closestPage;
  }

  function retryPage(entry, reset) {
    if (state.pageMap[entry.page] !== entry || entry.loaded) return;
    clearTimeout(entry.retryTimer);
    entry.retryTimer = 0;
    if (reset) entry.attempts = 0;
    entry.exhausted = false;
    entry.requestedAt = 0;
    if (Math.abs(entry.page - findDominantPage()) > PREFETCH_RADIUS) return;
    entry.loadingEl.textContent = L.loadingPageTpl.replace("__N__", String(entry.page));
    entry.loadingEl.className = "loading-mask";
    syncVisiblePages(false);
  }
  function bindRetry(entry) {
    entry.loadingEl.addEventListener("click", function(e) {
      if (!entry.attempts) return;
      e.stopPropagation();
      retryPage(entry, true);
    });
  }
  window.addEventListener("online", function(){
    var entry = state.pageMap[state.currentPage];
    if (entry && entry.attempts) retryPage(entry, true);
  });
  function syncVisiblePages(forceEmit) {
    if (state.pages.length === 0) return;
    var active = findDominantPage();
    state.currentPage = active;
    evictFarPages(active);

    var now = Date.now();
    var total = state.pages.length;
    var candidates = [active];
    for (var d = 1; state.pageMap[active].loaded && d <= PREFETCH_RADIUS; d++) {
      if (active + d <= total) candidates.push(active + d);
      if (active - d >= 1) candidates.push(active - d);
    }
    var needPages = [];
    for (var i = 0; i < candidates.length; i++) {
      var entry = state.pageMap[candidates[i]];
      if (!entry || entry.loaded || entry.retryTimer || entry.exhausted) continue;
      if (forceEmit || !entry.requestedAt || now - entry.requestedAt > 2500) {
        entry.requestedAt = now;
        needPages.push(entry.page);
      }
    }

    var maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    var scrollRatio = maxScroll > 0 ? Math.max(0, Math.min(1, scroller.scrollTop / maxScroll)) : 0;
    var ratioChanged =
      typeof state.lastReportedRatio !== "number" || Math.abs(scrollRatio - state.lastReportedRatio) > 0.015;
    if (forceEmit || active !== state.lastReportedPage || needPages.length > 0 || ratioChanged) {
      state.lastReportedPage = active;
      state.lastReportedRatio = scrollRatio;
      post({
        type: "visible-pages",
        currentPage: active,
        needPages: needPages,
        scrollRatio: scrollRatio,
      });
    }
  }

  function scrollToPage(pageNum, pin) {
    var entry = state.pageMap[pageNum];
    if (!entry) return;
    var targetTop = Math.max(0, entry.cardEl.offsetTop - 4);
    if (pin) {
      var card = entry.cardEl;
      targetTop += Math.max(0, Math.min(card.offsetHeight - scroller.clientHeight + 4,
        card.offsetHeight * pin.y - scroller.clientHeight * 0.35));
      if (card.offsetWidth > scroller.clientWidth) {
        scroller.scrollLeft = card.offsetLeft + card.offsetWidth * pin.x - scroller.clientWidth / 2;
      }
    }
    scroller.scrollTop = targetTop;
    state.currentPage = entry.page;
    for (var d = -PREFETCH_RADIUS; d <= PREFETCH_RADIUS; d++) {
      var nb = state.pageMap[entry.page + d];
      if (nb && !nb.loaded) nb.requestedAt = 0;
    }
    syncVisiblePages(true);
  }

  function initPages(msg) {
    var list = Array.isArray(msg.pages) ? msg.pages : [];
    state.docKey = String(msg.docKey || "");
    state.pinMode = Boolean(msg.pinMode);
    state.boxMode = Boolean(msg.boxMode);
    state.visualMode = Boolean(msg.visualMode);
    state.cropBox = null;
    if (typeof msg.zoom === "number" && isFinite(msg.zoom)) state.zoom = msg.zoom;
    state.highlightPage = Number(msg.highlightPage || 0);
    state.highlightBlockIds = Array.isArray(msg.highlightBlockIds) ? msg.highlightBlockIds : [];
    state.highlightBoxes = Array.isArray(msg.highlightBoxes) ? msg.highlightBoxes : [];
    state.hasFreeSelection = false;
    state.lastReportedPage = 0;

    pagesCol.innerHTML = "";
    state.pages = [];
    state.pageMap = {};

    if (list.length === 0) {
      emptyTip.style.display = "block";
      syncModeBadges();
      return;
    }
    emptyTip.style.display = "none";

    var total = list.length;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < total; i++) {
      var item = list[i];
      var card = document.createElement("div");
      card.className = "page-card";
      card.dataset.page = String(item.page);

      var img = document.createElement("img");
      img.className = "page-img";
      img.alt = L.pageTpl.replace("__N__", String(item.page));
      img.draggable = false;

      var mask = document.createElement("div");
      mask.className = "loading-mask";
      mask.textContent = L.loadingPageTpl.replace("__N__", String(item.page));

      var hl = document.createElement("div");
      hl.className = "highlight-layer";

      var tl = document.createElement("div");
      tl.className = "text-layer";

      var pl = document.createElement("div");
      pl.className = "pin-layer";

      var pill = document.createElement("div");
      pill.className = "page-num-pill";
      pill.textContent = item.page + " / " + total;

      card.appendChild(img);
      card.appendChild(mask);
      card.appendChild(hl);
      card.appendChild(tl);
      card.appendChild(pl);
      card.appendChild(pill);
      frag.appendChild(card);

      var entry = {
        page: item.page,
        aspectRatio: item.aspectRatio || 595 / 842,
        pins: Array.isArray(item.pins) ? item.pins : [],
        comments: Array.isArray(item.comments) ? item.comments : [],
        cardEl: card,
        imgEl: img,
        loadingEl: mask,
        hlEl: hl,
        textEl: tl,
        pinEl: pl,
        boxes: [],
        loaded: false,
        requestedAt: 0, attempts: 0, retryTimer: 0, exhausted: false,
      };
      bindRetry(entry);
      renderPageOverlays(entry);
      state.pages.push(entry);
      state.pageMap[entry.page] = entry;
    }
    pagesCol.appendChild(frag);
    syncModeBadges();
    applyLayout(Boolean(msg.centerOnZoom), false);
    renderAllHighlights();

    var initial = Math.max(1, Math.min(total, Number(msg.initialPage || 1)));
    var initialEntry = state.pageMap[initial];
    var initRatio =
      typeof msg.initialScrollRatio === "number" && isFinite(msg.initialScrollRatio) && msg.initialScrollRatio > 0.004
        ? Math.max(0, Math.min(1, msg.initialScrollRatio))
        : null;
    if (initRatio !== null) {
      var maxS0 = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = Math.round(initRatio * maxS0);
      state.currentPage = findDominantPage();
    } else if (initialEntry) {
      scroller.scrollTop = initial > 1 ? Math.max(0, initialEntry.cardEl.offsetTop - 4) : 0;
      state.currentPage = initial;
    }
    syncVisiblePages(true);

    requestAnimationFrame(function () {
      var prevW = state.lastScrollerWidth;
      applyLayout(Boolean(msg.centerOnZoom), false);
      if (initRatio !== null) {
        var maxS1 = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = Math.round(initRatio * maxS1);
      } else if (initialEntry && initial > 1 && prevW !== scroller.clientWidth) {
        scroller.scrollTop = Math.max(0, initialEntry.cardEl.offsetTop - 4);
      }
    });
  }

  // Throttled scroll listener -> live page counter + lazy page hydration
  var scrollRaf = 0;
  var scrollIdleTimer = null;
  scroller.addEventListener("scroll", function () {
    if (!scrollRaf) {
      scrollRaf = requestAnimationFrame(function () {
        scrollRaf = 0;
        syncVisiblePages(false);
      });
    }
    if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(function () {
      syncVisiblePages(false);
      if (state.boxMode) {
        post({ type: "viewport-changed" });
      }
    }, 90);
  }, { passive: true });

  // Track native Android/iOS long-press free text selection across hydrated pages
  var selTimer = null;
  var lastSelAt = 0;
  function collectFreeSelection() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (state.hasFreeSelection) {
        state.hasFreeSelection = false;
        post({ type: "clear-selection" });
      }
      return;
    }
    var txt = joinSelectedText(sel.toString());
    if (!txt) return;
    var range = sel.getRangeAt(0);
    var blockIds = [];
    var seen = {};
    var firstPageEntry = null;
    for (var p = 0; p < state.pages.length; p++) {
      var entry = state.pages[p];
      if (!entry.loaded) continue;
      var spans = entry.textEl.children;
      for (var i = 0; i < spans.length; i++) {
        var sp = spans[i];
        try {
          if (range.intersectsNode(sp)) {
            if (!firstPageEntry) firstPageEntry = entry;
            var bid = sp.dataset.blockId;
            if (bid && !seen[bid]) {
              seen[bid] = true;
              blockIds.push(bid);
            }
          }
        } catch (e) {}
      }
    }
    var targetEntry = firstPageEntry || state.pageMap[state.currentPage] || state.pages[0];
    var targetPage = targetEntry ? targetEntry.page : state.currentPage;
    var nx = 0.5;
    var ny = 0.5;
    if (targetEntry) {
      var cardRect = targetEntry.cardEl.getBoundingClientRect();
      var rRect = range.getBoundingClientRect();
      if (cardRect.width > 0 && cardRect.height > 0) {
        nx = (rRect.left + rRect.width / 2 - cardRect.left) / cardRect.width;
        ny = (rRect.top + rRect.height / 2 - cardRect.top) / cardRect.height;
      }
    }
    state.hasFreeSelection = true;
    state.highlightPage = 0;
    state.highlightBlockIds = [];
    state.highlightBoxes = [];
    renderAllHighlights();
    lastSelAt = Date.now();
    post({
      type: "free-selection",
      page: targetPage,
      selectedText: txt,
      blockIds: blockIds,
      nx: Math.max(0.02, Math.min(0.98, nx)),
      ny: Math.max(0.02, Math.min(0.98, ny)),
    });
  }

  document.addEventListener("selectionchange", function () {
    if (selTimer) clearTimeout(selTimer);
    selTimer = setTimeout(collectFreeSelection, 75);
  });

  // True focal-point two-finger pinch-to-zoom + mature adjustable crop-frame (handles & interior only;
  // touching outside the crop box ALWAYS scrolls/pans natively without ever trapping the user!)
  var pinch = null;
  var lastPinchEndAt = 0;
  var panMomentumRaf = 0;
  function stopPanMomentum() {
    if (panMomentumRaf) {
      cancelAnimationFrame(panMomentumRaf);
      panMomentumRaf = 0;
    }
  }
  var cropEl = null;
  var cropSizeEl = null;
  var cropDrag = null;
  var lastBoxEndAt = 0;

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function removeCropEl() {
    if (cropEl && cropEl.parentNode) {
      cropEl.parentNode.removeChild(cropEl);
    }
    cropEl = null;
    cropSizeEl = null;
    cropDrag = null;
  }

  function clearCropBox() {
    removeCropEl();
    state.cropBox = null;
    renderAllHighlights();
  }

  function syncCropElRect() {
    if (!cropEl || !state.cropBox) return;
    var b = state.cropBox;
    cropEl.style.left = (b.x * 100).toFixed(3) + "%";
    cropEl.style.top = (b.y * 100).toFixed(3) + "%";
    cropEl.style.width = (b.w * 100).toFixed(3) + "%";
    cropEl.style.height = (b.h * 100).toFixed(3) + "%";
    if (cropSizeEl) {
      cropSizeEl.textContent = Math.round(b.w * 100) + "% × " + Math.round(b.h * 100) + "%";
      cropSizeEl.className = "crop-size-pill" + (b.y < 0.06 ? " inside" : "");
    }
  }

  function mountCropEl() {
    removeCropEl();
    if (!state.cropBox) return;
    var entry = state.pageMap[state.cropBox.page];
    if (!entry) return;
    var frame = document.createElement("div");
    frame.className = "crop-frame";

    var grid = document.createElement("div");
    grid.className = "crop-grid";
    frame.appendChild(grid);

    var moveArea = document.createElement("div");
    moveArea.className = "crop-move-area";
    moveArea.dataset.cropRole = "move";
    frame.appendChild(moveArea);

    var sizePill = document.createElement("div");
    sizePill.className = "crop-size-pill";
    frame.appendChild(sizePill);

    var handles = ["nw", "ne", "sw", "se", "n", "s", "w", "e"];
    for (var i = 0; i < handles.length; i++) {
      var h = document.createElement("div");
      h.className = "crop-handle crop-handle-" + handles[i];
      h.dataset.cropHandle = handles[i];
      frame.appendChild(h);
    }

    entry.cardEl.appendChild(frame);
    cropEl = frame;
    cropSizeEl = sizePill;
    syncCropElRect();
    renderAllHighlights();
  }

  function emitCropBoxSelection() {
    if (!state.cropBox) return;
    var b = state.cropBox;
    var entry = state.pageMap[b.page];
    var texts = [];
    var blockIds = [];
    var seenBid = {};
    if (entry && Array.isArray(entry.boxes)) {
      for (var i = 0; i < entry.boxes.length; i++) {
        var bx = entry.boxes[i];
        var ix = Math.min(bx.x + bx.w, b.x + b.w) - Math.max(bx.x, b.x);
        var iy = Math.min(bx.y + bx.h, b.y + b.h) - Math.max(bx.y, b.y);
        if (ix > 0 && iy > 0) {
          if (bx.text) texts.push(bx.text);
          if (bx.blockId && !seenBid[bx.blockId]) {
            seenBid[bx.blockId] = true;
            blockIds.push(bx.blockId);
          }
        }
      }
    }
    post({
      type: "box-select",
      page: b.page,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      selectedText: joinSelectedText(texts.join("\\n")),
      blockIds: blockIds,
    });
  }

  function placeCropBoxInViewport() {
    if (state.pages.length === 0) return;
    var sRect = scroller.getBoundingClientRect();
    var usableTop = sRect.top + 8;
    var usableBottom = Math.max(usableTop + 80, sRect.bottom - 108);
    var usableLeft = sRect.left + 8;
    var usableRight = Math.max(usableLeft + 80, sRect.right - 8);

    var bestEntry = state.pageMap[state.currentPage] || state.pages[0];
    var bestArea = -1;
    for (var i = 0; i < state.pages.length; i++) {
      var candidate = state.pages[i];
      var cr = candidate.cardEl.getBoundingClientRect();
      var ox = Math.min(cr.right, usableRight) - Math.max(cr.left, usableLeft);
      var oy = Math.min(cr.bottom, usableBottom) - Math.max(cr.top, usableTop);
      if (ox > 0 && oy > 0 && ox * oy > bestArea) {
        bestArea = ox * oy;
        bestEntry = candidate;
      }
    }
    if (!bestEntry) return;
    var rect = bestEntry.cardEl.getBoundingClientRect();
    if (!(rect.width > 10) || !(rect.height > 10)) return;

    var vLeft = Math.max(rect.left, usableLeft);
    var vRight = Math.min(rect.right, usableRight);
    var vTop = Math.max(rect.top, usableTop);
    var vBottom = Math.min(rect.bottom, usableBottom);
    if (vRight <= vLeft + 10) { vLeft = rect.left; vRight = rect.right; }
    if (vBottom <= vTop + 10) { vTop = rect.top; vBottom = rect.bottom; }

    var visW = Math.max(0.08, Math.min(1, (vRight - vLeft) / rect.width));
    var visH = Math.max(0.06, Math.min(1, (vBottom - vTop) / rect.height));
    var bw = Math.max(0.08, Math.min(visW * 0.68, 0.90));
    var bh = Math.max(0.06, Math.min(visH * 0.46, 0.82));
    var cx = ((vLeft + vRight) * 0.5 - rect.left) / rect.width;
    var cy = ((vTop + vBottom) * 0.5 - rect.top) / rect.height;
    var bx = Math.max(0.01, Math.min(0.99 - bw, cx - bw * 0.5));
    var by = Math.max(0.01, Math.min(0.99 - bh, cy - bh * 0.5));

    state.cropBox = { page: bestEntry.page, x: bx, y: by, w: bw, h: bh };
    mountCropEl();
    emitCropBoxSelection();
  }

  function findAnchorUnderPoint(clientX, clientY) {
    var best = state.pageMap[state.currentPage] || state.pages[0];
    var bestDist = Infinity;
    for (var i = 0; i < state.pages.length; i++) {
      var entry = state.pages[i];
      var r = entry.cardEl.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom && clientX >= r.left && clientX <= r.right) {
        best = entry;
        break;
      }
      var dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      if (dy < bestDist) {
        bestDist = dy;
        best = entry;
      }
    }
    if (!best) return null;
    var br = best.cardEl.getBoundingClientRect();
    return {
      page: best.page,
      normX: br.width > 0 ? (clientX - br.left) / br.width : 0.5,
      normY: br.height > 0 ? (clientY - br.top) / br.height : 0.5,
    };
  }


  function resolveViewportBox(msg) {
    if (state.pages.length === 0) return;
    var sRect = scroller.getBoundingClientRect();
    if (!(sRect.width > 10) || !(sRect.height > 10)) return;
    var vl = Math.max(0, Math.min(0.99, Number(msg.left) || 0));
    var vt = Math.max(0, Math.min(0.99, Number(msg.top) || 0));
    var vw = Math.max(0.02, Math.min(1 - vl, Number(msg.width) || 0.5));
    var vh = Math.max(0.02, Math.min(1 - vt, Number(msg.height) || 0.3));
    var vx1 = sRect.left + vl * sRect.width;
    var vy1 = sRect.top + vt * sRect.height;
    var vx2 = vx1 + vw * sRect.width;
    var vy2 = vy1 + vh * sRect.height;

    var bestEntry = state.pageMap[state.currentPage] || state.pages[0];
    var bestArea = -1;
    var bestOverlap = null;
    for (var i = 0; i < state.pages.length; i++) {
      var candidate = state.pages[i];
      var cr = candidate.cardEl.getBoundingClientRect();
      var ix1 = Math.max(cr.left, vx1);
      var iy1 = Math.max(cr.top, vy1);
      var ix2 = Math.min(cr.right, vx2);
      var iy2 = Math.min(cr.bottom, vy2);
      if (ix2 > ix1 && iy2 > iy1) {
        var area = (ix2 - ix1) * (iy2 - iy1);
        if (area > bestArea) {
          bestArea = area;
          bestEntry = candidate;
          bestOverlap = { cr: cr, ix1: ix1, iy1: iy1, ix2: ix2, iy2: iy2 };
        }
      }
    }
    if (!bestEntry || !bestOverlap) { post({type:"empty-box", docKey:state.docKey, requestId:msg.requestId}); return; }
    var rect = bestOverlap.cr;
    if (!(rect.width > 10) || !(rect.height > 10)) return;
    var bx = clamp01((bestOverlap.ix1 - rect.left) / rect.width);
    var by = clamp01((bestOverlap.iy1 - rect.top) / rect.height);
    var bw = clamp01((bestOverlap.ix2 - bestOverlap.ix1) / rect.width);
    var bh = clamp01((bestOverlap.iy2 - bestOverlap.iy1) / rect.height);

    var texts = [];
    var blockIds = [];
    var seenBid = {};
    if (Array.isArray(bestEntry.boxes)) {
      for (var j = 0; j < bestEntry.boxes.length; j++) {
        var b = bestEntry.boxes[j];
        var ox = Math.min(b.x + b.w, bx + bw) - Math.max(b.x, bx);
        var oy = Math.min(b.y + b.h, by + bh) - Math.max(b.y, by);
        if (ox > 0 && oy > 0) {
          if (b.text) texts.push(b.text);
          if (b.blockId && !seenBid[b.blockId]) {
            seenBid[b.blockId] = true;
            blockIds.push(b.blockId);
          }
        }
      }
    }
    post({
      type: "box-select",
      docKey: state.docKey, requestId:msg.requestId,
      page: bestEntry.page,
      x: bx,
      y: by,
      w: bw,
      h: bh,
      selectedText: joinSelectedText(texts.join("\\n")),
      blockIds: blockIds,
    });
  }

  scroller.addEventListener("touchstart", function (e) {
    if (e.touches.length === 2) {
      e.preventDefault();
      cropDrag = null;
      var t0 = e.touches[0];
      var t1 = e.touches[1];
      var sRect = scroller.getBoundingClientRect();
      var midClientX = (t0.clientX + t1.clientX) * 0.5;
      var midClientY = (t0.clientY + t1.clientY) * 0.5;
      var midX = midClientX - sRect.left;
      var midY = midClientY - sRect.top;
      pinch = {
        startDist: Math.max(10, Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY)),
        startZoom: state.zoom,
        pendingZoom: state.zoom,
        curMidX: midX,
        curMidY: midY,
        localX: scroller.scrollLeft + midX - pagesCol.offsetLeft,
        localY: scroller.scrollTop + midY - pagesCol.offsetTop,
        anchor: findAnchorUnderPoint(midClientX, midClientY),
      };
      return;
    }
    if (state.boxMode && state.cropBox && e.touches.length === 1) {
      var target = e.target;
      var handleEl = target && target.closest ? target.closest("[data-crop-handle]") : null;
      var moveEl = !handleEl && target && target.closest ? target.closest("[data-crop-role='move']") : null;
      if (!handleEl && !moveEl) {
        return;
      }
      e.preventDefault();
      var entry = state.pageMap[state.cropBox.page];
      if (!entry) return;
      var rect = entry.cardEl.getBoundingClientRect();
      if (!(rect.width > 10) || !(rect.height > 10)) return;
      var touch = e.touches[0];
      cropDrag = {
        mode: handleEl ? handleEl.dataset.cropHandle : "move",
        startClientX: touch.clientX,
        startClientY: touch.clientY,
        rectW: rect.width,
        rectH: rect.height,
        orig: {
          page: state.cropBox.page,
          x: state.cropBox.x,
          y: state.cropBox.y,
          w: state.cropBox.w,
          h: state.cropBox.h,
        },
      };
    }
  }, { passive: false });

  scroller.addEventListener("touchmove", function (e) {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      var t0 = e.touches[0];
      var t1 = e.touches[1];
      var sRect = scroller.getBoundingClientRect();
      var curMidX = (t0.clientX + t1.clientX) * 0.5 - sRect.left;
      var curMidY = (t0.clientY + t1.clientY) * 0.5 - sRect.top;
      var dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
      var ratio = dist / pinch.startDist;
      var nextZ = Math.max(1, Math.min(4, Math.round(pinch.startZoom * ratio * 100) / 100));
      var scale = nextZ / state.zoom;
      var tx = curMidX + scroller.scrollLeft - pagesCol.offsetLeft - pinch.localX * scale;
      var ty = curMidY + scroller.scrollTop - pagesCol.offsetTop - pinch.localY * scale;
      pinch.curMidX = curMidX;
      pinch.curMidY = curMidY;
      pinch.pendingZoom = nextZ;
      pagesCol.style.transform = "translate3d(" + tx.toFixed(1) + "px," + ty.toFixed(1) + "px,0) scale(" + scale.toFixed(4) + ")";
      return;
    }
    if (cropDrag && state.cropBox && e.touches.length === 1) {
      e.preventDefault();
      var touch = e.touches[0];
      var dx = (touch.clientX - cropDrag.startClientX) / cropDrag.rectW;
      var dy = (touch.clientY - cropDrag.startClientY) / cropDrag.rectH;
      var o = cropDrag.orig;
      var m = cropDrag.mode;
      var MIN_W = 0.04;
      var MIN_H = 0.03;
      var nx = o.x;
      var ny = o.y;
      var nw = o.w;
      var nh = o.h;
      if (m === "move") {
        nx = Math.max(0, Math.min(1 - o.w, o.x + dx));
        ny = Math.max(0, Math.min(1 - o.h, o.y + dy));
      } else {
        if (m.indexOf("w") !== -1) {
          var maxLeft = o.x + o.w - MIN_W;
          nx = Math.max(0, Math.min(maxLeft, o.x + dx));
          nw = o.x + o.w - nx;
        }
        if (m.indexOf("e") !== -1) {
          nw = Math.max(MIN_W, Math.min(1 - o.x, o.w + dx));
        }
        if (m.indexOf("n") !== -1) {
          var maxTop = o.y + o.h - MIN_H;
          ny = Math.max(0, Math.min(maxTop, o.y + dy));
          nh = o.y + o.h - ny;
        }
        if (m.indexOf("s") !== -1) {
          nh = Math.max(MIN_H, Math.min(1 - o.y, o.h + dy));
        }
      }
      state.cropBox = { page: o.page, x: clamp01(nx), y: clamp01(ny), w: clamp01(nw), h: clamp01(nh) };
      syncCropElRect();
    }
  }, { passive: false });

  scroller.addEventListener("touchend", function (e) {
    if (pinch && e.touches.length < 2) {
      var p = pinch;
      pinch = null;
      lastPinchEndAt = Date.now();
      pagesCol.style.transform = "";
      if (isFinite(p.pendingZoom) && Math.abs(p.pendingZoom - state.zoom) > 0.02) {
        state.zoom = p.pendingZoom;
        applyLayout(false, false);
        if (p.anchor) {
          var aEntry = state.pageMap[p.anchor.page];
          if (aEntry) {
            var targetLeft = aEntry.cardEl.offsetLeft + p.anchor.normX * aEntry.cardEl.offsetWidth - p.curMidX;
            var targetTop = aEntry.cardEl.offsetTop + p.anchor.normY * aEntry.cardEl.offsetHeight - p.curMidY;
            scroller.scrollLeft = state.zoom <= 1.02 ? 0 : Math.max(0, Math.min(Math.max(0, scroller.scrollWidth - scroller.clientWidth), Math.round(targetLeft)));
            scroller.scrollTop = Math.max(0, Math.min(Math.max(0, scroller.scrollHeight - scroller.clientHeight), Math.round(targetTop)));
          }
        }
        post({ type: "zoom-change", zoom: state.zoom });
        if (state.boxMode) {
          post({ type: "viewport-changed" });
        }
      }
      return;
    }
    if (cropDrag && e.touches.length === 0) {
      cropDrag = null;
      lastBoxEndAt = Date.now();
      emitCropBoxSelection();
    }
  }, { passive: true });

  scroller.addEventListener("touchcancel", function () {
    if (pinch) {
      pinch = null;
      pagesCol.style.transform = "";
    }
    cropDrag = null;
  }, { passive: true });

  // Single tap on any page card (Word docs only; Visual Media HTML/PPT/Images ignore casual taps so normal browsing is never interrupted!)
  pagesCol.addEventListener("click", function (e) {
    if (Date.now() - lastPinchEndAt < 350) return;
    if (Date.now() - lastBoxEndAt < 350) return;
    if (Date.now() - lastSelAt < 250) return;
    if (state.boxMode) return;
    if (state.visualMode && !state.pinMode) return;
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    var card = e.target && e.target.closest ? e.target.closest(".page-card") : null;
    if (!card) return;
    var pg = Number(card.dataset.page || state.currentPage);
    var rect = card.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    var nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / rect.width));
    var ny = Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / rect.height));
    var targetSpan = e.target && e.target.classList && e.target.classList.contains("tl") ? e.target : null;
    var blockId = targetSpan && targetSpan.dataset.blockId ? targetSpan.dataset.blockId : null;
    if (state.pinMode) {
      post({ type: "pin-drop", page: pg, nx: nx, ny: ny, blockId: blockId });
    } else {
      post({ type: "tap-page", page: pg, nx: nx, ny: ny, blockId: blockId });
    }
  });

  window.addEventListener("resize", function () {
    if (scroller.clientWidth !== state.lastScrollerWidth) {
      applyLayout(false, true);
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    try {
      new ResizeObserver(function () {
        if (scroller.clientWidth > 0 && scroller.clientWidth !== state.lastScrollerWidth) {
          applyLayout(false, true);
        }
      }).observe(scroller);
    } catch (e) {}
  }

  window.addEventListener("message", function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "init-pages") {
      initPages(msg);
    } else if (msg.type === "page-content") {
      var entry = state.pageMap[msg.page];
      if (!entry) return;
      if (Array.isArray(msg.boxes)) {
        entry.boxes = msg.boxes;
      }
      if (msg.imageUri) {
        entry.imgEl.src = msg.imageUri;
        entry.loadingEl.className = "loading-mask hidden";
        entry.loaded = true;
        clearTimeout(entry.retryTimer);
        entry.retryTimer = entry.attempts = 0;
        entry.exhausted = false;
        if (entry.page === state.currentPage) syncVisiblePages(false);
        buildPageTextLayer(entry);
        renderPageHighlights(entry);
      } else if (msg.errorText) {
        if (entry.loaded) return;
        entry.loadingEl.title = msg.errorText;
        entry.loadingEl.textContent = L.pageTpl.replace("__N__", String(entry.page)) + " · " + L.retry;
        entry.loadingEl.className = "loading-mask failed";
        clearTimeout(entry.retryTimer);
        entry.attempts++;
        entry.exhausted = entry.attempts > 3;
        if (!entry.exhausted) {
          entry.retryTimer = setTimeout(function() { retryPage(entry, false); }, [800, 2000, 4500][entry.attempts - 1]);
        }
      }
    } else if (msg.type === "update-overlays") {
      state.pinMode = Boolean(msg.pinMode);
      if (typeof msg.visualMode === "boolean") state.visualMode = msg.visualMode;
      if (typeof msg.boxMode === "boolean") {
        state.boxMode = msg.boxMode;
        if (!state.boxMode) clearCropBox();
      }
      syncModeBadges();
      if (Array.isArray(msg.pages)) {
        for (var j = 0; j < msg.pages.length; j++) {
          var ov = msg.pages[j];
          var target = state.pageMap[ov.page];
          if (!target) continue;
          target.pins = Array.isArray(ov.pins) ? ov.pins : [];
          target.comments = Array.isArray(ov.comments) ? ov.comments : [];
          renderPageOverlays(target);
        }
      }
      if (typeof msg.highlightPage === "number") {
        state.highlightPage = msg.highlightPage;
        state.highlightBlockIds = Array.isArray(msg.highlightBlockIds) ? msg.highlightBlockIds : [];
        state.highlightBoxes = Array.isArray(msg.highlightBoxes) ? msg.highlightBoxes : [];
        renderAllHighlights();
      }
    } else if (msg.type === "scroll-to-page") {
      scrollToPage(Number(msg.page || 1), msg.pin);
    } else if (msg.type === "set-zoom") {
      if (typeof msg.zoom === "number" && isFinite(msg.zoom)) {
        state.zoom = msg.zoom;
        applyLayout(Boolean(msg.center), true);
        if (state.boxMode) {
          post({ type: "viewport-changed" });
        }
      }
    } else if (msg.type === "set-pin-mode") {
      state.pinMode = Boolean(msg.pinMode);
      syncModeBadges();
    } else if (msg.type === "set-drawing") {
      document.body.classList.toggle("drawing", Boolean(msg.active));
    } else if (msg.type === "set-box-mode") {
      state.boxMode = Boolean(msg.boxMode);
      syncModeBadges();
      clearCropBox();
    } else if (msg.type === "center-crop-box") {
      state.boxMode = true;
      syncModeBadges();
      placeCropBoxInViewport();
    } else if (msg.type === "pick-point") {
      var bounds = scroller.getBoundingClientRect();
      var point = findAnchorUnderPoint(bounds.left + msg.rx*bounds.width,bounds.top + msg.ry*bounds.height);
      if (point && point.normX >= 0 && point.normY >= 0 && point.normX <= 1 && point.normY <= 1) {
        post({type:"picked-point",docKey:state.docKey,requestId:msg.requestId,page:point.page,x:point.normX,y:point.normY});
      } else post({type:"empty-box",docKey:state.docKey,requestId:msg.requestId});
    } else if (msg.type === "resolve-viewport-box") {
      resolveViewportBox(msg);
    } else if (msg.type === "pan-start") {
      stopPanMomentum();
    } else if (msg.type === "pan-by") {
      stopPanMomentum();
      var pdx = Number(msg.dx) || 0;
      var pdy = Number(msg.dy) || 0;
      if (pdx !== 0) {
        var maxSL = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        scroller.scrollLeft = Math.max(0, Math.min(maxSL, scroller.scrollLeft + pdx));
      }
      if (pdy !== 0) {
        var maxST = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = Math.max(0, Math.min(maxST, scroller.scrollTop + pdy));
      }
    } else if (msg.type === "pan-end") {
      stopPanMomentum();
      var mvx = Number(msg.vx) || 0;
      var mvy = Number(msg.vy) || 0;
      if (Math.hypot(mvx, mvy) >= 1.2) {
        (function stepMomentum() {
          mvx *= 0.92;
          mvy *= 0.92;
          if (Math.hypot(mvx, mvy) < 0.45) {
            panMomentumRaf = 0;
            return;
          }
          var mSL = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
          var mST = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          var prevSL = scroller.scrollLeft;
          var prevST = scroller.scrollTop;
          if (Math.abs(mvx) >= 0.25) {
            scroller.scrollLeft = Math.max(0, Math.min(mSL, prevSL + mvx));
          }
          if (Math.abs(mvy) >= 0.25) {
            scroller.scrollTop = Math.max(0, Math.min(mST, prevST + mvy));
          }
          if (scroller.scrollLeft === prevSL && scroller.scrollTop === prevST) {
            panMomentumRaf = 0;
            return;
          }
          panMomentumRaf = requestAnimationFrame(stepMomentum);
        })();
      }
    } else if (msg.type === "tap-at") {
      stopPanMomentum();
      var taRect = scroller.getBoundingClientRect();
      var taX = taRect.left + Math.max(0, Math.min(1, Number(msg.rx) || 0)) * taRect.width;
      var taY = taRect.top + Math.max(0, Math.min(1, Number(msg.ry) || 0)) * taRect.height;
      var taEl = document.elementFromPoint(taX, taY);
      var pinBtn = taEl && taEl.closest ? taEl.closest(".pin-dot, .comment-chip, .loading-mask.failed") : null;
      if (pinBtn) {
        pinBtn.click();
      }
    } else if (msg.type === "pinch-start") {
      stopPanMomentum();
      var psRect = scroller.getBoundingClientRect();
      var psRx = Math.max(0.05, Math.min(0.95, Number(msg.rx) || 0.5));
      var psRy = Math.max(0.05, Math.min(0.95, Number(msg.ry) || 0.5));
      var psMidX = psRx * psRect.width;
      var psMidY = psRy * psRect.height;
      pinch = {
        startDist: 100,
        startZoom: state.zoom,
        pendingZoom: state.zoom,
        curMidX: psMidX,
        curMidY: psMidY,
        localX: scroller.scrollLeft + psMidX - pagesCol.offsetLeft,
        localY: scroller.scrollTop + psMidY - pagesCol.offsetTop,
        anchor: findAnchorUnderPoint(psRect.left + psMidX, psRect.top + psMidY),
      };
    } else if (msg.type === "pinch-move") {
      if (pinch) {
        var pmRect = scroller.getBoundingClientRect();
        var pmMidX = Math.max(0.05, Math.min(0.95, Number(msg.rx) || 0.5)) * pmRect.width;
        var pmMidY = Math.max(0.05, Math.min(0.95, Number(msg.ry) || 0.5)) * pmRect.height;
        var pmRatio = Math.max(0.25, Math.min(4, Number(msg.ratio) || 1));
        var pmNextZ = Math.max(1, Math.min(4, Math.round(pinch.startZoom * pmRatio * 100) / 100));
        var pmScale = pmNextZ / state.zoom;
        var pmTx = pmMidX + scroller.scrollLeft - pagesCol.offsetLeft - pinch.localX * pmScale;
        var pmTy = pmMidY + scroller.scrollTop - pagesCol.offsetTop - pinch.localY * pmScale;
        pinch.curMidX = pmMidX;
        pinch.curMidY = pmMidY;
        pinch.pendingZoom = pmNextZ;
        pagesCol.style.transform = "translate3d(" + pmTx.toFixed(1) + "px," + pmTy.toFixed(1) + "px,0) scale(" + pmScale.toFixed(4) + ")";
      }
    } else if (msg.type === "pinch-end") {
      if (pinch) {
        var pe = pinch;
        pinch = null;
        lastPinchEndAt = Date.now();
        pagesCol.style.transform = "";
        if (isFinite(pe.pendingZoom) && Math.abs(pe.pendingZoom - state.zoom) > 0.02) {
          state.zoom = pe.pendingZoom;
          applyLayout(false, false);
          if (pe.anchor) {
            var peEntry = state.pageMap[pe.anchor.page];
            if (peEntry) {
              var peLeft = peEntry.cardEl.offsetLeft + pe.anchor.normX * peEntry.cardEl.offsetWidth - pe.curMidX;
              var peTop = peEntry.cardEl.offsetTop + pe.anchor.normY * peEntry.cardEl.offsetHeight - pe.curMidY;
              scroller.scrollLeft = state.zoom <= 1.02 ? 0 : Math.max(0, Math.min(Math.max(0, scroller.scrollWidth - scroller.clientWidth), Math.round(peLeft)));
              scroller.scrollTop = Math.max(0, Math.min(Math.max(0, scroller.scrollHeight - scroller.clientHeight), Math.round(peTop)));
            }
          }
          post({ type: "zoom-change", zoom: state.zoom });
        }
      }
    } else if (msg.type === "set-highlight") {
      state.highlightPage = Number(msg.page || state.currentPage);
      state.highlightBlockIds = Array.isArray(msg.blockIds) ? msg.blockIds : [];
      state.highlightBoxes = Array.isArray(msg.boxes) ? msg.boxes : [];
      renderAllHighlights();
    } else if (msg.type === "clear-selection") {
      state.hasFreeSelection = false;
      state.highlightPage = 0;
      state.highlightBlockIds = [];
      state.highlightBoxes = [];
      if (!state.boxMode) removeCropEl();
      renderAllHighlights();
      try { window.getSelection().removeAllRanges(); } catch (e) {}
    }
  });

  post({ type: "ready" });
})();
</script>
</body>
</html>`;
}

/**
 * Self-contained HTML for the Android/iOS "阅读" reflow Word reader.
 * Supports true native Android long-press free sentence selection (even across paragraphs!)
 * alongside quick single-tap paragraph actions and instant search filtering.
 */
export function buildMobileReadFrameHtml(
  theme: MobileFrameTheme,
  locale: UiLocale | string = "zh-CN",
): string {
  const norm = normalizeUiLocale(locale);
  const bg = escCssColor(theme.surface0, "#111315");
  const surface1 = escCssColor(theme.surface1, "#1c1f24");
  const surface2 = escCssColor(theme.surface2, "#262a31");
  const fg = escCssColor(theme.foreground, "#e5e7eb");
  const muted = escCssColor(theme.foregroundMuted, "#9ca3af");
  const border = escCssColor(theme.border, "#2f3540");
  const accent = escCssColor(theme.accent, "#2e7d32");
  const warn = escCssColor(theme.statusWarning, "#f59e0b");
  const ok = escCssColor(theme.statusSuccess, "#22c55e");
  const readLabels = {
    empty: tr(norm, "reader.noMatch"),
    pinTpl: tr(norm, "reader.pinBadge", { num: "__N__" }),
    comment: tr(norm, "reader.commentBadge"),
    edited: tr(norm, "reader.editedBadge"),
    math: tr(norm, "block.math"),
    image: tr(norm, "block.image"),
    emptyMediaTap: tr(norm, "block.emptyMediaTap"),
  };

  return `<!doctype html>
<html lang="${norm}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif;
    overflow: hidden;
  }
  #list {
    width: 100%;
    height: 100%;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 8px 0 28px 0;
    user-select: text;
    -webkit-user-select: text;
  }
  .blk {
    padding: 6px 14px;
    border-left: 3px solid transparent;
    transition: background 0.1s;
  }
  .blk.selected {
    background: ${surface1};
    border-left-color: ${accent};
  }
  .blk.has-ann { border-left-color: ${warn}; }
  .blk.has-edit { border-left-color: ${ok}; }
  .blk.has-comment { border-left-color: #2563eb; }
  .blk.table {
    margin: 3px 10px;
    padding: 7px 10px;
    background: ${surface1};
    border-radius: 6px;
    border-left: 2px solid ${border};
  }
  .blk.table.selected { border-left: 3px solid ${accent}; background: ${surface2}; }
  .blk-meta {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 2px;
    font-size: 10.5px;
    color: ${muted};
    user-select: none;
    -webkit-user-select: none;
  }
  .tag-ann { color: ${warn}; font-weight: 700; }
  .tag-comment { color: #60a5fa; font-weight: 600; }
  .tag-edit { color: ${ok}; font-weight: 600; }
  .blk-text {
    font-size: 15.5px;
    line-height: 1.62;
    word-break: break-word;
    white-space: pre-wrap;
  }
  .blk.h1 .blk-text { font-size: 18.5px; font-weight: 700; line-height: 1.45; margin-top: 8px; }
  .blk.h2 .blk-text { font-size: 16.5px; font-weight: 700; line-height: 1.48; margin-top: 6px; }
  .blk.h3 .blk-text { font-size: 15.5px; font-weight: 700; line-height: 1.5; margin-top: 4px; }
  .blk.table .blk-text { font-size: 13.5px; line-height: 1.52; }
  ::selection {
    background: rgba(37, 99, 235, 0.38);
    color: inherit;
  }
  #empty {
    padding: 32px 16px;
    text-align: center;
    color: ${muted};
    font-size: 13px;
    display: none;
  }
</style>
</head>
<body>
  <div id="list"></div>
  <div id="empty">${readLabels.empty}</div>
<script>
(function () {
  var RL = ${JSON.stringify(readLabels)};
  var listEl = document.getElementById("list");
  var emptyEl = document.getElementById("empty");
  var state = { blocks: [], filter: "", selectedBlockId: null, hasFreeSelection: false };

  function post(msg) {
    try { window.parent.postMessage(msg, "*"); } catch (e) {}
  }

  function render() {
    var tokens = (state.filter || "").trim().toLowerCase().split(/\\s+/).filter(Boolean);
    listEl.innerHTML = "";
    var frag = document.createDocumentFragment();
    var count = 0;
    for (var i = 0; i < state.blocks.length; i++) {
      var b = state.blocks[i];
      if (!b.text && !b.hasMath && !b.hasImage) continue;
      if (tokens.length > 0) {
        var hay = (b.id + " " + (b.tag || "") + " " + (b.text || "")).toLowerCase();
        var ok = true;
        for (var k = 0; k < tokens.length; k++) {
          if (hay.indexOf(tokens[k]) < 0) { ok = false; break; }
        }
        if (!ok) continue;
      }
      count++;
      var div = document.createElement("div");
      var cls = "blk";
      if (b.kind === "heading") cls += " h" + Math.min(3, Math.max(1, b.level || 3));
      if (b.kind === "table_cell") cls += " table";
      if (b.id === state.selectedBlockId) cls += " selected";
      else if (typeof b.annNum === "number") cls += " has-ann";
      else if (b.hasEdit) cls += " has-edit";
      else if (b.hasComment) cls += " has-comment";
      div.className = cls;
      div.dataset.blockId = b.id;

      if (b.kind === "table_cell" || typeof b.annNum === "number" || b.hasComment || b.hasEdit || b.hasMath || b.hasImage) {
        var meta = document.createElement("div");
        meta.className = "blk-meta";
        if (b.kind === "table_cell" && b.tag) {
          var s0 = document.createElement("span");
          s0.textContent = b.tag;
          meta.appendChild(s0);
        }
        if (typeof b.annNum === "number") {
          var s1 = document.createElement("span");
          s1.className = "tag-ann";
          s1.textContent = RL.pinTpl.replace("__N__", String(b.annNum));
          meta.appendChild(s1);
        }
        if (b.hasComment) {
          var s2 = document.createElement("span");
          s2.className = "tag-comment";
          s2.textContent = RL.comment;
          meta.appendChild(s2);
        }
        if (b.hasEdit) {
          var s3 = document.createElement("span");
          s3.className = "tag-edit";
          s3.textContent = RL.edited;
          meta.appendChild(s3);
        }
        if (b.hasMath) {
          var s4 = document.createElement("span");
          s4.textContent = RL.math;
          meta.appendChild(s4);
        }
        if (b.hasImage) {
          var s5 = document.createElement("span");
          s5.textContent = RL.image;
          meta.appendChild(s5);
        }
        div.appendChild(meta);
      }

      var txt = document.createElement("div");
      txt.className = "blk-text";
      txt.textContent = b.text || RL.emptyMediaTap;
      div.appendChild(txt);
      frag.appendChild(div);
    }
    listEl.appendChild(frag);
    emptyEl.style.display = count === 0 ? "block" : "none";
  }

  var selTimer = null;
  var lastSelAt = 0;
  function collectSelection() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (state.hasFreeSelection) {
        state.hasFreeSelection = false;
        post({ type: "clear-selection" });
      }
      return;
    }
    var txt = sel.toString().replace(/\\r/g, "").replace(/\\n{2,}/g, "\\n").trim();
    if (!txt) return;
    var range = sel.getRangeAt(0);
    var blockIds = [];
    var seen = {};
    var els = listEl.children;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var bid = el.dataset.blockId;
      if (!bid || seen[bid]) continue;
      try {
        if (range.intersectsNode(el)) {
          seen[bid] = true;
          blockIds.push(bid);
        }
      } catch (e) {}
    }
    state.hasFreeSelection = true;
    lastSelAt = Date.now();
    post({ type: "free-selection", selectedText: txt, blockIds: blockIds });
  }

  document.addEventListener("selectionchange", function () {
    if (selTimer) clearTimeout(selTimer);
    selTimer = setTimeout(collectSelection, 75);
  });

  listEl.addEventListener("click", function (e) {
    if (Date.now() - lastSelAt < 250) return;
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    var node = e.target;
    while (node && node !== listEl) {
      if (node.dataset && node.dataset.blockId) {
        post({ type: "tap-block", blockId: node.dataset.blockId });
        return;
      }
      node = node.parentNode;
    }
  });

  window.addEventListener("message", function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "render-blocks") {
      state.blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
      state.filter = typeof msg.filter === "string" ? msg.filter : "";
      state.selectedBlockId = msg.selectedBlockId || null;
      render();
    } else if (msg.type === "set-filter") {
      state.filter = typeof msg.filter === "string" ? msg.filter : "";
      render();
    } else if (msg.type === "set-selected") {
      state.selectedBlockId = msg.blockId || null;
      var els = listEl.children;
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.dataset.blockId === state.selectedBlockId) el.classList.add("selected");
        else el.classList.remove("selected");
      }
    } else if (msg.type === "clear-selection") {
      state.hasFreeSelection = false;
      try { window.getSelection().removeAllRanges(); } catch (e) {}
    }
  });

  post({ type: "ready" });
})();
</script>
</body>
</html>`;
}
