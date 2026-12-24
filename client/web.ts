import { Linking, Platform } from "react-native";
import type {
  Annotation,
  AnnotationStatus,
  ChatImageAttachment,
  ChatMediaPayload,
  ChatUploadedFileAttachment,
  DocBlock,
  DocSummary,
  DocumentDetail,
  EditorMode,
  EngineStatus,
  FontSyncStatus,
  LastAgentPatch,
  PageBox,
  RenderedPage,
  UserEditRecord,
} from "../shared/types";
import {
  type BlockLocationInfo,
  buildBlockPageIndex,
  extractSearchSnippets,
  filterLocateBlocks,
  formatBlockShortTag,
  matchTextToBlock,
} from "../shared/block-locate";
import {
  type DocCategoryFilter,
  docPendingCount,
  formatDocTypeBadge,
  formatExactDateTime,
  formatFileSize,
  formatModifiedDateTime,
  formatRelativeTime,
  groupDocsByFolder,
  groupDocsByRecency,
  isTempOrBackupDoc,
  matchesDocCategory,
  matchesDocQuery,
} from "../shared/doc-organize";
import {
  isChineseLocale,
  type MessageKey,
  normalizeUiLocale,
  tr,
  type UiLocale,
} from "../shared/i18n";
import {
  isAiNativeComment,
  isAnnotationOpen,
  isHtmlExt,
  isImageExt,
  isOfficeExt,
  isSlideExt,
  isVisualMediaExt,
  matchRegionToNativeElements,
  projectAnnotationOnPage,
  resolveAnnotationPage,
  sortAnnotationsForDisplay,
  stripAiCommentPrefix,
} from "../shared/types";
import {
  clampSlidePage,
  classifySlideshowTapZone,
  collectSlideSpeakerNotes,
  computePrefetchSlidePages,
  computeSlideFitRect,
} from "../shared/slideshow";
import { extractOriginHost, normalizeOrigin, probeFastestBridgeOrigin } from "../shared/bridge-probe";
import type { AgentOption } from "./agents";

// Minimal DOM declarations so this plugin typechecks cleanly without adding "DOM" to tsconfig lib.
interface MinimalCSSStyle {
  display: string;
  width: string;
  height: string;
  minHeight: string;
  aspectRatio: string;
  left: string;
  top: string;
  right: string;
  bottom: string;
  gap: string;
  marginTop: string;
  justifyContent: string;
  alignItems?: string;
  flexWrap?: string;
  maxHeight?: string;
  overflowY?: string;
  whiteSpace: string;
  lineHeight: string;
  fontSize: string;
  transform?: string;
  cursor: string;
  pointerEvents?: string;
  setProperty?(name: string, value: string): void;
}
interface MinimalRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}
interface MinimalFileLike {
  name: string;
  size: number;
  type?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}
interface MinimalEvent {
  type: string;
  target: unknown;
  currentTarget: unknown;
  clientX: number;
  clientY: number;
  deltaY?: number;
  button?: number;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  data?: unknown;
  clipboardData?: {
    items?: ArrayLike<{ kind?: string; type?: string; getAsFile?(): MinimalFileLike | null }>;
    files?: ArrayLike<MinimalFileLike>;
  } | null;
  dataTransfer?: {
    files?: ArrayLike<MinimalFileLike>;
  } | null;
  preventDefault(): void;
  stopPropagation(): void;
}
interface MinimalElement {
  tagName: string;
  className: string;
  id: string;
  textContent: string | null;
  innerHTML: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  src: string;
  title: string;
  type: string;
  accept: string;
  multiple: boolean;
  files?: ArrayLike<MinimalFileLike> | null;
  placeholder: string;
  click?(): void;
  style: MinimalCSSStyle;
  dataset: Record<string, string | undefined>;
  children: ArrayLike<MinimalElement>;
  firstChild: MinimalElement | null;
  parentElement: MinimalElement | null;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  appendChild<T extends MinimalElement>(node: T): T;
  remove(): void;
  focus(): void;
  select?(): void;
  scrollIntoView?(opts?: { behavior?: string; block?: string }): void;
  getBoundingClientRect(): MinimalRect;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, fn: (e: MinimalEvent) => void): void;
  removeEventListener(type: string, fn: (e: MinimalEvent) => void): void;
  querySelector(sel: string): MinimalElement | null;
  querySelectorAll?(sel: string): ArrayLike<MinimalElement>;
  requestFullscreen?(): Promise<void> | void;
  classList?: {
    add(...tokens: string[]): void;
    remove(...tokens: string[]): void;
    contains?(token: string): boolean;
  };
  contentWindow?: {
    postMessage(message: unknown, targetOrigin: string): void;
  } | null;
}
interface MinimalDocument {
  createElement(tag: string): MinimalElement;
  head: MinimalElement;
  getElementById(id: string): MinimalElement | null;
  activeElement?: MinimalElement | null;
  fullscreenElement?: MinimalElement | null;
  exitFullscreen?(): Promise<void> | void;
}
interface MinimalRange {
  intersectsNode?(node: MinimalElement): boolean;
  getBoundingClientRect(): MinimalRect;
  getClientRects?(): ArrayLike<MinimalRect>;
}
interface MinimalSelection {
  isCollapsed: boolean;
  rangeCount: number;
  toString(): string;
  getRangeAt(index: number): MinimalRange;
  removeAllRanges(): void;
}
interface MinimalWindow {
  open(url: string, target: string, features: string): unknown;
  location?: { hostname?: string };
  getSelection?(): MinimalSelection | null;
  addEventListener(type: string, fn: (e: MinimalEvent) => void): void;
  removeEventListener(type: string, fn: (e: MinimalEvent) => void): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}
interface MinimalNavigator {
  clipboard?: { writeText(text: string): Promise<void> };
}

interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
interface MinimalResizeObserver {
  observe(target: MinimalElement): void;
  disconnect(): void;
}
declare const document: MinimalDocument;
declare const window: MinimalWindow;
declare const navigator: MinimalNavigator;
declare const localStorage: MinimalStorage | undefined;
declare const ResizeObserver: (new (cb: () => void) => MinimalResizeObserver) | undefined;
declare function fetch(
  url: string,
  init?: { cache?: string; signal?: AbortSignal },
): Promise<{ ok: boolean; json(): Promise<unknown> }>;

const BRIDGE_CACHE_STORAGE_KEY = "dark-doc-editor:v1:bridgeOrigin";
const BRIDGE_CACHE_FRESH_MS = 5 * 60_000;

interface CachedBridgeEntry {
  bridgeId: string;
  origin: string;
  host: string | null;
  verifiedAt: number;
}

let sharedBridgeCache: CachedBridgeEntry | null = null;

function readPersistedBridgeCache(): CachedBridgeEntry | null {
  if (sharedBridgeCache) return sharedBridgeCache;
  try {
    const raw = localStorage?.getItem(BRIDGE_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedBridgeEntry>;
    if (typeof parsed.origin === "string" && parsed.origin) {
      sharedBridgeCache = {
        bridgeId: typeof parsed.bridgeId === "string" ? parsed.bridgeId : "",
        origin: normalizeOrigin(parsed.origin),
        host: typeof parsed.host === "string" ? parsed.host : extractOriginHost(parsed.origin),
        verifiedAt: typeof parsed.verifiedAt === "number" ? parsed.verifiedAt : 0,
      };
      return sharedBridgeCache;
    }
  } catch {
    // ignore storage parse error
  }
  return null;
}

function writePersistedBridgeCache(bridgeId: string, origin: string): void {
  const norm = normalizeOrigin(origin);
  sharedBridgeCache = {
    bridgeId,
    origin: norm,
    host: extractOriginHost(norm),
    verifiedAt: Date.now(),
  };
  try {
    localStorage?.setItem(BRIDGE_CACHE_STORAGE_KEY, JSON.stringify(sharedBridgeCache));
  } catch {
    // ignore storage write error
  }
}

function clearPersistedBridgeCache(expectedOrigin?: string | null): void {
  if (expectedOrigin && sharedBridgeCache && sharedBridgeCache.origin !== normalizeOrigin(expectedOrigin)) {
    return;
  }
  sharedBridgeCache = null;
  try {
    localStorage?.setItem(BRIDGE_CACHE_STORAGE_KEY, "");
  } catch {
    // ignore
  }
}

function isDarkHexColor(hex: string): boolean {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  let raw = m[1]!;
  if (raw.length === 3) raw = raw[0]! + raw[0]! + raw[1]! + raw[1]! + raw[2]! + raw[2]!;
  const r = Number.parseInt(raw.slice(0, 2), 16);
  const g = Number.parseInt(raw.slice(2, 4), 16);
  const b = Number.parseInt(raw.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

export async function openExternal(url: string): Promise<void> {
  if (Platform.OS === "web") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await Linking.openURL(url);
}

export interface WebThemeColors {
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

export interface DocEditorApi {
  getEngineStatus(): Promise<EngineStatus>;
  listDocuments(): Promise<{ documents: DocSummary[]; version: string }>;
  getDocument(
    relPath: string,
    opts?: { renderPages?: boolean; includeOnlyoffice?: boolean; darkTheme?: boolean; darkPaper?: boolean },
  ): Promise<DocumentDetail>;
  getDocumentVersion(relPath: string): Promise<{
    version: string;
    mtimeMs: number;
    openAnnotations: number;
    pendingUserEdits: number;
    nativeComments: number;
    lastAgentPatch?: LastAgentPatch | null;
    lastOnlyOfficeSessionKey?: string | null;
    lastStaleConflict?: {
      at: number;
      status: number;
      snapshotPath: string;
      droppedComments: string[];
      hadTextChanges: boolean;
    } | null;
  }>;
  getPageImage?(
    relPath: string,
    page: number,
  ): Promise<{ page: number; width: number; height: number; mimeType: string; base64: string }>;
  addAnnotation(
    relPath: string,
    input: {
      page: number;
      x: number;
      y: number;
      w?: number;
      h?: number;
      htmlHash?: string;
      htmlPageSig?: string;
      coordSpace?: "viewport" | "stage" | "element" | "element_box";
      anchorSelector?: string;
      anchorTargets?: string[];
      anchorText?: string;
      timingStep?: number;
      scrollRatio?: number;
      blockId: string | null;
      quote: string;
      body: string;
    },
  ): Promise<Annotation>;
  updateAnnotation(
    relPath: string,
    id: string,
    patch: { body?: string; status?: AnnotationStatus; resolution?: string },
  ): Promise<Annotation>;
  deleteAnnotation(relPath: string, id: string): Promise<void>;
  editBlockText(
    relPath: string,
    blockId: string,
    newText: string,
    expectedVersion?: string,
  ): Promise<{ version: string; edit: UserEditRecord | null }>;
  convertToDocx(relPath: string): Promise<{ newRelPath: string }>;
  prepareFeedback(
    relPath: string,
    opts: {
      annotationIds?: string[];
      nativeCommentIds?: string[];
      userEditIds?: string[];
      includeNativeComments?: boolean;
      includeTrackedChanges?: boolean;
      includeUserEdits?: boolean;
      extraInstruction?: string;
      markSent?: boolean;
    },
  ): Promise<{
    prompt: string;
    counts: { annotations: number; nativeComments: number; trackedChanges: number; userEdits: number };
  }>;
  dispatchBlockEdit?(
    relPath: string,
    opts: {
      blockId: string | null;
      page?: number;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      htmlHash?: string;
      htmlPageSig?: string;
      coordSpace?: "viewport" | "stage" | "element" | "element_box";
      anchorSelector?: string;
      anchorTargets?: string[];
      anchorText?: string;
      timingStep?: number;
      scrollRatio?: number;
      selectedText?: string;
      paragraphText?: string;
      prevText?: string;
      nextText?: string;
      selectorHint?: string;
      instruction: string;
      targetAgentId?: string;
      targetAgentTitle?: string;
      recordAnnotation?: boolean;
      intent?: "edit" | "ask";
    },
  ): Promise<{
    prompt: string;
    resolvedBlockId: string | null;
    annotation: Annotation | null;
  }>;
  setNativeCommentsResolved?(
    relPath: string,
    ids: string[],
    resolved: boolean,
    resolution?: string,
  ): Promise<void>;
  clearAcknowledgedEdits(relPath: string, opts?: { includeAll?: boolean; ids?: string[] }): Promise<void>;
  clearResolvedAnnotations?(relPath: string): Promise<void>;
  forceSaveOnlyoffice(relPath: string, sessionKey: string): Promise<{ ok: boolean; message: string }>;
  getFontSyncStatus?(relPath?: string): Promise<FontSyncStatus>;
  uploadFontFile?(fileName: string, base64: string): Promise<{ savedPath: string; size: number }>;
  uploadChatAttachment?(
    fileName: string,
    mimeType: string,
    base64: string,
  ): Promise<{ id: string; fileName: string; mimeType: string; size: number; path: string; relPath: string }>;
  syncFonts?(): Promise<{
    ok: boolean;
    hostCacheRefreshed: boolean;
    onlyofficeSynced: boolean;
    needsSudo: boolean;
    command: string;
    message: string;
  }>;
  getWorkspaceSession?(): Promise<{
    lastRelPath: string | null;
    lastAgentId?: string | null;
    docs: Record<
      string,
      {
        page?: number;
        scrollRatio?: number;
        scrollTop?: number;
        zoom?: number;
        htmlHash?: string;
        blockId?: string;
        updatedAt: number;
      }
    >;
    updatedAt: number;
  }>;
  saveWorkspaceSession?(patch: {
    lastRelPath?: string | null;
    lastAgentId?: string | null;
    docPath?: string;
    docPos?: {
      page?: number;
      scrollRatio?: number;
      scrollTop?: number;
      zoom?: number;
      htmlHash?: string;
      blockId?: string;
    };
  }): Promise<void>;
  listAgents(): Promise<AgentOption[]>;
  sendToAgent(text: string, targetAgentId?: string, media?: ChatMediaPayload): Promise<void>;
  openAgent?(agentId: string): void;
  openSettings?(): void;
}

export interface ChatViewportState {
  visible: boolean;
  agentId: string | null;
  left: number;
  top: number;
  width: number;
  height: number;
  hideComposer?: boolean;
}

export interface DocEditorMountOptions {
  host: unknown;
  api: DocEditorApi;
  theme: WebThemeColors;
  locale?: UiLocale;
  initialRelPath: string | null;
  initialAgentId?: string | null;
  lockedRelPath?: string | null;
  initialDarkPaper?: boolean;
  onRelPathChange?: (relPath: string | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onChatViewportChange?: (viewport: ChatViewportState) => void;
  onInsertToNativeComposer?: (text: string) => boolean;
}

export interface DocEditorHandle {
  setTheme(colors: WebThemeColors): void;
  setLocale?(locale: UiLocale): void;
  setAgentStatus(status: string | null): void;
  selectDocument(relPath: string): void;
  destroy(): void;
}

type SideTab = "chat" | "notes" | "edits" | "outline";
type ComposerMode = "edit" | "ask";
type PickerView = "recent" | "folder" | "pending";

const STYLE_ID = "paseo-dark-doc-editor-styles";

const EDITOR_CSS = `
.dde-root {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: var(--dde-bg);
  color: var(--dde-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  overflow: hidden;
  user-select: none;
}
.dde-root * { box-sizing: border-box; }
.dde-root button, .dde-root select, .dde-root input, .dde-root textarea { font-family: inherit; }
.dde-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--dde-surface);
  border-bottom: 1px solid var(--dde-border);
  flex-wrap: wrap;
  z-index: 20;
}
.dde-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  background: var(--dde-bg);
  border: 1px solid var(--dde-border);
  border-radius: 7px;
  padding: 2px;
}
.dde-select {
  background: var(--dde-bg);
  color: var(--dde-fg);
  border: 1px solid var(--dde-border);
  border-radius: 6px;
  height: 28px;
  padding: 0 8px;
  font-size: 12.5px;
  max-width: 240px;
  outline: none;
  cursor: pointer;
}
.dde-select:hover, .dde-select:focus { border-color: var(--dde-accent); }
.dde-select option {
  background: var(--dde-surface);
  color: var(--dde-fg);
}
.dde-picker-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  max-width: 280px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--dde-border);
  background: var(--dde-bg);
  color: var(--dde-fg);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.dde-picker-trigger:hover, .dde-picker-trigger.open {
  border-color: var(--dde-accent);
  background: var(--dde-surface2);
}
.dde-picker-trigger-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dde-picker-trigger-kbd {
  font-size: 10px;
  font-weight: 500;
  color: var(--dde-muted);
  background: var(--dde-surface2);
  border: 1px solid var(--dde-border);
  border-radius: 4px;
  padding: 0 4px;
}
.dde-picker-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.25);
  z-index: 48;
  display: flex;
  justify-content: flex-start;
  align-items: flex-start;
  padding: 46px 12px 12px;
}
.dde-picker-panel {
  width: min(600px, calc(100% - 12px));
  max-height: min(74%, 620px);
  background: var(--dde-surface);
  color: var(--dde-fg);
  border: 1px solid var(--dde-border);
  border-radius: 11px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.22);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  user-select: text;
}
.dde-picker-top {
  padding: 10px 10px 8px;
  border-bottom: 1px solid var(--dde-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dde-picker-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dde-picker-search-row .dde-input {
  flex: 1;
}
.dde-picker-filters {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.dde-picker-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dde-picker-group {
  font-size: 11px;
  font-weight: 600;
  color: var(--dde-muted);
  padding: 8px 8px 4px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dde-picker-folder-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  margin-top: 4px;
  border: none;
  border-radius: 6px;
  background: var(--dde-surface2);
  color: var(--dde-fg);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.dde-picker-folder-btn:hover { filter: brightness(0.97); }
.dde-picker-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px solid transparent;
  cursor: pointer;
  background: transparent;
}
.dde-picker-row:hover, .dde-picker-row.kbd-active {
  background: var(--dde-surface2);
}
.dde-picker-row.current {
  background: color-mix(in srgb, var(--dde-accent) 12%, var(--dde-surface));
  border-color: color-mix(in srgb, var(--dde-accent) 42%, var(--dde-border));
}
.dde-picker-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dde-picker-row-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dde-ext-badge {
  flex-shrink: 0;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--dde-accent);
  color: var(--dde-accent);
  background: color-mix(in srgb, var(--dde-accent) 10%, var(--dde-surface));
}
.dde-ext-badge.slide {
  border-color: var(--dde-warning);
  color: var(--dde-warning);
  background: color-mix(in srgb, var(--dde-warning) 12%, var(--dde-surface));
}
.dde-ext-badge.html {
  border-color: var(--dde-success);
  color: var(--dde-success);
  background: color-mix(in srgb, var(--dde-success) 12%, var(--dde-surface));
}
.dde-ext-badge.image {
  border-color: #a855f7;
  color: #a855f7;
  background: color-mix(in srgb, #a855f7 12%, var(--dde-surface));
}
.dde-picker-row-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dde-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dde-picker-row-sub {
  font-size: 11px;
  color: var(--dde-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dde-picker-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--dde-muted);
}
.dde-star-btn {
  border: none;
  background: transparent;
  color: var(--dde-muted);
  cursor: pointer;
  font-size: 14px;
  padding: 2px 4px;
  border-radius: 4px;
  line-height: 1;
}
.dde-star-btn:hover { background: var(--dde-surface2); color: var(--dde-warning); }
.dde-star-btn.pinned { color: var(--dde-warning); }
.dde-picker-foot {
  padding: 6px 12px;
  border-top: 1px solid var(--dde-border);
  font-size: 11px;
  color: var(--dde-muted);
  display: flex;
  justify-content: space-between;
}
.dde-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dde-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, border-color 0.12s, opacity 0.12s;
}
.dde-btn:hover:not(:disabled) { background: var(--dde-surface2); }
.dde-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.dde-btn.active {
  background: color-mix(in srgb, var(--dde-accent) 14%, var(--dde-surface));
  border-color: color-mix(in srgb, var(--dde-accent) 45%, var(--dde-border));
  color: var(--dde-accent);
  font-weight: 600;
}
.dde-btn.primary {
  height: 28px;
  background: var(--dde-accent);
  color: var(--dde-accent-fg);
  border-color: var(--dde-accent);
  font-weight: 600;
}
.dde-btn.primary:hover:not(:disabled) { filter: brightness(1.06); }
.dde-btn.ask-primary {
  height: 28px;
  background: #2563eb;
  color: #ffffff;
  border-color: #2563eb;
  font-weight: 600;
}
.dde-btn.ask-primary:hover:not(:disabled) { filter: brightness(1.08); }
.dde-btn.subtle {
  height: 28px;
  border-color: var(--dde-border);
  background: var(--dde-bg);
  color: var(--dde-fg);
}
.dde-btn.subtle:hover:not(:disabled) { background: var(--dde-surface2); }
.dde-btn.subtle.active {
  background: color-mix(in srgb, var(--dde-accent) 14%, var(--dde-surface));
  border-color: color-mix(in srgb, var(--dde-accent) 50%, var(--dde-border));
  color: var(--dde-accent);
}
.dde-btn.danger { color: var(--dde-danger); }
.dde-btn.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dde-danger) 12%, transparent);
}
.dde-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.dde-dot.online { background: var(--dde-success); box-shadow: 0 0 5px var(--dde-success); }
.dde-dot.offline { background: var(--dde-muted); opacity: 0.65; }
.dde-spacer { flex: 1; min-width: 8px; }
.dde-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: color-mix(in srgb, var(--dde-accent-fg) 22%, transparent);
  color: var(--dde-accent-fg);
}
.dde-main {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
  position: relative;
}
.dde-stage {
  flex: 1;
  min-width: 0;
  position: relative;
  overflow: auto;
  background: var(--dde-surface2);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 26px 24px 80px;
  gap: 26px;
}
.dde-stage.oo-mode {
  padding: 0;
  overflow: hidden;
  background: var(--dde-bg);
}
.dde-stage.slideshow-mode {
  padding: 0;
  overflow: hidden;
  background: #060911;
  justify-content: center;
  align-items: center;
}
.dde-slideshow-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  user-select: none;
  background: #060911;
}
.dde-slideshow-frame {
  position: relative;
  background: #ffffff;
  border-radius: 6px;
  overflow: hidden;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.65);
  flex-shrink: 0;
}
.dde-slideshow-img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
}
.dde-slideshow-hud-top {
  position: absolute;
  top: 12px;
  left: 14px;
  right: 14px;
  z-index: 22;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  pointer-events: none;
}
.dde-slideshow-hud-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  pointer-events: auto;
}
.dde-slideshow-pill {
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(15, 23, 42, 0.82);
  color: #f8fafc;
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.dde-slideshow-pill:hover:not(:disabled) {
  background: rgba(30, 41, 59, 0.94);
}
.dde-slideshow-pill:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}
.dde-slideshow-pill.active {
  background: var(--dde-accent);
  border-color: var(--dde-accent);
  color: var(--dde-accent-fg);
}
.dde-slideshow-hud-bottom {
  position: absolute;
  left: 18px;
  right: 18px;
  bottom: 14px;
  z-index: 22;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.84);
  border: 1px solid rgba(255, 255, 255, 0.18);
  max-width: 720px;
  margin: 0 auto;
}
.dde-slideshow-rail {
  flex: 1;
  height: 18px;
  display: flex;
  align-items: center;
  cursor: pointer;
}
.dde-slideshow-track {
  width: 100%;
  height: 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.22);
  overflow: hidden;
}
.dde-slideshow-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--dde-accent);
  transition: width 0.14s ease;
}
.dde-slideshow-notes {
  position: absolute;
  left: 18px;
  right: 18px;
  bottom: 66px;
  z-index: 21;
  max-width: 720px;
  max-height: 170px;
  margin: 0 auto;
  overflow: auto;
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #e2e8f0;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
}
.dde-oo-frame {
  width: 100%;
  height: 100%;
  border: none;
  background: var(--dde-bg);
}
.dde-oo-frame.staging {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  z-index: 2;
}
.dde-page-card {
  position: relative;
  background: #ffffff;
  border-radius: 4px;
  box-shadow: 0 4px 18px rgba(15, 23, 42, 0.14), 0 0 0 1px var(--dde-border);
  flex-shrink: 0;
  overflow: visible;
}
.dde-page-label {
  position: absolute;
  top: -20px;
  left: 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--dde-muted);
}
.dde-page-img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 4px;
  pointer-events: none;
}
.dde-page-img.dark-paper {
  filter: invert(0.89) hue-rotate(180deg) contrast(0.95);
}
.dde-page-overlay {
  position: absolute;
  inset: 0;
  border-radius: 4px;
  cursor: default;
}
.dde-pin-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 6;
}
.dde-pin-layer > * { pointer-events: auto; }
.dde-pin-layer > .dde-block-highlight,
.dde-pin-layer > .dde-active-sel-rect,
.dde-pin-layer > .dde-pending-rect,
.dde-pin-layer > .dde-pending-subrect,
.dde-pin-layer > .dde-pending-pin {
  pointer-events: none;
}
.dde-popover {
  position: absolute;
  z-index: 45;
  width: 310px;
  max-width: calc(100% - 24px);
  background: var(--dde-surface);
  color: var(--dde-fg);
  border: 1px solid color-mix(in srgb, var(--dde-accent) 45%, var(--dde-border));
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.22);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  user-select: text;
}
.dde-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--dde-fg);
}
.dde-popover-tip {
  font-size: 11px;
  color: var(--dde-muted);
}
.dde-page-overlay {
  position: absolute;
  inset: 0;
  border-radius: 4px;
  cursor: default;
  user-select: text;
  -webkit-user-select: text;
}
.dde-page-overlay.pin-mode,
.dde-page-overlay.pin-mode .dde-box-hit,
.dde-page-overlay.box-mode,
.dde-page-overlay.box-mode .dde-box-hit {
  cursor: crosshair;
  user-select: none;
  -webkit-user-select: none;
}
.dde-page-overlay.visual-browse,
.dde-page-overlay.visual-browse .dde-box-hit {
  cursor: default;
  user-select: none;
  -webkit-user-select: none;
}
.dde-iframe-box-overlay {
  position: absolute;
  inset: 0;
  z-index: 26;
  cursor: crosshair;
  background: rgba(15, 23, 42, 0.04);
  user-select: none;
  -webkit-user-select: none;
}
.dde-iframe-box-banner {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 28;
  padding: 5px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dde-surface) 95%, transparent);
  border: 1px solid var(--dde-accent);
  color: var(--dde-fg);
  font-size: 11.5px;
  font-weight: 600;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
  pointer-events: none;
  white-space: nowrap;
}
.dde-iframe-box-rect {
  position: absolute;
  border: 2px solid var(--dde-accent);
  background: color-mix(in srgb, var(--dde-accent) 14%, transparent);
  border-radius: 4px;
  pointer-events: none;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.45) inset;
}
.dde-sel-pill {
  position: absolute;
  z-index: 42;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  background: var(--dde-surface);
  color: var(--dde-fg);
  border: 1px solid color-mix(in srgb, var(--dde-accent) 45%, var(--dde-border));
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22);
  user-select: none;
}
.dde-sel-pill .dde-btn {
  height: 24px;
  padding: 0 8px;
  font-size: 11.5px;
}
.dde-box-hit {
  position: absolute;
  border-radius: 2px;
  overflow: visible;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
  transition: background 0.08s, outline 0.08s;
}
.dde-text-span {
  position: absolute;
  left: 0;
  top: 0;
  white-space: pre;
  font-size: 16px;
  line-height: 1;
  color: rgba(0, 0, 0, 0.01);
  transform-origin: 0 0;
  margin: 0;
  padding: 0;
}
.dde-page-overlay ::selection,
.dde-text-span::selection {
  background: rgba(59, 130, 246, 0.28);
  color: rgba(0, 0, 0, 0.01);
}
.dde-box-hit:hover {
  background: color-mix(in srgb, var(--dde-accent) 16%, transparent);
  outline: 1px solid color-mix(in srgb, var(--dde-accent) 55%, transparent);
}
.dde-box-hit.editable:hover,
.dde-box-hit.block-hover {
  background: color-mix(in srgb, var(--dde-accent) 18%, transparent);
  outline: 1px dashed color-mix(in srgb, var(--dde-accent) 70%, transparent);
}
.dde-box-hit.marquee-hit {
  background: rgba(37, 99, 235, 0.30);
  box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.58);
  outline: none;
  border-radius: 2px;
}
@keyframes dde-locate-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dde-accent) 55%, transparent); }
  70% { box-shadow: 0 0 0 8px color-mix(in srgb, var(--dde-accent) 0%, transparent); }
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dde-accent) 0%, transparent); }
}
.dde-block-highlight {
  position: absolute;
  border: 2px solid var(--dde-accent);
  background: color-mix(in srgb, var(--dde-accent) 18%, transparent);
  border-radius: 4px;
  pointer-events: none;
  z-index: 4;
  animation: dde-locate-pulse 1.3s ease-out 2;
}
.dde-active-sel-rect {
  position: absolute;
  background: rgba(37, 99, 235, 0.28);
  box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.52);
  border-radius: 2px;
  pointer-events: none;
  z-index: 4;
}
.dde-active-sel-rect.region {
  background: rgba(37, 99, 235, 0.18);
  border: 2px solid rgba(37, 99, 235, 0.85);
  box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.25);
  border-radius: 3px;
}
.dde-card.located {
  border-color: var(--dde-accent);
  background: color-mix(in srgb, var(--dde-accent) 9%, var(--dde-bg));
}
.dde-mark {
  background: color-mix(in srgb, var(--dde-warning) 35%, transparent);
  color: var(--dde-fg);
  border-radius: 2px;
  padding: 0 2px;
}
.dde-outline-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.dde-target-box {
  background: color-mix(in srgb, var(--dde-accent) 9%, var(--dde-bg));
  border: 1px solid color-mix(in srgb, var(--dde-accent) 36%, var(--dde-border));
  border-left: 3px solid var(--dde-accent);
  border-radius: 6px;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dde-target-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--dde-accent);
}
.dde-target-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.dde-target-close {
  border: none;
  background: transparent;
  color: var(--dde-muted);
  cursor: pointer;
  padding: 0 4px;
  font-size: 12px;
  line-height: 1.2;
  border-radius: 4px;
}
.dde-target-close:hover {
  color: var(--dde-fg);
  background: var(--dde-surface2);
}
.dde-target-quote {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--dde-fg);
  max-height: 54px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
  cursor: pointer;
}
.dde-toast-link {
  margin-left: 10px;
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--dde-bg) 40%, transparent);
  background: color-mix(in srgb, var(--dde-bg) 16%, transparent);
  color: var(--dde-bg);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.dde-toast-link:hover { filter: brightness(1.1); }
.dde-drag-rect {
  position: absolute;
  border: 1.5px dashed rgba(37, 99, 235, 0.82);
  background: rgba(59, 130, 246, 0.08);
  border-radius: 3px;
  pointer-events: none;
  z-index: 9;
}
.dde-pending-rect {
  position: absolute;
  border: 2px solid var(--dde-warning);
  background: color-mix(in srgb, var(--dde-warning) 24%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dde-warning) 22%, transparent);
  border-radius: 3px;
  pointer-events: none;
  z-index: 5;
}
.dde-pending-subrect {
  position: absolute;
  background: color-mix(in srgb, var(--dde-warning) 24%, transparent);
  border-bottom: 1.5px solid color-mix(in srgb, var(--dde-warning) 80%, transparent);
  border-radius: 2px;
  pointer-events: none;
  z-index: 4;
}
@keyframes dde-pending-pin-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dde-warning) 60%, transparent); }
  70% { box-shadow: 0 0 0 9px color-mix(in srgb, var(--dde-warning) 0%, transparent); }
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dde-warning) 0%, transparent); }
}
.dde-pending-pin {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--dde-warning);
  color: #111827;
  font-size: 13px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid #ffffff;
  z-index: 6;
  pointer-events: none;
  animation: dde-pending-pin-pulse 1.3s ease-out infinite;
}
.dde-ann-rect {
  position: absolute;
  border: 2px solid var(--dde-warning);
  background: color-mix(in srgb, var(--dde-warning) 14%, transparent);
  border-radius: 3px;
  cursor: pointer;
}
.dde-ann-rect.sent {
  border-color: var(--dde-accent);
  background: color-mix(in srgb, var(--dde-accent) 14%, transparent);
}
.dde-ann-rect.resolved {
  border-color: var(--dde-success);
  background: color-mix(in srgb, var(--dde-success) 10%, transparent);
}
.dde-ann-rect.highlight {
  border-width: 2.5px;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dde-warning) 30%, transparent);
}
.dde-pin {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--dde-warning);
  color: #111827;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid #ffffff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
  cursor: pointer;
  z-index: 5;
  transition: transform 0.12s;
}
.dde-pin:hover { transform: translate(-50%, -50%) scale(1.15); }
.dde-pin.sent { background: var(--dde-accent); color: var(--dde-accent-fg); }
.dde-pin.resolved { background: var(--dde-success); color: #ffffff; opacity: 0.9; }
.dde-pin.highlight { transform: translate(-50%, -50%) scale(1.28); box-shadow: 0 0 0 4px color-mix(in srgb, var(--dde-warning) 40%, transparent); }

.dde-side {
  position: relative;
  width: 380px;
  min-width: 300px;
  max-width: 680px;
  flex-shrink: 0;
  background: var(--dde-surface);
  border-left: 1px solid var(--dde-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.dde-footer-actions {
  display: flex;
  gap: 6px;
  align-items: stretch;
}
.dde-footer-actions > .dde-footer-queue {
  flex-shrink: 0;
}
.dde-footer-actions > .dde-footer-send {
  flex: 1;
  justify-content: center;
}
.dde-side.collapsed { display: none; }
.dde-side-resizer {
  position: absolute;
  left: -4px;
  top: 0;
  bottom: 0;
  width: 8px;
  cursor: col-resize;
  z-index: 20;
  transition: background 0.12s;
}
.dde-side-resizer:hover,
.dde-side-resizer.dragging {
  background: color-mix(in srgb, var(--dde-accent) 42%, transparent);
}
.dde-tabs {
  display: flex;
  border-bottom: 1px solid var(--dde-border);
  padding: 6px 6px 0;
  gap: 2px;
  background: var(--dde-surface);
}
.dde-tab {
  flex: 1;
  padding: 7px 4px;
  font-size: 11.5px;
  font-weight: 600;
  text-align: center;
  white-space: nowrap;
  color: var(--dde-muted);
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  cursor: pointer;
}
.dde-tab:hover { color: var(--dde-fg); }
.dde-tab.active {
  color: var(--dde-accent);
  border-bottom-color: var(--dde-accent);
}
.dde-side-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  user-select: text;
}
.dde-side-body.chat-slot {
  padding: 0;
  overflow: hidden;
  background: var(--dde-bg);
}
.dde-chat-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  text-align: center;
}
.dde-intent-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dde-intent-switch {
  display: inline-flex;
  background: var(--dde-bg);
  border: 1px solid var(--dde-border);
  border-radius: 7px;
  padding: 2px;
  gap: 2px;
}
.dde-intent-btn {
  border: none;
  background: transparent;
  color: var(--dde-muted);
  font-size: 11.5px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 5px;
  cursor: pointer;
  line-height: 1.3;
  transition: background 0.12s, color 0.12s;
}
.dde-intent-btn:hover { color: var(--dde-fg); }
.dde-intent-btn.active-edit {
  background: var(--dde-accent);
  color: var(--dde-accent-fg);
}
.dde-intent-btn.active-ask {
  background: #2563eb;
  color: #ffffff;
}
.dde-intent-hint {
  font-size: 11px;
  color: var(--dde-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dde-target-box.ask-mode {
  border-color: color-mix(in srgb, #2563eb 55%, var(--dde-border));
}
.dde-target-box.ask-mode .dde-target-head {
  color: #2563eb;
}
.dde-card {
  background: var(--dde-bg);
  border: 1px solid var(--dde-border);
  border-radius: 8px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dde-card:hover { border-color: color-mix(in srgb, var(--dde-accent) 40%, var(--dde-border)); }
.dde-card.resolved {
  opacity: 0.75;
  border-color: color-mix(in srgb, var(--dde-success) 45%, var(--dde-border));
}
.dde-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
  color: var(--dde-muted);
}
.dde-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}
.dde-pill.open {
  background: color-mix(in srgb, var(--dde-warning) 18%, transparent);
  color: var(--dde-warning);
}
.dde-pill.sent {
  background: color-mix(in srgb, var(--dde-accent) 16%, transparent);
  color: var(--dde-accent);
}
.dde-pill.resolved {
  background: color-mix(in srgb, var(--dde-success) 16%, transparent);
  color: var(--dde-success);
}
.dde-pill.native {
  background: color-mix(in srgb, var(--dde-accent) 14%, transparent);
  color: var(--dde-accent);
}
.dde-pill.edit {
  background: color-mix(in srgb, var(--dde-accent) 14%, transparent);
  color: var(--dde-accent);
}
.dde-quote {
  font-size: 11.5px;
  color: var(--dde-muted);
  background: var(--dde-surface2);
  border-left: 2px solid var(--dde-accent);
  padding: 4px 8px;
  border-radius: 0 4px 4px 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.dde-diff-del {
  font-size: 11.5px;
  background: color-mix(in srgb, var(--dde-danger) 12%, transparent);
  color: var(--dde-danger);
  padding: 4px 7px;
  border-radius: 4px;
  text-decoration: line-through;
  word-break: break-word;
}
.dde-diff-add {
  font-size: 11.5px;
  background: color-mix(in srgb, var(--dde-success) 12%, transparent);
  color: var(--dde-success);
  padding: 4px 7px;
  border-radius: 4px;
  word-break: break-word;
}
.dde-side-footer {
  border-top: 1px solid var(--dde-border);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--dde-surface);
  transition: background 0.12s, box-shadow 0.12s;
}
.dde-side-footer.drag-over {
  background: color-mix(in srgb, var(--dde-accent) 10%, var(--dde-surface));
  box-shadow: inset 0 0 0 2px var(--dde-accent);
}
.dde-chat-topbar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--dde-border);
  background: var(--dde-surface);
  flex-shrink: 0;
}
.dde-chat-topbar-row {
  display: flex;
  align-items: center;
  gap: 5px;
}
.dde-chat-pending-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--dde-accent) 12%, var(--dde-bg));
  border: 1px solid color-mix(in srgb, var(--dde-accent) 35%, var(--dde-border));
  font-size: 11.5px;
}
.dde-attach-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dde-attach-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 3px 6px;
  border-radius: 6px;
  background: var(--dde-bg);
  border: 1px solid var(--dde-border);
  font-size: 11px;
  color: var(--dde-fg);
}
.dde-attach-thumb {
  width: 22px;
  height: 22px;
  border-radius: 3px;
  object-fit: cover;
  flex-shrink: 0;
}
.dde-attach-name {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dde-attach-remove {
  border: none;
  background: transparent;
  color: var(--dde-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
}
.dde-attach-remove:hover { color: var(--dde-danger); }
.dde-agent-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dde-agent-select {
  flex: 1;
  min-width: 0;
  max-width: none;
}
.dde-textarea, .dde-input {
  width: 100%;
  background: var(--dde-bg);
  color: var(--dde-fg);
  border: 1px solid var(--dde-border);
  border-radius: 6px;
  padding: 7px 9px;
  font-size: 12.5px;
  resize: vertical;
  outline: none;
}
.dde-textarea::placeholder, .dde-input::placeholder { color: var(--dde-muted); }
.dde-textarea:focus, .dde-input:focus { border-color: var(--dde-accent); }

.dde-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  padding: 20px;
}
.dde-modal {
  width: min(560px, 100%);
  background: var(--dde-surface);
  color: var(--dde-fg);
  border: 1px solid var(--dde-border);
  border-radius: 10px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.25);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: text;
}
.dde-modal h3 { margin: 0; font-size: 14.5px; color: var(--dde-fg); }
.dde-modal-hint { font-size: 12px; color: var(--dde-muted); line-height: 1.55; }
.dde-modal-warn {
  font-size: 11.5px;
  color: var(--dde-warning);
  background: color-mix(in srgb, var(--dde-warning) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--dde-warning) 35%, transparent);
  border-radius: 6px;
  padding: 6px 8px;
}
.dde-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
.dde-empty {
  max-width: 560px;
  margin: 40px auto;
  background: var(--dde-surface);
  border: 1px solid var(--dde-border);
  border-radius: 10px;
  padding: 22px;
  line-height: 1.65;
  color: var(--dde-fg);
  user-select: text;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
}
.dde-empty h3 { margin: 0 0 8px; color: var(--dde-fg); font-size: 15px; }
.dde-code {
  display: block;
  background: var(--dde-surface2);
  border: 1px solid var(--dde-border);
  border-radius: 6px;
  padding: 9px 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--dde-accent);
  overflow-x: auto;
  margin: 8px 0;
}
.dde-toast {
  position: absolute;
  bottom: 34px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--dde-fg);
  color: var(--dde-bg);
  border-radius: 8px;
  padding: 7px 14px;
  font-size: 12px;
  font-weight: 500;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
  z-index: 60;
}
.dde-statusbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 12px;
  font-size: 11px;
  color: var(--dde-muted);
  background: var(--dde-surface);
  border-top: 1px solid var(--dde-border);
}
`;

function ensureStylesInjected(): void {
  const existing = document.getElementById(STYLE_ID);
  if (existing) {
    existing.textContent = EDITOR_CSS;
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = EDITOR_CSS;
  document.head.appendChild(style);
}

function el(tag: string, className?: string, text?: string): MinimalElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountDocWorkspace(options: DocEditorMountOptions): DocEditorHandle {
  if (Platform.OS !== "web" || !options.host) {
    return {
      setTheme() {},
      setLocale() {},
      setAgentStatus() {},
      selectDocument() {},
      destroy() {},
    };
  }

  let currentLocale: UiLocale = normalizeUiLocale(options.locale ?? "en");
  const t = (key: MessageKey, params?: Record<string, string | number>) => tr(currentLocale, key, params);

  ensureStylesInjected();
  const host = options.host as MinimalElement;
  host.innerHTML = "";

  const root = el("div", "dde-root");
  host.appendChild(root);

  let engine: EngineStatus | null = null;
  let fontStatus: FontSyncStatus | null = null;
  let documents: DocSummary[] = [];
  let agents: AgentOption[] = [];
  let selectedAgentId: string | null = options.initialAgentId ?? null;
  let selectedRelPath: string | null = options.lockedRelPath ?? options.initialRelPath;
  let detail: DocumentDetail | null = null;
  let mode: EditorMode = "canvas";
  let modeUserPicked = false;
  let slideshowMode = false;
  let slideshowPage = 1;
  let slideshowNotesOpen = false;
  let slideshowRotated = false;
  let slideshowWheelAt = 0;
  let quickPinMode = false;
  let sideTab: SideTab = "chat";
  let composerMode: ComposerMode = "edit";
  let sideOpen = true;
  let sideWidth = 380;
  let zoom = 1;
  let darkPaper = options.initialDarkPaper ?? false;
  let agentStatus: string | null = null;
  let ooDirty = false;
  let extraInstruction = "";
  let outlineFilter = "";
  let highlightedAnnId: string | null = null;
  const popoverDraftCache = new Map<string, string>();
  let showResolvedPins = false;
  let showResolvedCards = true;
  let nativeSectionExpanded = false;
  let trackedSectionExpanded = false;
  let showIgnoredNative = false;
  let nativeFilter = "";
  let includeTrackedChanges = false;
  const selectedNativeIds = new Set<string>();
  const selectedEditIds = new Set<string>();
  const seenAiNativeKeys = new Set<string>();
  let nativeSelectionInitializedFor: string | null = null;
  let loading = false;
  let sending = false;
  let toastText: string | null = null;
  let toastTimer: number | null = null;
  let lastKnownVersion: string | null = null;
  let destroyed = false;
  let isDarkUi = isDarkHexColor(options.theme.surface0);
  let cachedBridge: { bridgeId: string; origin: string } | null = null;
  let ooLoadingBanner: MinimalElement | null = null;
  let ooIframe: MinimalElement | null = null;
  let ooIframeToken: string | null = null;
  let ooStagingIframe: MinimalElement | null = null;
  let ooStagingToken: string | null = null;
  let ooStagingRestoreBlockId: string | null = null;
  let ooStagingRestoreSnippets: string[] = [];
  let ooStagingPromoteTimer: number | null = null;
  let ooStagingAbortTimer: number | null = null;
  let ooPluginReady = false;
  let suppressOoDirtyUntil = 0;
  let ooAutoFlushTimer: number | null = null;
  let ooPendingDiskFlush = false;
  let lastSeenConflictAt = 0;
  let pendingOoAutoRestore: { blockId: string | null; snippets: string[] } | null = null;
  let ooAutoRestoreSilent = false;
  let readPosSaveTimer: number | null = null;
  let suppressScrollSaveUntil = 0;
  let pendingInPlacePatch: {
    relPath: string;
    version: string;
    timer: number;
    fallbackBlockId: string | null;
  } | null = null;
  let fastPollUntil = 0;
  let lastDispatchedBlockId: string | null = null;
  let lastCursorParagraphText = "";
  let blockPageMap = new Map<string, BlockLocationInfo>();
  let locatedBlockId: string | null = null;
  let pendingLocateFallbackBlockId: string | null = null;
  let clickTimer: number | null = null;
  let lastTextDragAt = 0;
  let lastBoxDragAt = 0;
  let textLayoutTimer: number | null = null;
  let selPillEl: MinimalElement | null = null;
  let outlineSearchInputEl: MinimalElement | null = null;
  type HighlightRect = {
    page: number;
    x: number;
    y: number;
    w: number;
    h: number;
    kind?: "text" | "region";
  };
  let activeMarqueeCleanup: (() => void) | null = null;
  let pendingDraftHighlight: {
    page: number;
    x: number;
    y: number;
    w?: number;
    h?: number;
    rects?: HighlightRect[];
  } | null = null;
  let boxSelectMode = false;
  let iframeBoxOverlayEl: MinimalElement | null = null;
  let iframeBoxRectEl: MinimalElement | null = null;
  let liveHtmlHash = "";
  let liveHtmlScrollRatio = 0;
  let pendingLiveHtmlRestore: { relPath: string; hash?: string; scrollRatio?: number } | null = null;
  let pendingHtmlRegionReq: { requestId: string; left: number; top: number; width: number; height: number } | null = null;
  let selectedTarget: {
    blockId: string | null;
    page: number | null;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    saveX?: number;
    saveY?: number;
    saveW?: number;
    saveH?: number;
    htmlHash?: string;
    htmlPageSig?: string;
    coordSpace?: "viewport" | "stage" | "element" | "element_box";
    anchorSelector?: string;
    anchorTargets?: string[];
    anchorText?: string;
    timingStep?: number;
    scrollRatio?: number;
    rects?: HighlightRect[];
    selectorHint?: string;
    selectedText: string;
    paragraphText: string;
    prevText: string;
    nextText: string;
  } | null = null;
  let lastFooterAgentsSig = "";

  // Modal / Popover / Picker state & stable rendered page cache
  let modalEl: MinimalElement | null = null;
  let popoverEl: MinimalElement | null = null;
  let pickerEl: MinimalElement | null = null;
  let pickerQuery = "";
  let pickerView: PickerView = "recent";
  let pickerCategory: DocCategoryFilter = "all";
  let pickerHideTemp = true;
  let pickerFocusIdx = 0;
  const collapsedFolders = new Set<string>();
  const pinnedDocs = new Set<string>();
  const PINS_STORAGE_KEY = "dark-doc-editor:v1:pins";
  const HIDE_TEMP_KEY = "dark-doc-editor:v1:hideTemp";
  const SIDE_WIDTH_KEY = "dark-doc-editor:v1:sideWidth";
  const READ_POS_STORAGE_KEY = "dark-doc-editor:v1:readPos";
  interface SavedReadPos {
    scrollTop?: number;
    page?: number;
    blockId?: string | null;
    paragraphText?: string;
    neighborText?: string;
    updatedAt: number;
  }
  const readPosMap = new Map<string, SavedReadPos>();
  try {
    const savedPins = localStorage?.getItem(PINS_STORAGE_KEY);
    if (savedPins) {
      for (const p of JSON.parse(savedPins) as string[]) pinnedDocs.add(p);
    }
    const savedHide = localStorage?.getItem(HIDE_TEMP_KEY);
    if (savedHide === "false") pickerHideTemp = false;
    const savedWidth = Number(localStorage?.getItem(SIDE_WIDTH_KEY));
    if (Number.isFinite(savedWidth) && savedWidth >= 300 && savedWidth <= 680) {
      sideWidth = Math.round(savedWidth);
    }
    const savedPosRaw = localStorage?.getItem(READ_POS_STORAGE_KEY);
    if (savedPosRaw) {
      const parsed = JSON.parse(savedPosRaw) as Record<string, SavedReadPos>;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v === "object") readPosMap.set(k, v);
      }
    }
  } catch {
    // ignore storage failures
  }
  function persistReadPosStore(): void {
    try {
      const entries = [...readPosMap.entries()]
        .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
        .slice(0, 50);
      const obj: Record<string, SavedReadPos> = {};
      for (const [k, v] of entries) obj[k] = v;
      localStorage?.setItem(READ_POS_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // ignore
    }
  }
  let wsSessionSaveTimer: number | null = null;
  function scheduleWorkspaceSessionSync(relPath: string | null, pos?: SavedReadPos): void {
    if (!options.api.saveWorkspaceSession || !relPath) return;
    if (wsSessionSaveTimer !== null) window.clearTimeout(wsSessionSaveTimer);
    wsSessionSaveTimer = window.setTimeout(() => {
      wsSessionSaveTimer = null;
      void options.api
        .saveWorkspaceSession?.({
          lastRelPath: selectedRelPath,
          ...(selectedAgentId ? { lastAgentId: selectedAgentId } : {}),
          docPath: relPath,
          ...(pos
            ? {
                docPos: {
                  ...(typeof pos.page === "number" && pos.page >= 1 ? { page: pos.page } : {}),
                  ...(typeof pos.scrollTop === "number" && pos.scrollTop >= 0 ? { scrollTop: pos.scrollTop } : {}),
                  ...(pos.blockId ? { blockId: pos.blockId } : {}),
                },
              }
            : {}),
        })
        .catch(() => {});
    }, 650);
  }
  function saveReadPos(relPath: string | null, patch: Partial<SavedReadPos>): void {
    if (!relPath) return;
    const prev = readPosMap.get(relPath);
    const next: SavedReadPos = {
      ...(prev ?? {}),
      ...patch,
      updatedAt: Date.now(),
    };
    readPosMap.set(relPath, next);
    persistReadPosStore();
    scheduleWorkspaceSessionSync(relPath, next);
  }
  function buildRestoreAnchor(
    relPath: string | null,
    explicitBlockId?: string | null,
  ): { blockId: string | null; snippets: string[] } {
    const saved = relPath ? readPosMap.get(relPath) : undefined;
    const blockId =
      explicitBlockId ??
      selectedTarget?.blockId ??
      locatedBlockId ??
      saved?.blockId ??
      lastDispatchedBlockId ??
      null;
    const block = blockId ? detail?.blocks.find((b) => b.id === blockId) ?? null : null;
    const primaryText = (
      (explicitBlockId && block?.text) ||
      selectedTarget?.paragraphText ||
      lastCursorParagraphText ||
      saved?.paragraphText ||
      block?.text ||
      ""
    ).trim();
    let neighborText = (selectedTarget?.prevText || selectedTarget?.nextText || saved?.neighborText || "").trim();
    if (!neighborText && block && detail) {
      const idx = detail.blocks.findIndex((b) => b.id === block.id);
      if (idx >= 0) {
        const adj =
          (idx > 0 ? detail.blocks[idx - 1]?.text.trim() : "") ||
          (idx + 1 < detail.blocks.length ? detail.blocks[idx + 1]?.text.trim() : "");
        if (adj) neighborText = adj;
      }
    }
    const snippets: string[] = [];
    const seen = new Set<string>();
    for (const src of [primaryText, neighborText]) {
      if (!src) continue;
      for (const s of extractSearchSnippets(src)) {
        if (!seen.has(s)) {
          seen.add(s);
          snippets.push(s);
        }
      }
    }
    return { blockId, snippets };
  }
  function captureCanvasReadPos(): void {
    if (mode !== "canvas" || !selectedRelPath || pageNodes.size === 0) return;
    const scrollTop = Math.max(0, Math.round(stage.scrollTop));
    const stageRect = stage.getBoundingClientRect();
    const probeY = stageRect.top + Math.min(180, Math.max(40, stageRect.height * 0.25));
    let bestPage: number | undefined;
    let bestDist = Infinity;
    let bestEntry:
      | {
          card: MinimalElement;
          img: MinimalElement;
          overlay: MinimalElement;
          pinLayer: MinimalElement;
          page: RenderedPage;
          textItems: Array<{ hit: MinimalElement; span: MinimalElement; box: PageBox }>;
        }
      | undefined;
    for (const [pNum, entry] of pageNodes.entries()) {
      const r = entry.card.getBoundingClientRect();
      if (!(r.height > 10)) continue;
      const dist = probeY >= r.top && probeY <= r.bottom ? 0 : Math.min(Math.abs(r.top - probeY), Math.abs(r.bottom - probeY));
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = pNum;
        bestEntry = entry;
      }
    }
    let blockId: string | null | undefined;
    let paragraphText: string | undefined;
    let neighborText: string | undefined;
    if (bestEntry && detail) {
      const cardRect = bestEntry.card.getBoundingClientRect();
      const relY = cardRect.height > 10 ? Math.max(0, Math.min(1, (probeY - cardRect.top) / cardRect.height)) : 0.1;
      const cand =
        bestEntry.page.boxes.find((b) => b.blockId && b.y >= relY - 0.04 && b.text.trim().length >= 6) ??
        bestEntry.page.boxes.find((b) => b.blockId && b.text.trim().length >= 6);
      if (cand?.blockId) {
        blockId = cand.blockId;
        const idx = detail.blocks.findIndex((b) => b.id === cand.blockId);
        if (idx >= 0) {
          paragraphText = detail.blocks[idx]!.text.trim().slice(0, 320);
          neighborText =
            (idx + 1 < detail.blocks.length ? detail.blocks[idx + 1]!.text.trim() : "") ||
            (idx > 0 ? detail.blocks[idx - 1]!.text.trim() : "");
          neighborText = neighborText.slice(0, 260) || undefined;
        }
      }
    }
    saveReadPos(selectedRelPath, {
      scrollTop,
      ...(bestPage !== undefined ? { page: bestPage } : {}),
      ...(blockId !== undefined ? { blockId } : {}),
      ...(paragraphText ? { paragraphText } : {}),
      ...(neighborText ? { neighborText } : {}),
    });
  }
  function saveSideWidth(): void {
    try {
      localStorage?.setItem(SIDE_WIDTH_KEY, String(sideWidth));
    } catch {
      // ignore
    }
  }
  function savePins(): void {
    try {
      localStorage?.setItem(PINS_STORAGE_KEY, JSON.stringify([...pinnedDocs]));
    } catch {
      // ignore
    }
  }
  function saveHideTemp(): void {
    try {
      localStorage?.setItem(HIDE_TEMP_KEY, String(pickerHideTemp));
    } catch {
      // ignore
    }
  }
  const pageDataUriCache = new Map<string, string>();
  const pageNodes = new Map<
    number,
    {
      card: MinimalElement;
      img: MinimalElement;
      overlay: MinimalElement;
      pinLayer: MinimalElement;
      page: RenderedPage;
      textItems: Array<{ hit: MinimalElement; span: MinimalElement; box: PageBox }>;
    }
  >();

  // Layout containers
  const toolbar = el("div", "dde-toolbar");
  const main = el("div", "dde-main");
  const stage = el("div", "dde-stage");
  const side = el("div", "dde-side");
  side.style.width = `${sideWidth}px`;
  const sideResizerEl = el("div", "dde-side-resizer");
  const sideTabsEl = el("div", "dde-tabs");
  const chatTopBarEl = el("div", "dde-chat-topbar");
  chatTopBarEl.style.display = "none";
  const chatTopAgentRow = el("div", "dde-chat-topbar-row");
  const chatAgentSelect = el("select", "dde-select dde-agent-select");
  const chatRefreshAgentsBtn = el("button", "dde-btn subtle", "↻");
  chatTopAgentRow.appendChild(chatAgentSelect);
  chatTopAgentRow.appendChild(chatRefreshAgentsBtn);
  let chatPopoutAgentBtn: MinimalElement | null = null;
  if (options.api.openAgent) {
    chatPopoutAgentBtn = el("button", "dde-btn subtle", "↗");
    chatPopoutAgentBtn.addEventListener("click", () => {
      const targetId = selectedAgentId ?? agents[0]?.id;
      if (targetId) options.api.openAgent?.(targetId);
    });
    chatTopAgentRow.appendChild(chatPopoutAgentBtn);
  }
  const chatPendingHost = el("div", undefined);
  chatPendingHost.style.display = "none";
  chatTopBarEl.appendChild(chatTopAgentRow);
  chatTopBarEl.appendChild(chatPendingHost);

  const sideBodyEl = el("div", "dde-side-body");
  const sideFooterEl = el("div", "dde-side-footer");

  const footerIntentRow = el("div", "dde-intent-row");
  const footerIntentSwitch = el("div", "dde-intent-switch");
  const footerModeEditBtn = el("button", "dde-intent-btn active-edit", t("web.intentEdit"));
  const footerModeAskBtn = el("button", "dde-intent-btn", t("web.intentAsk"));
  footerIntentSwitch.appendChild(footerModeEditBtn);
  footerIntentSwitch.appendChild(footerModeAskBtn);
  const footerIntentHint = el("span", "dde-intent-hint", t("web.intentHintEdit"));
  footerIntentRow.appendChild(footerIntentSwitch);
  footerIntentRow.appendChild(footerIntentHint);

  const footerTargetHost = el("div", undefined);
  const footerScopeHost = el("div", undefined);
  const footerAgentRow = el("div", "dde-agent-row");
  const footerAgentSelect = el("select", "dde-select dde-agent-select");
  const footerRefreshAgentsBtn = el("button", "dde-btn subtle", "↻");
  footerAgentRow.appendChild(footerAgentSelect);
  footerAgentRow.appendChild(footerRefreshAgentsBtn);
  let footerPopoutAgentBtn: MinimalElement | null = null;
  if (options.api.openAgent) {
    footerPopoutAgentBtn = el("button", "dde-btn subtle", "↗");
    footerPopoutAgentBtn.addEventListener("click", () => {
      const targetId = selectedAgentId ?? agents[0]?.id;
      if (targetId) options.api.openAgent?.(targetId);
    });
    footerAgentRow.appendChild(footerPopoutAgentBtn);
  }

  interface PendingWebAttachment {
    id: string;
    fileName: string;
    mimeType: string;
    size: number;
    isImage: boolean;
    base64: string;
    previewUrl?: string;
  }
  let pendingAttachments: PendingWebAttachment[] = [];
  const footerAttachStrip = el("div", "dde-attach-strip");
  footerAttachStrip.style.display = "none";
  const footerFileInput = el("input");
  footerFileInput.type = "file";
  footerFileInput.multiple = true;
  footerFileInput.style.display = "none";

  const footerTextarea = el("textarea", "dde-textarea");
  footerTextarea.style.minHeight = "56px";
  const footerActionRow = el("div", "dde-footer-actions");
  const footerAttachBtn = el("button", "dde-btn subtle", "📎");
  const footerQueueBtn = el("button", "dde-btn dde-footer-queue", t("web.queueBtn"));
  footerQueueBtn.style.display = "none";
  const footerSendBtn = el("button", "dde-btn primary dde-footer-send");

  function applyStaticLocaleLabels(): void {
    sideResizerEl.title = t("web.sideResizerTitle");
    chatAgentSelect.title = t("web.selectAgentTitle");
    chatRefreshAgentsBtn.title = t("web.refreshAgentsTitle");
    if (chatPopoutAgentBtn) chatPopoutAgentBtn.title = t("web.popoutAgentTitle");
    footerModeEditBtn.textContent = t("web.intentEdit");
    footerModeEditBtn.title = t("web.intentEditTitle");
    footerModeAskBtn.textContent = t("web.intentAsk");
    footerModeAskBtn.title = t("web.intentAskTitle");
    footerAgentSelect.title = t("web.selectAgentTitle");
    footerRefreshAgentsBtn.title = t("web.refreshAgentsTitle");
    if (footerPopoutAgentBtn) footerPopoutAgentBtn.title = t("web.popoutAgentTitle");
    footerAttachBtn.title = t("web.attachTitle");
    footerQueueBtn.textContent = t("web.queueBtn");
    footerQueueBtn.title = t("web.queueBtnTitle");
  }
  applyStaticLocaleLabels();

  footerActionRow.appendChild(footerAttachBtn);
  footerActionRow.appendChild(footerQueueBtn);
  footerActionRow.appendChild(footerSendBtn);
  sideFooterEl.appendChild(footerIntentRow);
  sideFooterEl.appendChild(footerTargetHost);
  sideFooterEl.appendChild(footerScopeHost);
  sideFooterEl.appendChild(footerAgentRow);
  sideFooterEl.appendChild(footerAttachStrip);
  sideFooterEl.appendChild(footerFileInput);
  sideFooterEl.appendChild(footerTextarea);
  sideFooterEl.appendChild(footerActionRow);
  side.appendChild(sideResizerEl);
  side.appendChild(sideTabsEl);
  side.appendChild(chatTopBarEl);
  side.appendChild(sideBodyEl);
  side.appendChild(sideFooterEl);

  const statusbar = el("div", "dde-statusbar");
  root.appendChild(toolbar);
  root.appendChild(main);
  main.appendChild(stage);
  main.appendChild(side);
  root.appendChild(statusbar);

  // Sync native <AgentChat /> viewport rectangle with the right-hand chat slot
  let chatViewportSyncTimer: number | null = null;
  let lastEmittedViewport: ChatViewportState | null = null;
  function emitChatViewport(next: ChatViewportState): void {
    if (
      lastEmittedViewport &&
      lastEmittedViewport.visible === next.visible &&
      lastEmittedViewport.agentId === next.agentId &&
      lastEmittedViewport.left === next.left &&
      lastEmittedViewport.top === next.top &&
      lastEmittedViewport.width === next.width &&
      lastEmittedViewport.height === next.height &&
      Boolean(lastEmittedViewport.hideComposer) === Boolean(next.hideComposer)
    ) {
      return;
    }
    lastEmittedViewport = next;
    options.onChatViewportChange?.(next);
  }
  function syncChatViewport(): void {
    if (!options.onChatViewportChange) return;
    if (destroyed) {
      emitChatViewport({ visible: false, agentId: null, left: 0, top: 0, width: 0, height: 0, hideComposer: false });
      return;
    }
    const activeAgentId = selectedAgentId ?? agents[0]?.id ?? null;
    const hasOverlay = Boolean(modalEl || popoverEl || pickerEl);
    const shouldShow = sideOpen && sideTab === "chat" && !hasOverlay && Boolean(activeAgentId);
    const hideComposer = Boolean(selectedTarget);
    const hostRect = host.getBoundingClientRect();
    const slotRect = sideBodyEl.getBoundingClientRect();
    const left = Math.round(slotRect.left - hostRect.left);
    const top = Math.round(slotRect.top - hostRect.top);
    const width = Math.max(0, Math.round(slotRect.width));
    const height = Math.max(0, Math.round(slotRect.height));
    emitChatViewport({
      visible: shouldShow && width > 40 && height > 40,
      agentId: activeAgentId,
      left,
      top,
      width,
      height,
      hideComposer,
    });
  }
  function scheduleChatViewportSync(): void {
    syncChatViewport();
    if (chatViewportSyncTimer !== null) window.clearTimeout(chatViewportSyncTimer);
    chatViewportSyncTimer = window.setTimeout(() => {
      chatViewportSyncTimer = null;
      syncChatViewport();
    }, 24);
  }

  let chatResizeObserver: MinimalResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    chatResizeObserver = new ResizeObserver(() => {
      syncChatViewport();
    });
    chatResizeObserver.observe(host);
    chatResizeObserver.observe(sideBodyEl);
  }
  const onWindowResize = () => {
    syncChatViewport();
    if (mode === "canvas") scheduleCanvasTextLayout();
  };
  window.addEventListener("resize", onWindowResize);

  function joinCanvasSelectedText(raw: string): string {
    if (!raw) return "";
    return raw
      .replace(/\r/g, "")
      .replace(
        /([\u4e00-\u9fff，。；：！？、“”‘’（）《》、])\s*\n+\s*([\u4e00-\u9fff，。；：！？、“”‘’（）《》、])/g,
        "$1$2",
      )
      .replace(/\s*\n+\s*/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function layoutAllCanvasTextSpans(): void {
    const entries = [...pageNodes.values()];
    if (entries.length === 0) return;
    // Pass 1: reset transforms in batch (single reflow)
    for (const entry of entries) {
      for (const item of entry.textItems) {
        item.span.style.transform = "none";
      }
    }
    // Pass 2: batch all DOM rect reads (zero interleaved reflows)
    const computed: Array<{ span: MinimalElement; sx: number; sy: number }> = [];
    for (const entry of entries) {
      const ovRect = entry.overlay.getBoundingClientRect();
      if (!(ovRect.width > 10) || !(ovRect.height > 10)) continue;
      for (const item of entry.textItems) {
        const nat = item.span.getBoundingClientRect();
        if (nat.width > 0.5 && nat.height > 0.5) {
          const targetW = Math.max(4, item.box.w * ovRect.width);
          const targetH = Math.max(6, item.box.h * ovRect.height);
          computed.push({
            span: item.span,
            sx: Math.max(0.1, Math.min(4, targetW / nat.width)),
            sy: Math.max(0.1, Math.min(4, targetH / nat.height)),
          });
        }
      }
    }
    // Pass 3: apply scale transforms in batch
    for (const c of computed) {
      c.span.style.transform = `scale(${c.sx.toFixed(4)}, ${c.sy.toFixed(4)})`;
    }
  }

  function scheduleCanvasTextLayout(): void {
    if (textLayoutTimer !== null) window.clearTimeout(textLayoutTimer);
    textLayoutTimer = window.setTimeout(() => {
      textLayoutTimer = null;
      if (!destroyed && mode === "canvas") layoutAllCanvasTextSpans();
    }, 30);
  }

  function closeSelPill(): void {
    if (selPillEl) {
      selPillEl.remove();
      selPillEl = null;
    }
  }

  function mergeLineHighlightRects(raw: readonly HighlightRect[]): HighlightRect[] {
    if (raw.length <= 1) return [...raw];
    const sorted = [...raw].sort((a, b) =>
      a.page !== b.page ? a.page - b.page : Math.abs(a.y - b.y) > 0.008 ? a.y - b.y : a.x - b.x,
    );
    const merged: HighlightRect[] = [];
    for (const r of sorted) {
      const prev = merged[merged.length - 1];
      if (prev && prev.page === r.page) {
        const vOverlap = Math.min(prev.y + prev.h, r.y + r.h) - Math.max(prev.y, r.y);
        const minH = Math.min(prev.h, r.h);
        const hGap = r.x - (prev.x + prev.w);
        if (minH > 0 && vOverlap >= minH * 0.45 && hGap <= 0.015) {
          const nx = Math.min(prev.x, r.x);
          const ny = Math.min(prev.y, r.y);
          const nx2 = Math.max(prev.x + prev.w, r.x + r.w);
          const ny2 = Math.max(prev.y + prev.h, r.y + r.h);
          prev.x = nx;
          prev.y = ny;
          prev.w = nx2 - nx;
          prev.h = ny2 - ny;
          continue;
        }
      }
      merged.push({ ...r });
    }
    return merged;
  }

  function extractCanvasSelectionRects(
    range: MinimalRange,
    fallbackBoxes: readonly { page: number; box: PageBox }[],
  ): HighlightRect[] {
    const overlays: Array<{ page: number; rect: MinimalRect }> = [];
    for (const entry of pageNodes.values()) {
      const rect = entry.overlay.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        overlays.push({ page: entry.page.page, rect });
      }
    }
    const maxBoxH = fallbackBoxes.reduce((m, item) => Math.max(m, item.box.h), 0);
    const maxAllowedH = Math.max(0.18, maxBoxH * 2.5);
    const collected: HighlightRect[] = [];
    const clientRects = range.getClientRects?.();
    if (clientRects && clientRects.length > 0) {
      for (let i = 0; i < clientRects.length; i += 1) {
        const cr = clientRects[i];
        if (!cr || cr.width < 2 || cr.height < 2) continue;
        const cx = cr.left + cr.width / 2;
        const cy = cr.top + cr.height / 2;
        const owner =
          overlays.find(
            (o) =>
              cx >= o.rect.left - 4 &&
              cx <= o.rect.right + 4 &&
              cy >= o.rect.top - 4 &&
              cy <= o.rect.bottom + 4,
          ) ??
          overlays.find(
            (o) =>
              cr.right > o.rect.left &&
              cr.left < o.rect.right &&
              cr.bottom > o.rect.top &&
              cr.top < o.rect.bottom,
          );
        if (!owner) continue;
        const x1 = Math.max(0, Math.min(1, (cr.left - owner.rect.left) / owner.rect.width));
        const y1 = Math.max(0, Math.min(1, (cr.top - owner.rect.top) / owner.rect.height));
        const x2 = Math.max(0, Math.min(1, (cr.right - owner.rect.left) / owner.rect.width));
        const y2 = Math.max(0, Math.min(1, (cr.bottom - owner.rect.top) / owner.rect.height));
        const w = x2 - x1;
        const h = y2 - y1;
        if (w < 0.002 || h < 0.002) continue;
        if (fallbackBoxes.length > 0 && h > maxAllowedH) continue;
        collected.push({ page: owner.page, x: x1, y: y1, w, h });
      }
    }
    if (collected.length > 0) {
      return mergeLineHighlightRects(collected);
    }
    return mergeLineHighlightRects(
      fallbackBoxes.map((item) => ({
        page: item.page,
        x: item.box.x,
        y: item.box.y,
        w: item.box.w,
        h: item.box.h,
      })),
    );
  }

  function openSelectionPill(input: {
    page: number;
    x: number;
    y: number;
    w?: number;
    h?: number;
    rects?: HighlightRect[];
    blockId: string | null;
    selectedText: string;
    canCopy?: boolean;
    anchorRect: MinimalRect;
  }): void {
    closeSelPill();
    const mainRect = main.getBoundingClientRect();
    if (!(mainRect.width > 0)) return;
    const pill = el("div", "dde-sel-pill");
    const pinBtn = el("button", "dde-btn", t("web.pinSelectionBtn"));
    pinBtn.title = t("web.pinSelectionTitle");
    pinBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    pinBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeSelPill();
      openAnnotationPopover({
        page: input.page,
        x: input.x,
        y: input.y,
        w: input.w,
        h: input.h,
        rects: input.rects,
        blockId: input.blockId,
        quote: input.selectedText,
        clientX: input.anchorRect.left + input.anchorRect.width / 2,
        clientY: input.anchorRect.bottom,
      });
    });

    const askBtn = el("button", "dde-btn ask-primary", t("web.askSelectionBtn"));
    askBtn.title = t("web.askSelectionTitle");
    askBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    askBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeSelPill();
      setComposerMode("ask");
      if (!sideOpen) {
        sideOpen = true;
        renderSide();
      }
      footerTextarea.focus();
    });

    const editBtn = el("button", "dde-btn primary", t("web.editSelectionBtn"));
    editBtn.title = t("web.editSelectionTitle");
    editBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    editBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeSelPill();
      setComposerMode("edit");
      if (!sideOpen) {
        sideOpen = true;
        renderSide();
      }
      footerTextarea.focus();
    });

    const showCopy = input.canCopy !== false;
    pill.appendChild(askBtn);
    pill.appendChild(editBtn);
    pill.appendChild(pinBtn);
    if (showCopy) {
      const copyBtn = el("button", "dde-btn", t("common.copy"));
      copyBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
      copyBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeSelPill();
        if (navigator.clipboard) {
          void navigator.clipboard.writeText(input.selectedText).then(() => showToast(t("web.copiedSelection")));
        }
      });
      pill.appendChild(copyBtn);
    }

    const estW = showCopy ? 248 : 204;
    const estH = 34;
    const maxLeft = Math.max(8, (sideOpen ? mainRect.width - sideWidth - 16 : mainRect.width) - estW - 8);
    let leftPx = input.anchorRect.left - mainRect.left + input.anchorRect.width / 2 - estW / 2;
    leftPx = Math.max(8, Math.min(leftPx, maxLeft));
    let topPx = input.anchorRect.top - mainRect.top - estH - 8;
    if (topPx < 8) topPx = Math.min(mainRect.height - estH - 8, input.anchorRect.bottom - mainRect.top + 8);
    pill.style.left = `${Math.round(leftPx)}px`;
    pill.style.top = `${Math.round(Math.max(8, topPx))}px`;
    pill.addEventListener("click", (ev) => ev.stopPropagation());
    main.appendChild(pill);
    selPillEl = pill;
  }

  stage.addEventListener("scroll", () => {
    closeSelPill();
    if (mode !== "canvas" || !selectedRelPath || Date.now() < suppressScrollSaveUntil) return;
    if (readPosSaveTimer !== null) window.clearTimeout(readPosSaveTimer);
    readPosSaveTimer = window.setTimeout(() => {
      readPosSaveTimer = null;
      captureCanvasReadPos();
    }, 220);
  });

  // Free drag text selection in unified desktop Canvas mode (just like PDF.js & mobile!)
  // Bound on window so releasing mouse slightly past the page edge still captures & highlights cleanly.
  const onCanvasTextMouseUp = () => {
    if (mode !== "canvas" || !detail || popoverEl || modalEl || pickerEl || isVisualMediaExt(detail.ext)) return;
    if (Date.now() - lastBoxDragAt < 180) return;
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const selectedText = joinCanvasSelectedText(sel.toString());
    if (!selectedText) return;
    const range = sel.getRangeAt(0);
    const matchedBlockIds: string[] = [];
    const matchedBoxes: Array<{ page: number; box: PageBox }> = [];
    const seen = new Set<string>();
    let firstPage: number | null = null;
    let firstOverlay: MinimalElement | null = null;
    let firstBox: PageBox | null = null;
    for (const entry of pageNodes.values()) {
      for (const item of entry.textItems) {
        let hits = false;
        try {
          hits = Boolean(range.intersectsNode?.(item.hit) || range.intersectsNode?.(item.span));
        } catch {
          hits = false;
        }
        if (!hits) continue;
        matchedBoxes.push({ page: entry.page.page, box: item.box });
        if (firstPage === null) {
          firstPage = entry.page.page;
          firstOverlay = entry.overlay;
          firstBox = item.box;
        }
        const bid = item.box.blockId;
        if (bid && !seen.has(bid)) {
          seen.add(bid);
          matchedBlockIds.push(bid);
        }
      }
    }
    if (firstPage === null) return;
    lastTextDragAt = Date.now();
    if (clickTimer !== null) {
      window.clearTimeout(clickTimer);
      clickTimer = null;
    }
    const highlightRects = extractCanvasSelectionRects(range, matchedBoxes);
    const firstPageRects = highlightRects.filter((r) => r.page === firstPage);
    let nx = firstBox ? firstBox.x : 0.1;
    let ny = firstBox ? firstBox.y : 0.1;
    let nw = firstBox?.w;
    let nh = firstBox?.h;
    const rRect = range.getBoundingClientRect();
    if (firstPageRects.length > 0) {
      const minX = Math.min(...firstPageRects.map((r) => r.x));
      const minY = Math.min(...firstPageRects.map((r) => r.y));
      const maxX = Math.max(...firstPageRects.map((r) => r.x + r.w));
      const maxY = Math.max(...firstPageRects.map((r) => r.y + r.h));
      nx = Math.max(0, Math.min(0.98, minX));
      ny = Math.max(0, Math.min(0.98, minY));
      nw = Math.max(0.015, Math.min(1 - nx, maxX - minX));
      nh = Math.max(0.012, Math.min(1 - ny, maxY - minY));
    } else if (firstOverlay) {
      const ovRect = firstOverlay.getBoundingClientRect();
      if (ovRect.width > 10 && ovRect.height > 10 && rRect.width > 0 && rRect.height > 0) {
        nx = Math.max(0, Math.min(0.98, (rRect.left - ovRect.left) / ovRect.width));
        ny = Math.max(0, Math.min(0.98, (rRect.top - ovRect.top) / ovRect.height));
        nw = Math.max(0.015, Math.min(1 - nx, rRect.width / ovRect.width));
        nh = Math.max(0.012, Math.min(1 - ny, rRect.height / ovRect.height));
      }
    }
    const firstBlockId = matchedBlockIds[0] ?? null;
    const firstBlock = firstBlockId ? detail.blocks.find((b) => b.id === firstBlockId) ?? null : null;
    const paraParts = matchedBlockIds
      .map((id) => detail?.blocks.find((b) => b.id === id)?.text.trim())
      .filter((t): t is string => Boolean(t));
    const paragraphText = paraParts.length > 0 ? paraParts.join("\n") : selectedText;
    if (quickPinMode) {
      openAnnotationPopover({
        page: firstPage,
        x: nx,
        y: ny,
        w: nw,
        h: nh,
        rects: highlightRects,
        blockId: firstBlockId,
        quote: selectedText,
        clientX: rRect.width > 0 ? rRect.left + rRect.width / 2 : undefined,
        clientY: rRect.height > 0 ? rRect.bottom : undefined,
      });
      return;
    }
    selectTargetForComposer({
      block: firstBlock,
      blockId: firstBlockId,
      page: firstPage,
      x: nx,
      y: ny,
      w: nw,
      h: nh,
      rects: highlightRects,
      selectedText,
      paragraphText,
      focusInput: false,
    });
    if (!sideOpen) {
      sideOpen = true;
      renderSide();
    }
    if (rRect.width > 0 && rRect.height > 0) {
      openSelectionPill({
        page: firstPage,
        x: nx,
        y: ny,
        w: nw,
        h: nh,
        rects: highlightRects,
        blockId: firstBlockId,
        selectedText,
        anchorRect: rRect,
      });
    }
  };
  window.addEventListener("mouseup", onCanvasTextMouseUp);

  // Draggable sidebar resizer
  let resizingSide = false;
  let resizeStartX = 0;
  let resizeStartWidth = sideWidth;
  const onResizerMove = (e: MinimalEvent) => {
    if (!resizingSide) return;
    const delta = resizeStartX - e.clientX;
    const hostW = host.getBoundingClientRect().width || 1200;
    const maxW = Math.max(360, Math.min(680, Math.round(hostW * 0.56)));
    const nextW = Math.max(300, Math.min(maxW, Math.round(resizeStartWidth + delta)));
    if (nextW !== sideWidth) {
      sideWidth = nextW;
      side.style.width = `${sideWidth}px`;
      syncChatViewport();
    }
  };
  const onResizerUp = () => {
    if (!resizingSide) return;
    resizingSide = false;
    sideResizerEl.className = "dde-side-resizer";
    if (ooIframe) ooIframe.style.pointerEvents = "";
    saveSideWidth();
    scheduleChatViewportSync();
    if (mode === "canvas") syncZoomAndPaper();
  };
  sideResizerEl.addEventListener("mousedown", (e) => {
    e.preventDefault();
    resizingSide = true;
    resizeStartX = e.clientX;
    resizeStartWidth = side.getBoundingClientRect().width || sideWidth;
    sideResizerEl.className = "dde-side-resizer dragging";
    if (ooIframe) ooIframe.style.pointerEvents = "none";
  });
  sideResizerEl.addEventListener("dblclick", () => {
    sideWidth = 380;
    side.style.width = `${sideWidth}px`;
    saveSideWidth();
    scheduleChatViewportSync();
  });
  window.addEventListener("mousemove", onResizerMove);
  window.addEventListener("mouseup", onResizerUp);

  function setComposerMode(next: ComposerMode): void {
    if (composerMode === next) return;
    composerMode = next;
    if (next === "ask") {
      sideOpen = true;
      sideTab = "chat";
      renderSide();
    } else {
      renderSideFooter();
    }
    renderToolbar();
    scheduleChatViewportSync();
  }
  footerModeEditBtn.addEventListener("click", () => setComposerMode("edit"));
  footerModeAskBtn.addEventListener("click", () => setComposerMode("ask"));

  function guessMimeType(name: string, rawType?: string): string {
    if (rawType && rawType.trim()) return rawType.trim();
    const ext = name.toLowerCase().split(".").pop() ?? "";
    const map: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
      bmp: "image/bmp",
      svg: "image/svg+xml",
      pdf: "application/pdf",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      doc: "application/msword",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      txt: "text/plain",
      md: "text/markdown",
      csv: "text/csv",
      json: "application/json",
    };
    return map[ext] ?? "application/octet-stream";
  }

  function renderAttachmentStrip(): void {
    footerAttachStrip.innerHTML = "";
    if (pendingAttachments.length === 0) {
      footerAttachStrip.style.display = "none";
      scheduleChatViewportSync();
      return;
    }
    footerAttachStrip.style.display = "flex";
    for (const att of pendingAttachments) {
      const chip = el("div", "dde-attach-chip");
      if (att.isImage && att.previewUrl) {
        const img = el("img", "dde-attach-thumb");
        img.src = att.previewUrl;
        chip.appendChild(img);
      } else {
        chip.appendChild(el("span", undefined, "📄"));
      }
      const sizeKb = att.size < 1024 ? `${att.size}B` : att.size < 1024 * 1024 ? `${(att.size / 1024).toFixed(0)}KB` : `${(att.size / (1024 * 1024)).toFixed(1)}MB`;
      const label = el("span", "dde-attach-name", `${att.fileName} (${sizeKb})`);
      label.title = `${att.fileName} (${sizeKb})`;
      chip.appendChild(label);
      const rmBtn = el("button", "dde-attach-remove", "×");
      rmBtn.title = t("web.removeAttachmentTitle");
      rmBtn.addEventListener("click", () => {
        pendingAttachments = pendingAttachments.filter((x) => x.id !== att.id);
        renderAttachmentStrip();
        syncFooterSendButton();
      });
      chip.appendChild(rmBtn);
      footerAttachStrip.appendChild(chip);
    }
    scheduleChatViewportSync();
  }

  async function ingestWebFiles(files: ArrayLike<MinimalFileLike> | null | undefined): Promise<void> {
    if (!files || files.length === 0) return;
    const maxBytes = 25 * 1024 * 1024;
    let added = 0;
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      if (!f) continue;
      if (f.size > maxBytes) {
        showToast(t("web.fileTooLarge", { name: f.name }), 3200);
        continue;
      }
      try {
        const ab = await f.arrayBuffer();
        const base64 = arrayBufferToBase64(ab);
        const rawName = f.name?.trim() || `clipboard_${Date.now()}_${i}.png`;
        const mimeType = guessMimeType(rawName, f.type);
        const isImage = mimeType.startsWith("image/");
        pendingAttachments = [
          ...pendingAttachments,
          {
            id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
            fileName: rawName,
            mimeType,
            size: f.size || ab.byteLength,
            isImage,
            base64,
            previewUrl: isImage ? `data:${mimeType};base64,${base64}` : undefined,
          },
        ];
        added += 1;
      } catch (err) {
        showToast(t("web.readAttachmentFail", { error: err instanceof Error ? err.message : String(err) }), 3000);
      }
    }
    if (added > 0) {
      renderAttachmentStrip();
      syncFooterSendButton();
      showToast(t("web.attachmentsAdded", { count: added }), 1600);
    }
  }

  async function buildOutgoingMediaPayload(): Promise<ChatMediaPayload | undefined> {
    if (pendingAttachments.length === 0) return undefined;
    const images: ChatImageAttachment[] = [];
    const attachments: ChatUploadedFileAttachment[] = [];
    for (const att of pendingAttachments) {
      if (att.isImage) {
        images.push({ data: att.base64, mimeType: att.mimeType });
      } else if (options.api.uploadChatAttachment) {
        const saved = await options.api.uploadChatAttachment(att.fileName, att.mimeType, att.base64);
        attachments.push({
          type: "uploaded_file",
          id: saved.id,
          fileName: saved.fileName,
          mimeType: saved.mimeType,
          size: saved.size,
          path: saved.path,
        });
      }
    }
    if (images.length === 0 && attachments.length === 0) return undefined;
    return {
      ...(images.length > 0 ? { images } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  function handleAgentSelectionChange(nextId: string | null): void {
    selectedAgentId = nextId || null;
    syncFooterSendButton();
    renderToolbar();
    if (sideTab === "chat") renderSide();
    else scheduleChatViewportSync();
  }

  chatAgentSelect.addEventListener("change", () => handleAgentSelectionChange(chatAgentSelect.value || null));
  chatRefreshAgentsBtn.addEventListener("click", () => {
    void refreshAgents().then(() => {
      renderSide();
      renderToolbar();
      showToast(t("web.agentsRefreshed", { count: agents.length }), 1800);
    });
  });

  footerAgentSelect.addEventListener("change", () => handleAgentSelectionChange(footerAgentSelect.value || null));
  footerRefreshAgentsBtn.addEventListener("click", () => {
    void refreshAgents().then(() => {
      renderSide();
      renderToolbar();
      showToast(t("web.agentsRefreshed", { count: agents.length }), 1800);
    });
  });
  footerAttachBtn.addEventListener("click", () => footerFileInput.click?.());
  footerFileInput.addEventListener("change", () => {
    const picked = footerFileInput.files;
    void ingestWebFiles(picked).finally(() => {
      footerFileInput.value = "";
    });
  });
  footerTextarea.addEventListener("paste", (e) => {
    const clip = e.clipboardData;
    if (!clip) return;
    const pastedFiles: MinimalFileLike[] = [];
    if (clip.items) {
      for (let i = 0; i < clip.items.length; i += 1) {
        const item = clip.items[i];
        if (item?.kind === "file") {
          const f = item.getAsFile?.();
          if (f) pastedFiles.push(f);
        }
      }
    } else if (clip.files) {
      for (let i = 0; i < clip.files.length; i += 1) {
        const f = clip.files[i];
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void ingestWebFiles(pastedFiles);
    }
  });
  sideFooterEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    sideFooterEl.classList?.add("drag-over");
  });
  sideFooterEl.addEventListener("dragleave", () => {
    sideFooterEl.classList?.remove("drag-over");
  });
  sideFooterEl.addEventListener("drop", (e) => {
    e.preventDefault();
    sideFooterEl.classList?.remove("drag-over");
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      void ingestWebFiles(files);
    }
  });
  footerTextarea.addEventListener("input", () => {
    extraInstruction = footerTextarea.value;
    syncFooterSendButton();
    renderToolbar();
  });
  footerTextarea.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void sendFromFooter();
    }
  });
  footerQueueBtn.addEventListener("click", () => void queueSelectedTargetAsAnnotation());
  footerSendBtn.addEventListener("click", () => void sendFromFooter());

  const toastEl = el("div", "dde-toast");
  toastEl.style.display = "none";
  root.appendChild(toastEl);

  function applyTheme(colors: WebThemeColors): void {
    isDarkUi = isDarkHexColor(colors.surface0);
    root.style.setProperty?.("--dde-bg", colors.surface0);
    root.style.setProperty?.("--dde-surface", colors.surface1);
    root.style.setProperty?.("--dde-surface2", colors.surface2);
    root.style.setProperty?.("--dde-fg", colors.foreground);
    root.style.setProperty?.("--dde-muted", colors.foregroundMuted);
    root.style.setProperty?.("--dde-border", colors.border);
    root.style.setProperty?.("--dde-accent", colors.accent);
    root.style.setProperty?.("--dde-accent-fg", colors.accentForeground);
    root.style.setProperty?.("--dde-success", colors.statusSuccess);
    root.style.setProperty?.("--dde-warning", colors.statusWarning);
    root.style.setProperty?.("--dde-danger", colors.statusDanger);
  }
  applyTheme(options.theme);

  function showToast(msg: string, ms = 2800, action?: { label: string; onClick: () => void }): void {
    toastText = msg;
    toastEl.innerHTML = "";
    toastEl.appendChild(el("span", undefined, msg));
    if (action) {
      const btn = el("button", "dde-toast-link", action.label);
      btn.addEventListener("click", () => {
        toastEl.style.display = "none";
        action.onClick();
      });
      toastEl.appendChild(btn);
    }
    toastEl.style.display = "block";
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastText = null;
      toastEl.style.display = "none";
    }, action ? Math.max(ms, 5200) : ms);
  }

  function closeModal(): void {
    if (modalEl) {
      modalEl.remove();
      modalEl = null;
      scheduleChatViewportSync();
    }
  }

  function closePopover(): void {
    closeSelPill();
    const prevPendingPage = pendingDraftHighlight?.page ?? null;
    pendingDraftHighlight = null;
    if (prevPendingPage !== null && mode === "canvas") {
      renderPinsForPage(prevPendingPage);
    }
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
      scheduleChatViewportSync();
    }
  }

  function clearSelectedTarget(opts?: { clearLocated?: boolean }): void {
    const hadAny = Boolean(selectedTarget || (opts?.clearLocated && locatedBlockId));
    selectedTarget = null;
    if (opts?.clearLocated) locatedBlockId = null;
    closeSelPill();
    if (iframeBoxRectEl) {
      iframeBoxRectEl.remove();
      iframeBoxRectEl = null;
    }
    if (hadAny && mode === "canvas") {
      for (const pageNum of pageNodes.keys()) renderPinsForPage(pageNum);
    }
    if (hadAny && mode === "onlyoffice" && detail && isHtmlExt(detail.ext) && ooIframe?.contentWindow) {
      try {
        ooIframe.contentWindow.postMessage({ source: "dark-doc-editor-paseo", type: "clear-selection" }, "*");
      } catch {
        // ignore
      }
    }
  }

  function closePicker(): void {
    if (pickerEl) {
      pickerEl.remove();
      pickerEl = null;
      renderToolbar();
      scheduleChatViewportSync();
    }
  }

  function openDocumentPicker(): void {
    if (options.lockedRelPath) return;
    if (pickerEl) {
      closePicker();
      return;
    }
    closePopover();
    closeModal();
    pickerFocusIdx = 0;

    const backdrop = el("div", "dde-picker-backdrop");
    const panel = el("div", "dde-picker-panel");
    const top = el("div", "dde-picker-top");
    const searchRow = el("div", "dde-picker-search-row");
    const searchInput = el("input", "dde-input");
    searchInput.placeholder = t("web.pickerSearchPlaceholder");
    searchInput.value = pickerQuery;

    const refreshPickerBtn = el("button", "dde-btn subtle", "↻");
    refreshPickerBtn.title = t("web.pickerRefreshTitle");

    const filtersBar = el("div", "dde-picker-filters");
    const listWrap = el("div", "dde-picker-list");
    const foot = el("div", "dde-picker-foot");

    searchRow.appendChild(searchInput);
    searchRow.appendChild(refreshPickerBtn);
    top.appendChild(searchRow);
    top.appendChild(filtersBar);
    panel.appendChild(top);
    panel.appendChild(listWrap);
    panel.appendChild(foot);
    backdrop.appendChild(panel);

    let flatSelectable: DocSummary[] = [];

    const selectDocAndClose = (relPath: string) => {
      closePicker();
      if (relPath !== selectedRelPath) {
        void loadDoc(relPath);
      }
    };

    const renderPickerContent = () => {
      filtersBar.innerHTML = "";
      listWrap.innerHTML = "";

      const tempDocsCount = documents.filter((d) => isTempOrBackupDoc(d)).length;
      const pendingDocsCount = documents.filter((d) => docPendingCount(d) > 0).length;
      const hasQuery = pickerQuery.trim().length > 0;

      // View mode buttons
      const viewGroup = el("div", "dde-group");
      const views: Array<{ id: PickerView; label: string }> = [
        { id: "recent", label: t("web.pickerTabRecent") },
        { id: "folder", label: t("web.pickerTabFolder") },
        { id: "pending", label: t("web.pickerTabPending", { count: pendingDocsCount }) },
      ];
      for (const v of views) {
        const btn = el("button", `dde-btn${pickerView === v.id ? " active" : ""}`, v.label);
        btn.addEventListener("click", () => {
          pickerView = v.id;
          pickerFocusIdx = 0;
          renderPickerContent();
        });
        viewGroup.appendChild(btn);
      }
      filtersBar.appendChild(viewGroup);

      // Base filter before category so All / Word / PPT counts stay accurate
      const baseFiltered = documents.filter((d) => {
        if (!matchesDocQuery(d, pickerQuery)) return false;
        if (pickerView === "pending" && docPendingCount(d) === 0) return false;
        if (!hasQuery && pickerHideTemp && isTempOrBackupDoc(d) && !pinnedDocs.has(d.relPath) && d.relPath !== selectedRelPath) {
          return false;
        }
        return true;
      });

      let wordCount = 0;
      let pptCount = 0;
      let htmlCount = 0;
      let imageCount = 0;
      for (const d of baseFiltered) {
        if (matchesDocCategory(d, "ppt")) pptCount += 1;
        else if (matchesDocCategory(d, "html")) htmlCount += 1;
        else if (matchesDocCategory(d, "image")) imageCount += 1;
        else wordCount += 1;
      }

      const catGroup = el("div", "dde-group");
      const cats: Array<{ id: DocCategoryFilter; label: string }> = [
        { id: "all", label: t("home.filterAll", { count: baseFiltered.length }) },
        { id: "word", label: t("home.filterWord", { count: wordCount }) },
        { id: "ppt", label: t("home.filterPpt", { count: pptCount }) },
        { id: "html", label: t("home.filterHtml", { count: htmlCount }) },
        { id: "image", label: t("home.filterImage", { count: imageCount }) },
      ];
      for (const c of cats) {
        const btn = el("button", `dde-btn${pickerCategory === c.id ? " active" : ""}`, c.label);
        btn.addEventListener("click", () => {
          pickerCategory = c.id;
          pickerFocusIdx = 0;
          renderPickerContent();
        });
        catGroup.appendChild(btn);
      }
      filtersBar.appendChild(catGroup);

      // Hide temp/backup toggle
      const hideBtn = el(
        "button",
        `dde-btn subtle${pickerHideTemp && !hasQuery ? " active" : ""}`,
        pickerHideTemp
          ? t("web.pickerHideTemp", { count: tempDocsCount })
          : t("web.pickerShowTemp", { count: tempDocsCount }),
      );
      hideBtn.title = t("web.pickerHideTempTitle");
      hideBtn.addEventListener("click", () => {
        pickerHideTemp = !pickerHideTemp;
        saveHideTemp();
        pickerFocusIdx = 0;
        renderPickerContent();
      });
      filtersBar.appendChild(hideBtn);

      const filtered = baseFiltered.filter((d) => matchesDocCategory(d, pickerCategory));

      flatSelectable = [];

      const renderDocRow = (doc: DocSummary) => {
        const idx = flatSelectable.length;
        flatSelectable.push(doc);

        const isCurrent = doc.relPath === selectedRelPath;
        const isPinned = pinnedDocs.has(doc.relPath);
        const pending = docPendingCount(doc);
        const isTemp = isTempOrBackupDoc(doc);
        const badge = formatDocTypeBadge(doc.ext);
        const badgeMod =
          badge.kind === "ppt"
            ? " slide"
            : badge.kind === "html"
              ? " html"
              : badge.kind === "image"
                ? " image"
                : "";

        const row = el(
          "div",
          `dde-picker-row${isCurrent ? " current" : ""}${idx === pickerFocusIdx ? " kbd-active" : ""}`,
        );
        const mainCol = el("div", "dde-picker-row-main");
        const titleWrap = el("div", "dde-picker-row-title-wrap");
        titleWrap.appendChild(el("span", `dde-ext-badge${badgeMod}`, badge.label));
        titleWrap.appendChild(el("div", "dde-picker-row-title", doc.name));
        const subParts = [
          doc.folder || t("group.rootShort"),
          formatFileSize(doc.size),
          isTemp ? t("web.pickerTempBadge") : null,
        ].filter(Boolean);
        const subLine = el("div", "dde-picker-row-sub", subParts.join(" · "));
        mainCol.appendChild(titleWrap);
        mainCol.appendChild(subLine);

        const meta = el("div", "dde-picker-row-meta");
        if (pending > 0) {
          meta.appendChild(el("span", "dde-pill open", t("home.pendingCount", { count: pending })));
        }
        const timeEl = el("span", undefined, formatModifiedDateTime(doc.mtimeMs, undefined, currentLocale));
        timeEl.title = `${formatExactDateTime(doc.mtimeMs)} (${formatRelativeTime(doc.mtimeMs, undefined, currentLocale)})`;
        meta.appendChild(timeEl);

        const star = el("button", `dde-star-btn${isPinned ? " pinned" : ""}`, isPinned ? "★" : "☆");
        star.title = isPinned ? t("web.pickerUnpinTitle") : t("web.pickerPinTitle");
        star.addEventListener("click", (e) => {
          e.stopPropagation();
          if (pinnedDocs.has(doc.relPath)) pinnedDocs.delete(doc.relPath);
          else pinnedDocs.add(doc.relPath);
          savePins();
          renderPickerContent();
        });
        meta.appendChild(star);

        row.appendChild(mainCol);
        row.appendChild(meta);
        row.addEventListener("click", () => selectDocAndClose(doc.relPath));
        listWrap.appendChild(row);
      };

      if (filtered.length === 0) {
        const emptyMsg = el(
          "div",
          "dde-modal-hint",
          hasQuery
            ? t("web.pickerNoMatch", { query: pickerQuery })
            : pickerView === "pending"
              ? t("web.pickerNoPending")
              : t("web.pickerNoVisible"),
        );
        emptyMsg.style.marginTop = "12px";
        listWrap.appendChild(emptyMsg);
      } else if (pickerView === "folder") {
        const folders = groupDocsByFolder(filtered, currentLocale);
        for (const fg of folders) {
          const collapsed = !hasQuery && collapsedFolders.has(fg.folder);
          const fBtn = el(
            "button",
            "dde-picker-folder-btn",
            `${collapsed ? "▸" : "▾"} ${fg.label} (${fg.items.length})${fg.isTempFolder ? ` · ${t("web.pickerTempBadge")}` : ""}`,
          );
          fBtn.addEventListener("click", () => {
            if (collapsedFolders.has(fg.folder)) collapsedFolders.delete(fg.folder);
            else collapsedFolders.add(fg.folder);
            renderPickerContent();
          });
          listWrap.appendChild(fBtn);
          if (!collapsed) {
            for (const doc of fg.items) renderDocRow(doc);
          }
        }
      } else {
        const groups = groupDocsByRecency(filtered, pinnedDocs, undefined, currentLocale);
        for (const grp of groups) {
          listWrap.appendChild(el("div", "dde-picker-group", grp.label));
          for (const doc of grp.items) renderDocRow(doc);
        }
      }

      if (pickerFocusIdx >= flatSelectable.length) {
        pickerFocusIdx = Math.max(0, flatSelectable.length - 1);
      }

      foot.innerHTML = "";
      foot.appendChild(
        el("span", undefined, t("web.pickerFooterStats", { shown: filtered.length, total: documents.length })),
      );
      foot.appendChild(el("span", undefined, t("web.pickerFooterKeys")));
    };

    searchInput.addEventListener("input", () => {
      pickerQuery = searchInput.value;
      pickerFocusIdx = 0;
      renderPickerContent();
    });
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closePicker();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (flatSelectable.length > 0) {
          pickerFocusIdx = (pickerFocusIdx + 1) % flatSelectable.length;
          renderPickerContent();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (flatSelectable.length > 0) {
          pickerFocusIdx = (pickerFocusIdx - 1 + flatSelectable.length) % flatSelectable.length;
          renderPickerContent();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const target = flatSelectable[pickerFocusIdx];
        if (target) selectDocAndClose(target.relPath);
      }
    });

    const triggerPickerRefresh = () => {
      refreshPickerBtn.disabled = true;
      refreshPickerBtn.textContent = "…";
      void refreshList()
        .then(() => {
          if (destroyed) return;
          renderToolbar();
          if (pickerEl) renderPickerContent();
        })
        .catch(() => {})
        .finally(() => {
          refreshPickerBtn.disabled = false;
          refreshPickerBtn.textContent = "↻";
        });
    };
    refreshPickerBtn.addEventListener("click", triggerPickerRefresh);

    panel.addEventListener("click", (e) => e.stopPropagation());
    backdrop.addEventListener("click", closePicker);
    root.appendChild(backdrop);
    pickerEl = backdrop;
    syncChatViewport();
    renderToolbar();
    renderPickerContent();
    searchInput.focus();
    // Refresh workspace file list in background so newly added PPTX/DOCX files show up immediately
    triggerPickerRefresh();
  }

  function shouldUseDarkPaper(): boolean {
    if (!darkPaper) return false;
    if (!detail) return true;
    return isOfficeExt(detail.ext);
  }

  function syncZoomAndPaper(): void {
    const avail = Math.max(460, (stage.clientWidth || 920) - 56);
    const applyDark = shouldUseDarkPaper();
    for (const entry of pageNodes.values()) {
      const isLandscape = entry.page.width > entry.page.height;
      const fitWidth = Math.min(avail, isLandscape ? 980 : 780);
      entry.card.style.width = `${Math.round(fitWidth * zoom)}px`;
      entry.img.className = `dde-page-img${applyDark ? " dark-paper" : ""}`;
    }
    scheduleCanvasTextLayout();
  }

  function rebuildBlockPageMap(): void {
    blockPageMap = buildBlockPageIndex(detail?.pages ?? []);
  }

  function sendCommandToOnlyOffice(cmd: Record<string, unknown>): boolean {
    if (!ooIframe?.contentWindow) return false;
    try {
      ooIframe.contentWindow.postMessage({ source: "dark-doc-editor-paseo", ...cmd }, "*");
      return true;
    } catch {
      return false;
    }
  }

  function populateAgentSelect(selectEl: MinimalElement, filterQuery = ""): void {
    selectEl.innerHTML = "";
    const fq = filterQuery.trim().toLowerCase();
    const matched = agents.filter(
      (a) => !fq || a.title.toLowerCase().includes(fq) || a.shortId.toLowerCase().includes(fq),
    );
    if (matched.length === 0) {
      const emptyOpt = el("option", undefined, agents.length === 0 ? t("web.noAgentsOption") : t("web.noMatchAgentOption"));
      emptyOpt.value = "";
      selectEl.appendChild(emptyOpt);
      return;
    }
    const wsAgents = matched.filter((a) => a.isCurrentWorkspace);
    const otherAgents = matched.filter((a) => !a.isCurrentWorkspace);
    const preferredId =
      selectedAgentId && matched.some((a) => a.id === selectedAgentId)
        ? selectedAgentId
        : (matched[0]?.id ?? null);

    const appendOpt = (a: AgentOption, prefix: string) => {
      const statusTag = a.status === "running" ? t("common.runningTag") : "";
      const curTag = a.isCurrentAgent ? t("common.currentTag") : "";
      const opt = el("option", undefined, `${prefix}${a.title}${curTag}${statusTag}`);
      opt.value = a.id;
      if (a.id === preferredId) opt.setAttribute("selected", "selected");
      selectEl.appendChild(opt);
    };
    for (const a of wsAgents) appendOpt(a, "");
    for (const a of otherAgents.slice(0, 20)) appendOpt(a, t("common.otherWorkspaceTag"));
    if (preferredId) selectEl.value = preferredId;
  }

  function locateBlockOnCanvas(blockId: string): boolean {
    const loc = blockPageMap.get(blockId);
    if (!loc) return false;
    locatedBlockId = blockId;
    for (const pageNum of pageNodes.keys()) {
      renderPinsForPage(pageNum);
    }
    const pageEntry = pageNodes.get(loc.page);
    const hlEl =
      pageEntry?.pinLayer.querySelector(".dde-active-sel-rect") ??
      pageEntry?.pinLayer.querySelector(".dde-block-highlight") ??
      pageEntry?.card;
    hlEl?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    return true;
  }

  function locateBlock(
    blockId: string | null,
    opts?: { fallbackQuote?: string; fallbackPage?: number; switchCanvasIfNeeded?: boolean },
  ): void {
    locatedBlockId = blockId;
    const block = blockId ? detail?.blocks.find((b) => b.id === blockId) ?? null : null;
    const loc = blockId ? blockPageMap.get(blockId) ?? null : null;

    if (mode === "onlyoffice") {
      const searchSource = block?.text || opts?.fallbackQuote || "";
      const snippets = extractSearchSnippets(searchSource);
      if (ooPluginReady && snippets.length > 0 && sendCommandToOnlyOffice({ type: "locate-text", blockId, snippets })) {
        pendingLocateFallbackBlockId = blockId;
        renderSide();
        return;
      }
      if (opts?.switchCanvasIfNeeded && (loc || opts?.fallbackPage)) {
        mode = "canvas";
        modeUserPicked = true;
        renderAll();
        if (blockId && locateBlockOnCanvas(blockId)) return;
        const pageNum = loc?.page ?? opts?.fallbackPage;
        if (pageNum) {
          pageNodes.get(pageNum)?.card.scrollIntoView?.({ behavior: "smooth", block: "center" });
        }
        return;
      }
      if (loc || opts?.fallbackPage) {
        showToast(
          ooPluginReady ? t("web.ooLocateNoMatch") : t("web.ooLocateLoading"),
          3600,
          {
            label: t("web.switchCanvasLocate"),
            onClick: () => {
              mode = "canvas";
              modeUserPicked = true;
              renderAll();
              if (blockId && locateBlockOnCanvas(blockId)) return;
              const pageNum = loc?.page ?? opts?.fallbackPage;
              if (pageNum) {
                pageNodes.get(pageNum)?.card.scrollIntoView?.({ behavior: "smooth", block: "center" });
              }
            },
          },
        );
      } else {
        showToast(t("web.locateUnavailable"), 2400);
      }
      return;
    }

    // Canvas mode
    if (blockId && locateBlockOnCanvas(blockId)) {
      renderSide();
      return;
    }
    const targetPage = loc?.page ?? opts?.fallbackPage;
    if (targetPage) {
      const pageEl = pageNodes.get(targetPage)?.card ?? stage.querySelector(`[data-page="${targetPage}"]`);
      pageEl?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }
    renderSide();
  }

  function focusOutlineLocate(): void {
    sideOpen = true;
    sideTab = "outline";
    renderSide();
    renderToolbar();
    window.setTimeout(() => {
      outlineSearchInputEl?.focus();
      outlineSearchInputEl?.select?.();
    }, 30);
  }

  async function executeTargetedDispatch(input: {
    blockId: string | null;
    page?: number;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    htmlHash?: string;
    htmlPageSig?: string;
    coordSpace?: "viewport" | "stage" | "element" | "element_box";
    anchorSelector?: string;
    anchorTargets?: string[];
    anchorText?: string;
    timingStep?: number;
    scrollRatio?: number;
    selectorHint?: string;
    selectedText?: string;
    paragraphText?: string;
    prevText?: string;
    nextText?: string;
    instruction: string;
    targetAgentId: string;
    recordAnnotation: boolean;
    intent?: ComposerMode;
    openAfterSend?: boolean;
    media?: ChatMediaPayload;
  }): Promise<void> {
    if (!selectedRelPath || !detail) throw new Error(t("web.noOpenDocError"));
    const intent: ComposerMode = input.intent ?? "edit";
    const isAsk = intent === "ask";
    const targetAgent = agents.find((a) => a.id === input.targetAgentId) ?? null;
    const targetTitle = targetAgent?.title ?? input.targetAgentId.slice(0, 8);

    if (
      !isAsk &&
      mode === "onlyoffice" &&
      detail.onlyofficeSessionKey &&
      engine?.onlyofficeAvailable &&
      (ooDirty || ooPendingDiskFlush)
    ) {
      if (ooAutoFlushTimer !== null) {
        window.clearTimeout(ooAutoFlushTimer);
        ooAutoFlushTimer = null;
      }
      showToast(t("web.syncingOoDisk"));
      await options.api.forceSaveOnlyoffice(selectedRelPath, detail.onlyofficeSessionKey);
      await new Promise<void>((r) => window.setTimeout(() => r(), 1000));
      ooDirty = false;
      ooPendingDiskFlush = false;
      options.onDirtyChange?.(false);
    }

    const loc = input.blockId ? blockPageMap.get(input.blockId) ?? null : null;
    const page = input.page ?? loc?.page ?? 1;
    const x = input.x ?? loc?.centerX ?? 0.5;
    const y = input.y ?? loc?.centerY ?? 0.5;
    const w = input.w ?? loc?.rect.w;
    const h = input.h ?? loc?.rect.h;

    let promptToSend = "";
    let createdAnn: Annotation | null = null;
    let resolvedBlockId = input.blockId;

    if (options.api.dispatchBlockEdit) {
      const res = await options.api.dispatchBlockEdit(selectedRelPath, {
        blockId: input.blockId,
        page,
        x,
        y,
        w,
        h,
        ...(input.htmlHash ? { htmlHash: input.htmlHash } : {}),
        ...(input.htmlPageSig ? { htmlPageSig: input.htmlPageSig } : {}),
        ...(input.coordSpace ? { coordSpace: input.coordSpace } : {}),
        ...(input.anchorSelector ? { anchorSelector: input.anchorSelector } : {}),
        ...(input.anchorTargets && input.anchorTargets.length > 0 ? { anchorTargets: input.anchorTargets } : {}),
        ...(input.anchorText ? { anchorText: input.anchorText } : {}),
        ...(typeof input.timingStep === "number" ? { timingStep: input.timingStep } : {}),
        ...(input.scrollRatio !== undefined ? { scrollRatio: input.scrollRatio } : {}),
        selectorHint: input.selectorHint,
        selectedText: input.selectedText,
        paragraphText: input.paragraphText,
        prevText: input.prevText,
        nextText: input.nextText,
        instruction: input.instruction,
        targetAgentId: input.targetAgentId,
        targetAgentTitle: targetTitle,
        recordAnnotation: isAsk ? false : input.recordAnnotation,
        intent,
      });
      promptToSend = res.prompt;
      createdAnn = res.annotation;
      resolvedBlockId = res.resolvedBlockId;
    } else if (isAsk) {
      const zh = isChineseLocale(currentLocale);
      promptToSend = (
        zh
          ? [
              `[DarkDoc提问] 关于文档 \`${selectedRelPath}\`${input.blockId ? `（\`${input.blockId}\`）` : ""}（纯对话，不要修改文档原件）：`,
              input.paragraphText ? `引用段落：「${input.paragraphText.slice(0, 600)}」` : "",
              `问题：${input.instruction}`,
            ]
          : [
              `[DarkDocAsk] About document \`${selectedRelPath}\`${input.blockId ? ` (\`${input.blockId}\`)` : ""} (read-only Q&A, do NOT edit file):`,
              input.paragraphText ? `Excerpt: "${input.paragraphText.slice(0, 600)}"` : "",
              `Question: ${input.instruction}`,
            ]
      )
        .filter(Boolean)
        .join("\n\n");
    } else {
      const zh = isChineseLocale(currentLocale);
      promptToSend = (
        zh
          ? [
              `请修改文档 \`${selectedRelPath}\` 中的定位内容${input.blockId ? `（\`${input.blockId}\`）` : ""}：`,
              input.paragraphText ? `原文：「${input.paragraphText.slice(0, 600)}」` : "",
              `修改要求：${input.instruction}`,
            ]
          : [
              `Please revise the targeted content in \`${selectedRelPath}\`${input.blockId ? ` (\`${input.blockId}\`)` : ""}:`,
              input.paragraphText ? `Original: "${input.paragraphText.slice(0, 600)}"` : "",
              `Instruction: ${input.instruction}`,
            ]
      )
        .filter(Boolean)
        .join("\n\n");
    }

    await options.api.sendToAgent(promptToSend, input.targetAgentId, input.media);

    selectedAgentId = input.targetAgentId;
    if (resolvedBlockId) {
      locatedBlockId = resolvedBlockId;
      if (!isAsk) lastDispatchedBlockId = resolvedBlockId;
    }

    if (isAsk) {
      sideOpen = true;
      sideTab = "chat";
      renderSide();
      renderToolbar();
      showToast(t("web.askedToast", { title: targetTitle }), 3600);
      return;
    }

    fastPollUntil = Date.now() + 45_000;
    if (createdAnn && detail) {
      detail.annotations = [...detail.annotations, createdAnn];
      highlightedAnnId = createdAnn.id;
    }
    if (selectedRelPath) {
      void options.api
        .getDocumentVersion(selectedRelPath)
        .then((v) => {
          lastKnownVersion = v.version;
        })
        .catch(() => {});
    }
    refreshAnnotationUi();

    const blockTag = resolvedBlockId ? ` [${resolvedBlockId}]` : "";
    if (input.openAfterSend && options.api.openAgent) {
      options.api.openAgent(input.targetAgentId);
      showToast(t("web.dispatchedToast", { title: targetTitle, block: blockTag }));
    } else {
      showToast(
        t("web.dispatchedRefreshToast", { title: targetTitle, block: blockTag }),
        4800,
        sideTab !== "chat" || !sideOpen
          ? {
              label: t("web.viewRightChat"),
              onClick: () => {
                sideOpen = true;
                sideTab = "chat";
                renderSide();
                renderToolbar();
              },
            }
          : undefined,
      );
    }
  }

  function selectTargetForComposer(input: {
    block?: DocBlock | null;
    blockId?: string | null;
    page?: number | null;
    x?: number;
    y?: number;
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
    htmlHash?: string;
    htmlPageSig?: string;
    scrollRatio?: number;
    rects?: HighlightRect[];
    selectorHint?: string;
    selectedText?: string;
    paragraphText?: string;
    prevText?: string;
    nextText?: string;
    prefillInstruction?: string;
    focusInput?: boolean;
  }): void {
    if (!detail || !selectedRelPath) return;

    let block = input.block ?? (input.blockId ? detail.blocks.find((b) => b.id === input.blockId) ?? null : null);
    if (!block && (input.paragraphText || input.selectedText)) {
      const matched = matchTextToBlock(detail.blocks, {
        selectedText: input.selectedText,
        paragraphText: input.paragraphText,
        prevText: input.prevText,
        nextText: input.nextText,
      });
      if (matched) block = matched.block;
    }

    const blockId = block?.id ?? input.blockId ?? null;
    const loc = blockId ? blockPageMap.get(blockId) ?? null : null;
    const page = input.page ?? loc?.page ?? null;
    const paragraphText = (block?.text || input.paragraphText || input.selectedText || "").trim();
    const selectedText = (input.selectedText ?? "").trim();
    if (!selectedText && !paragraphText) return;

    if (paragraphText) lastCursorParagraphText = paragraphText;
    saveReadPos(selectedRelPath, {
      ...(blockId ? { blockId } : {}),
      ...(page ? { page } : {}),
      ...(paragraphText ? { paragraphText: paragraphText.slice(0, 320) } : {}),
      ...(input.prevText || input.nextText ? { neighborText: (input.prevText || input.nextText || "").slice(0, 260) } : {}),
    });

    let resolvedRects: HighlightRect[] | undefined =
      input.rects && input.rects.length > 0 ? input.rects.map((r) => ({ ...r })) : undefined;
    if (!resolvedRects && page !== null) {
      if (input.x !== undefined && input.y !== undefined && input.w && input.h) {
        resolvedRects = [{ page, x: input.x, y: input.y, w: input.w, h: input.h }];
      } else if (loc && loc.page === page) {
        const padX = 0.005;
        const padY = 0.003;
        const lx = Math.max(0, loc.rect.x - padX);
        const ly = Math.max(0, loc.rect.y - padY);
        resolvedRects = [
          {
            page,
            x: lx,
            y: ly,
            w: Math.min(1 - lx, loc.rect.w + padX * 2),
            h: Math.min(1 - ly, loc.rect.h + padY * 2),
          },
        ];
      }
    }

    selectedTarget = {
      blockId,
      page,
      x: input.x ?? loc?.rect.x,
      y: input.y ?? loc?.rect.y,
      w: input.w ?? loc?.rect.w,
      h: input.h ?? loc?.rect.h,
      saveX: input.saveX,
      saveY: input.saveY,
      saveW: input.saveW,
      saveH: input.saveH,
      coordSpace: input.coordSpace,
      anchorSelector: input.anchorSelector,
      anchorTargets: input.anchorTargets,
      anchorText: input.anchorText,
      timingStep: input.timingStep,
      htmlHash: input.htmlHash,
      htmlPageSig: input.htmlPageSig,
      scrollRatio: input.scrollRatio,
      rects: resolvedRects,
      selectorHint: input.selectorHint,
      selectedText,
      paragraphText: paragraphText || selectedText,
      prevText: input.prevText ?? "",
      nextText: input.nextText ?? "",
    };

    if (blockId) {
      locatedBlockId = blockId;
    }
    if (mode === "canvas") {
      for (const pageNum of pageNodes.keys()) renderPinsForPage(pageNum);
    }

    if (input.prefillInstruction !== undefined) {
      extraInstruction = input.prefillInstruction;
      footerTextarea.value = extraInstruction;
    }

    if (input.focusInput && !sideOpen) {
      sideOpen = true;
      renderSide();
    } else {
      renderSideFooter();
    }
    renderToolbar();

    if (input.focusInput) {
      window.setTimeout(() => {
        footerTextarea.focus();
      }, 20);
    }
  }

  function renderPinsForPage(pageNum: number): void {
    const entry = pageNodes.get(pageNum);
    if (!entry) return;
    entry.pinLayer.innerHTML = "";

    const hasPendingHere = Boolean(pendingDraftHighlight && pendingDraftHighlight.page === pageNum);

    // 1. Persistent highlight for active text drag / box / paragraph selection (stays visible while typing!)
    const selRects = hasPendingHere
      ? []
      : (selectedTarget?.rects ?? []).filter((r) => r.page === pageNum);
    for (const r of selRects) {
      const selEl = el("div", `dde-active-sel-rect${r.kind === "region" ? " region" : ""}`);
      selEl.style.left = `${(r.x * 100).toFixed(3)}%`;
      selEl.style.top = `${(r.y * 100).toFixed(3)}%`;
      selEl.style.width = `${(r.w * 100).toFixed(3)}%`;
      selEl.style.height = `${(r.h * 100).toFixed(3)}%`;
      entry.pinLayer.appendChild(selEl);
    }

    // 2. Highlight currently located paragraph across its bounding rect (when not already shown by selRects/pending)
    if (locatedBlockId && selRects.length === 0 && !hasPendingHere) {
      const loc = blockPageMap.get(locatedBlockId);
      if (loc && loc.page === pageNum) {
        const hl = el("div", "dde-block-highlight");
        const padX = 0.006;
        const padY = 0.004;
        const lx = Math.max(0, loc.rect.x - padX);
        const ly = Math.max(0, loc.rect.y - padY);
        const lw = Math.min(1 - lx, loc.rect.w + padX * 2);
        const lh = Math.min(1 - ly, loc.rect.h + padY * 2);
        hl.style.left = `${(lx * 100).toFixed(3)}%`;
        hl.style.top = `${(ly * 100).toFixed(3)}%`;
        hl.style.width = `${(lw * 100).toFixed(3)}%`;
        hl.style.height = `${(lh * 100).toFixed(3)}%`;
        entry.pinLayer.appendChild(hl);
      }
    }

    // 3. Persistent pending marquee box / pin highlight while the annotation popover is open
    if (pendingDraftHighlight && pendingDraftHighlight.page === pageNum) {
      if (pendingDraftHighlight.w && pendingDraftHighlight.h) {
        for (const sr of (pendingDraftHighlight.rects ?? []).filter((r) => r.page === pageNum)) {
          const subEl = el("div", "dde-pending-subrect");
          subEl.style.left = `${(sr.x * 100).toFixed(3)}%`;
          subEl.style.top = `${(sr.y * 100).toFixed(3)}%`;
          subEl.style.width = `${(sr.w * 100).toFixed(3)}%`;
          subEl.style.height = `${(sr.h * 100).toFixed(3)}%`;
          entry.pinLayer.appendChild(subEl);
        }
        const pendingBox = el("div", "dde-pending-rect");
        pendingBox.style.left = `${(pendingDraftHighlight.x * 100).toFixed(3)}%`;
        pendingBox.style.top = `${(pendingDraftHighlight.y * 100).toFixed(3)}%`;
        pendingBox.style.width = `${(pendingDraftHighlight.w * 100).toFixed(3)}%`;
        pendingBox.style.height = `${(pendingDraftHighlight.h * 100).toFixed(3)}%`;
        entry.pinLayer.appendChild(pendingBox);
      }
      const pendingPin = el("div", "dde-pending-pin", "+");
      pendingPin.style.left = `${(pendingDraftHighlight.x * 100).toFixed(3)}%`;
      pendingPin.style.top = `${(pendingDraftHighlight.y * 100).toFixed(3)}%`;
      entry.pinLayer.appendChild(pendingPin);
    }

    const allPages = detail?.pages ?? [];
    const pageAnns = (detail?.annotations ?? []).filter(
      (a) =>
        resolveAnnotationPage(a, allPages) === pageNum &&
        (a.status !== "resolved" || showResolvedPins || a.id === highlightedAnnId),
    );
    const pageMetaBoxes = allPages.find((p) => p.page === pageNum)?.boxes ?? [];
    for (const ann of pageAnns) {
      const proj = projectAnnotationOnPage(ann, pageMetaBoxes);
      if (!proj) continue;
      if (proj.w && proj.h) {
        const boxEl = el(
          "div",
          `dde-ann-rect ${ann.status}${highlightedAnnId === ann.id ? " highlight" : ""}`,
        );
        boxEl.style.left = `${proj.x * 100}%`;
        boxEl.style.top = `${proj.y * 100}%`;
        boxEl.style.width = `${proj.w * 100}%`;
        boxEl.style.height = `${proj.h * 100}%`;
        boxEl.title = `#${ann.number}: ${ann.body}`;
        boxEl.addEventListener("click", (e) => {
          e.stopPropagation();
          openAnnotationPopover({
            page: ann.page,
            x: proj.x,
            y: proj.y,
            w: proj.w,
            h: proj.h,
            blockId: ann.blockId,
            quote: ann.quote,
            existing: ann,
            clientX: e.clientX,
            clientY: e.clientY,
          });
        });
        entry.pinLayer.appendChild(boxEl);
      }

      const pin = el(
        "button",
        `dde-pin ${ann.status}${highlightedAnnId === ann.id ? " highlight" : ""}`,
        String(ann.number),
      );
      pin.style.left = `${proj.x * 100}%`;
      pin.style.top = `${proj.y * 100}%`;
      pin.title = `#${ann.number} (${ann.status}): ${ann.body}`;
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        highlightedAnnId = ann.id;
        sideTab = "notes";
        sideOpen = true;
        refreshAnnotationUi();
        openAnnotationPopover({
          page: ann.page,
          x: proj.x,
          y: proj.y,
          w: proj.w,
          h: proj.h,
          blockId: ann.blockId,
          quote: ann.quote,
          existing: ann,
          clientX: e.clientX,
          clientY: e.clientY,
        });
      });
      entry.pinLayer.appendChild(pin);
    }
  }

  /** Clear resolved highlight/block/region boxes so finished Agent edits never leave stale boxes on screen. */
  function pruneResolvedVisualMarkers(prevAnnotations?: Annotation[] | null, fileUpdated = false): void {
    if (!detail) return;
    const prevById = new Map((prevAnnotations ?? []).map((a) => [a.id, a]));
    const newlyResolved = detail.annotations.filter(
      (a) => a.status === "resolved" && prevById.get(a.id)?.status !== "resolved",
    );

    if (highlightedAnnId && !showResolvedPins) {
      const hAnn = detail.annotations.find((a) => a.id === highlightedAnnId);
      if (!hAnn || hAnn.status === "resolved") {
        highlightedAnnId = null;
      }
    }

    if (newlyResolved.length > 0 || fileUpdated) {
      if (
        locatedBlockId &&
        (fileUpdated || newlyResolved.some((a) => !a.blockId || a.blockId === locatedBlockId))
      ) {
        locatedBlockId = null;
      }
      if (iframeBoxRectEl) {
        iframeBoxRectEl.remove();
        iframeBoxRectEl = null;
      }
      if (selectedTarget && newlyResolved.length > 0) {
        const selMatchesResolved = newlyResolved.some(
          (a) =>
            (a.blockId && a.blockId === selectedTarget!.blockId) ||
            (Boolean(a.w && a.h) && Boolean(selectedTarget!.w && selectedTarget!.h)),
        );
        if (selMatchesResolved) {
          clearSelectedTarget({ clearLocated: true });
        }
      }
    }
  }

  function syncLiveHtmlMarkersToIframe(): void {
    if (mode !== "onlyoffice" || !detail || !isHtmlExt(detail.ext) || !ooIframe?.contentWindow) return;
    const markers = detail.annotations
      .filter((a) => showResolvedPins || a.status !== "resolved")
      .map((a) => ({
        id: a.id,
        number: a.number,
        status: a.status,
        x: a.x,
        y: a.y,
        w: a.w,
        h: a.h,
        body: a.body,
        quote: a.quote,
        htmlHash: a.htmlHash,
        htmlPageSig: a.htmlPageSig,
        coordSpace: a.coordSpace,
        anchorSelector: a.anchorSelector,
        anchorTargets: a.anchorTargets,
        anchorText: a.anchorText,
        scrollRatio: a.scrollRatio,
      }));
    try {
      ooIframe.contentWindow.postMessage(
        {
          source: "dark-doc-editor-paseo",
          type: "set-markers",
          markers,
        },
        "*",
      );
    } catch {
      // ignore postMessage before iframe is ready
    }
  }

  /** Lightweight incremental refresh: updates pins, side panel, toolbar badge, and status bar without touching page <img> elements or scroll position. */
  function refreshAnnotationUi(): void {
    for (const pageNum of pageNodes.keys()) {
      renderPinsForPage(pageNum);
    }
    syncLiveHtmlMarkersToIframe();
    renderToolbar();
    renderSide();
    renderStatusBar();
  }

  function syncNativeSelection(nextDetail: DocumentDetail, isNewDoc: boolean): void {
    const unresolvedIds = new Set(nextDetail.nativeComments.filter((c) => !c.resolved).map((c) => c.id));
    const validEditIds = new Set(nextDetail.userEdits.filter((e) => !e.acknowledged).map((e) => e.id));
    const aiKey = (c: { text: string }) => c.text.trim();
    if (isNewDoc || nativeSelectionInitializedFor !== nextDetail.relPath) {
      selectedNativeIds.clear();
      selectedEditIds.clear();
      seenAiNativeKeys.clear();
      // Normal Word comments are for client/human review and NEVER auto-enter the Agent queue.
      // Only comments explicitly starting with @ai auto-select for Agent.
      for (const c of nextDetail.nativeComments) {
        if (!c.resolved && isAiNativeComment(c.text)) {
          selectedNativeIds.add(c.id);
          seenAiNativeKeys.add(c.id);
          seenAiNativeKeys.add(aiKey(c));
        }
      }
      nativeSelectionInitializedFor = nextDetail.relPath;
      nativeSectionExpanded = selectedNativeIds.size > 0;
      trackedSectionExpanded = false;
      includeTrackedChanges = false;
      return;
    }
    // Keep user's manual selections while removing resolved/deleted IDs;
    // only auto-select brand-new @ai comments (never re-select one the user manually unchecked).
    for (const id of [...selectedNativeIds]) {
      if (!unresolvedIds.has(id)) selectedNativeIds.delete(id);
    }
    for (const id of [...selectedEditIds]) {
      if (!validEditIds.has(id)) selectedEditIds.delete(id);
    }
    let addedNewAi = false;
    for (const c of nextDetail.nativeComments) {
      if (!c.resolved && isAiNativeComment(c.text) && !seenAiNativeKeys.has(c.id) && !seenAiNativeKeys.has(aiKey(c))) {
        selectedNativeIds.add(c.id);
        seenAiNativeKeys.add(c.id);
        seenAiNativeKeys.add(aiKey(c));
        addedNewAi = true;
      }
    }
    if (addedNewAi) nativeSectionExpanded = true;
  }

  function selectedNativeCount(): number {
    if (!detail) return 0;
    return detail.nativeComments.filter((c) => !c.resolved && selectedNativeIds.has(c.id)).length;
  }

  function selectedEditCount(): number {
    if (!detail) return 0;
    return detail.userEdits.filter((e) => !e.acknowledged && selectedEditIds.has(e.id)).length;
  }

  function pendingFeedbackCount(): number {
    if (!detail) return 0;
    const openAnn = detail.annotations.filter(isAnnotationOpen).length;
    const chosenNative = selectedNativeCount();
    const chosenTracked = includeTrackedChanges ? detail.trackedChanges.length : 0;
    const chosenEdits = selectedEditCount();
    return openAnn + chosenNative + chosenTracked + chosenEdits;
  }

  function renderToolbar(): void {
    toolbar.innerHTML = "";

    // Document picker trigger button (unless locked by FilePanel)
    if (!options.lockedRelPath) {
      const curDoc = documents.find((d) => d.relPath === selectedRelPath) ?? null;
      const trigger = el("button", `dde-picker-trigger${pickerEl ? " open" : ""}`);
      trigger.title = curDoc
        ? t("web.selectDocTriggerTitle", { path: curDoc.relPath })
        : t("web.selectDocEmptyTitle");
      const displayLabel = curDoc
        ? curDoc.name
        : selectedRelPath
          ? selectedRelPath.split("/").pop() ?? selectedRelPath
          : documents.length === 0
            ? t("web.noDocsInWorkspace")
            : t("web.chooseDoc");
      trigger.appendChild(el("span", "dde-picker-trigger-name", displayLabel));
      if (documents.length > 0) {
        trigger.appendChild(el("span", "dde-picker-trigger-kbd", `${documents.length} ▾`));
      }
      trigger.addEventListener("click", () => {
        openDocumentPicker();
      });
      toolbar.appendChild(trigger);
    } else {
      const titleTag = el("span", "dde-btn subtle", detail?.name ?? selectedRelPath ?? "");
      toolbar.appendChild(titleTag);
    }

    const activeExt =
      detail?.ext ??
      (selectedRelPath && selectedRelPath.includes(".")
        ? selectedRelPath.slice(selectedRelPath.lastIndexOf(".") + 1).toLowerCase()
        : "");
    const activeIsImage = Boolean(activeExt && isImageExt(activeExt));
    const activeIsHtml = Boolean(activeExt && isHtmlExt(activeExt));
    const activeIsSlide = Boolean(activeExt && isSlideExt(activeExt));
    const activeIsVisual = Boolean(activeExt && isVisualMediaExt(activeExt));
    const activeIsOffice = !activeExt || isOfficeExt(activeExt);

    // Mode switcher: hidden for images (always Canvas), Live HTML vs Canvas for HTML, ONLYOFFICE vs Canvas for Office
    if (!activeIsImage) {
      const modeGroup = el("div", "dde-group");
      const primaryBtn = el("button", `dde-btn${!slideshowMode && mode === "onlyoffice" ? " active" : ""}`);
      if (activeIsHtml) {
        primaryBtn.appendChild(el("span", "dde-dot online"));
        primaryBtn.appendChild(el("span", undefined, t("web.htmlPreviewBtn")));
        primaryBtn.title = t("web.htmlPreviewBtnTitle");
        primaryBtn.addEventListener("click", () => {
          slideshowMode = false;
          if (mode === "canvas") captureCanvasReadPos();
          mode = "onlyoffice";
          modeUserPicked = true;
          boxSelectMode = false;
          if (selectedRelPath && !detail?.htmlPreviewPath) {
            void loadDoc(selectedRelPath);
          } else {
            renderAll();
          }
        });
      } else {
        const ooDot = el("span", `dde-dot ${engine?.onlyofficeAvailable ? "online" : "offline"}`);
        primaryBtn.appendChild(ooDot);
        primaryBtn.appendChild(el("span", undefined, t("web.ooBtn")));
        primaryBtn.title = engine?.onlyofficeAvailable
          ? t("web.ooBtnOnlineTitle")
          : t("web.ooBtnOfflineTitle", { message: engine?.onlyofficeMessage ?? "" });
        primaryBtn.addEventListener("click", () => {
          slideshowMode = false;
          if (mode === "canvas") captureCanvasReadPos();
          mode = "onlyoffice";
          modeUserPicked = true;
          if (activeIsVisual) boxSelectMode = false;
          if (selectedRelPath && engine?.onlyofficeAvailable && !detail?.onlyofficeEditorUrl) {
            void loadDoc(selectedRelPath);
          } else {
            renderAll();
          }
        });
      }

      const canvasBtn = el("button", `dde-btn${!slideshowMode && mode === "canvas" ? " active" : ""}`, t("web.canvasBtn"));
      canvasBtn.title = t("web.canvasBtnTitle");
      canvasBtn.addEventListener("click", () => {
        slideshowMode = false;
        mode = "canvas";
        modeUserPicked = true;
        if (selectedRelPath && (!detail || detail.pages.length === 0)) {
          void loadDoc(selectedRelPath);
        } else {
          renderAll();
        }
      });

      modeGroup.appendChild(primaryBtn);
      modeGroup.appendChild(canvasBtn);

      if (activeIsSlide) {
        const playBtn = el(
          "button",
          `dde-btn${slideshowMode ? " active" : ""}`,
          slideshowMode ? t("slide.exitBtn") : `▶ ${t("slide.playBtn")}`,
        );
        playBtn.title = t("slide.playTitle");
        playBtn.addEventListener("click", () => {
          if (slideshowMode) {
            slideshowMode = false;
            slideshowNotesOpen = false;
            slideshowRotated = false;
            if (document.fullscreenElement) {
              void document.exitFullscreen?.();
            }
            renderAll();
            return;
          }
          slideshowMode = true;
          mode = "canvas";
          modeUserPicked = true;
          boxSelectMode = false;
          const savedPg = selectedRelPath ? readPosMap.get(selectedRelPath)?.page : undefined;
          slideshowPage = clampSlidePage(savedPg ?? slideshowPage, detail?.pages.length ?? 1);
          if (selectedRelPath && (!detail || detail.pages.length === 0)) {
            void loadDoc(selectedRelPath);
          } else {
            renderAll();
          }
        });
        modeGroup.appendChild(playBtn);
      }

      toolbar.appendChild(modeGroup);
    }

    // Explicit Region Box Select toggle for HTML, PPT, and Images (works in BOTH Live/ONLYOFFICE and Canvas without disturbing normal interaction when OFF)
    if (activeIsVisual) {
      const boxBtn = el(
        "button",
        `dde-btn subtle${boxSelectMode ? " active" : ""}`,
        boxSelectMode ? t("web.boxModeActive") : t("web.boxModeIdle"),
      );
      boxBtn.title = boxSelectMode ? t("web.boxModeActiveTitle") : t("web.boxModeIdleTitle");
      boxBtn.addEventListener("click", () => {
        boxSelectMode = !boxSelectMode;
        if (mode === "canvas") {
          for (const entry of pageNodes.values()) {
            entry.overlay.className = `dde-page-overlay${boxSelectMode ? " box-mode" : " visual-browse"}`;
          }
        } else {
          syncIframeBoxOverlay();
        }
        renderToolbar();
      });
      toolbar.appendChild(boxBtn);
    }

    // Canvas mode controls
    if (mode === "canvas") {
      const zoomGroup = el("div", "dde-group");
      const zOut = el("button", "dde-btn", "−");
      zOut.addEventListener("click", () => {
        zoom = Math.max(0.5, Math.round((zoom - 0.15) * 100) / 100);
        syncZoomAndPaper();
        renderToolbar();
      });
      const zLbl = el("button", "dde-btn", `${Math.round(zoom * 100)}%`);
      zLbl.addEventListener("click", () => {
        zoom = 1;
        syncZoomAndPaper();
        renderToolbar();
      });
      const zIn = el("button", "dde-btn", "+");
      zIn.addEventListener("click", () => {
        zoom = Math.min(2.2, Math.round((zoom + 0.15) * 100) / 100);
        syncZoomAndPaper();
        renderToolbar();
      });
      zoomGroup.appendChild(zOut);
      zoomGroup.appendChild(zLbl);
      zoomGroup.appendChild(zIn);
      toolbar.appendChild(zoomGroup);

      if (!activeIsVisual) {
        const pinModeBtn = el(
          "button",
          `dde-btn subtle${quickPinMode ? " active" : ""}`,
          quickPinMode ? t("web.quickPinActive") : t("web.quickPinIdle"),
        );
        pinModeBtn.title = quickPinMode ? t("web.quickPinActiveTitle") : t("web.quickPinIdleTitle");
        pinModeBtn.addEventListener("click", () => {
          quickPinMode = !quickPinMode;
          for (const entry of pageNodes.values()) {
            entry.overlay.className = `dde-page-overlay${quickPinMode ? " pin-mode" : ""}`;
          }
          renderToolbar();
          if (quickPinMode) {
            closeSelPill();
            showToast(t("web.quickPinEnabledToast"), 3800);
          } else {
            showToast(t("web.quickPinDisabledToast"), 1800);
          }
        });
        toolbar.appendChild(pinModeBtn);

        const helpBtn = el("button", "dde-btn subtle", "?");
        helpBtn.title = t("web.helpBtnTitle");
        helpBtn.addEventListener("click", () => {
          showToast(t("web.helpToast"), 5000);
        });
        toolbar.appendChild(helpBtn);
      }
    } else if (activeIsOffice && detail?.onlyofficeSessionKey && engine?.onlyofficeAvailable) {
      const syncBtn = el("button", "dde-btn subtle", ooDirty ? t("web.syncSaveDirty") : t("web.syncSave"));
      syncBtn.title = t("web.syncSaveTitle");
      syncBtn.addEventListener("click", async () => {
        if (!selectedRelPath || !detail?.onlyofficeSessionKey) return;
        const res = await options.api.forceSaveOnlyoffice(selectedRelPath, detail.onlyofficeSessionKey);
        showToast(res.message);
        if (res.ok) {
          ooDirty = false;
          options.onDirtyChange?.(false);
          window.setTimeout(() => {
            if (selectedRelPath) void refreshSideData(selectedRelPath);
          }, 900);
        }
      });
      toolbar.appendChild(syncBtn);
    }

    // Dark paper toggle (Office docs only — never invert colors of images or HTML web pages)
    if (activeIsOffice) {
      const paperBtn = el(
        "button",
        `dde-btn subtle${darkPaper ? " active" : ""}`,
        darkPaper ? t("web.paperDark") : t("web.paperLight"),
      );
      paperBtn.title = t("web.paperTitle");
      paperBtn.addEventListener("click", () => {
        darkPaper = !darkPaper;
        if (mode === "onlyoffice" && selectedRelPath) {
          void loadDoc(selectedRelPath);
        } else {
          syncZoomAndPaper();
          renderToolbar();
        }
      });
      toolbar.appendChild(paperBtn);
    }

    // Refresh current document only (never re-fetches global agent sessions)
    const refreshBtn = el("button", "dde-btn subtle", loading ? t("common.refreshing") : t("common.refresh"));
    refreshBtn.disabled = loading;
    refreshBtn.addEventListener("click", () => {
      void reloadAll(true, { refreshAgentsToo: false });
    });
    toolbar.appendChild(refreshBtn);

    // Font sync button (Office docs only)
    if (activeIsOffice && options.api.getFontSyncStatus) {
      const missingN = fontStatus?.missingInOnlyoffice.length ?? 0;
      const fontBtn = el(
        "button",
        `dde-btn subtle${missingN > 0 ? " active" : ""}`,
        missingN > 0 ? t("web.fontSyncMissingBtn", { count: missingN }) : t("web.fontSyncBtn"),
      );
      fontBtn.title =
        missingN > 0
          ? t("web.fontSyncMissingTitle", {
              count: missingN,
              fonts: fontStatus!.missingInOnlyoffice.join(", "),
            })
          : t("web.fontSyncOkTitle");
      fontBtn.addEventListener("click", () => {
        void openFontSyncModal();
      });
      toolbar.appendChild(fontBtn);
    }

    // Convert legacy .doc/.wps -> .docx or .ppt/.dps/.odp -> .pptx if applicable
    if (detail && !detail.canDirectEditBlocks && isOfficeExt(detail.ext)) {
      const slide = isSlideExt(detail.ext);
      const convBtn = el("button", "dde-btn subtle", t(slide ? "web.convertPptxBtn" : "web.convertDocxBtn"));
      convBtn.title = t(slide ? "web.convertPptxTitle" : "web.convertDocxTitle");
      convBtn.addEventListener("click", async () => {
        if (!selectedRelPath) return;
        showToast(t(slide ? "web.convertingPptx" : "web.convertingDocx"));
        try {
          const { newRelPath } = await options.api.convertToDocx(selectedRelPath);
          showToast(t("web.convertedDocx", { path: newRelPath }));
          await refreshList();
          await loadDoc(newRelPath);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 4000);
        }
      });
      toolbar.appendChild(convBtn);
    }

    toolbar.appendChild(el("div", "dde-spacer"));

    // Send to Agent button
    const isAskMode = composerMode === "ask";
    const count = isAskMode ? 0 : selectedTarget ? 1 : pendingFeedbackCount();
    const chosenAgent = agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null;
    const sendBtn = el("button", `dde-btn ${isAskMode ? "ask-primary" : "primary"}`);
    sendBtn.disabled = (!isAskMode && !detail) || sending;
    sendBtn.title = isAskMode
      ? selectedTarget
        ? t("web.sendAskSelectedTitle", { agent: chosenAgent?.title ?? "Agent" })
        : t("web.sendAskGeneralTitle", { agent: chosenAgent?.title ?? "Agent" })
      : selectedTarget
        ? t("web.sendEditSelectedTitle", { agent: chosenAgent?.title ?? "Agent" })
        : chosenAgent
          ? t("web.sendToAgentNamedTitle", { agent: chosenAgent.title })
          : t("web.sendToAgentTitle");
    sendBtn.appendChild(
      el("span", undefined, sending ? t("web.sending") : isAskMode ? t("web.sendAskShort") : t("web.sendAgentShort")),
    );
    if (count > 0) {
      sendBtn.appendChild(el("span", "dde-badge", String(count)));
    }
    sendBtn.addEventListener("click", () => {
      void sendFromFooter();
    });
    toolbar.appendChild(sendBtn);

    // Side panel toggle
    const sideBtn = el("button", `dde-btn subtle${sideOpen ? " active" : ""}`, sideOpen ? t("web.hideSide") : t("web.showSide"));
    sideBtn.addEventListener("click", () => {
      sideOpen = !sideOpen;
      renderSide();
      renderToolbar();
      if (slideshowMode) renderStage();
    });
    toolbar.appendChild(sideBtn);
  }

  function openAnnotationPopover(input: {
    page: number;
    x: number;
    y: number;
    w?: number;
    h?: number;
    rects?: HighlightRect[];
    blockId: string | null;
    quote: string;
    coordSpace?: "viewport" | "stage" | "element" | "element_box";
    anchorSelector?: string;
    anchorTargets?: string[];
    anchorText?: string;
    timingStep?: number;
    existing?: Annotation;
    clientX?: number;
    clientY?: number;
  }): void {
    closePopover();
    closeModal();

    if (!input.existing) {
      pendingDraftHighlight = {
        page: input.page,
        x: input.x,
        y: input.y,
        w: input.w,
        h: input.h,
        rects: input.rects,
      };
      if (mode === "canvas") renderPinsForPage(input.page);
    } else {
      highlightedAnnId = input.existing.id;
      if (mode === "canvas") renderPinsForPage(input.page);
    }

    const pop = el("div", "dde-popover");
    const mainRect = main.getBoundingClientRect();
    const popW = 310;
    const popH = 215;
    pop.style.width = `${popW}px`;
    let leftPx = 24;
    let topPx = 24;
    if (input.clientX !== undefined && input.clientY !== undefined && mainRect.width > 0) {
      leftPx = input.clientX - mainRect.left + 14;
      topPx = input.clientY - mainRect.top - 12;
      const maxLeft = Math.max(12, (sideOpen ? mainRect.width - 340 : mainRect.width) - popW - 12);
      const maxTop = Math.max(12, mainRect.height - popH - 12);
      if (leftPx > maxLeft) leftPx = Math.max(12, input.clientX - mainRect.left - popW - 14);
      leftPx = Math.max(12, Math.min(leftPx, maxLeft));
      topPx = Math.max(12, Math.min(topPx, maxTop));
    } else {
      leftPx = Math.max(16, Math.round(((sideOpen ? mainRect.width - 340 : mainRect.width) - popW) / 2));
      topPx = 48;
    }
    pop.style.left = `${Math.round(leftPx)}px`;
    pop.style.top = `${Math.round(topPx)}px`;

    const draftKey = input.existing
      ? `edit::${selectedRelPath ?? ""}::${input.existing.id}`
      : `new::${selectedRelPath ?? ""}`;
    const cachedDraft = popoverDraftCache.get(draftKey);
    const initialBody = cachedDraft !== undefined ? cachedDraft : input.existing?.body ?? "";
    const restoredDraft =
      cachedDraft !== undefined &&
      cachedDraft.trim().length > 0 &&
      (!input.existing || cachedDraft !== input.existing.body);

    const head = el("div", "dde-popover-head");
    const titleWrap = el("span", undefined);
    titleWrap.style.display = "inline-flex";
    titleWrap.style.alignItems = "center";
    titleWrap.style.gap = "6px";
    titleWrap.appendChild(
      el(
        "span",
        undefined,
        input.existing
          ? t("web.popoverEditTitle", { num: input.existing.number, page: input.existing.page })
          : t("web.popoverNewTitle", {
              page: input.page,
              block: input.blockId ? ` · ${input.blockId}` : "",
            }),
      ),
    );
    if (restoredDraft) {
      titleWrap.appendChild(el("span", "dde-pill open", t("mobile.draftBadge")));
    }
    head.appendChild(titleWrap);

    const headRight = el("div", undefined);
    headRight.style.display = "inline-flex";
    headRight.style.alignItems = "center";
    headRight.style.gap = "4px";
    if (restoredDraft) {
      const resetDraftBtn = el(
        "button",
        "dde-btn subtle",
        input.existing ? t("mobile.restoreOriginalBtn") : t("common.clear"),
      );
      resetDraftBtn.addEventListener("click", () => {
        popoverDraftCache.delete(draftKey);
        textarea.value = input.existing?.body ?? "";
        resetDraftBtn.remove();
        textarea.focus();
      });
      headRight.appendChild(resetDraftBtn);
    }
    const closeX = el("button", "dde-btn", "✕");
    closeX.addEventListener("click", closePopover);
    headRight.appendChild(closeX);
    head.appendChild(headRight);
    pop.appendChild(head);

    if (input.quote.trim()) {
      pop.appendChild(el("div", "dde-quote", input.quote.slice(0, 160)));
    }

    const textarea = el("textarea", "dde-textarea");
    textarea.placeholder = t("web.popoverPlaceholder");
    textarea.value = initialBody;
    textarea.style.minHeight = "68px";
    textarea.addEventListener("input", () => {
      const val = textarea.value;
      if (input.existing) {
        if (val.trim().length > 0 && val !== input.existing.body) popoverDraftCache.set(draftKey, val);
        else popoverDraftCache.delete(draftKey);
      } else if (val.trim().length > 0) {
        popoverDraftCache.set(draftKey, val);
      } else {
        popoverDraftCache.delete(draftKey);
      }
    });
    pop.appendChild(textarea);

    const actions = el("div", "dde-modal-actions");
    actions.style.justifyContent = "space-between";
    actions.appendChild(el("span", "dde-popover-tip", t("web.popoverTip")));

    const btnGroup = el("div", "dde-modal-actions");
    btnGroup.style.gap = "6px";

    if (!input.existing) {
      const toChatBtn = el("button", "dde-btn", t("web.toChatBtn"));
      toChatBtn.title = t("web.popoverToChatTitle");
      toChatBtn.addEventListener("click", () => {
        const draftBody = textarea.value.trim();
        popoverDraftCache.delete(draftKey);
        const block = input.blockId ? detail?.blocks.find((b) => b.id === input.blockId) ?? null : null;
        const targetRects: HighlightRect[] =
          input.w && input.h
            ? [{ page: input.page, x: input.x, y: input.y, w: input.w, h: input.h }]
            : input.rects ?? [];
        const fallbackLabel = t("block.pageBoxFallback", { page: input.page });
        closePopover();
        selectTargetForComposer({
          block,
          blockId: input.blockId,
          page: input.page,
          x: input.x,
          y: input.y,
          w: input.w,
          h: input.h,
          rects: targetRects,
          selectedText: input.quote.trim() || fallbackLabel,
          paragraphText: block?.text || input.quote.trim() || fallbackLabel,
          prefillInstruction: draftBody || undefined,
          focusInput: true,
        });
      });
      btnGroup.appendChild(toChatBtn);
    }

    const saveBtn = el("button", "dde-btn primary", input.existing ? t("common.update") : t("web.saveNoteBtn"));
    const doSave = async (reopen?: boolean) => {
      const body = textarea.value.trim();
      if (!body || !selectedRelPath) return;
      saveBtn.disabled = true;
      try {
        if (input.existing) {
          const updated = await options.api.updateAnnotation(selectedRelPath, input.existing.id, {
            body,
            ...(reopen ? { status: "open" as const } : {}),
          });
          if (detail) {
            detail.annotations = detail.annotations.map((a) => (a.id === updated.id ? updated : a));
          }
        } else {
          const created = await options.api.addAnnotation(selectedRelPath, {
            page: input.page,
            x: input.x,
            y: input.y,
            w: input.w,
            h: input.h,
            ...(input.coordSpace ? { coordSpace: input.coordSpace } : {}),
            ...(input.anchorSelector ? { anchorSelector: input.anchorSelector } : {}),
            ...(input.anchorTargets && input.anchorTargets.length > 0 ? { anchorTargets: input.anchorTargets } : {}),
            ...(input.anchorText ? { anchorText: input.anchorText } : {}),
            ...(typeof input.timingStep === "number" ? { timingStep: input.timingStep } : {}),
            blockId: input.blockId,
            quote: input.quote,
            body,
          });
          if (detail) detail.annotations = [...detail.annotations, created];
          // Clear single-paragraph lock so the batch queue count ("发给 Agent N") is immediately visible
          clearSelectedTarget({ clearLocated: false });
        }
        popoverDraftCache.delete(draftKey);
        closePopover();
        refreshAnnotationUi();
        if (selectedRelPath) {
          void options.api
            .getDocumentVersion(selectedRelPath)
            .then((v) => {
              lastKnownVersion = v.version;
            })
            .catch(() => {});
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 3500);
        saveBtn.disabled = false;
      }
    };
    if (input.existing && input.existing.status !== "open") {
      const reopenBtn = el(
        "button",
        "dde-btn",
        input.existing.status === "resolved" ? t("mobile.saveAndReopenBtn") : t("mobile.saveAndQueueBtn"),
      );
      reopenBtn.addEventListener("click", () => void doSave(true));
      btnGroup.appendChild(reopenBtn);
    }
    saveBtn.addEventListener("click", () => void doSave(false));

    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void doSave(false);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closePopover();
      }
    });

    btnGroup.appendChild(saveBtn);
    actions.appendChild(btnGroup);
    pop.appendChild(actions);

    pop.addEventListener("click", (e) => e.stopPropagation());
    main.appendChild(pop);
    popoverEl = pop;
    syncChatViewport();
    textarea.focus();
  }

  function arrayBufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i]!;
      const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
      const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
      const triple = (a << 16) | (b << 8) | c;
      out += chars[(triple >> 18) & 63]!;
      out += chars[(triple >> 12) & 63]!;
      out += i + 1 < bytes.length ? chars[(triple >> 6) & 63]! : "=";
      out += i + 2 < bytes.length ? chars[triple & 63]! : "=";
    }
    return out;
  }

  async function refreshFontStatus(relPath?: string | null): Promise<void> {
    if (!options.api.getFontSyncStatus) return;
    try {
      fontStatus = await options.api.getFontSyncStatus(relPath ?? selectedRelPath ?? undefined);
      renderToolbar();
    } catch {
      // non-fatal
    }
  }

  async function openFontSyncModal(): Promise<void> {
    if (!options.api.getFontSyncStatus) return;
    closePicker();
    closePopover();
    closeModal();

    const backdrop = el("div", "dde-modal-backdrop");
    const modal = el("div", "dde-modal");
    modal.style.width = "min(640px, 100%)";

    const renderBody = (status: FontSyncStatus | null, busyText?: string, syncResult?: { message: string; command?: string; ok?: boolean }) => {
      modal.innerHTML = "";
      modal.appendChild(el("h3", undefined, t("web.fontModalTitle")));
      modal.appendChild(el("div", "dde-modal-hint", t("web.fontModalIntro")));

      if (!status) {
        modal.appendChild(el("div", "dde-modal-hint", t("web.fontModalLoading")));
      } else {
        const missCount = status.missingInOnlyoffice.length;
        modal.appendChild(
          el(
            "div",
            missCount > 0 ? "dde-modal-warn" : "dde-diff-add",
            status.docFonts.length === 0
              ? t("web.fontModalNoDocList", { total: status.onlyofficeTotalFonts })
              : missCount > 0
                ? t("web.fontModalMissingSummary", {
                    total: status.docFonts.length,
                    missing: missCount,
                    list: status.missingInOnlyoffice.join(", "),
                  })
                : t("web.fontModalAllMatched", { total: status.docFonts.length }),
          ),
        );

        if (status.docFonts.length > 0) {
          const listBox = el("div", undefined);
          listBox.style.display = "flex";
          listBox.style.gap = "6px";
          listBox.style.setProperty?.("flex-wrap", "wrap");
          listBox.style.setProperty?.("max-height", "120px");
          listBox.style.setProperty?.("overflow-y", "auto");
          for (const f of status.docFonts) {
            const pill = el(
              "span",
              `dde-pill ${f.inOnlyoffice ? "resolved" : "open"}`,
              `${f.inOnlyoffice ? "✓" : "✗"} ${f.name}`,
            );
            pill.title = f.inOnlyoffice
              ? t("web.fontBadgeIndexed")
              : f.inHost
                ? t("web.fontBadgeHostOnly")
                : t("web.fontBadgeMissing");
            listBox.appendChild(pill);
          }
          modal.appendChild(listBox);
        }

        const uploadCard = el("div", "dde-card");
        uploadCard.appendChild(
          el("div", "dde-card-head", t("web.fontSyncedCount", { count: status.syncedFiles.length })),
        );
        uploadCard.appendChild(
          el("div", "dde-modal-hint", t("web.fontSyncedPath", { dir: status.syncedCustomDir })),
        );

        const fileInput = el("input");
        fileInput.type = "file";
        fileInput.accept = ".ttf,.otf,.ttc,.woff,.woff2";
        fileInput.multiple = true;
        fileInput.style.display = "none";

        const btnRow = el("div", undefined);
        btnRow.style.display = "flex";
        btnRow.style.gap = "8px";
        btnRow.style.marginTop = "4px";

        const pickBtn = el("button", "dde-btn subtle", t("web.fontUploadBtn"));
        pickBtn.disabled = Boolean(busyText);
        pickBtn.addEventListener("click", () => {
          fileInput.click?.();
        });

        fileInput.addEventListener("change", async () => {
          const files = fileInput.files;
          if (!files || files.length === 0 || !options.api.uploadFontFile) return;
          let uploaded = 0;
          try {
            for (let i = 0; i < files.length; i += 1) {
              const f = files[i]!;
              renderBody(status, t("web.fontUploading", { cur: i + 1, total: files.length, name: f.name }));
              const ab = await f.arrayBuffer();
              const b64 = arrayBufferToBase64(ab);
              await options.api.uploadFontFile(f.name, b64);
              uploaded += 1;
            }
            const refreshed = await options.api.getFontSyncStatus!(selectedRelPath ?? undefined);
            fontStatus = refreshed;
            renderToolbar();
            if (options.api.syncFonts && refreshed.canAutoExecDocker) {
              renderBody(refreshed, t("web.fontAutoSyncing", { count: uploaded }));
              const syncRes = await options.api.syncFonts();
              const afterSync = await options.api.getFontSyncStatus!(selectedRelPath ?? undefined);
              fontStatus = afterSync;
              renderToolbar();
              renderBody(afterSync, undefined, {
                ok: syncRes.ok,
                message: syncRes.ok ? t("web.fontAutoSyncedDone", { count: uploaded }) : syncRes.message,
                command: syncRes.needsSudo ? syncRes.command : undefined,
              });
              if (syncRes.ok && selectedRelPath) {
                void loadDoc(selectedRelPath);
              }
            } else {
              renderBody(refreshed, undefined, {
                ok: true,
                message: t("web.fontUploadedNeedSync", { count: uploaded }),
              });
            }
          } catch (err) {
            renderBody(status, undefined, {
              ok: false,
              message: t("web.fontUploadFail", { error: err instanceof Error ? err.message : String(err) }),
            });
          }
        });

        const syncBtn = el("button", "dde-btn primary", busyText ? busyText : t("web.fontSyncNowBtn"));
        syncBtn.disabled = Boolean(busyText);
        syncBtn.addEventListener("click", async () => {
          if (!options.api.syncFonts) return;
          renderBody(status, t("web.fontSyncingNow"));
          try {
            const res = await options.api.syncFonts();
            const refreshed = await options.api.getFontSyncStatus!(selectedRelPath ?? undefined);
            fontStatus = refreshed;
            renderToolbar();
            renderBody(refreshed, undefined, {
              ok: res.ok,
              message: res.message,
              command: res.needsSudo ? res.command : undefined,
            });
          } catch (err) {
            renderBody(status, undefined, {
              ok: false,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        });

        btnRow.appendChild(fileInput);
        btnRow.appendChild(pickBtn);
        btnRow.appendChild(syncBtn);
        uploadCard.appendChild(btnRow);
        modal.appendChild(uploadCard);

        if (syncResult) {
          modal.appendChild(
            el("div", syncResult.ok ? "dde-diff-add" : "dde-modal-warn", syncResult.message),
          );
          if (syncResult.command) {
            const cmdEl = el("code", "dde-code", syncResult.command);
            modal.appendChild(cmdEl);
            const copyRow = el("div", undefined);
            copyRow.style.display = "flex";
            copyRow.style.gap = "8px";
            const copyCmd = el("button", "dde-btn subtle", t("web.fontCopyCmd"));
            copyCmd.addEventListener("click", () => {
              if (navigator.clipboard) {
                void navigator.clipboard.writeText(syncResult.command!).then(() => showToast(t("web.fontCopiedCmd")));
              }
            });
            const recheckBtn = el("button", "dde-btn subtle", t("web.fontRecheckBtn"));
            recheckBtn.addEventListener("click", async () => {
              const latest = await options.api.getFontSyncStatus!(selectedRelPath ?? undefined);
              fontStatus = latest;
              renderToolbar();
              renderBody(latest, undefined, { ok: true, message: t("web.fontRecheckedDone") });
            });
            copyRow.appendChild(copyCmd);
            copyRow.appendChild(recheckBtn);
            modal.appendChild(copyRow);
          }
        }
      }

      const actions = el("div", "dde-modal-actions");
      const closeBtn = el("button", "dde-btn subtle", t("common.close"));
      closeBtn.addEventListener("click", closeModal);
      actions.appendChild(closeBtn);
      modal.appendChild(actions);
    };

    backdrop.appendChild(modal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });
    root.appendChild(backdrop);
    modalEl = backdrop;
    syncChatViewport();
    renderBody(fontStatus);

    try {
      const latest = await options.api.getFontSyncStatus(selectedRelPath ?? undefined);
      fontStatus = latest;
      renderToolbar();
      if (modalEl === backdrop) renderBody(latest);
    } catch (err) {
      if (modalEl === backdrop) {
        renderBody(fontStatus, undefined, {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  function openBlockEditModal(block: DocBlock): void {
    closeModal();
    const backdrop = el("div", "dde-modal-backdrop");
    const modal = el("div", "dde-modal");

    modal.appendChild(el("h3", undefined, t("web.blockModalTitle", { id: block.id })));
    modal.appendChild(el("div", "dde-modal-hint", t("web.blockModalIntro")));
    if (block.hasMath || block.hasImage) {
      modal.appendChild(
        el(
          "div",
          "dde-modal-warn",
          t("web.blockModalPreserve", {
            math: block.hasMath ? t("web.blockModalMath") : "",
            image: block.hasImage ? t("web.blockModalImage") : "",
          }),
        ),
      );
    }

    const textarea = el("textarea", "dde-textarea");
    textarea.value = block.text;
    textarea.style.minHeight = "120px";
    modal.appendChild(textarea);

    const actions = el("div", "dde-modal-actions");
    const cancelBtn = el("button", "dde-btn subtle", t("common.cancel"));
    cancelBtn.addEventListener("click", closeModal);

    const saveBtn = el("button", "dde-btn primary", t("web.blockModalSaveBtn"));
    const doSave = async () => {
      if (!selectedRelPath || !detail) return;
      saveBtn.disabled = true;
      try {
        const res = await options.api.editBlockText(selectedRelPath, block.id, textarea.value, detail.version);
        closeModal();
        showToast(res.edit ? t("web.blockSavedToast") : t("web.blockUnchangedToast"));
        await loadDoc(selectedRelPath);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 4000);
        saveBtn.disabled = false;
      }
    };
    saveBtn.addEventListener("click", () => void doSave());
    textarea.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void doSave();
      } else if (e.key === "Escape") {
        closeModal();
      }
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    backdrop.appendChild(modal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });
    root.appendChild(backdrop);
    modalEl = backdrop;
    syncChatViewport();
    textarea.focus();
  }

  function renderOnlyOfficeSetupNotice(): void {
    const box = el("div", "dde-empty");
    box.appendChild(el("h3", undefined, t("web.ooNotStartedTitle")));
    box.appendChild(
      el(
        "div",
        undefined,
        t("web.ooNotStartedStatus", {
          url: engine?.onlyofficeUrl ?? "http://127.0.0.1:8088",
          message: engine?.onlyofficeMessage ?? t("settings.statusOffline"),
        }),
      ),
    );
    box.appendChild(el("div", undefined, t("web.ooNotStartedDesc")));
    const cmd = `sudo bash "${engine?.startScriptPath ?? "~/.paseo/plugins-src/dark-doc-editor/scripts/start-onlyoffice.sh"}"`;
    box.appendChild(el("code", "dde-code", cmd));

    const btnRow = el("div", undefined);
    btnRow.style.display = "flex";
    btnRow.style.gap = "8px";
    btnRow.style.marginTop = "12px";

    const copyBtn = el("button", "dde-btn primary", t("web.ooCopyStartCmd"));
    copyBtn.addEventListener("click", () => {
      if (navigator.clipboard) {
        void navigator.clipboard.writeText(cmd).then(() => showToast(t("web.ooCopiedStartCmd")));
      } else {
        showToast(t("web.ooCopyManual"));
      }
    });

    const retryBtn = el("button", "dde-btn subtle", t("web.ooRetryBtn"));
    retryBtn.addEventListener("click", () => void reloadAll(true));

    const switchCanvasBtn = el("button", "dde-btn subtle", t("web.ooSwitchCanvasBtn"));
    switchCanvasBtn.addEventListener("click", () => {
      mode = "canvas";
      modeUserPicked = true;
      if (selectedRelPath) void loadDoc(selectedRelPath);
      else renderAll();
    });

    btnRow.appendChild(copyBtn);
    btnRow.appendChild(retryBtn);
    btnRow.appendChild(switchCanvasBtn);
    box.appendChild(btnRow);
    stage.appendChild(box);
  }

  function renderPageCard(page: RenderedPage): MinimalElement {
    const card = el("div", "dde-page-card");
    card.dataset.page = String(page.page);
    const isLandscape = page.width > page.height;
    const avail = Math.max(460, (stage.clientWidth || 920) - 56);
    const fitWidth = Math.min(avail, isLandscape ? 980 : 780);
    const baseWidth = Math.round(fitWidth * zoom);
    card.style.width = `${baseWidth}px`;
    card.style.aspectRatio = `${page.width} / ${page.height}`;

    const label = el("div", "dde-page-label", t("block.pageLabel", { page: page.page }));
    card.appendChild(label);

    const img = el("img", `dde-page-img${shouldUseDarkPaper() ? " dark-paper" : ""}`);
    const cacheKey = `${selectedRelPath ?? ""}|${detail?.version ?? ""}|${page.page}`;
    const cachedUri = pageDataUriCache.get(cacheKey);
    if (cachedUri) {
      img.src = cachedUri;
    } else if (options.api.getPageImage && selectedRelPath) {
      // Load over Paseo RPC (never breaks across reload, remote host, or Electron CSP) and cache in memory
      const rel = selectedRelPath;
      void options.api
        .getPageImage(rel, page.page)
        .then((res) => {
          const uri = `data:${res.mimeType};base64,${res.base64}`;
          pageDataUriCache.set(cacheKey, uri);
          if (!destroyed && selectedRelPath === rel) {
            img.src = uri;
          }
        })
        .catch(() => {
          img.src = page.imageUrl;
        });
    } else {
      img.src = page.imageUrl;
    }
    card.appendChild(img);

    const isVisual = Boolean(detail && isVisualMediaExt(detail.ext));
    const overlayClass = isVisual
      ? `dde-page-overlay${boxSelectMode ? " box-mode" : " visual-browse"}`
      : `dde-page-overlay${quickPinMode ? " pin-mode" : ""}`;
    const overlay = el("div", overlayClass);
    card.appendChild(overlay);

    const pinLayer = el("div", "dde-pin-layer");
    card.appendChild(pinLayer);

    const blocksById = new Map((detail?.blocks ?? []).map((b) => [b.id, b]));
    const hitsByBlock = new Map<string, MinimalElement[]>();
    const textItems: Array<{ hit: MinimalElement; span: MinimalElement; box: PageBox }> = [];

    // Sort boxes in natural reading order so diagonal/cross-line drag selection reads cleanly
    const sortedBoxes = [...page.boxes].sort((a, b) =>
      Math.abs(a.y - b.y) > 0.008 ? a.y - b.y : a.x - b.x,
    );

    // For Word documents: rich prose interactions (click paragraph, double-click lossless edit, drag-select sentence).
    // For Visual Media (PPT / HTML / Images): NEVER attach click/dblclick rewrite popups — pure non-intrusive browsing & explicit region box select!
    for (const box of sortedBoxes) {
      const hit = el("div", `dde-box-hit${!isVisual && box.blockId && detail?.canDirectEditBlocks ? " editable" : ""}`);
      hit.style.left = `${(box.x * 100).toFixed(3)}%`;
      hit.style.top = `${(box.y * 100).toFixed(3)}%`;
      hit.style.width = `${(box.w * 100).toFixed(3)}%`;
      hit.style.height = `${(box.h * 100).toFixed(3)}%`;
      const span = el("span", "dde-text-span", box.text || "");
      hit.appendChild(span);
      textItems.push({ hit, span, box });
      if (!isVisual && box.blockId) {
        hit.dataset.blockId = box.blockId;
        const arr = hitsByBlock.get(box.blockId) ?? [];
        arr.push(hit);
        hitsByBlock.set(box.blockId, arr);
        hit.title = t("web.canvasHitTitle", { id: box.blockId });
        hit.addEventListener("mouseenter", () => {
          for (const sibling of hitsByBlock.get(box.blockId!) ?? []) {
            sibling.classList?.add("block-hover");
          }
        });
        hit.addEventListener("mouseleave", () => {
          for (const sibling of hitsByBlock.get(box.blockId!) ?? []) {
            sibling.classList?.remove("block-hover");
          }
        });
      }
      if (!isVisual) {
        hit.addEventListener("dblclick", (e) => {
          if (clickTimer !== null) {
            window.clearTimeout(clickTimer);
            clickTimer = null;
          }
          if (!box.blockId || !detail?.canDirectEditBlocks) return;
          e.stopPropagation();
          closeSelPill();
          try {
            window.getSelection?.()?.removeAllRanges();
          } catch {
            // ignore
          }
          const block = blocksById.get(box.blockId);
          if (block) openBlockEditModal(block);
        });
        hit.addEventListener("click", (e) => {
          if (e.shiftKey) return;
          const curSel = window.getSelection?.();
          if (
            (curSel && !curSel.isCollapsed) ||
            Date.now() - lastTextDragAt < 260 ||
            Date.now() - lastBoxDragAt < 260
          ) {
            return;
          }
          e.stopPropagation();
          closePopover();
          const cx = e.clientX;
          const cy = e.clientY;
          const rect = overlay.getBoundingClientRect();
          const x = Math.max(0, Math.min(1, (cx - rect.left) / Math.max(rect.width, 1)));
          const y = Math.max(0, Math.min(1, (cy - rect.top) / Math.max(rect.height, 1)));
          if (quickPinMode) {
            const block = box.blockId ? blocksById.get(box.blockId) : null;
            openAnnotationPopover({
              page: page.page,
              x,
              y,
              blockId: box.blockId,
              quote: block?.text || box.text,
              clientX: cx,
              clientY: cy,
            });
            return;
          }
          if (clickTimer !== null) window.clearTimeout(clickTimer);
          clickTimer = window.setTimeout(() => {
            clickTimer = null;
            const liveSel = window.getSelection?.();
            if (
              (liveSel && !liveSel.isCollapsed) ||
              Date.now() - lastTextDragAt < 260 ||
              Date.now() - lastBoxDragAt < 260
            ) {
              return;
            }
            const block = box.blockId ? blocksById.get(box.blockId) : null;
            const loc = box.blockId ? blockPageMap.get(box.blockId) : null;
            const paraBoxes = box.blockId
              ? sortedBoxes.filter((b) => b.blockId === box.blockId)
              : [box];
            const paraRects = mergeLineHighlightRects(
              paraBoxes.map((b) => ({ page: page.page, x: b.x, y: b.y, w: b.w, h: b.h })),
            );
            selectTargetForComposer({
              block,
              blockId: box.blockId,
              page: page.page,
              x: loc?.rect.x ?? box.x,
              y: loc?.rect.y ?? box.y,
              w: loc?.rect.w ?? box.w,
              h: loc?.rect.h ?? box.h,
              rects: paraRects,
              paragraphText: block?.text || box.text,
              focusInput: true,
            });
          }, 210);
        });
      }
      overlay.appendChild(hit);
    }

    // Right-click behavior:
    // - On Word docs: right-click drops a numbered pin annotation directly.
    // - On Visual Media (PPT / Images / HTML Canvas): right-drag (>= 8px) box-selects directly without toggling any mode;
    //   plain right-click (< 8px) preserves the normal browser context menu!
    let suppressVisualCtxUntil = 0;
    if (!isVisual) {
      overlay.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = overlay.getBoundingClientRect();
        const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
        const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(rect.height, 1)));
        const sel = window.getSelection?.();
        const selTxt = sel && !sel.isCollapsed ? joinCanvasSelectedText(sel.toString()) : "";
        const nearest = findNearestBox(page.boxes, x, y);
        const block = nearest?.blockId ? blocksById.get(nearest.blockId) : null;
        openAnnotationPopover({
          page: page.page,
          x,
          y,
          blockId: nearest?.blockId ?? null,
          quote: selTxt || block?.text || nearest?.text || "",
          clientX: e.clientX,
          clientY: e.clientY,
        });
      });
    } else {
      overlay.addEventListener("contextmenu", (e) => {
        if (Date.now() < suppressVisualCtxUntil) {
          e.preventDefault();
          e.stopPropagation();
        }
      });
    }

    // Visual media: Alt + hover highlights native PPTX shapes directly (Alt + click picks shape cleanly!)
    let visualHoverEl: MinimalElement | null = null;
    const clearVisualHover = () => {
      if (visualHoverEl) {
        visualHoverEl.remove();
        visualHoverEl = null;
      }
    };
    const findVisualBoxAt = (nx: number, ny: number): PageBox | null => {
      let best: PageBox | null = null;
      let bestArea = Infinity;
      for (const b of page.boxes) {
        if (nx >= b.x && nx <= b.x + b.w && ny >= b.y && ny <= b.y + b.h) {
          const area = b.w * b.h;
          if (area < bestArea && area < 0.88) {
            bestArea = area;
            best = b;
          }
        }
      }
      return best;
    };
    if (isVisual && page.boxes.length > 0) {
      overlay.addEventListener("mousemove", (e) => {
        if (!e.altKey) {
          clearVisualHover();
          return;
        }
        const rect = overlay.getBoundingClientRect();
        if (!(rect.width > 10) || !(rect.height > 10)) return;
        const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        const hit = findVisualBoxAt(nx, ny);
        if (!hit) {
          clearVisualHover();
          return;
        }
        if (!visualHoverEl) {
          visualHoverEl = el("div", "dde-drag-rect");
          visualHoverEl.style.pointerEvents = "none";
          overlay.appendChild(visualHoverEl);
        }
        visualHoverEl.style.left = `${hit.x * 100}%`;
        visualHoverEl.style.top = `${hit.y * 100}%`;
        visualHoverEl.style.width = `${hit.w * 100}%`;
        visualHoverEl.style.height = `${hit.h * 100}%`;
      });
      overlay.addEventListener("mouseleave", clearVisualHover);
    }

    const marqueeHitsBox = (b: PageBox, left: number, top: number, width: number, height: number): boolean => {
      const ix = Math.min(b.x + b.w, left + width) - Math.max(b.x, left);
      const iy = Math.min(b.y + b.h, top + height) - Math.max(b.y, top);
      if (ix <= 0 || iy <= 0) return false;
      const minW = Math.min(0.008, b.w * 0.25);
      const minH = Math.min(0.006, b.h * 0.25);
      return ix >= minW && iy >= minH;
    };

    const commitVisualRegionSelection = (left: number, top: number, boxW: number, boxH: number) => {
      const overlapped = sortedBoxes.filter((b) => marqueeHitsBox(b, left, top, boxW, boxH));
      const matchedBlockIds: string[] = [];
      const seenBlockIds = new Set<string>();
      for (const b of overlapped) {
        if (b.blockId && !seenBlockIds.has(b.blockId)) {
          seenBlockIds.add(b.blockId);
          matchedBlockIds.push(b.blockId);
        }
      }
      const firstBlockId = matchedBlockIds[0] ?? null;
      const firstBlock = firstBlockId ? blocksById.get(firstBlockId) ?? null : null;
      const quote = joinCanvasSelectedText(overlapped.map((b) => b.text).join("\n"));
      const paraParts = matchedBlockIds
        .map((id) => blocksById.get(id)?.text.trim())
        .filter((txt): txt is string => Boolean(txt));
      const regionLabel = t("web.boxRegionLabel", {
        x: Math.round(left * 100),
        y: Math.round(top * 100),
        w: Math.round(boxW * 100),
        h: Math.round(boxH * 100),
      });
      const nativeMatch = matchRegionToNativeElements(page.boxes, {
        x: left,
        y: top,
        w: boxW,
        h: boxH,
      });
      const resolvedBlockId = firstBlockId ?? nativeMatch.blockId;
      const resolvedBlock = resolvedBlockId ? blocksById.get(resolvedBlockId) ?? null : firstBlock;
      const resolvedSelText = quote || nativeMatch.anchorText || nativeMatch.selectorHint || regionLabel;
      const resolvedParaText =
        paraParts.length > 0 ? paraParts.join("\n") : resolvedBlock?.text || resolvedSelText;
      const regionRect: HighlightRect[] = [
        { page: page.page, x: left, y: top, w: boxW, h: boxH, kind: "region" },
      ];
      selectTargetForComposer({
        block: resolvedBlock,
        blockId: resolvedBlockId,
        page: page.page,
        x: left,
        y: top,
        w: boxW,
        h: boxH,
        saveX: nativeMatch.normRect?.x,
        saveY: nativeMatch.normRect?.y,
        saveW: nativeMatch.normRect?.w,
        saveH: nativeMatch.normRect?.h,
        coordSpace: nativeMatch.primary ? nativeMatch.coordSpace : undefined,
        anchorSelector: nativeMatch.anchorSelector,
        anchorTargets: nativeMatch.anchorTargets,
        anchorText: nativeMatch.anchorText,
        timingStep: nativeMatch.timingStep,
        selectorHint: nativeMatch.selectorHint,
        rects: regionRect,
        selectedText: resolvedSelText,
        paragraphText: resolvedParaText,
        focusInput: true,
      });
      if (!sideOpen) {
        sideOpen = true;
        renderSide();
      }
      // One-shot toolbar button auto-exits after completing a box
      if (boxSelectMode) {
        boxSelectMode = false;
        for (const entry of pageNodes.values()) {
          entry.overlay.className = "dde-page-overlay visual-browse";
        }
        renderToolbar();
      }
    };

    // Unified modeless marquee box selection:
    // - On Visual Media (PPT / Images / HTML Canvas):
    //   Right-drag (button === 2) ALWAYS works (unified with Live HTML & PPT Slideshow!),
    //   Left-drag (>= 8px) and Alt+click/drag ALSO work directly without clicking "Box Select"!
    // - On Word: Shift + drag or drag from blank margin.
    overlay.addEventListener("mousedown", (e) => {
      const btn = e.button ?? 0;
      const isRightDrag = isVisual && btn === 2;
      const isLeftBtn = btn === 0;
      if (!isLeftBtn && !isRightDrag) return;
      const onBlank = e.target === overlay;
      if (!isVisual && !onBlank && !e.shiftKey) {
        closeSelPill();
        return;
      }
      const isAltVisual = isVisual && isLeftBtn && Boolean(e.altKey);
      const curSel = window.getSelection?.();
      const hadSelectedTarget = Boolean(selectedTarget);
      if (!isRightDrag) {
        e.preventDefault();
      }
      closePopover();
      clearVisualHover();
      if (curSel && !curSel.isCollapsed) {
        try {
          curSel.removeAllRanges();
        } catch {
          // ignore
        }
      }
      activeMarqueeCleanup?.();
      const startRect = overlay.getBoundingClientRect();
      const startX = Math.max(0, Math.min(1, (e.clientX - startRect.left) / Math.max(startRect.width, 1)));
      const startY = Math.max(0, Math.min(1, (e.clientY - startRect.top) / Math.max(startRect.height, 1)));
      const start = {
        x: startX,
        y: startY,
        clientX: e.clientX,
        clientY: e.clientY,
        wasBlank: onBlank,
        hadSelectedTarget,
        isRightDrag,
        isAltVisual,
      };
      let dragEl: MinimalElement | null = null;

      const clearLiveMarqueeHits = () => {
        for (const item of textItems) {
          item.hit.classList?.remove("marquee-hit");
        }
      };

      const onDragMove = (me: MinimalEvent) => {
        const distPx = Math.hypot(me.clientX - start.clientX, me.clientY - start.clientY);
        if (!dragEl && distPx < 8) return;
        if (!dragEl) {
          dragEl = el("div", "dde-drag-rect");
          overlay.appendChild(dragEl);
        }
        const rect = overlay.getBoundingClientRect();
        const curX = Math.max(0, Math.min(1, (me.clientX - rect.left) / Math.max(rect.width, 1)));
        const curY = Math.max(0, Math.min(1, (me.clientY - rect.top) / Math.max(rect.height, 1)));
        const left = Math.min(start.x, curX);
        const top = Math.min(start.y, curY);
        const width = Math.abs(curX - start.x);
        const height = Math.abs(curY - start.y);
        dragEl.style.left = `${left * 100}%`;
        dragEl.style.top = `${top * 100}%`;
        dragEl.style.width = `${width * 100}%`;
        dragEl.style.height = `${height * 100}%`;
        if (!isVisual) {
          for (const item of textItems) {
            if (marqueeHitsBox(item.box, left, top, width, height)) {
              item.hit.classList?.add("marquee-hit");
            } else {
              item.hit.classList?.remove("marquee-hit");
            }
          }
        }
      };

      const cleanupDrag = () => {
        window.removeEventListener("mousemove", onDragMove);
        window.removeEventListener("mouseup", onDragUp);
        clearLiveMarqueeHits();
        if (dragEl) {
          dragEl.remove();
          dragEl = null;
        }
        if (activeMarqueeCleanup === cleanupDrag) {
          activeMarqueeCleanup = null;
        }
      };

      const onDragUp = (ue: MinimalEvent) => {
        const movedEnough = Boolean(dragEl) || Math.hypot(ue.clientX - start.clientX, ue.clientY - start.clientY) >= 8;
        const rect = overlay.getBoundingClientRect();
        const curX = Math.max(0, Math.min(1, (ue.clientX - rect.left) / Math.max(rect.width, 1)));
        const curY = Math.max(0, Math.min(1, (ue.clientY - rect.top) / Math.max(rect.height, 1)));
        const left = Math.min(start.x, curX);
        const top = Math.min(start.y, curY);
        const width = Math.abs(curX - start.x);
        const height = Math.abs(curY - start.y);
        cleanupDrag();

        // Alt + Click on a visual PPT shape picks the exact shape immediately
        if (start.isAltVisual && !movedEnough) {
          const hit = findVisualBoxAt(start.x, start.y);
          if (hit) {
            lastBoxDragAt = Date.now();
            commitVisualRegionSelection(hit.x, hit.y, Math.max(0.015, hit.w), Math.max(0.012, hit.h));
          }
          return;
        }

        if (movedEnough && (width >= 0.015 || height >= 0.012)) {
          lastBoxDragAt = Date.now();
          if (start.isRightDrag) {
            suppressVisualCtxUntil = Date.now() + 450;
          }
          if (clickTimer !== null) {
            window.clearTimeout(clickTimer);
            clickTimer = null;
          }
          const boxW = Math.max(0.015, width);
          const boxH = Math.max(0.012, height);
          if (isVisual) {
            commitVisualRegionSelection(left, top, boxW, boxH);
            return;
          }

          const overlapped = sortedBoxes.filter((b) => marqueeHitsBox(b, left, top, boxW, boxH));
          const matchedBlockIds: string[] = [];
          const seenBlockIds = new Set<string>();
          for (const b of overlapped) {
            if (b.blockId && !seenBlockIds.has(b.blockId)) {
              seenBlockIds.add(b.blockId);
              matchedBlockIds.push(b.blockId);
            }
          }
          const firstBlockId = matchedBlockIds[0] ?? null;
          const firstBlock = firstBlockId ? blocksById.get(firstBlockId) ?? null : null;
          const quote = joinCanvasSelectedText(overlapped.map((b) => b.text).join("\n"));
          const paraParts = matchedBlockIds
            .map((id) => blocksById.get(id)?.text.trim())
            .filter((t): t is string => Boolean(t));
          const fallbackLabel = t("block.pageBoxFallback", { page: page.page });
          const selectedText = quote || fallbackLabel;
          const paragraphText = paraParts.length > 0 ? paraParts.join("\n") : selectedText;

          const highlightRects: HighlightRect[] =
            overlapped.length > 0
              ? mergeLineHighlightRects(
                  overlapped.map((b) => ({ page: page.page, x: b.x, y: b.y, w: b.w, h: b.h })),
                )
              : [{ page: page.page, x: left, y: top, w: boxW, h: boxH, kind: "region" }];

          let targetX = left;
          let targetY = top;
          let targetW = boxW;
          let targetH = boxH;
          if (overlapped.length > 0 && highlightRects.length > 0) {
            const minX = Math.min(...highlightRects.map((r) => r.x));
            const minY = Math.min(...highlightRects.map((r) => r.y));
            const maxX = Math.max(...highlightRects.map((r) => r.x + r.w));
            const maxY = Math.max(...highlightRects.map((r) => r.y + r.h));
            targetX = minX;
            targetY = minY;
            targetW = Math.max(0.015, maxX - minX);
            targetH = Math.max(0.012, maxY - minY);
          }

          if (quickPinMode) {
            openAnnotationPopover({
              page: page.page,
              x: targetX,
              y: targetY,
              w: targetW,
              h: targetH,
              rects: highlightRects,
              blockId: firstBlockId,
              quote: selectedText,
              clientX: ue.clientX,
              clientY: ue.clientY,
            });
            return;
          }

          selectTargetForComposer({
            block: firstBlock,
            blockId: firstBlockId,
            page: page.page,
            x: targetX,
            y: targetY,
            w: targetW,
            h: targetH,
            rects: highlightRects,
            selectedText,
            paragraphText,
            focusInput: false,
          });
          if (!sideOpen) {
            sideOpen = true;
            renderSide();
          }
          const anchorRect: MinimalRect = {
            left: rect.left + targetX * rect.width,
            top: rect.top + targetY * rect.height,
            right: rect.left + (targetX + targetW) * rect.width,
            bottom: rect.top + (targetY + targetH) * rect.height,
            width: targetW * rect.width,
            height: targetH * rect.height,
          };
          openSelectionPill({
            page: page.page,
            x: targetX,
            y: targetY,
            w: targetW,
            h: targetH,
            rects: highlightRects,
            blockId: firstBlockId,
            selectedText,
            canCopy: Boolean(quote),
            anchorRect,
          });
          return;
        }

        // In quickPinMode (Word only), simple click on blank/figure/formula area drops a pin directly
        if (!isVisual && quickPinMode && start.wasBlank && !ue.shiftKey) {
          const nearest = findNearestBox(page.boxes, curX, curY);
          const block = nearest?.blockId ? blocksById.get(nearest.blockId) : null;
          openAnnotationPopover({
            page: page.page,
            x: curX,
            y: curY,
            blockId: nearest?.blockId ?? null,
            quote: block?.text || nearest?.text || "",
            clientX: ue.clientX,
            clientY: ue.clientY,
          });
          return;
        }

        // Simple click when a selection was active -> dismiss highlight cleanly (no popup!)
        if ((isVisual || (start.wasBlank && !ue.shiftKey)) && start.hadSelectedTarget) {
          clearSelectedTarget({ clearLocated: true });
          renderSideFooter();
          renderToolbar();
        }
      };

      activeMarqueeCleanup = cleanupDrag;
      window.addEventListener("mousemove", onDragMove);
      window.addEventListener("mouseup", onDragUp);
    });

    pageNodes.set(page.page, { card, img, overlay, pinLayer, page, textItems });
    renderPinsForPage(page.page);
    return card;
  }

  function findNearestBox(boxes: readonly PageBox[], x: number, y: number): PageBox | null {
    let best: PageBox | null = null;
    let bestDist = Infinity;
    for (const b of boxes) {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const dx = x >= b.x && x <= b.x + b.w ? 0 : Math.abs(x - cx);
      const dy = y >= b.y && y <= b.y + b.h ? 0 : Math.abs(y - cy);
      const d = Math.hypot(dx, dy);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return bestDist <= 0.08 ? best : null;
  }

  async function resolveBridgeOrigin(candidates: readonly string[], expectedBridgeId: string): Promise<string | null> {
    const normalizedCandidates = candidates.map(normalizeOrigin).filter(Boolean);
    if (normalizedCandidates.length === 0) return null;

    if (cachedBridge && cachedBridge.bridgeId === expectedBridgeId && normalizedCandidates.includes(cachedBridge.origin)) {
      return cachedBridge.origin;
    }

    const persisted = readPersistedBridgeCache();
    if (
      persisted &&
      persisted.bridgeId === expectedBridgeId &&
      normalizedCandidates.includes(persisted.origin) &&
      Date.now() - persisted.verifiedAt < BRIDGE_CACHE_FRESH_MS
    ) {
      cachedBridge = { bridgeId: expectedBridgeId, origin: persisted.origin };
      return persisted.origin;
    }

    const pageHost =
      typeof window !== "undefined" && typeof window.location?.hostname === "string"
        ? window.location.hostname
        : null;
    const found = await probeFastestBridgeOrigin({
      candidates: normalizedCandidates,
      expectedBridgeId,
      preferredOrigin: persisted?.origin ?? null,
      preferredHost: persisted?.host ?? pageHost,
      headStartMs: 250,
      timeoutMs: 3500,
      fetchFn: fetch,
    });
    if (found) {
      cachedBridge = { bridgeId: expectedBridgeId, origin: found };
      writePersistedBridgeCache(expectedBridgeId, found);
    }
    return found;
  }

  function clearStagingIframe(): void {
    if (ooStagingPromoteTimer !== null) {
      window.clearTimeout(ooStagingPromoteTimer);
      ooStagingPromoteTimer = null;
    }
    if (ooStagingAbortTimer !== null) {
      window.clearTimeout(ooStagingAbortTimer);
      ooStagingAbortTimer = null;
    }
    if (ooStagingIframe) {
      ooStagingIframe.remove();
      ooStagingIframe = null;
    }
    ooStagingToken = null;
    ooStagingRestoreBlockId = null;
    ooStagingRestoreSnippets = [];
  }

  function promoteStagingIframe(): void {
    if (!ooStagingIframe) return;
    if (ooStagingPromoteTimer !== null) {
      window.clearTimeout(ooStagingPromoteTimer);
      ooStagingPromoteTimer = null;
    }
    if (ooStagingAbortTimer !== null) {
      window.clearTimeout(ooStagingAbortTimer);
      ooStagingAbortTimer = null;
    }
    const nextFrame = ooStagingIframe;
    const nextToken = ooStagingToken;
    ooStagingIframe = null;
    ooStagingToken = null;
    ooStagingRestoreBlockId = null;
    ooStagingRestoreSnippets = [];

    if (ooIframe && ooIframe !== nextFrame) {
      ooIframe.remove();
    }
    nextFrame.className = "dde-oo-frame";
    ooIframe = nextFrame;
    ooIframeToken = nextToken;
    ooPluginReady = true;
    renderToolbar();
  }

  function extractSessionTokenFromPath(editorPath: string | null | undefined, editorUrl: string | null | undefined): string | null {
    const raw = editorPath || editorUrl || "";
    const htmlMatch = /\/__dde__\/html\/([^/]+)/.exec(raw);
    if (htmlMatch?.[1]) return htmlMatch[1];
    const parts = raw.split("/").filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1]! : null;
  }

  function syncIframeBoxOverlay(): void {
    if (iframeBoxOverlayEl) {
      iframeBoxOverlayEl.remove();
      iframeBoxOverlayEl = null;
      iframeBoxRectEl = null;
    }
    if (mode !== "onlyoffice" || !boxSelectMode || !detail || !isVisualMediaExt(detail.ext)) {
      return;
    }
    const overlay = el("div", "dde-iframe-box-overlay");
    const banner = el("div", "dde-iframe-box-banner", t("web.boxModeBanner"));
    overlay.appendChild(banner);

    const drawPersistedBox = (left: number, top: number, width: number, height: number) => {
      if (iframeBoxRectEl) iframeBoxRectEl.remove();
      const boxEl = el("div", "dde-iframe-box-rect");
      boxEl.style.left = `${left * 100}%`;
      boxEl.style.top = `${top * 100}%`;
      boxEl.style.width = `${width * 100}%`;
      boxEl.style.height = `${height * 100}%`;
      overlay.appendChild(boxEl);
      iframeBoxRectEl = boxEl;
    };

    if (selectedTarget?.x !== undefined && selectedTarget?.y !== undefined && selectedTarget?.w && selectedTarget?.h) {
      drawPersistedBox(selectedTarget.x, selectedTarget.y, selectedTarget.w, selectedTarget.h);
    }

    overlay.addEventListener("mousedown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      activeMarqueeCleanup?.();
      const startRect = overlay.getBoundingClientRect();
      const startX = Math.max(0, Math.min(1, (e.clientX - startRect.left) / Math.max(startRect.width, 1)));
      const startY = Math.max(0, Math.min(1, (e.clientY - startRect.top) / Math.max(startRect.height, 1)));
      const sx = e.clientX;
      const sy = e.clientY;
      let dragEl: MinimalElement | null = null;

      const onMove = (me: MinimalEvent) => {
        if (!dragEl && Math.hypot(me.clientX - sx, me.clientY - sy) < 6) return;
        if (!dragEl) {
          dragEl = el("div", "dde-drag-rect");
          overlay.appendChild(dragEl);
        }
        const rect = overlay.getBoundingClientRect();
        const cx = Math.max(0, Math.min(1, (me.clientX - rect.left) / Math.max(rect.width, 1)));
        const cy = Math.max(0, Math.min(1, (me.clientY - rect.top) / Math.max(rect.height, 1)));
        dragEl.style.left = `${Math.min(startX, cx) * 100}%`;
        dragEl.style.top = `${Math.min(startY, cy) * 100}%`;
        dragEl.style.width = `${Math.abs(cx - startX) * 100}%`;
        dragEl.style.height = `${Math.abs(cy - startY) * 100}%`;
      };

      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (dragEl) {
          dragEl.remove();
          dragEl = null;
        }
        if (activeMarqueeCleanup === cleanup) activeMarqueeCleanup = null;
      };

      const onUp = (ue: MinimalEvent) => {
        const rect = overlay.getBoundingClientRect();
        const cx = Math.max(0, Math.min(1, (ue.clientX - rect.left) / Math.max(rect.width, 1)));
        const cy = Math.max(0, Math.min(1, (ue.clientY - rect.top) / Math.max(rect.height, 1)));
        const left = Math.min(startX, cx);
        const top = Math.min(startY, cy);
        const width = Math.abs(cx - startX);
        const height = Math.abs(cy - startY);
        cleanup();

        if (width < 0.015 && height < 0.012) {
          if (selectedTarget) {
            clearSelectedTarget({ clearLocated: true });
            renderSideFooter();
            renderToolbar();
          }
          return;
        }

        const boxW = Math.max(0.015, width);
        const boxH = Math.max(0.012, height);
        drawPersistedBox(left, top, boxW, boxH);
        const regionLabel = t("web.boxRegionLabel", {
          x: Math.round(left * 100),
          y: Math.round(top * 100),
          w: Math.round(boxW * 100),
          h: Math.round(boxH * 100),
        });
        selectTargetForComposer({
          blockId: null,
          page: 1,
          x: left,
          y: top,
          w: boxW,
          h: boxH,
          selectedText: regionLabel,
          paragraphText: regionLabel,
          focusInput: false,
        });
        if (!sideOpen) {
          sideOpen = true;
          renderSide();
        }

        // For Live HTML Preview, ask the bridge script for DOM elements & text inside that exact viewport rectangle
        if (detail && isHtmlExt(detail.ext) && ooIframe?.contentWindow) {
          const requestId = `reg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          pendingHtmlRegionReq = { requestId, left, top, width: boxW, height: boxH };
          try {
            ooIframe.contentWindow.postMessage(
              {
                source: "dark-doc-editor-paseo",
                type: "inspect-region",
                requestId,
                left,
                top,
                width: boxW,
                height: boxH,
              },
              "*",
            );
          } catch {
            // Non-fatal: box coordinates are already captured
          }
        }
        // One-shot box mode auto-exits immediately so user never has to click "Exit Box"
        if (boxSelectMode) {
          boxSelectMode = false;
          syncIframeBoxOverlay();
          renderToolbar();
        }
      };

      activeMarqueeCleanup = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    stage.appendChild(overlay);
    iframeBoxOverlayEl = overlay;
  }

  function renderSlideshowStage(): void {
    if (!detail || !selectedRelPath || detail.pages.length === 0) return;
    const total = detail.pages.length;
    slideshowPage = clampSlidePage(slideshowPage, total);
    const page = detail.pages.find((p) => p.page === slideshowPage) ?? detail.pages[0]!;
    const rel = selectedRelPath;
    const curVer = detail.version;

    // Persist active slide page in reading position cache
    readPosMap.set(rel, { ...(readPosMap.get(rel) ?? {}), page: page.page, updatedAt: Date.now() });

    stage.className = "dde-stage slideshow-mode";
    const wrap = el("div", "dde-slideshow-wrap");

    const stageW = Math.max(320, stage.clientWidth || 960);
    const stageH = Math.max(240, stage.clientHeight || 600);
    const effectiveW = slideshowRotated ? stageH : stageW;
    const effectiveH = slideshowRotated ? stageW : stageH;
    const fit = computeSlideFitRect(effectiveW, effectiveH, page.width, page.height, 24, 58);

    const frame = el("div", "dde-slideshow-frame");
    frame.style.width = `${fit.width}px`;
    frame.style.height = `${fit.height}px`;
    if (slideshowRotated) {
      frame.style.transform = "rotate(90deg)";
    }

    const img = el("img", `dde-slideshow-img${shouldUseDarkPaper() ? " dark-paper" : ""}`);
    const loadSlideUri = (pg: number, targetImg?: MinimalElement) => {
      const ck = `${rel}|${curVer}|${pg}`;
      const hit = pageDataUriCache.get(ck);
      if (hit) {
        if (targetImg) targetImg.src = hit;
        return;
      }
      if (options.api.getPageImage) {
        void options.api
          .getPageImage(rel, pg)
          .then((res) => {
            const uri = `data:${res.mimeType};base64,${res.base64}`;
            pageDataUriCache.set(ck, uri);
            if (targetImg && !destroyed && selectedRelPath === rel && slideshowPage === pg) {
              targetImg.src = uri;
            }
          })
          .catch(() => {
            const pgMeta = detail?.pages.find((p) => p.page === pg);
            if (targetImg && pgMeta) targetImg.src = pgMeta.imageUrl;
          });
      } else {
        const pgMeta = detail?.pages.find((p) => p.page === pg);
        if (targetImg && pgMeta) targetImg.src = pgMeta.imageUrl;
      }
    };
    loadSlideUri(page.page, img);
    for (const prefetchPg of computePrefetchSlidePages(page.page, total)) {
      if (prefetchPg !== page.page) loadSlideUri(prefetchPg);
    }
    frame.appendChild(img);

    const pinLayer = el("div", "dde-pin-layer");
    const overlay = el("div", `dde-page-overlay${boxSelectMode ? " box-mode" : " visual-browse"}`);
    frame.appendChild(overlay);
    frame.appendChild(pinLayer);
    pageNodes.set(page.page, { card: frame, img, overlay, pinLayer, textItems: [], page });
    renderPinsForPage(page.page);

    const goSlide = (nextPg: number) => {
      const clamped = clampSlidePage(nextPg, total);
      if (clamped === slideshowPage) return;
      slideshowPage = clamped;
      renderStage();
      renderToolbar();
    };

    // Unified modeless selection on PPT Slideshow:
    // - Right-drag (button === 2) OR Left-drag (>= 8px) OR Alt+Click/Drag selects directly without toggling Box Select!
    // - Plain left-click (< 8px) turns slides cleanly; plain right-click (< 8px) keeps normal menu!
    let suppressSlideCtxUntil = 0;
    overlay.addEventListener("contextmenu", (e) => {
      if (Date.now() < suppressSlideCtxUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    const toLocalOverlayPt = (e: MinimalEvent, rect: MinimalRect) => {
      if (slideshowRotated) {
        const u = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
        const v = Math.max(0, Math.min(1, (rect.right - e.clientX) / Math.max(1, rect.width)));
        return { x: u * fit.width, y: v * fit.height, w: fit.width, h: fit.height };
      }
      return {
        x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
        y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
        w: rect.width,
        h: rect.height,
      };
    };
    const findSlideBoxAt = (nx: number, ny: number): PageBox | null => {
      let best: PageBox | null = null;
      let bestArea = Infinity;
      for (const b of page.boxes) {
        if (nx >= b.x && nx <= b.x + b.w && ny >= b.y && ny <= b.y + b.h) {
          const area = b.w * b.h;
          if (area < bestArea && area < 0.88) {
            bestArea = area;
            best = b;
          }
        }
      }
      return best;
    };
    let slideHoverEl: MinimalElement | null = null;
    const clearSlideHover = () => {
      if (slideHoverEl) {
        slideHoverEl.remove();
        slideHoverEl = null;
      }
    };
    const dispatchSlideSelection = (nx: number, ny: number, nw: number, nh: number, clientX: number, clientY: number) => {
      const matched = matchRegionToNativeElements(page.boxes, { x: nx, y: ny, w: nw, h: nh });
      const quote =
        matched?.anchorText ||
        page.boxes
          .filter((b) => Math.min(nx + nw, b.x + b.w) > Math.max(nx, b.x) && Math.min(ny + nh, b.y + b.h) > Math.max(ny, b.y))
          .map((b) => b.text.trim())
          .filter(Boolean)
          .join(" ")
          .slice(0, 200) ||
        t("block.pageBoxFallback", { page: page.page });
      if (boxSelectMode) {
        boxSelectMode = false;
        overlay.className = "dde-page-overlay visual-browse";
        renderToolbar();
      }
      // In browser fullscreen (side panel hidden), pop up the quick note/chat popover right over the slide;
      // when docked, load directly into the side composer (ready for Save Note / Edit / Ask) and focus input!
      if (document.fullscreenElement) {
        openAnnotationPopover({
          page: page.page,
          x: matched?.normRect ? matched.normRect.x : nx,
          y: matched?.normRect ? matched.normRect.y : ny,
          w: matched?.normRect ? matched.normRect.w : nw,
          h: matched?.normRect ? matched.normRect.h : nh,
          blockId: matched?.blockId ?? null,
          quote,
          coordSpace: matched?.coordSpace,
          anchorSelector: matched?.anchorSelector,
          anchorTargets: matched?.anchorTargets,
          anchorText: matched?.anchorText,
          timingStep: matched?.timingStep,
          clientX,
          clientY,
        });
      } else {
        const resolvedBlock = matched?.blockId ? detail?.blocks.find((b) => b.id === matched.blockId) ?? null : null;
        selectTargetForComposer({
          block: resolvedBlock,
          blockId: matched?.blockId ?? null,
          page: page.page,
          x: nx,
          y: ny,
          w: nw,
          h: nh,
          saveX: matched?.normRect?.x,
          saveY: matched?.normRect?.y,
          saveW: matched?.normRect?.w,
          saveH: matched?.normRect?.h,
          coordSpace: matched?.primary ? matched.coordSpace : undefined,
          anchorSelector: matched?.anchorSelector,
          anchorTargets: matched?.anchorTargets,
          anchorText: matched?.anchorText,
          timingStep: matched?.timingStep,
          selectorHint: matched?.selectorHint,
          rects: [{ page: page.page, x: nx, y: ny, w: nw, h: nh, kind: "region" }],
          selectedText: quote,
          paragraphText: resolvedBlock?.text || quote,
          focusInput: true,
        });
        if (!sideOpen) {
          sideOpen = true;
          renderSide();
          renderToolbar();
          renderStage();
        }
      }
    };

    let boxDragStart: { x: number; y: number; clientX: number; clientY: number; isRight: boolean; isAlt: boolean } | null = null;
    let boxRectEl: MinimalElement | null = null;
    overlay.addEventListener("mousedown", (e) => {
      const btn = e.button ?? 0;
      if (btn !== 0 && btn !== 2) return;
      const isRight = btn === 2;
      const isAlt = btn === 0 && Boolean(e.altKey);
      if (!isRight) e.preventDefault();
      e.stopPropagation();
      closePopover();
      closeSelPill();
      clearSlideHover();
      const rect = overlay.getBoundingClientRect();
      if (!(rect.width > 10) || !(rect.height > 10)) return;
      const pt = toLocalOverlayPt(e, rect);
      boxDragStart = { x: pt.x, y: pt.y, clientX: e.clientX, clientY: e.clientY, isRight, isAlt };
    });
    overlay.addEventListener("mousemove", (e) => {
      const rect = overlay.getBoundingClientRect();
      if (!(rect.width > 10) || !(rect.height > 10)) return;
      const pt = toLocalOverlayPt(e, rect);
      if (boxDragStart) {
        if (!boxRectEl && Math.hypot(e.clientX - boxDragStart.clientX, e.clientY - boxDragStart.clientY) < 8) {
          return;
        }
        if (!boxRectEl) {
          boxRectEl = el("div", "dde-box-drag");
          overlay.appendChild(boxRectEl);
        }
        boxRectEl.style.left = `${Math.min(boxDragStart.x, pt.x)}px`;
        boxRectEl.style.top = `${Math.min(boxDragStart.y, pt.y)}px`;
        boxRectEl.style.width = `${Math.abs(pt.x - boxDragStart.x)}px`;
        boxRectEl.style.height = `${Math.abs(pt.y - boxDragStart.y)}px`;
        return;
      }
      if (e.altKey && page.boxes.length > 0) {
        const hit = findSlideBoxAt(pt.x / Math.max(1, pt.w), pt.y / Math.max(1, pt.h));
        if (!hit) {
          clearSlideHover();
          return;
        }
        if (!slideHoverEl) {
          slideHoverEl = el("div", "dde-drag-rect");
          slideHoverEl.style.pointerEvents = "none";
          overlay.appendChild(slideHoverEl);
        }
        slideHoverEl.style.left = `${hit.x * 100}%`;
        slideHoverEl.style.top = `${hit.y * 100}%`;
        slideHoverEl.style.width = `${hit.w * 100}%`;
        slideHoverEl.style.height = `${hit.h * 100}%`;
      } else if (slideHoverEl) {
        clearSlideHover();
      }
    });
    overlay.addEventListener("mouseleave", clearSlideHover);
    overlay.addEventListener("mouseup", (e) => {
      if (!boxDragStart) return;
      const start = boxDragStart;
      boxDragStart = null;
      const hadBoxEl = Boolean(boxRectEl);
      if (boxRectEl) {
        boxRectEl.remove();
        boxRectEl = null;
      }
      const rect = overlay.getBoundingClientRect();
      if (!(rect.width > 10) || !(rect.height > 10)) return;
      const pt = toLocalOverlayPt(e, rect);
      const dist = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);

      if (start.isAlt && dist < 8) {
        const hit = findSlideBoxAt(pt.x / Math.max(1, pt.w), pt.y / Math.max(1, pt.h));
        if (hit) {
          lastBoxDragAt = Date.now();
          dispatchSlideSelection(hit.x, hit.y, Math.max(0.015, hit.w), Math.max(0.012, hit.h), e.clientX, e.clientY);
        }
        return;
      }

      if (!hadBoxEl && dist < 8) return;
      const leftPx = Math.min(start.x, pt.x);
      const topPx = Math.min(start.y, pt.y);
      const wPx = Math.abs(pt.x - start.x);
      const hPx = Math.abs(pt.y - start.y);
      if (wPx < 8 && hPx < 8) return;
      lastBoxDragAt = Date.now();
      if (start.isRight) {
        suppressSlideCtxUntil = Date.now() + 450;
      }
      const nx = leftPx / Math.max(1, pt.w);
      const ny = topPx / Math.max(1, pt.h);
      const nw = Math.max(0.015, wPx / Math.max(1, pt.w));
      const nh = Math.max(0.012, hPx / Math.max(1, pt.h));
      dispatchSlideSelection(nx, ny, nw, nh, e.clientX, e.clientY);
    });

    wrap.addEventListener("click", (e) => {
      if (boxSelectMode || popoverEl || modalEl || Date.now() - lastBoxDragAt < 220) return;
      const targetEl = e.target as MinimalElement | null;
      if (targetEl && (targetEl.tagName === "BUTTON" || targetEl.className?.includes("dde-slideshow-"))) return;
      const r = wrap.getBoundingClientRect();
      if (!(r.width > 10) || !(r.height > 10)) return;
      const normX = slideshowRotated ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
      const zone = classifySlideshowTapZone(normX);
      if (zone === "prev") goSlide(slideshowPage - 1);
      else goSlide(slideshowPage + 1);
    });

    wrap.addEventListener("wheel", (e) => {
      if (popoverEl || modalEl) return;
      const dy = e.deltaY ?? 0;
      if (Math.abs(dy) < 12) return;
      const now = Date.now();
      if (now - slideshowWheelAt < 220) return;
      slideshowWheelAt = now;
      e.preventDefault();
      if (dy > 0) goSlide(slideshowPage + 1);
      else goSlide(slideshowPage - 1);
    });

    wrap.appendChild(frame);

    // Top HUD: Exit | Slide counter | Notes, Box Select, Portrait/Landscape Rotate, Fullscreen
    const hudTop = el("div", "dde-slideshow-hud-top");
    const leftGrp = el("div", "dde-slideshow-hud-group");
    const exitBtn = el("button", "dde-slideshow-pill", `← ${t("slide.exitBtn")}`);
    exitBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      slideshowMode = false;
      slideshowNotesOpen = false;
      slideshowRotated = false;
      if (document.fullscreenElement) {
        void document.exitFullscreen?.();
      }
      renderAll();
    });
    leftGrp.appendChild(exitBtn);

    const counterPill = el("span", "dde-slideshow-pill", `${page.page} / ${total}`);
    counterPill.style.cursor = "default";
    leftGrp.appendChild(counterPill);
    hudTop.appendChild(leftGrp);

    const rightGrp = el("div", "dde-slideshow-hud-group");
    const slideNotes = collectSlideSpeakerNotes(detail.blocks, page.page);
    if (slideNotes.length > 0) {
      const notesBtn = el("button", `dde-slideshow-pill${slideshowNotesOpen ? " active" : ""}`, t("slide.notesBtn"));
      notesBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        slideshowNotesOpen = !slideshowNotesOpen;
        renderStage();
      });
      rightGrp.appendChild(notesBtn);
    }

    const boxBtn = el(
      "button",
      `dde-slideshow-pill${boxSelectMode ? " active" : ""}`,
      boxSelectMode ? t("web.boxModeActive") : t("web.boxModeIdle"),
    );
    boxBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      boxSelectMode = !boxSelectMode;
      renderStage();
      renderToolbar();
    });
    rightGrp.appendChild(boxBtn);

    const rotateBtn = el(
      "button",
      `dde-slideshow-pill${slideshowRotated ? " active" : ""}`,
      slideshowRotated ? `↺ ${t("slide.rotatePortrait")}` : `↻ ${t("slide.rotateLandscape")}`,
    );
    rotateBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      slideshowRotated = !slideshowRotated;
      renderStage();
    });
    rightGrp.appendChild(rotateBtn);

    if (typeof root.requestFullscreen === "function") {
      const isFs = Boolean(document.fullscreenElement);
      const fsBtn = el(
        "button",
        `dde-slideshow-pill${isFs ? " active" : ""}`,
        isFs ? t("slide.exitFullscreenBtn") : `⛶ ${t("slide.fullscreenBtn")}`,
      );
      fsBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (document.fullscreenElement) {
          void document.exitFullscreen?.();
        } else {
          void root.requestFullscreen?.();
        }
        window.setTimeout(() => {
          if (!destroyed && slideshowMode) renderStage();
        }, 160);
      });
      rightGrp.appendChild(fsBtn);
    }
    hudTop.appendChild(rightGrp);
    wrap.appendChild(hudTop);

    // Speaker notes drawer
    if (slideshowNotesOpen && slideNotes.length > 0) {
      const notesBox = el("div", "dde-slideshow-notes", slideNotes.join("\n\n"));
      notesBox.addEventListener("click", (e) => e.stopPropagation());
      wrap.appendChild(notesBox);
    }

    // Bottom progress dock: Prev / Seekable progress rail / Next
    const hudBottom = el("div", "dde-slideshow-hud-bottom");
    hudBottom.addEventListener("click", (e) => e.stopPropagation());
    const prevBtn = el("button", "dde-slideshow-pill", "◀");
    prevBtn.title = t("slide.prevBtn");
    prevBtn.disabled = page.page <= 1;
    prevBtn.addEventListener("click", () => goSlide(page.page - 1));
    hudBottom.appendChild(prevBtn);

    const rail = el("div", "dde-slideshow-rail");
    const track = el("div", "dde-slideshow-track");
    const fill = el("div", "dde-slideshow-fill");
    fill.style.width = `${Math.max(4, Math.round((page.page / Math.max(1, total)) * 100))}%`;
    track.appendChild(fill);
    rail.appendChild(track);
    rail.addEventListener("click", (e) => {
      const r = rail.getBoundingClientRect();
      if (!(r.width > 10) || total <= 1) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      goSlide(Math.floor(ratio * total) + 1);
    });
    hudBottom.appendChild(rail);

    const nextBtn = el("button", "dde-slideshow-pill", "▶");
    nextBtn.title = t("slide.nextBtn");
    nextBtn.disabled = page.page >= total;
    nextBtn.addEventListener("click", () => goSlide(page.page + 1));
    hudBottom.appendChild(nextBtn);
    wrap.appendChild(hudBottom);

    stage.appendChild(wrap);
  }

  function renderStage(): void {
    closePopover();
    clearStagingIframe();
    pageNodes.clear();
    iframeBoxOverlayEl = null;
    iframeBoxRectEl = null;
    ooLoadingBanner = null;
    ooIframe = null;
    ooIframeToken = null;
    ooPluginReady = false;
    liveHtmlHash = "";
    liveHtmlScrollRatio = 0;
    stage.innerHTML = "";
    stage.className = `dde-stage${slideshowMode ? " slideshow-mode" : mode === "onlyoffice" ? " oo-mode" : ""}`;

    if (slideshowMode && detail && isSlideExt(detail.ext) && detail.pages.length > 0) {
      renderSlideshowStage();
      return;
    }

    if (!selectedRelPath) {
      const box = el("div", "dde-empty");
      box.appendChild(el("h3", undefined, t("web.noDocTitle")));
      box.appendChild(
        el("div", undefined, documents.length === 0 ? t("web.noDocEmptyDesc") : t("web.noDocPickDesc")),
      );
      stage.appendChild(box);
      return;
    }

    if (loading && !detail) {
      const box = el("div", "dde-empty");
      box.appendChild(el("h3", undefined, t("web.loadingDocTitle")));
      box.appendChild(el("div", undefined, selectedRelPath));
      stage.appendChild(box);
      return;
    }

    if (mode === "onlyoffice") {
      // Live interactive HTML preview via local bridge server (with workspace relative asset serving + on-demand region inspection)
      if (detail && isHtmlExt(detail.ext) && detail.htmlPreviewUrl && detail.htmlPreviewPath) {
        const curDetail = detail;
        const previewUrl = detail.htmlPreviewUrl;
        const previewPath = detail.htmlPreviewPath;
        const loadingBox = el("div", "dde-empty");
        loadingBox.appendChild(el("h3", undefined, t("web.loadingDocTitle")));
        loadingBox.appendChild(el("div", "dde-modal-hint", curDetail.relPath));
        stage.appendChild(loadingBox);
        ooLoadingBanner = loadingBox;

        const fallbackOrigin = previewUrl.replace(/\/__dde__\/.*$/, "");
        const candidates = curDetail.bridgeCandidateOrigins?.length
          ? curDetail.bridgeCandidateOrigins
          : fallbackOrigin
            ? [fallbackOrigin]
            : [];
        const expectedId = curDetail.bridgeId ?? "";

        void (async () => {
          const reachableOrigin =
            expectedId && previewPath ? await resolveBridgeOrigin(candidates, expectedId) : fallbackOrigin;
          if (destroyed || mode !== "onlyoffice" || detail !== curDetail) return;
          const finalUrl = reachableOrigin ? `${reachableOrigin}${previewPath}` : previewUrl;
          const iframe = el("iframe", "dde-oo-frame");
          iframe.src = finalUrl;
          iframe.setAttribute("allow", "clipboard-read; clipboard-write");
          ooIframe = iframe;
          ooIframeToken = extractSessionTokenFromPath(previewPath, finalUrl);
          iframe.addEventListener("load", () => {
            if (ooLoadingBanner) {
              ooLoadingBanner.remove();
              ooLoadingBanner = null;
            }
            syncLiveHtmlMarkersToIframe();
          });
          stage.appendChild(iframe);
          syncIframeBoxOverlay();
        })();
        return;
      }

      if (!engine?.onlyofficeAvailable || !detail?.onlyofficeEditorUrl) {
        renderOnlyOfficeSetupNotice();
        return;
      }
      const curDetail = detail;
      const loadingBox = el("div", "dde-empty");
      loadingBox.appendChild(el("h3", undefined, t("web.connectingOoTitle")));
      const loadingHint = el("div", "dde-modal-hint", t("web.probingOoHint"));
      loadingBox.appendChild(loadingHint);
      stage.appendChild(loadingBox);
      ooLoadingBanner = loadingBox;

      const fallbackOrigin = curDetail.onlyofficeEditorUrl?.replace(/\/__dde__\/.*$/, "") ?? "";
      const candidates = curDetail.bridgeCandidateOrigins?.length
        ? curDetail.bridgeCandidateOrigins
        : fallbackOrigin
          ? [fallbackOrigin]
          : [];
      const editorPath = curDetail.onlyofficeEditorPath ?? "";
      const expectedId = curDetail.bridgeId ?? "";

      void (async () => {
        const reachableOrigin =
          expectedId && editorPath
            ? await resolveBridgeOrigin(candidates, expectedId)
            : null;
        if (destroyed || mode !== "onlyoffice" || detail !== curDetail) return;

        const finalUrl = reachableOrigin && editorPath ? `${reachableOrigin}${editorPath}` : null;
        if (!finalUrl) {
          clearPersistedBridgeCache();
          cachedBridge = null;
          loadingBox.innerHTML = "";
          loadingBox.appendChild(el("h3", undefined, t("web.ooUnreachableTitle")));
          loadingBox.appendChild(
            el("div", undefined, t("web.ooUnreachableDesc", { candidates: candidates.join(" , ") })),
          );
          return;
        }

        loadingHint.textContent = t("web.ooConnectedHint", { origin: reachableOrigin ?? "" });
        const iframe = el("iframe", "dde-oo-frame");
        iframe.src = finalUrl;
        iframe.setAttribute("allow", "clipboard-read; clipboard-write");
        ooIframe = iframe;
        ooIframeToken = extractSessionTokenFromPath(editorPath, finalUrl);
        const ooRestore = buildRestoreAnchor(curDetail.relPath);
        pendingOoAutoRestore = ooRestore.snippets.length > 0 ? ooRestore : null;
        iframe.addEventListener("load", () => {
          if (ooLoadingBanner) {
            ooLoadingBanner.remove();
            ooLoadingBanner = null;
          }
        });
        iframe.addEventListener("error", () => {
          clearPersistedBridgeCache(reachableOrigin);
          cachedBridge = null;
        });
        stage.appendChild(iframe);
        syncIframeBoxOverlay();
      })();
      return;
    }

    // Canvas mode
    if (!detail) return;
    if (detail.renderError && detail.pages.length === 0) {
      const box = el("div", "dde-empty");
      box.appendChild(el("h3", undefined, t("web.renderFailTitle")));
      box.appendChild(el("div", undefined, detail.renderError));
      box.appendChild(el("div", undefined, t("web.renderFailHint")));
      stage.appendChild(box);
      return;
    }

    suppressScrollSaveUntil = Date.now() + 260;
    for (const page of detail.pages) {
      stage.appendChild(renderPageCard(page));
    }
    scheduleCanvasTextLayout();

    const savedPos = readPosMap.get(detail.relPath);
    if (savedPos) {
      const applyCanvasRestore = () => {
        if (destroyed || mode !== "canvas" || detail?.relPath !== selectedRelPath) return;
        if (typeof savedPos.scrollTop === "number" && savedPos.scrollTop > 10) {
          stage.scrollTop = savedPos.scrollTop;
        } else if (savedPos.blockId && blockPageMap.has(savedPos.blockId)) {
          const loc = blockPageMap.get(savedPos.blockId)!;
          pageNodes.get(loc.page)?.card.scrollIntoView?.({ behavior: "auto", block: "start" });
        } else if (savedPos.page && savedPos.page > 1) {
          pageNodes.get(savedPos.page)?.card.scrollIntoView?.({ behavior: "auto", block: "start" });
        }
      };
      applyCanvasRestore();
      window.setTimeout(applyCanvasRestore, 60);
    }
  }

  function syncFooterSendButton(): void {
    const chosen = agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null;
    const shortName = chosen
      ? chosen.title.length > 14
        ? `${chosen.title.slice(0, 13)}…`
        : chosen.title
      : "Agent";
    const isAsk = composerMode === "ask";
    footerModeEditBtn.className = `dde-intent-btn${isAsk ? "" : " active-edit"}`;
    footerModeAskBtn.className = `dde-intent-btn${isAsk ? " active-ask" : ""}`;
    footerIntentHint.textContent = isAsk ? t("web.intentHintAsk") : t("web.intentHintEdit");
    footerSendBtn.className = `dde-btn dde-footer-send ${isAsk ? "ask-primary" : "primary"}`;
    if (footerPopoutAgentBtn) {
      footerPopoutAgentBtn.disabled = !chosen;
    }
    if (chatPopoutAgentBtn) {
      chatPopoutAgentBtn.disabled = !chosen;
    }
    const hasMedia = pendingAttachments.length > 0;
    const attachBadge = hasMedia ? t("web.attachBadge", { count: pendingAttachments.length }) : "";

    if (isAsk) {
      footerQueueBtn.style.display = "none";
      if (selectedTarget) {
        footerSendBtn.textContent = sending
          ? t("web.sending")
          : t("web.sendAskSelectedBtn", { agent: shortName, attach: attachBadge });
        footerTextarea.placeholder = t("web.askSelectedPlaceholder");
      } else {
        footerSendBtn.textContent = sending
          ? t("web.sending")
          : t("web.sendAskBtn", { agent: shortName, attach: attachBadge });
        footerTextarea.placeholder = t("web.askGeneralPlaceholder");
      }
      footerSendBtn.disabled = sending || agents.length === 0 || (!extraInstruction.trim() && !hasMedia);
      return;
    }

    if (selectedTarget) {
      footerQueueBtn.style.display = detail ? "inline-flex" : "none";
      footerQueueBtn.disabled = !detail || sending || !extraInstruction.trim();
      footerSendBtn.textContent = sending
        ? t("web.sending")
        : t("web.sendEditSelectedBtn", { attach: attachBadge });
      footerSendBtn.disabled = !detail || sending || agents.length === 0 || (!extraInstruction.trim() && !hasMedia);
      footerTextarea.placeholder = t("web.editSelectedPlaceholder");
    } else {
      footerQueueBtn.style.display = "none";
      const total = pendingFeedbackCount();
      footerSendBtn.textContent = sending
        ? t("web.sending")
        : t("web.sendBatchFullBtn", { count: total, attach: attachBadge });
      footerSendBtn.disabled = !detail || sending || agents.length === 0 || (total === 0 && !extraInstruction.trim() && !hasMedia);
      footerTextarea.placeholder = t("web.batchExtraPlaceholder");
    }
  }

  function renderSideFooter(): void {
    footerTargetHost.innerHTML = "";
    footerScopeHost.innerHTML = "";
    const isAsk = composerMode === "ask";

    if (selectedTarget && detail) {
      footerTargetHost.style.display = "block";
      const box = el("div", `dde-target-box${isAsk ? " ask-mode" : ""}`);
      const head = el("div", "dde-target-head");
      const isSnippet =
        Boolean(selectedTarget.selectedText) && selectedTarget.selectedText !== selectedTarget.paragraphText;
      const metaParts = [
        isAsk
          ? isSnippet
            ? t("web.targetAskSnippet")
            : t("web.targetAskBlock")
          : isSnippet
            ? t("web.targetEditSnippet")
            : t("web.targetEditBlock"),
        selectedTarget.blockId ? selectedTarget.blockId : null,
        selectedTarget.page ? t("block.pageLabel", { page: selectedTarget.page }) : null,
      ].filter(Boolean);
      head.appendChild(el("span", undefined, metaParts.join(" · ")));

      const acts = el("div", "dde-target-actions");
      if (options.onInsertToNativeComposer && sideTab === "chat") {
        const toNativeBtn = el("button", "dde-target-close", t("web.toNativeComposerBtn"));
        toNativeBtn.title = t("web.toNativeComposerTitle");
        toNativeBtn.addEventListener("click", () => {
          if (!selectedTarget) return;
          const quote = (selectedTarget.selectedText || selectedTarget.paragraphText || "").trim();
          const zh = isChineseLocale(currentLocale);
          const tag = isAsk ? (zh ? "[DarkDoc提问]" : "[DarkDocAsk]") : zh ? "[DarkDoc快改]" : "[DarkDocFastEdit]";
          const refLine = zh
            ? `${tag} 文档 \`${selectedRelPath ?? ""}\`${selectedTarget.blockId ? `（${selectedTarget.blockId}）` : ""}：\n> ${quote.slice(0, 500)}\n`
            : `${tag} Document \`${selectedRelPath ?? ""}\`${selectedTarget.blockId ? ` (${selectedTarget.blockId})` : ""}:\n> ${quote.slice(0, 500)}\n`;
          const ok = options.onInsertToNativeComposer?.(refLine) ?? false;
          if (ok) {
            clearSelectedTarget({ clearLocated: false });
            renderSide();
            renderToolbar();
            showToast(t("web.insertedToNativeToast"), 2600);
          } else {
            showToast(t("web.nativeComposerUnavailableToast"), 2800);
          }
        });
        acts.appendChild(toNativeBtn);
      }
      if (selectedTarget.blockId) {
        const jumpBtn = el("button", "dde-target-close", t("common.locate"));
        jumpBtn.title = t("web.jumpBlockTitle");
        jumpBtn.addEventListener("click", () => {
          if (!selectedTarget) return;
          locateBlock(selectedTarget.blockId, {
            fallbackQuote: selectedTarget.selectedText || selectedTarget.paragraphText,
            fallbackPage: selectedTarget.page ?? undefined,
            switchCanvasIfNeeded: false,
          });
        });
        acts.appendChild(jumpBtn);
      }
      const clearBtn = el("button", "dde-target-close", "✕");
      clearBtn.title = isAsk ? t("web.clearTargetAskTitle") : t("web.clearTargetEditTitle");
      clearBtn.addEventListener("click", () => {
        clearSelectedTarget({ clearLocated: true });
        renderSideFooter();
        renderToolbar();
      });
      acts.appendChild(clearBtn);
      head.appendChild(acts);
      box.appendChild(head);

      const previewText = selectedTarget.selectedText || selectedTarget.paragraphText;
      const quoteEl = el("div", "dde-target-quote", `“${previewText.slice(0, 160)}”`);
      quoteEl.title = t("web.quoteLocateTitle");
      quoteEl.addEventListener("click", () => {
        if (!selectedTarget) return;
        locateBlock(selectedTarget.blockId, {
          fallbackQuote: selectedTarget.selectedText || selectedTarget.paragraphText,
          fallbackPage: selectedTarget.page ?? undefined,
          switchCanvasIfNeeded: false,
        });
      });
      box.appendChild(quoteEl);
      footerTargetHost.appendChild(box);

      const pendingTotal = pendingFeedbackCount();
      if (!isAsk && pendingTotal > 0) {
        footerScopeHost.style.display = "block";
        footerScopeHost.appendChild(
          el("div", "dde-popover-tip", t("web.selectedOnlyTip", { count: pendingTotal })),
        );
      } else {
        footerScopeHost.style.display = "none";
      }
    } else {
      footerTargetHost.style.display = "none";
      if (!isAsk && detail) {
        footerScopeHost.style.display = "block";
        const openPinN = detail.annotations.filter(isAnnotationOpen).length;
        const selNativeN = selectedNativeCount();
        const editN = selectedEditCount();
        const trackedN = detail.trackedChanges.length;
        const scopeRow = el("div", undefined);
        scopeRow.style.display = "flex";
        scopeRow.style.gap = "6px";
        scopeRow.style.fontSize = "11px";
        scopeRow.style.justifyContent = "space-between";
        const summaryTxt = el(
          "span",
          "dde-popover-tip",
          t("web.scopeSummary", {
            notes: openPinN,
            comments: selNativeN,
            edits: editN > 0 ? t("web.scopeEditsPart", { count: editN }) : "",
            tracked: includeTrackedChanges ? t("web.scopeTrackedPart", { count: trackedN }) : "",
          }),
        );
        scopeRow.appendChild(summaryTxt);
        if (trackedN > 0) {
          const trBtn = el(
            "button",
            `dde-btn subtle${includeTrackedChanges ? " active" : ""}`,
            includeTrackedChanges
              ? t("web.trackedToggleOn", { count: trackedN })
              : t("web.trackedToggleOff", { count: trackedN }),
          );
          trBtn.title = t("web.trackedToggleTitle");
          trBtn.addEventListener("click", () => {
            includeTrackedChanges = !includeTrackedChanges;
            refreshAnnotationUi();
          });
          scopeRow.appendChild(trBtn);
        }
        footerScopeHost.appendChild(scopeRow);
      } else {
        footerScopeHost.style.display = "none";
      }
    }

    const agentsSig = `${currentLocale}|${selectedAgentId ?? ""}|${agents.map((a) => `${a.id}:${a.title}:${a.status}:${a.isCurrentAgent ? 1 : 0}`).join(",")}`;
    if (agentsSig !== lastFooterAgentsSig) {
      lastFooterAgentsSig = agentsSig;
      populateAgentSelect(footerAgentSelect);
      populateAgentSelect(chatAgentSelect);
    }

    const useNativeChatOnly = sideTab === "chat" && !selectedTarget;
    chatTopBarEl.style.display = sideTab === "chat" ? "flex" : "none";
    sideFooterEl.style.display = useNativeChatOnly ? "none" : "flex";

    chatPendingHost.innerHTML = "";
    if (useNativeChatOnly && detail) {
      const pendingTotal = pendingFeedbackCount();
      if (pendingTotal > 0) {
        chatPendingHost.style.display = "block";
        const bar = el("div", "dde-chat-pending-bar");
        bar.appendChild(el("span", undefined, t("web.pendingBarText", { count: pendingTotal })));
        const sendBatchBtn = el("button", "dde-btn primary", sending ? t("web.sending") : t("web.sendBatchBtn"));
        sendBatchBtn.disabled = sending || agents.length === 0;
        sendBatchBtn.addEventListener("click", () => void sendFeedbackToAgent());
        bar.appendChild(sendBatchBtn);
        chatPendingHost.appendChild(bar);
      } else {
        chatPendingHost.style.display = "none";
      }
    } else {
      chatPendingHost.style.display = "none";
    }

    if (footerTextarea.value !== extraInstruction) {
      footerTextarea.value = extraInstruction;
    }
    syncFooterSendButton();
    scheduleChatViewportSync();
  }

  function renderSide(): void {
    side.className = `dde-side${sideOpen ? "" : " collapsed"}`;
    if (!sideOpen) {
      scheduleChatViewportSync();
      return;
    }

    const openNotesCount =
      (detail?.annotations.filter(isAnnotationOpen).length ?? 0) + selectedNativeCount();
    const totalEditsCount = detail?.userEdits.length ?? 0;
    const pickedEditsCount = selectedEditCount();

    sideTabsEl.innerHTML = "";
    const tabDefs: Array<{ id: SideTab; label: string }> = [
      { id: "chat", label: t("web.tabChat") },
      { id: "notes", label: t("web.tabNotes", { count: openNotesCount }) },
      {
        id: "edits",
        label:
          pickedEditsCount > 0
            ? t("web.tabEditsPicked", { picked: pickedEditsCount, total: totalEditsCount })
            : t("web.tabEdits", { count: totalEditsCount }),
      },
      { id: "outline", label: t("web.tabOutline", { count: detail?.blocks.length ?? 0 }) },
    ];
    for (const tabItem of tabDefs) {
      const btn = el("button", `dde-tab${sideTab === tabItem.id ? " active" : ""}`, tabItem.label);
      btn.addEventListener("click", () => {
        sideTab = tabItem.id;
        renderSide();
      });
      sideTabsEl.appendChild(btn);
    }

    sideBodyEl.innerHTML = "";
    const activeChatAgentId = selectedAgentId ?? agents[0]?.id ?? null;
    if (sideTab === "chat") {
      sideBodyEl.className = "dde-side-body chat-slot";
      if (!activeChatAgentId) {
        const empty = el("div", "dde-chat-empty");
        empty.appendChild(el("div", "dde-modal-hint", t("web.noActiveSessionHint")));
        sideBodyEl.appendChild(empty);
      }
    } else {
      sideBodyEl.className = "dde-side-body";
      if (!detail) {
        sideBodyEl.appendChild(el("div", "dde-modal-hint", t("web.selectDocSideHint")));
      } else if (sideTab === "notes") {
        renderNotesTab(sideBodyEl);
      } else if (sideTab === "edits") {
        renderEditsTab(sideBodyEl);
      } else {
        renderOutlineTab(sideBodyEl);
      }
    }

    renderSideFooter();
  }

  function renderNotesTab(container: MinimalElement): void {
    if (!detail) return;
    const { annotations, nativeComments, trackedChanges } = detail;
    const sortedAnns = sortAnnotationsForDisplay(annotations);
    const resolvedAnns = sortedAnns.filter((a) => a.status === "resolved");
    const openAnns = sortedAnns.filter((a) => a.status !== "resolved");

    if (resolvedAnns.length > 0) {
      const bar = el("div", undefined);
      bar.style.display = "flex";
      bar.style.gap = "6px";
      bar.style.justifyContent = "space-between";

      const leftGroup = el("div", undefined);
      leftGroup.style.display = "flex";
      leftGroup.style.gap = "4px";

      const pinToggle = el(
        "button",
        `dde-btn subtle${showResolvedPins ? " active" : ""}`,
        showResolvedPins ? t("web.hideResolvedPins") : t("web.showResolvedPins", { count: resolvedAnns.length }),
      );
      pinToggle.title = t("web.pinToggleTitle");
      pinToggle.addEventListener("click", () => {
        showResolvedPins = !showResolvedPins;
        refreshAnnotationUi();
      });

      const listToggle = el(
        "button",
        `dde-btn subtle${showResolvedCards ? "" : " active"}`,
        showResolvedCards ? t("web.collapseResolved") : t("web.expandResolved", { count: resolvedAnns.length }),
      );
      listToggle.addEventListener("click", () => {
        showResolvedCards = !showResolvedCards;
        renderSide();
      });

      const clearBtn = el("button", "dde-btn danger", t("web.clearResolved"));
      clearBtn.title = t("web.clearResolvedTitle");
      clearBtn.addEventListener("click", async () => {
        if (!selectedRelPath || !options.api.clearResolvedAnnotations) return;
        await options.api.clearResolvedAnnotations(selectedRelPath);
        if (detail) {
          detail.annotations = detail.annotations.filter((a) => a.status !== "resolved");
          highlightedAnnId = null;
          refreshAnnotationUi();
          showToast(t("web.clearedResolved"));
          void options.api
            .getDocumentVersion(selectedRelPath)
            .then((v) => {
              lastKnownVersion = v.version;
            })
            .catch(() => {});
        }
      });

      leftGroup.appendChild(pinToggle);
      leftGroup.appendChild(listToggle);
      bar.appendChild(leftGroup);
      bar.appendChild(clearBtn);
      container.appendChild(bar);
    }

    if (annotations.length === 0 && nativeComments.length === 0 && trackedChanges.length === 0) {
      container.appendChild(
        el("div", "dde-modal-hint", mode === "onlyoffice" ? t("web.emptyNotesOo") : t("web.emptyNotesCanvas")),
      );
      return;
    }

    const visibleAnns = showResolvedCards ? [...openAnns, ...resolvedAnns] : openAnns;
    for (const ann of visibleAnns) {
      const livePage = detail ? resolveAnnotationPage(ann, detail.pages) ?? ann.page : ann.page;
      const card = el("div", `dde-card${ann.status === "resolved" ? " resolved" : ""}`);
      const head = el("div", "dde-card-head");
      head.appendChild(
        el(
          "span",
          undefined,
          `#${ann.number} · ${t("block.pageLabel", { page: livePage })}${ann.blockId ? ` · ${ann.blockId}` : ""}`,
        ),
      );
      const pillLabel =
        ann.status === "open"
          ? t("web.statusPending")
          : ann.status === "sent"
            ? ann.targetAgentTitle
              ? t("web.statusSentNamed", { title: ann.targetAgentTitle.slice(0, 10) })
              : t("web.statusSent")
            : t("common.resolved");
      head.appendChild(el("span", `dde-pill ${ann.status}`, pillLabel));
      card.appendChild(head);

      if (ann.quote.trim()) {
        card.appendChild(el("div", "dde-quote", ann.quote.slice(0, 140)));
      }
      const textEl = el("div", undefined, ann.body);
      textEl.style.whiteSpace = "pre-wrap";
      textEl.style.lineHeight = "1.45";
      card.appendChild(textEl);

      if (ann.resolution) {
        const resEl = el("div", "dde-diff-add", `✓ ${ann.resolution}`);
        card.appendChild(resEl);
      }

      const row = el("div", undefined);
      row.style.display = "flex";
      row.style.gap = "6px";
      row.style.flexWrap = "wrap";
      row.style.marginTop = "2px";

      const jumpBtn = el("button", "dde-btn subtle", t("common.locate"));
      jumpBtn.addEventListener("click", () => {
        highlightedAnnId = ann.id;
        if (mode === "onlyoffice" && detail && isHtmlExt(detail.ext) && ooIframe?.contentWindow) {
          try {
            ooIframe.contentWindow.postMessage(
              {
                source: "dark-doc-editor-paseo",
                type: "restore-position",
                ...(ann.htmlHash ? { hash: ann.htmlHash } : {}),
                ...(ann.anchorSelector ? { anchorSelector: ann.anchorSelector } : {}),
                ...(ann.anchorText ? { anchorText: ann.anchorText } : {}),
                ...(typeof ann.scrollRatio === "number" ? { scrollRatio: ann.scrollRatio } : {}),
              },
              "*",
            );
          } catch {
            // ignore
          }
          renderSide();
          return;
        }
        locateBlock(ann.blockId, {
          fallbackQuote: ann.quote,
          fallbackPage: livePage,
          switchCanvasIfNeeded: true,
        });
      });

      if (ann.targetAgentId) {
        const openAgBtn = el("button", "dde-btn subtle", t("common.viewSession"));
        openAgBtn.title = t("web.viewSessionTitle", { title: ann.targetAgentTitle ?? ann.targetAgentId });
        openAgBtn.addEventListener("click", () => {
          selectedAgentId = ann.targetAgentId!;
          sideOpen = true;
          sideTab = "chat";
          renderSide();
          renderToolbar();
        });
        row.appendChild(openAgBtn);
      }

      const editBtn = el("button", "dde-btn subtle", t("common.edit"));
      editBtn.addEventListener("click", () => {
        openAnnotationPopover({
          page: ann.page,
          x: ann.x,
          y: ann.y,
          w: ann.w,
          h: ann.h,
          blockId: ann.blockId,
          quote: ann.quote,
          existing: ann,
        });
      });

      const toggleBtn = el("button", "dde-btn subtle", ann.status === "resolved" ? t("common.reopen") : t("common.markResolved"));
      toggleBtn.addEventListener("click", async () => {
        if (!selectedRelPath) return;
        const nextStatus: AnnotationStatus = ann.status === "resolved" ? "open" : "resolved";
        const updated = await options.api.updateAnnotation(selectedRelPath, ann.id, { status: nextStatus });
        if (detail) {
          const prevAnns = detail.annotations;
          detail.annotations = detail.annotations.map((a) => (a.id === updated.id ? updated : a));
          pruneResolvedVisualMarkers(prevAnns, false);
          refreshAnnotationUi();
          void options.api
            .getDocumentVersion(selectedRelPath)
            .then((v) => {
              lastKnownVersion = v.version;
            })
            .catch(() => {});
        }
      });

      const delBtn = el("button", "dde-btn danger", t("common.delShort"));
      delBtn.addEventListener("click", async () => {
        if (!selectedRelPath) return;
        await options.api.deleteAnnotation(selectedRelPath, ann.id);
        if (detail) {
          detail.annotations = detail.annotations.filter((a) => a.id !== ann.id);
          refreshAnnotationUi();
          void options.api
            .getDocumentVersion(selectedRelPath)
            .then((v) => {
              lastKnownVersion = v.version;
            })
            .catch(() => {});
        }
      });

      row.appendChild(jumpBtn);
      row.appendChild(editBtn);
      row.appendChild(toggleBtn);
      row.appendChild(delBtn);
      card.appendChild(row);
      container.appendChild(card);
    }

    // --- Section 2: Native Word/WPS Comments ---
    const unresolvedNative = nativeComments.filter((c) => !c.resolved);
    const resolvedNative = nativeComments.filter((c) => c.resolved);
    const selectedN = selectedNativeCount();

    if (nativeComments.length > 0) {
      const ignoredSuffix =
        resolvedNative.length > 0 ? t("web.nativeIgnoredSuffix", { count: resolvedNative.length }) : "";
      const secHeader = el(
        "button",
        "dde-picker-folder-btn",
        selectedN > 0
          ? t("web.nativeHeaderSelected", {
              arrow: nativeSectionExpanded ? "▾" : "▸",
              selected: selectedN,
              unresolved: unresolvedNative.length,
              ignored: ignoredSuffix,
            })
          : t("web.nativeHeaderNotes", {
              arrow: nativeSectionExpanded ? "▾" : "▸",
              unresolved: unresolvedNative.length,
              ignored: ignoredSuffix,
            }),
      );
      secHeader.title = t("web.nativeHeaderTitle");
      secHeader.addEventListener("click", () => {
        nativeSectionExpanded = !nativeSectionExpanded;
        renderSide();
      });
      container.appendChild(secHeader);

      if (nativeSectionExpanded) {
        const ctrlRow = el("div", undefined);
        ctrlRow.style.display = "flex";
        ctrlRow.style.gap = "4px";
        ctrlRow.style.marginTop = "4px";

        const searchNative = el("input", "dde-input");
        searchNative.placeholder = t("web.nativeSearchPlaceholder");
        searchNative.value = nativeFilter;
        searchNative.addEventListener("input", () => {
          nativeFilter = searchNative.value;
          renderSide();
        });
        container.appendChild(searchNative);

        const nf = nativeFilter.trim().toLowerCase();
        const visibleNative = (showIgnoredNative ? nativeComments : unresolvedNative).filter(
          (c) =>
            !nf ||
            c.id.toLowerCase().includes(nf) ||
            c.author.toLowerCase().includes(nf) ||
            c.text.toLowerCase().includes(nf) ||
            c.quotedText.toLowerCase().includes(nf),
        );

        const selAllBtn = el("button", "dde-btn subtle", t("web.selectAll"));
        selAllBtn.addEventListener("click", () => {
          for (const c of visibleNative) {
            if (!c.resolved) selectedNativeIds.add(c.id);
          }
          refreshAnnotationUi();
        });

        const clearSelBtn = el("button", "dde-btn subtle", t("web.selectNone"));
        clearSelBtn.addEventListener("click", () => {
          selectedNativeIds.clear();
          refreshAnnotationUi();
        });

        const ignoreAllBtn = el("button", "dde-btn danger", t("web.ignoreAll"));
        ignoreAllBtn.title = t("web.ignoreAllTitle");
        ignoreAllBtn.addEventListener("click", async () => {
          if (!selectedRelPath || !options.api.setNativeCommentsResolved) return;
          const ids = visibleNative.filter((c) => !c.resolved).map((c) => c.id);
          if (ids.length === 0) return;
          await options.api.setNativeCommentsResolved(selectedRelPath, ids, true, t("web.ignoredManualReason"));
          for (const id of ids) selectedNativeIds.delete(id);
          await refreshSideData(selectedRelPath);
          showToast(t("web.ignoredCountToast", { count: ids.length }));
        });

        ctrlRow.appendChild(selAllBtn);
        ctrlRow.appendChild(clearSelBtn);
        ctrlRow.appendChild(ignoreAllBtn);
        if (resolvedNative.length > 0) {
          const togIgn = el(
            "button",
            `dde-btn subtle${showIgnoredNative ? " active" : ""}`,
            showIgnoredNative ? t("web.hideIgnored") : t("web.showIgnored", { count: resolvedNative.length }),
          );
          togIgn.addEventListener("click", () => {
            showIgnoredNative = !showIgnoredNative;
            renderSide();
          });
          ctrlRow.appendChild(togIgn);
        }
        container.appendChild(ctrlRow);

        for (const c of visibleNative.slice(0, 80)) {
          const isChecked = !c.resolved && selectedNativeIds.has(c.id);
          const card = el("div", `dde-card${c.resolved ? " resolved" : ""}`);
          const head = el("div", "dde-card-head");

          const leftHead = el("div", undefined);
          leftHead.style.display = "flex";
          leftHead.style.gap = "6px";

          if (!c.resolved) {
            const cb = el("input");
            cb.type = "checkbox";
            cb.checked = isChecked;
            cb.title = t("web.nativeCheckTitle");
            cb.addEventListener("change", () => {
              if (cb.checked) selectedNativeIds.add(c.id);
              else selectedNativeIds.delete(c.id);
              refreshAnnotationUi();
            });
            leftHead.appendChild(cb);
          }

          leftHead.appendChild(el("span", undefined, `[${c.id}] ${c.author || t("common.user")}`));
          head.appendChild(leftHead);

          const isAiComment = isAiNativeComment(c.text);
          const badgeText = c.resolved
            ? t("web.nativeBadgeResolved")
            : isChecked
              ? isAiComment
                ? t("web.nativeBadgeAi")
                : t("web.nativeBadgePicked")
              : t("web.nativeBadgeHuman");
          head.appendChild(
            el(
              "span",
              `dde-pill ${c.resolved ? "resolved" : isChecked ? "open" : "native"}`,
              badgeText,
            ),
          );
          card.appendChild(head);

          if (c.quotedText) card.appendChild(el("div", "dde-quote", c.quotedText.slice(0, 140)));
          const bodyDiv = el("div", undefined, c.text);
          bodyDiv.style.fontSize = "12px";
          bodyDiv.style.lineHeight = "1.45";
          card.appendChild(bodyDiv);
          if (c.resolution) card.appendChild(el("div", "dde-diff-add", `✓ ${c.resolution}`));

          const actRow = el("div", undefined);
          actRow.style.display = "flex";
          actRow.style.gap = "6px";
          actRow.style.flexWrap = "wrap";
          actRow.style.marginTop = "2px";

          if (c.blockId || c.quotedText) {
            const locNativeBtn = el("button", "dde-btn subtle", t("common.locate"));
            locNativeBtn.addEventListener("click", () => {
              locateBlock(c.blockId, { fallbackQuote: c.quotedText, switchCanvasIfNeeded: false });
            });
            actRow.appendChild(locNativeBtn);
          }

          if (!c.resolved) {
            const directNativeBtn = el("button", "dde-btn subtle active", t("web.toChatBtn"));
            directNativeBtn.addEventListener("click", () => {
              selectTargetForComposer({
                blockId: c.blockId,
                selectedText: c.quotedText,
                paragraphText: c.quotedText,
                prefillInstruction: stripAiCommentPrefix(c.text),
                focusInput: true,
              });
            });
            actRow.appendChild(directNativeBtn);

            const pickBtn = el(
              "button",
              `dde-btn subtle${isChecked ? " active" : ""}`,
              isChecked ? t("web.removeFromBatch") : t("web.addToBatch"),
            );
            pickBtn.addEventListener("click", () => {
              if (selectedNativeIds.has(c.id)) selectedNativeIds.delete(c.id);
              else selectedNativeIds.add(c.id);
              refreshAnnotationUi();
            });
            actRow.appendChild(pickBtn);
          }

          const ignBtn = el("button", "dde-btn subtle", c.resolved ? t("common.restore") : t("common.ignore"));
          ignBtn.addEventListener("click", async () => {
            if (!selectedRelPath || !options.api.setNativeCommentsResolved) return;
            await options.api.setNativeCommentsResolved(
              selectedRelPath,
              [c.id],
              !c.resolved,
              !c.resolved ? t("web.ignoredManualReason") : undefined,
            );
            if (!c.resolved) selectedNativeIds.delete(c.id);
            await refreshSideData(selectedRelPath);
          });
          actRow.appendChild(ignBtn);
          card.appendChild(actRow);
          container.appendChild(card);
        }

        if (visibleNative.length > 80) {
          container.appendChild(
            el("div", "dde-modal-hint", t("web.nativeTruncated", { total: visibleNative.length })),
          );
        }
      }
    }

    // --- Section 3: Tracked Changes ---
    if (trackedChanges.length > 0) {
      const tcHeader = el(
        "button",
        "dde-picker-folder-btn",
        t("web.trackedHeader", {
          arrow: trackedSectionExpanded ? "▾" : "▸",
          count: trackedChanges.length,
          state: includeTrackedChanges ? t("web.trackedIncluded") : t("web.trackedExcluded"),
        }),
      );
      tcHeader.addEventListener("click", () => {
        trackedSectionExpanded = !trackedSectionExpanded;
        renderSide();
      });
      container.appendChild(tcHeader);

      if (trackedSectionExpanded) {
        for (const tc of trackedChanges.slice(0, 60)) {
          const card = el("div", "dde-card");
          const head = el("div", "dde-card-head");
          head.appendChild(
            el(
              "span",
              undefined,
              t("web.trackedItemHead", {
                loc: tc.blockId ?? t("web.trackedBody"),
                author: tc.author || t("common.user"),
              }),
            ),
          );
          head.appendChild(
            el(
              "span",
              `dde-pill ${tc.kind === "insert" ? "resolved" : "open"}`,
              tc.kind === "insert" ? t("web.trackedInsert") : t("web.trackedDelete"),
            ),
          );
          card.appendChild(head);
          card.appendChild(el("div", tc.kind === "insert" ? "dde-diff-add" : "dde-diff-del", tc.text.slice(0, 180)));
          container.appendChild(card);
        }
      }
    }
  }

  function renderEditsTab(container: MinimalElement): void {
    if (!detail) return;
    if (detail.userEdits.length === 0) {
      container.appendChild(el("div", "dde-modal-hint", t("web.editsEmptyHint")));
      return;
    }

    container.appendChild(el("div", "dde-modal-hint", t("web.editsOptInHint")));

    const topBar = el("div", undefined);
    topBar.style.display = "flex";
    topBar.style.gap = "6px";
    topBar.style.flexWrap = "wrap";

    const clearAllBtn = el("button", "dde-btn subtle", t("web.clearAllEdits"));
    clearAllBtn.addEventListener("click", async () => {
      if (!selectedRelPath) return;
      selectedEditIds.clear();
      await options.api.clearAcknowledgedEdits(selectedRelPath, { includeAll: true });
      await refreshSideData(selectedRelPath);
    });
    topBar.appendChild(clearAllBtn);

    const hasAck = detail.userEdits.some((e) => e.acknowledged);
    if (hasAck) {
      const clearAckBtn = el("button", "dde-btn subtle", t("web.clearAckEdits"));
      clearAckBtn.addEventListener("click", async () => {
        if (!selectedRelPath) return;
        await options.api.clearAcknowledgedEdits(selectedRelPath);
        await refreshSideData(selectedRelPath);
      });
      topBar.appendChild(clearAckBtn);
    }
    container.appendChild(topBar);

    for (const ed of [...detail.userEdits].reverse()) {
      const isPicked = !ed.acknowledged && selectedEditIds.has(ed.id);
      const card = el("div", `dde-card${ed.acknowledged ? " resolved" : ""}`);
      const head = el("div", "dde-card-head");
      head.appendChild(el("span", undefined, `${ed.blockId} · ${ed.source === "onlyoffice" ? "ONLYOFFICE" : "Canvas"}`));
      head.appendChild(
        el(
          "span",
          `dde-pill ${ed.acknowledged ? "resolved" : isPicked ? "open" : ed.sentToAgent ? "sent" : "native"}`,
          ed.acknowledged
            ? t("web.editStatusAck")
            : isPicked
              ? t("web.editStatusPicked")
              : ed.sentToAgent
                ? t("web.editStatusSent")
                : t("web.editStatusDirect"),
        ),
      );
      card.appendChild(head);
      if (ed.before) card.appendChild(el("div", "dde-diff-del", ed.before.slice(0, 220)));
      if (ed.after) card.appendChild(el("div", "dde-diff-add", ed.after.slice(0, 220)));

      const actRow = el("div", undefined);
      actRow.style.display = "flex";
      actRow.style.gap = "6px";
      actRow.style.flexWrap = "wrap";
      actRow.style.marginTop = "4px";

      const locBtn = el("button", "dde-btn subtle", t("common.locate"));
      locBtn.addEventListener("click", () => {
        locateBlock(ed.blockId, { fallbackQuote: ed.after || ed.before, switchCanvasIfNeeded: false });
      });
      actRow.appendChild(locBtn);

      if (!ed.acknowledged) {
        const chatBtn = el("button", "dde-btn subtle", t("web.toChatBtn"));
        chatBtn.addEventListener("click", () => {
          selectTargetForComposer({
            blockId: ed.blockId,
            selectedText: ed.after || ed.before,
            paragraphText: ed.after || ed.before,
            focusInput: true,
          });
        });
        actRow.appendChild(chatBtn);

        const pickBtn = el(
          "button",
          `dde-btn subtle${isPicked ? " active" : ""}`,
          isPicked ? t("web.removeFromBatch") : t("web.addToBatch"),
        );
        pickBtn.addEventListener("click", () => {
          if (selectedEditIds.has(ed.id)) selectedEditIds.delete(ed.id);
          else selectedEditIds.add(ed.id);
          refreshAnnotationUi();
        });
        actRow.appendChild(pickBtn);
      }

      const delBtn = el("button", "dde-btn subtle", t("common.delete"));
      delBtn.addEventListener("click", async () => {
        if (!selectedRelPath) return;
        selectedEditIds.delete(ed.id);
        await options.api.clearAcknowledgedEdits(selectedRelPath, { ids: [ed.id] });
        await refreshSideData(selectedRelPath);
      });
      actRow.appendChild(delBtn);

      card.appendChild(actRow);
      container.appendChild(card);
    }
  }

  function appendHighlightedText(parent: MinimalElement, text: string, query: string): void {
    const tokens = query
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) {
      parent.textContent = text;
      return;
    }
    const lower = text.toLowerCase();
    const lowerTokens = tokens.map((t) => t.toLowerCase());
    let pos = 0;
    while (pos < text.length) {
      let bestIdx = -1;
      let bestLen = 0;
      for (const tok of lowerTokens) {
        const idx = lower.indexOf(tok, pos);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx || (idx === bestIdx && tok.length > bestLen))) {
          bestIdx = idx;
          bestLen = tok.length;
        }
      }
      if (bestIdx === -1) {
        parent.appendChild(el("span", undefined, text.slice(pos)));
        break;
      }
      if (bestIdx > pos) {
        parent.appendChild(el("span", undefined, text.slice(pos, bestIdx)));
      }
      parent.appendChild(el("span", "dde-mark", text.slice(bestIdx, bestIdx + bestLen)));
      pos = bestIdx + bestLen;
    }
  }

  function renderOutlineTab(container: MinimalElement): void {
    if (!detail) return;
    if (!detail.canDirectEditBlocks) {
      if (isImageExt(detail.ext)) {
        container.appendChild(el("div", "dde-modal-hint", t("web.outlineImageHint")));
        return;
      }
      const key = isSlideExt(detail.ext) ? "web.outlineNeedPptx" : "web.outlineNeedDocx";
      container.appendChild(el("div", "dde-modal-hint", t(key, { ext: detail.ext })));
      return;
    }

    container.appendChild(
      el("div", "dde-popover-tip", mode === "onlyoffice" ? t("web.outlineHintOo") : t("web.outlineHintCanvas")),
    );

    const filterInput = el("input", "dde-input");
    filterInput.placeholder = t("web.outlineSearchPlaceholder");
    filterInput.value = outlineFilter;
    outlineSearchInputEl = filterInput;
    container.appendChild(filterInput);

    const countHint = el("div", "dde-popover-tip", "");
    container.appendChild(countHint);

    const listEl = el("div", "dde-outline-list");
    container.appendChild(listEl);

    const renderList = () => {
      if (!detail) return;
      listEl.innerHTML = "";
      const matched = filterLocateBlocks(detail.blocks, outlineFilter);
      const shown = matched.slice(0, 120);
      countHint.textContent =
        matched.length > shown.length
          ? t("web.outlineMatchedTrunc", { matched: matched.length, shown: shown.length })
          : t("web.outlineMatchedAll", { count: matched.length });

      if (shown.length === 0) {
        listEl.appendChild(el("div", "dde-modal-hint", t("web.outlineNoMatch")));
        return;
      }

      for (const b of shown) {
        const loc = blockPageMap.get(b.id);
        const card = el("div", `dde-card${locatedBlockId === b.id ? " located" : ""}`);
        const head = el("div", "dde-card-head");
        const tag = formatBlockShortTag(b, currentLocale);
        head.appendChild(
          el("span", undefined, `[${b.id}] ${tag}${loc ? ` · ${t("block.pageLabel", { page: loc.page })}` : ""}`),
        );
        const badges = [b.hasMath ? t("block.math") : null, b.hasImage ? t("block.image") : null].filter(Boolean).join(" · ");
        if (badges) head.appendChild(el("span", "dde-pill native", badges));
        card.appendChild(head);

        const selectAndLocate = () => {
          locateBlock(b.id, { fallbackQuote: b.text, switchCanvasIfNeeded: false });
          selectTargetForComposer({ block: b, focusInput: true });
          renderList();
        };

        const preview = el("div", undefined);
        preview.style.fontSize = "12px";
        preview.style.lineHeight = "1.45";
        preview.style.cursor = "pointer";
        appendHighlightedText(preview, b.text.slice(0, 180) || t("block.emptyMedia"), outlineFilter);
        preview.addEventListener("click", selectAndLocate);
        card.appendChild(preview);

        const actRow = el("div", undefined);
        actRow.style.display = "flex";
        actRow.style.gap = "6px";
        actRow.style.marginTop = "2px";

        const locBtn = el("button", "dde-btn subtle", t("web.outlineSelectLocate"));
        locBtn.title = t("web.outlineSelectLocateTitle");
        locBtn.addEventListener("click", selectAndLocate);

        const editBtn = el("button", "dde-btn subtle", t("web.outlineManualEdit"));
        editBtn.title = t("web.outlineManualEditTitle");
        editBtn.addEventListener("click", () => openBlockEditModal(b));

        actRow.appendChild(locBtn);
        actRow.appendChild(editBtn);
        card.appendChild(actRow);
        listEl.appendChild(card);
      }
    };

    filterInput.addEventListener("input", () => {
      outlineFilter = filterInput.value;
      renderList();
    });
    filterInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const matched = filterLocateBlocks(detail?.blocks ?? [], outlineFilter);
        if (matched[0]) {
          locateBlock(matched[0].id, { fallbackQuote: matched[0].text, switchCanvasIfNeeded: false });
          renderList();
        }
      }
    });

    renderList();
  }

  function renderStatusBar(): void {
    statusbar.innerHTML = "";
    const left = el(
      "span",
      undefined,
      detail
        ? t("web.statusBarDoc", {
            path: detail.relPath,
            pages: detail.pages.length,
            blocks: detail.blocks.length,
            mode:
              mode === "onlyoffice"
                ? isHtmlExt(detail.ext)
                  ? t("web.htmlPreviewBtn")
                  : t("web.ooBtn")
                : t("web.canvasBtn"),
          })
        : t("web.statusBarIdle"),
    );
    const right = el(
      "span",
      undefined,
      t("web.statusBarEngines", {
        oo: engine?.onlyofficeAvailable ? t("settings.statusOnline") : t("settings.statusOffline"),
        lo: engine?.libreofficeAvailable ? t("home.engineCanvasReady") : t("settings.statusMissing"),
        agent: agentStatus ? ` | Agent: ${agentStatus}` : "",
      }),
    );
    statusbar.appendChild(left);
    statusbar.appendChild(right);
  }

  function renderAll(): void {
    renderToolbar();
    renderStage();
    renderSide();
    renderStatusBar();
  }

  async function queueSelectedTargetAsAnnotation(): Promise<void> {
    if (sending || !selectedRelPath || !detail || !selectedTarget) return;
    const body = extraInstruction.trim();
    if (!body) {
      footerTextarea.focus();
      showToast(t("web.needNoteBodyToast"), 2400);
      return;
    }
    const target = selectedTarget;
    sending = true;
    renderToolbar();
    renderSideFooter();
    try {
      const isLiveHtml = mode === "onlyoffice" && isHtmlExt(detail.ext);
      const effectiveHash = target.htmlHash || (isLiveHtml && liveHtmlHash ? liveHtmlHash : undefined);
      const effectiveSr = target.scrollRatio ?? (isLiveHtml ? liveHtmlScrollRatio : undefined);
      const created = await options.api.addAnnotation(selectedRelPath, {
        page: target.page ?? 1,
        x: target.saveX ?? target.x ?? 0.5,
        y: target.saveY ?? target.y ?? 0.5,
        w: target.saveW ?? target.w,
        h: target.saveH ?? target.h,
        ...(effectiveHash ? { htmlHash: effectiveHash } : {}),
        ...(target.htmlPageSig ? { htmlPageSig: target.htmlPageSig } : {}),
        ...(target.coordSpace ? { coordSpace: target.coordSpace } : {}),
        ...(target.anchorSelector ? { anchorSelector: target.anchorSelector } : {}),
        ...(target.anchorTargets && target.anchorTargets.length > 0 ? { anchorTargets: target.anchorTargets } : {}),
        ...(target.anchorText ? { anchorText: target.anchorText } : {}),
        ...(typeof target.timingStep === "number" ? { timingStep: target.timingStep } : {}),
        ...(effectiveSr !== undefined ? { scrollRatio: effectiveSr } : {}),
        blockId: target.blockId,
        quote: target.selectedText || target.paragraphText,
        body,
      });
      if (detail) {
        detail.annotations = [...detail.annotations, created];
      }
      clearSelectedTarget({ clearLocated: false });
      extraInstruction = "";
      footerTextarea.value = "";
      showToast(t("web.noteSavedToast", { num: created.number }), 2800);
      if (selectedRelPath) {
        void options.api
          .getDocumentVersion(selectedRelPath)
          .then((v) => {
            lastKnownVersion = v.version;
          })
          .catch(() => {});
      }
    } catch (err) {
      showToast(t("web.noteSaveFailToast", { error: err instanceof Error ? err.message : String(err) }), 3600);
    } finally {
      sending = false;
      refreshAnnotationUi();
    }
  }

  async function sendFromFooter(): Promise<void> {
    if (sending) return;
    const isAsk = composerMode === "ask";
    const hasMedia = pendingAttachments.length > 0;

    if (isAsk) {
      const instruction = extraInstruction.trim();
      if (!instruction && !hasMedia) {
        if (!sideOpen) {
          sideOpen = true;
          renderSide();
          renderToolbar();
        }
        footerTextarea.focus();
        showToast(t("web.needAskInputToast"), 2400);
        return;
      }
      const targetId = selectedAgentId ?? agents[0]?.id;
      if (!targetId) {
        showToast(t("web.needAgentToast"), 2800);
        return;
      }
      const targetAgent = agents.find((a) => a.id === targetId);
      const targetTitle = targetAgent?.title ?? targetId.slice(0, 8);
      sending = true;
      renderToolbar();
      renderSideFooter();
      try {
        const media = await buildOutgoingMediaPayload();
        const effectiveInstruction = instruction || t("web.defaultAskWithMedia");
        if (selectedTarget && detail && selectedRelPath) {
          const isLiveHtml = mode === "onlyoffice" && isHtmlExt(detail.ext);
          const effectiveHash = selectedTarget.htmlHash || (isLiveHtml && liveHtmlHash ? liveHtmlHash : undefined);
          const effectiveSr = selectedTarget.scrollRatio ?? (isLiveHtml ? liveHtmlScrollRatio : undefined);
          await executeTargetedDispatch({
            blockId: selectedTarget.blockId,
            page: selectedTarget.page ?? undefined,
            x: selectedTarget.saveX ?? selectedTarget.x,
            y: selectedTarget.saveY ?? selectedTarget.y,
            w: selectedTarget.saveW ?? selectedTarget.w,
            h: selectedTarget.saveH ?? selectedTarget.h,
            htmlHash: effectiveHash,
            htmlPageSig: selectedTarget.htmlPageSig,
            coordSpace: selectedTarget.coordSpace,
            anchorSelector: selectedTarget.anchorSelector,
            anchorTargets: selectedTarget.anchorTargets,
            anchorText: selectedTarget.anchorText,
            timingStep: selectedTarget.timingStep,
            scrollRatio: effectiveSr,
            selectorHint: selectedTarget.selectorHint,
            selectedText: selectedTarget.selectedText || undefined,
            paragraphText: selectedTarget.paragraphText,
            prevText: selectedTarget.prevText || undefined,
            nextText: selectedTarget.nextText || undefined,
            instruction: effectiveInstruction,
            targetAgentId: targetId,
            recordAnnotation: false,
            intent: "ask",
            media,
          });
          clearSelectedTarget({ clearLocated: true });
        } else {
          const zh = isChineseLocale(currentLocale);
          const askPrompt = zh
            ? selectedRelPath
              ? `[DarkDoc提问] （当前阅读文档：\`${selectedRelPath}\`，纯对话模式：不要修改文档原件，不要调用 doc_editor_patch_paragraphs 或 doc_editor_resolve_notes）\n\n${effectiveInstruction}`
              : `[DarkDoc提问] （纯对话模式：不要修改任何文档原件）\n\n${effectiveInstruction}`
            : selectedRelPath
              ? `[DarkDocAsk] (Currently reading \`${selectedRelPath}\`. Read-only Q&A mode: do NOT modify the document or call doc_editor_patch_paragraphs / doc_editor_resolve_notes.)\n\n${effectiveInstruction}`
              : `[DarkDocAsk] (Read-only Q&A mode: do NOT modify any document files.)\n\n${effectiveInstruction}`;
          await options.api.sendToAgent(askPrompt, targetId, media);
          selectedAgentId = targetId;
          sideOpen = true;
          sideTab = "chat";
          showToast(t("web.sentChatToast", { title: targetTitle }), 3200);
        }
        extraInstruction = "";
        footerTextarea.value = "";
        pendingAttachments = [];
        renderAttachmentStrip();
      } catch (err) {
        showToast(t("web.sendFailToast", { error: err instanceof Error ? err.message : String(err) }), 4000);
      } finally {
        sending = false;
        renderSide();
        renderToolbar();
      }
      return;
    }

    if (!selectedRelPath || !detail) return;
    if (selectedTarget) {
      const instruction = extraInstruction.trim();
      if (!instruction && !hasMedia) {
        if (!sideOpen) {
          sideOpen = true;
          renderSide();
          renderToolbar();
        }
        footerTextarea.focus();
        showToast(t("web.needEditInputToast"), 2400);
        return;
      }
      const targetId = selectedAgentId ?? agents[0]?.id;
      if (!targetId) {
        showToast(t("web.needAgentToast"), 2800);
        return;
      }
      sending = true;
      renderToolbar();
      renderSideFooter();
      try {
        const media = await buildOutgoingMediaPayload();
        const effectiveInstruction = instruction || t("web.defaultEditWithMedia");
        const isLiveHtml = mode === "onlyoffice" && isHtmlExt(detail.ext);
        const effectiveHash = selectedTarget.htmlHash || (isLiveHtml && liveHtmlHash ? liveHtmlHash : undefined);
        const effectiveSr = selectedTarget.scrollRatio ?? (isLiveHtml ? liveHtmlScrollRatio : undefined);
        await executeTargetedDispatch({
          blockId: selectedTarget.blockId,
          page: selectedTarget.page ?? undefined,
          x: selectedTarget.saveX ?? selectedTarget.x,
          y: selectedTarget.saveY ?? selectedTarget.y,
          w: selectedTarget.saveW ?? selectedTarget.w,
          h: selectedTarget.saveH ?? selectedTarget.h,
          htmlHash: effectiveHash,
          htmlPageSig: selectedTarget.htmlPageSig,
          coordSpace: selectedTarget.coordSpace,
          anchorSelector: selectedTarget.anchorSelector,
          anchorTargets: selectedTarget.anchorTargets,
          anchorText: selectedTarget.anchorText,
          timingStep: selectedTarget.timingStep,
          scrollRatio: effectiveSr,
          selectorHint: selectedTarget.selectorHint,
          selectedText: selectedTarget.selectedText || undefined,
          paragraphText: selectedTarget.paragraphText,
          prevText: selectedTarget.prevText || undefined,
          nextText: selectedTarget.nextText || undefined,
          instruction: effectiveInstruction,
          targetAgentId: targetId,
          recordAnnotation: true,
          intent: "edit",
          media,
        });
        clearSelectedTarget({ clearLocated: false });
        extraInstruction = "";
        footerTextarea.value = "";
        pendingAttachments = [];
        renderAttachmentStrip();
      } catch (err) {
        showToast(t("web.sendFailToast", { error: err instanceof Error ? err.message : String(err) }), 4000);
      } finally {
        sending = false;
        refreshAnnotationUi();
      }
      return;
    }
    await sendFeedbackToAgent();
  }

  async function sendFeedbackToAgent(): Promise<void> {
    if (!selectedRelPath || !detail || sending) return;
    sending = true;
    renderToolbar();
    renderSideFooter();
    try {
      if (
        mode === "onlyoffice" &&
        detail.onlyofficeSessionKey &&
        engine?.onlyofficeAvailable &&
        (ooDirty || ooPendingDiskFlush)
      ) {
        if (ooAutoFlushTimer !== null) {
          window.clearTimeout(ooAutoFlushTimer);
          ooAutoFlushTimer = null;
        }
        showToast(t("web.syncingOoLatest"));
        await options.api.forceSaveOnlyoffice(selectedRelPath, detail.onlyofficeSessionKey);
        await new Promise<void>((r) => window.setTimeout(() => r(), 1100));
        ooDirty = false;
        ooPendingDiskFlush = false;
        options.onDirtyChange?.(false);
      }

      const media = await buildOutgoingMediaPayload();
      const chosenNativeIds = detail.nativeComments
        .filter((c) => !c.resolved && selectedNativeIds.has(c.id))
        .map((c) => c.id);
      const chosenEditIds = detail.userEdits
        .filter((e) => !e.acknowledged && selectedEditIds.has(e.id))
        .map((e) => e.id);

      const prepared = await options.api.prepareFeedback(selectedRelPath, {
        nativeCommentIds: chosenNativeIds,
        userEditIds: chosenEditIds,
        includeNativeComments: chosenNativeIds.length > 0,
        includeTrackedChanges,
        includeUserEdits: chosenEditIds.length > 0,
        extraInstruction: extraInstruction.trim() || undefined,
        markSent: true,
      });
      const targetId = selectedAgentId ?? agents[0]?.id;
      const targetAgent = agents.find((a) => a.id === targetId);
      await options.api.sendToAgent(prepared.prompt, targetId, media);
      clearSelectedTarget({ clearLocated: false });
      fastPollUntil = Date.now() + 45_000;
      extraInstruction = "";
      pendingAttachments = [];
      renderAttachmentStrip();
      showToast(
        targetAgent
          ? t("web.batchSentNamed", { title: targetAgent.title })
          : t("web.batchSentDefault"),
      );
      await refreshSideData(selectedRelPath);
    } catch (err) {
      showToast(t("web.sendFailToast", { error: err instanceof Error ? err.message : String(err) }), 4000);
    } finally {
      sending = false;
      refreshAnnotationUi();
    }
  }

  async function refreshAgents(): Promise<void> {
    try {
      const list = await options.api.listAgents();
      agents = list;
      if (!selectedAgentId || !agents.some((a) => a.id === selectedAgentId)) {
        selectedAgentId = agents[0]?.id ?? null;
      }
    } catch {
      // Keep previous list on transient error
    }
  }

  async function refreshList(): Promise<void> {
    const [res, wsSession] = await Promise.all([
      options.api.listDocuments(),
      options.api.getWorkspaceSession ? options.api.getWorkspaceSession().catch(() => null) : Promise.resolve(null),
    ]);
    documents = res.documents;
    if (wsSession?.docs) {
      for (const [k, pos] of Object.entries(wsSession.docs)) {
        const local = readPosMap.get(k);
        if (!local || (pos.updatedAt ?? 0) > (local.updatedAt ?? 0)) {
          readPosMap.set(k, {
            ...(local ?? {}),
            ...(pos.page !== undefined ? { page: pos.page } : {}),
            ...(pos.scrollTop !== undefined ? { scrollTop: pos.scrollTop } : {}),
            ...(pos.blockId ? { blockId: pos.blockId } : {}),
            updatedAt: pos.updatedAt ?? Date.now(),
          });
        }
      }
    }
    if (!selectedRelPath && documents.length > 0) {
      const remembered =
        wsSession?.lastRelPath && documents.some((d) => d.relPath === wsSession.lastRelPath)
          ? wsSession.lastRelPath
          : null;
      selectedRelPath = remembered ?? documents[0]!.relPath;
      options.onRelPathChange?.(selectedRelPath);
    }
  }

  async function refreshSideData(relPath: string): Promise<void> {
    if (destroyed) return;
    const prevAnns = detail?.annotations;
    const next = await options.api.getDocument(relPath, {
      renderPages: false,
      includeOnlyoffice: false,
      darkTheme: true,
      darkPaper,
    });
    if (destroyed || selectedRelPath !== relPath) return;
    if (detail) {
      detail = {
        ...next,
        pages: detail.pages,
        onlyofficeEditorUrl: detail.onlyofficeEditorUrl,
        onlyofficeEditorPath: detail.onlyofficeEditorPath,
        onlyofficeSessionKey: detail.onlyofficeSessionKey,
        bridgeCandidateOrigins: detail.bridgeCandidateOrigins,
        bridgeId: detail.bridgeId,
      };
    } else {
      detail = next;
    }
    rebuildBlockPageMap();
    syncNativeSelection(detail, false);
    pruneResolvedVisualMarkers(prevAnns, false);
    const verInfo = await options.api.getDocumentVersion(relPath).catch(() => null);
    if (verInfo) lastKnownVersion = verInfo.version;
    refreshAnnotationUi();
  }

  async function seamlessReloadOnlyOffice(relPath: string, restoreBlockId?: string | null): Promise<void> {
    if (destroyed || selectedRelPath !== relPath || mode !== "onlyoffice") return;
    if (detail && isHtmlExt(detail.ext)) {
      if (liveHtmlHash || liveHtmlScrollRatio > 0.002) {
        pendingLiveHtmlRestore = {
          relPath,
          ...(liveHtmlHash ? { hash: liveHtmlHash } : {}),
          ...(liveHtmlScrollRatio > 0.002 ? { scrollRatio: liveHtmlScrollRatio } : {}),
        };
      }
      await loadDoc(relPath);
      return;
    }
    if (!ooIframe || !engine?.onlyofficeAvailable) {
      await loadDoc(relPath);
      return;
    }
    try {
      const prevAnns = detail?.annotations;
      const next = await options.api.getDocument(relPath, {
        renderPages: false,
        includeOnlyoffice: true,
        darkTheme: isDarkUi,
        darkPaper,
      });
      if (destroyed || selectedRelPath !== relPath || mode !== "onlyoffice") return;
      detail = {
        ...next,
        pages: detail?.pages ?? next.pages,
      };
      rebuildBlockPageMap();
      syncNativeSelection(detail, false);
      pruneResolvedVisualMarkers(prevAnns, true);
      const verInfo = await options.api.getDocumentVersion(relPath).catch(() => null);
      lastKnownVersion = verInfo?.version ?? next.version;
      if (ooAutoFlushTimer !== null) {
        window.clearTimeout(ooAutoFlushTimer);
        ooAutoFlushTimer = null;
      }
      ooDirty = false;
      ooPendingDiskFlush = false;
      options.onDirtyChange?.(false);
      refreshAnnotationUi();

      const fallbackOrigin = next.onlyofficeEditorUrl?.replace(/\/__dde__\/.*$/, "") ?? "";
      const candidates = next.bridgeCandidateOrigins?.length
        ? next.bridgeCandidateOrigins
        : fallbackOrigin
          ? [fallbackOrigin]
          : [];
      const editorPath = next.onlyofficeEditorPath ?? "";
      const expectedId = next.bridgeId ?? "";
      const reachableOrigin =
        expectedId && editorPath ? await resolveBridgeOrigin(candidates, expectedId) : null;
      if (destroyed || selectedRelPath !== relPath || mode !== "onlyoffice") return;
      const finalUrl = reachableOrigin && editorPath ? `${reachableOrigin}${editorPath}` : null;
      if (!finalUrl) return;

      const restoreAnchor = buildRestoreAnchor(relPath, restoreBlockId);
      const anchorId = restoreAnchor.blockId;
      const snippets = restoreAnchor.snippets;

      clearStagingIframe();
      const staging = el("iframe", "dde-oo-frame staging");
      staging.src = finalUrl;
      staging.setAttribute("allow", "clipboard-read; clipboard-write");
      ooStagingIframe = staging;
      ooStagingToken = extractSessionTokenFromPath(editorPath, finalUrl);
      ooStagingRestoreBlockId = anchorId;
      ooStagingRestoreSnippets = snippets;
      ooStagingAbortTimer = window.setTimeout(() => {
        if (ooStagingIframe === staging) {
          promoteStagingIframe();
        }
      }, 15_000);
      stage.appendChild(staging);
      showToast(t("web.docUpdatedRefreshing"), 2000);
    } catch {
      await loadDoc(relPath);
    }
  }

  async function incrementalRefreshCanvas(relPath: string): Promise<void> {
    if (destroyed || selectedRelPath !== relPath || mode !== "canvas") return;
    const prevScrollTop = stage.scrollTop;
    const prevBlocks = new Map((detail?.blocks ?? []).map((b) => [b.id, b.text]));
    const prevPageCount = detail?.pages.length ?? 0;
    const prevAnns = detail?.annotations;
    try {
      const next = await options.api.getDocument(relPath, {
        renderPages: true,
        includeOnlyoffice: false,
        darkTheme: isDarkUi,
        darkPaper,
      });
      if (destroyed || selectedRelPath !== relPath || mode !== "canvas") return;
      detail = {
        ...next,
        onlyofficeEditorUrl: detail?.onlyofficeEditorUrl ?? next.onlyofficeEditorUrl,
        onlyofficeEditorPath: detail?.onlyofficeEditorPath ?? next.onlyofficeEditorPath,
        onlyofficeSessionKey: detail?.onlyofficeSessionKey ?? next.onlyofficeSessionKey,
        bridgeCandidateOrigins: detail?.bridgeCandidateOrigins ?? next.bridgeCandidateOrigins,
        bridgeId: detail?.bridgeId ?? next.bridgeId,
      };
      rebuildBlockPageMap();
      syncNativeSelection(detail, false);
      pruneResolvedVisualMarkers(prevAnns, true);
      const verInfo = await options.api.getDocumentVersion(relPath).catch(() => null);
      lastKnownVersion = verInfo?.version ?? next.version;

      const changedBlocks = new Set<string>();
      for (const b of next.blocks) {
        if (prevBlocks.get(b.id) !== b.text) changedBlocks.add(b.id);
      }

      if (prevPageCount > 0 && prevPageCount === next.pages.length && pageNodes.size === next.pages.length) {
        for (const page of next.pages) {
          const entry = pageNodes.get(page.page);
          if (!entry) continue;
          const pageAffected =
            changedBlocks.size === 0 || page.boxes.some((bx) => bx.blockId && changedBlocks.has(bx.blockId));
          if (!pageAffected) continue;
          const cacheKey = `${relPath}|${next.version}|${page.page}`;
          if (options.api.getPageImage) {
            void options.api
              .getPageImage(relPath, page.page)
              .then((res) => {
                const uri = `data:${res.mimeType};base64,${res.base64}`;
                pageDataUriCache.set(cacheKey, uri);
                if (!destroyed && selectedRelPath === relPath) {
                  entry.img.src = uri;
                }
              })
              .catch(() => {
                entry.img.src = page.imageUrl;
              });
          } else {
            entry.img.src = page.imageUrl;
          }
          entry.page = page;
          renderPinsForPage(page.page);
        }
        stage.scrollTop = prevScrollTop;
        refreshAnnotationUi();
        showToast(t("web.partialPagesUpdated"), 2400);
        return;
      }

      renderAll();
      stage.scrollTop = prevScrollTop;
    } catch {
      await loadDoc(relPath);
    }
  }

  async function loadDoc(relPath: string): Promise<void> {
    selectedRelPath = relPath;
    options.onRelPathChange?.(relPath);
    if (options.api.saveWorkspaceSession && !options.lockedRelPath) {
      void options.api.saveWorkspaceSession({ lastRelPath: relPath }).catch(() => {});
    }
    const dotIdx = relPath.lastIndexOf(".");
    const fileExt = dotIdx >= 0 ? relPath.slice(dotIdx + 1).toLowerCase() : "";
    const fileIsImage = isImageExt(fileExt);
    const fileIsHtml = isHtmlExt(fileExt);
    const fileIsOffice = isOfficeExt(fileExt);

    // Choose the ideal mode for each file family automatically:
    // - Images: Canvas + Box Select ON by default (no interactive widgets to interfere with)
    // - HTML / PPT: Normal interactive mode by default (boxSelectMode OFF so clicks/buttons/slides are 100% untouched!)
    if (!isSlideExt(fileExt)) {
      slideshowMode = false;
      slideshowNotesOpen = false;
      slideshowRotated = false;
    }
    if (fileIsImage) {
      mode = "canvas";
      boxSelectMode = false;
    } else if (fileIsHtml) {
      if (!modeUserPicked) mode = "onlyoffice";
      boxSelectMode = false;
    } else if (isSlideExt(fileExt)) {
      if (slideshowMode) mode = "canvas";
      else if (!modeUserPicked && engine) mode = engine.recommendedMode;
      boxSelectMode = false;
    } else if (fileIsOffice && !modeUserPicked && engine) {
      mode = engine.recommendedMode;
      boxSelectMode = false;
    }

    loading = true;
    renderToolbar();
    renderStage();
    try {
      const next = await options.api.getDocument(relPath, {
        renderPages: mode === "canvas" || slideshowMode || fileIsImage,
        includeOnlyoffice: fileIsOffice && (engine?.onlyofficeAvailable ?? true),
        darkTheme: isDarkUi,
        darkPaper,
      });
      if (destroyed || selectedRelPath !== relPath) return;
      const isNewDoc = detail?.relPath !== next.relPath;
      const prevAnns = isNewDoc ? null : detail?.annotations;
      const fileVersionChanged = !isNewDoc && detail?.version !== next.version;
      detail = next;
      if (isNewDoc) {
        locatedBlockId = null;
        selectedTarget = null;
        highlightedAnnId = null;
        pendingDraftHighlight = null;
        lastDispatchedBlockId = null;
        lastCursorParagraphText = "";
      }
      rebuildBlockPageMap();
      syncNativeSelection(detail, isNewDoc);
      if (!isNewDoc) {
        pruneResolvedVisualMarkers(prevAnns, fileVersionChanged);
      }
      const verInfo = await options.api.getDocumentVersion(relPath).catch(() => null);
      lastKnownVersion = verInfo?.version ?? next.version;
      lastSeenConflictAt = Math.max(lastSeenConflictAt, verInfo?.lastStaleConflict?.at ?? 0);
      if (ooAutoFlushTimer !== null) {
        window.clearTimeout(ooAutoFlushTimer);
        ooAutoFlushTimer = null;
      }
      ooDirty = false;
      ooPendingDiskFlush = false;
      options.onDirtyChange?.(false);
      if (isOfficeExt(next.ext)) {
        void refreshFontStatus(relPath);
      } else {
        fontStatus = null;
      }
    } catch (err) {
      showToast(t("web.loadFailToast", { error: err instanceof Error ? err.message : String(err) }), 4000);
    } finally {
      loading = false;
      renderAll();
    }
  }

  async function reloadAll(
    forceReloadDoc = false,
    opts?: { refreshAgentsToo?: boolean },
  ): Promise<void> {
    const refreshAgentsToo = opts?.refreshAgentsToo !== false;
    try {
      if (mode === "canvas") captureCanvasReadPos();
      engine = await options.api.getEngineStatus();
      if (!modeUserPicked) {
        mode = engine.recommendedMode;
      }

      if (selectedRelPath) {
        const targetRel = selectedRelPath;
        const sideTasks = (
          refreshAgentsToo ? Promise.all([refreshList(), refreshAgents()]) : refreshList()
        ).catch(() => {});
        if (forceReloadDoc || !detail || detail.relPath !== targetRel) {
          const sameDocOpen = Boolean(detail && detail.relPath === targetRel);
          if (sameDocOpen && mode === "onlyoffice" && ooIframe && (isHtmlExt(detail!.ext) || engine?.onlyofficeAvailable)) {
            await Promise.all([seamlessReloadOnlyOffice(targetRel), sideTasks]);
          } else if (sameDocOpen && mode === "canvas" && pageNodes.size > 0) {
            await Promise.all([incrementalRefreshCanvas(targetRel), sideTasks]);
          } else {
            await Promise.all([loadDoc(targetRel), sideTasks]);
          }
        } else {
          await sideTasks;
          renderAll();
        }
        renderToolbar();
        return;
      }

      await (refreshAgentsToo ? Promise.all([refreshList(), refreshAgents()]) : refreshList());
      if (selectedRelPath && (forceReloadDoc || !detail || detail.relPath !== selectedRelPath)) {
        await loadDoc(selectedRelPath);
      } else {
        renderAll();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 4000);
      renderAll();
    }
  }

  const onKeyDown = (e: MinimalEvent) => {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "k" && !options.lockedRelPath) {
      e.preventDefault();
      openDocumentPicker();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === "l" && detail) {
      e.preventDefault();
      focusOutlineLocate();
      return;
    }
    if (k === "escape") {
      const hadPopup = Boolean(pickerEl || popoverEl || modalEl || selPillEl);
      closePicker();
      closePopover();
      closeModal();
      if (!hadPopup && selectedTarget) {
        clearSelectedTarget({ clearLocated: true });
        renderSideFooter();
        renderToolbar();
      } else if (!hadPopup && boxSelectMode) {
        boxSelectMode = false;
        if (mode === "canvas") {
          for (const entry of pageNodes.values()) {
            entry.overlay.className = "dde-page-overlay visual-browse";
          }
        } else {
          syncIframeBoxOverlay();
        }
        renderToolbar();
      } else if (!hadPopup && quickPinMode) {
        quickPinMode = false;
        for (const entry of pageNodes.values()) {
          entry.overlay.className = "dde-page-overlay";
        }
        renderToolbar();
      } else if (!hadPopup && slideshowMode) {
        slideshowMode = false;
        slideshowNotesOpen = false;
        slideshowRotated = false;
        if (document.fullscreenElement) {
          void document.exitFullscreen?.();
        }
        renderAll();
      }
      return;
    }

    // Keyboard slide controls during PPT Slideshow Mode (skip when typing in any input/textarea)
    if (slideshowMode && detail && isSlideExt(detail.ext) && detail.pages.length > 0 && !popoverEl && !modalEl && !pickerEl) {
      const activeTag = document.activeElement?.tagName?.toUpperCase() ?? "";
      if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
        const total = detail.pages.length;
        if (k === "arrowright" || k === "arrowdown" || k === " " || k === "pagedown") {
          e.preventDefault();
          const next = clampSlidePage(slideshowPage + 1, total);
          if (next !== slideshowPage) {
            slideshowPage = next;
            renderStage();
          }
          return;
        }
        if (k === "arrowleft" || k === "arrowup" || k === "pageup") {
          e.preventDefault();
          const prev = clampSlidePage(slideshowPage - 1, total);
          if (prev !== slideshowPage) {
            slideshowPage = prev;
            renderStage();
          }
          return;
        }
        if (k === "home") {
          e.preventDefault();
          slideshowPage = 1;
          renderStage();
          return;
        }
        if (k === "end") {
          e.preventDefault();
          slideshowPage = total;
          renderStage();
          return;
        }
        if (k === "n") {
          e.preventDefault();
          slideshowNotesOpen = !slideshowNotesOpen;
          renderStage();
          return;
        }
      }
    }
    // Shortcut `B`: toggle one-shot box select on visual media when not typing in an input
    if (
      k === "b" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !popoverEl &&
      !modalEl &&
      !pickerEl &&
      detail &&
      isVisualMediaExt(detail.ext)
    ) {
      const activeTag = document.activeElement?.tagName?.toUpperCase() ?? "";
      if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
        e.preventDefault();
        boxSelectMode = !boxSelectMode;
        if (mode === "canvas") {
          for (const entry of pageNodes.values()) {
            entry.overlay.className = `dde-page-overlay${boxSelectMode ? " box-mode" : " visual-browse"}`;
          }
        } else {
          syncIframeBoxOverlay();
        }
        renderToolbar();
        return;
      }
    }
  };

  const onMessage = (e: MinimalEvent) => {
    const data = e.data as {
      source?: string;
      sessionToken?: string;
      type?: string;
      dirty?: boolean;
      message?: string;
      selectedText?: string;
      paragraphText?: string;
      prevText?: string;
      nextText?: string;
      blockId?: string | null;
      found?: boolean;
      ok?: boolean;
      version?: string;
      appliedCount?: number;
      reason?: string;
      requestId?: string;
      text?: string;
      selectorHint?: string;
      id?: string;
      hash?: string;
      htmlHash?: string;
      htmlPageSig?: string;
      coordSpace?: "viewport" | "stage" | "element" | "element_box";
      anchorSelector?: string;
      anchorTargets?: string[];
      anchorText?: string;
      scrollRatio?: number;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
      normRect?: { x?: number; y?: number; w?: number; h?: number } | null;
    } | null;
    if (!data || data.source !== "dark-doc-editor-oo") return;

    // Modeless direct right-drag or Alt+click/drag selection from inside Live HTML iframe
    if (data.type === "quick-region-selected" && detail && isHtmlExt(detail.ext)) {
      const left = typeof data.left === "number" && Number.isFinite(data.left) ? data.left : 0;
      const top = typeof data.top === "number" && Number.isFinite(data.top) ? data.top : 0;
      const boxW = typeof data.width === "number" && Number.isFinite(data.width) ? Math.max(0.015, data.width) : 0.1;
      const boxH = typeof data.height === "number" && Number.isFinite(data.height) ? Math.max(0.012, data.height) : 0.05;
      const cleanText = (data.text ?? "").trim();
      const hint = (data.selectorHint ?? "").trim();
      const evHash = typeof data.htmlHash === "string" && data.htmlHash.trim() ? data.htmlHash.trim() : undefined;
      const evPageSig = typeof data.htmlPageSig === "string" && data.htmlPageSig.trim() ? data.htmlPageSig.trim() : undefined;
      const evSr = typeof data.scrollRatio === "number" && Number.isFinite(data.scrollRatio) ? data.scrollRatio : undefined;
      if (evHash) liveHtmlHash = evHash;
      if (evSr !== undefined) liveHtmlScrollRatio = evSr;
      const nr = data.normRect && typeof data.normRect === "object" ? data.normRect : null;
      const saveX = nr && typeof nr.x === "number" && Number.isFinite(nr.x) ? nr.x : undefined;
      const saveY = nr && typeof nr.y === "number" && Number.isFinite(nr.y) ? nr.y : undefined;
      const saveW = nr && typeof nr.w === "number" && Number.isFinite(nr.w) && nr.w > 0.005 ? nr.w : undefined;
      const saveH = nr && typeof nr.h === "number" && Number.isFinite(nr.h) && nr.h > 0.005 ? nr.h : undefined;
      const coordSpace =
        data.coordSpace === "stage" ||
        data.coordSpace === "element" ||
        data.coordSpace === "element_box" ||
        data.coordSpace === "viewport"
          ? data.coordSpace
          : undefined;
      const anchorSelector =
        typeof data.anchorSelector === "string" && data.anchorSelector.trim() ? data.anchorSelector.trim() : undefined;
      const anchorTargets = Array.isArray(data.anchorTargets)
        ? data.anchorTargets.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 8)
        : undefined;
      const anchorText =
        typeof data.anchorText === "string" && data.anchorText.trim() ? data.anchorText.trim() : undefined;
      const regionLabel = t("web.boxRegionLabel", {
        x: Math.round(left * 100),
        y: Math.round(top * 100),
        w: Math.round(boxW * 100),
        h: Math.round(boxH * 100),
      });
      selectTargetForComposer({
        blockId: null,
        page: 1,
        x: left,
        y: top,
        w: boxW,
        h: boxH,
        saveX,
        saveY,
        saveW,
        saveH,
        coordSpace,
        anchorSelector,
        anchorTargets: anchorTargets && anchorTargets.length > 0 ? anchorTargets : undefined,
        anchorText,
        selectorHint: hint || undefined,
        htmlHash: evHash,
        htmlPageSig: evPageSig,
        scrollRatio: evSr,
        selectedText: cleanText || anchorText || hint || regionLabel,
        paragraphText: cleanText || anchorText || hint || regionLabel,
        focusInput: true,
      });
      if (!sideOpen) {
        sideOpen = true;
        renderSide();
        renderToolbar();
      }
      return;
    }

    if (data.type === "region-info" && pendingHtmlRegionReq && data.requestId === pendingHtmlRegionReq.requestId) {
      const req = pendingHtmlRegionReq;
      pendingHtmlRegionReq = null;
      const cleanText = (data.text ?? "").trim();
      const hint = (data.selectorHint ?? "").trim();
      const evHash = typeof data.htmlHash === "string" && data.htmlHash.trim() ? data.htmlHash.trim() : undefined;
      const evPageSig = typeof data.htmlPageSig === "string" && data.htmlPageSig.trim() ? data.htmlPageSig.trim() : undefined;
      const evSr = typeof data.scrollRatio === "number" && Number.isFinite(data.scrollRatio) ? data.scrollRatio : undefined;
      if (evHash) liveHtmlHash = evHash;
      if (evSr !== undefined) liveHtmlScrollRatio = evSr;
      const nr = data.normRect && typeof data.normRect === "object" ? data.normRect : null;
      const saveX = nr && typeof nr.x === "number" && Number.isFinite(nr.x) ? nr.x : undefined;
      const saveY = nr && typeof nr.y === "number" && Number.isFinite(nr.y) ? nr.y : undefined;
      const saveW = nr && typeof nr.w === "number" && Number.isFinite(nr.w) && nr.w > 0.005 ? nr.w : undefined;
      const saveH = nr && typeof nr.h === "number" && Number.isFinite(nr.h) && nr.h > 0.005 ? nr.h : undefined;
      const coordSpace =
        data.coordSpace === "stage" || data.coordSpace === "element" || data.coordSpace === "element_box" || data.coordSpace === "viewport"
          ? data.coordSpace
          : undefined;
      const anchorSelector =
        typeof data.anchorSelector === "string" && data.anchorSelector.trim() ? data.anchorSelector.trim() : undefined;
      const anchorTargets = Array.isArray(data.anchorTargets)
        ? data.anchorTargets.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 8)
        : undefined;
      const anchorText = typeof data.anchorText === "string" && data.anchorText.trim() ? data.anchorText.trim() : undefined;
      if (selectedTarget && detail && isHtmlExt(detail.ext)) {
        const regionLabel = t("web.boxRegionLabel", {
          x: Math.round(req.left * 100),
          y: Math.round(req.top * 100),
          w: Math.round(req.width * 100),
          h: Math.round(req.height * 100),
        });
        selectedTarget = {
          ...selectedTarget,
          selectedText: cleanText || regionLabel,
          paragraphText: cleanText || regionLabel,
          selectorHint: hint || undefined,
          saveX,
          saveY,
          saveW,
          saveH,
          coordSpace,
          anchorSelector,
          anchorTargets: anchorTargets && anchorTargets.length > 0 ? anchorTargets : undefined,
          anchorText,
          htmlHash: evHash,
          htmlPageSig: evPageSig,
          scrollRatio: evSr,
        };
        renderSideFooter();
      }
      return;
    }

    if (ooStagingToken && data.sessionToken === ooStagingToken) {
      if (data.type === "plugin-ready") {
        if (ooStagingRestoreSnippets.length > 0 && ooStagingIframe?.contentWindow) {
          ooStagingIframe.contentWindow.postMessage(
            {
              source: "dark-doc-editor-paseo",
              type: "locate-text",
              blockId: ooStagingRestoreBlockId,
              snippets: ooStagingRestoreSnippets,
            },
            "*",
          );
          if (ooStagingPromoteTimer !== null) window.clearTimeout(ooStagingPromoteTimer);
          ooStagingPromoteTimer = window.setTimeout(() => promoteStagingIframe(), 1200);
        } else {
          promoteStagingIframe();
        }
      } else if (data.type === "locate-result") {
        promoteStagingIframe();
      } else if (data.type === "error") {
        clearStagingIframe();
      }
      return;
    }

    if (data.sessionToken && ooIframeToken && data.sessionToken !== ooIframeToken) return;

    if (data.type === "pin-tap" && typeof data.id === "string") {
      highlightedAnnId = data.id;
      sideOpen = true;
      sideTab = "notes";
      refreshAnnotationUi();
      return;
    }

    if (data.type === "position-change") {
      if (typeof data.hash === "string") liveHtmlHash = data.hash.trim();
      if (typeof data.scrollRatio === "number" && Number.isFinite(data.scrollRatio)) {
        liveHtmlScrollRatio = data.scrollRatio;
      }
      return;
    }

    if (data.type === "ready") {
      if (ooLoadingBanner) {
        ooLoadingBanner.remove();
        ooLoadingBanner = null;
      }
      syncLiveHtmlMarkersToIframe();
      if (
        pendingLiveHtmlRestore &&
        pendingLiveHtmlRestore.relPath === selectedRelPath &&
        ooIframe?.contentWindow
      ) {
        const restore = pendingLiveHtmlRestore;
        pendingLiveHtmlRestore = null;
        try {
          ooIframe.contentWindow.postMessage(
            {
              source: "dark-doc-editor-paseo",
              type: "restore-position",
              ...(restore.hash ? { hash: restore.hash } : {}),
              ...(typeof restore.scrollRatio === "number" ? { scrollRatio: restore.scrollRatio } : {}),
            },
            "*",
          );
        } catch {
          // ignore
        }
      }
    } else if (data.type === "plugin-ready") {
      ooPluginReady = true;
      renderToolbar();
      if (pendingOoAutoRestore && pendingOoAutoRestore.snippets.length > 0) {
        const restore = pendingOoAutoRestore;
        pendingOoAutoRestore = null;
        window.setTimeout(() => {
          if (destroyed || mode !== "onlyoffice" || !ooPluginReady) return;
          ooAutoRestoreSilent = true;
          sendCommandToOnlyOffice({
            type: "locate-text",
            blockId: restore.blockId,
            snippets: restore.snippets,
          });
        }, 180);
      }
    } else if (data.type === "patch-result") {
      const pending = pendingInPlacePatch;
      pendingInPlacePatch = null;
      if (pending) window.clearTimeout(pending.timer);
      if (data.ok) {
        suppressOoDirtyUntil = Date.now() + 2500;
        ooDirty = false;
        options.onDirtyChange?.(false);
        fastPollUntil = 0;
        if (selectedRelPath) void refreshSideData(selectedRelPath);
        showToast(t("web.inPlacePatchedToast", { count: data.appliedCount || 1 }), 2600);
      } else if (pending && selectedRelPath === pending.relPath) {
        void seamlessReloadOnlyOffice(pending.relPath, pending.fallbackBlockId);
      }
    } else if (data.type === "selection-sync") {
      // Never hijack clicks/selections on HTML / PPT / Images — visual media uses explicit Box Select!
      if (detail && isVisualMediaExt(detail.ext)) return;
      const sel = (data.selectedText ?? "").trim();
      const para = (data.paragraphText ?? "").trim();
      if (!sel && !para) return;
      if (para) lastCursorParagraphText = para;
      selectTargetForComposer({
        selectedText: sel,
        paragraphText: para || sel,
        prevText: data.prevText ?? "",
        nextText: data.nextText ?? "",
        focusInput: false,
      });
    } else if (data.type === "paragraph-picked") {
      const sel = (data.selectedText ?? "").trim();
      const para = (data.paragraphText ?? "").trim();
      if (!sel && !para) {
        showToast(t("web.ooNoCursorText"), 3200);
        return;
      }
      if (para) lastCursorParagraphText = para;
      selectTargetForComposer({
        selectedText: sel,
        paragraphText: para || sel,
        prevText: data.prevText ?? "",
        nextText: data.nextText ?? "",
        focusInput: true,
      });
    } else if (data.type === "locate-result") {
      const wasSilentRestore = ooAutoRestoreSilent;
      ooAutoRestoreSilent = false;
      const targetId = data.blockId ?? pendingLocateFallbackBlockId;
      pendingLocateFallbackBlockId = null;
      if (wasSilentRestore) {
        if (data.found) {
          showToast(t("web.restoredPosition"), 1800);
        }
      } else if (data.found) {
        showToast(
          t("web.ooLocatedToast", { target: targetId ? `[${targetId}]` : t("web.ooTargetBlock") }),
          2200,
        );
      } else if (targetId && blockPageMap.has(targetId)) {
        showToast(t("web.ooSearchMissToast", { id: targetId }), 3800, {
          label: t("web.switchCanvasLocate"),
          onClick: () => {
            mode = "canvas";
            modeUserPicked = true;
            renderAll();
            locateBlockOnCanvas(targetId);
          },
        });
      } else {
        showToast(t("web.ooLocateMissToast"), 2600);
      }
    } else if (data.type === "dirty") {
      if (data.dirty && Date.now() < suppressOoDirtyUntil) {
        return;
      }
      ooDirty = Boolean(data.dirty);
      options.onDirtyChange?.(ooDirty);
      renderToolbar();
      if (data.dirty && mode === "onlyoffice" && selectedRelPath && detail?.onlyofficeSessionKey && engine?.onlyofficeAvailable) {
        ooPendingDiskFlush = true;
        if (ooAutoFlushTimer !== null) window.clearTimeout(ooAutoFlushTimer);
        const flushPath = selectedRelPath;
        const flushKey = detail.onlyofficeSessionKey;
        ooAutoFlushTimer = window.setTimeout(() => {
          ooAutoFlushTimer = null;
          if (destroyed || selectedRelPath !== flushPath || detail?.onlyofficeSessionKey !== flushKey) return;
          void options.api
            .forceSaveOnlyoffice(flushPath, flushKey)
            .then((res) => {
              if (res.ok && selectedRelPath === flushPath && detail?.onlyofficeSessionKey === flushKey) {
                ooPendingDiskFlush = false;
              }
            })
            .catch(() => {});
        }, 3000);
      }
    } else if (data.type === "error" && data.message) {
      showToast(`ONLYOFFICE: ${data.message}`, 4000);
    }
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("message", onMessage);

  let pollTimer: number | null = null;
  function schedulePoll(): void {
    if (destroyed) return;
    const delay = Date.now() < fastPollUntil ? 700 : 2500;
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      if (destroyed) return;
      if (!selectedRelPath || loading) {
        schedulePoll();
        return;
      }
      const curPath = selectedRelPath;
      void options.api
        .getDocumentVersion(curPath)
        .then((info) => {
          if (destroyed || selectedRelPath !== curPath) return;
          if (info.lastStaleConflict && info.lastStaleConflict.at > lastSeenConflictAt) {
            lastSeenConflictAt = info.lastStaleConflict.at;
            const c = info.lastStaleConflict;
            const snapPath = c.snapshotPath || ".paseo-doc-editor/conflicts";
            const detailMsg =
              c.droppedComments.length > 0
                ? t("web.staleConflictComments", { count: c.droppedComments.length, path: snapPath })
                : t("web.staleConflictEdits", { path: snapPath });
            showToast(t("web.staleConflictToast", { detail: detailMsg }), 8000);
          }
          if (lastKnownVersion && info.version !== lastKnownVersion) {
            const prevFileVer = lastKnownVersion.split("|")[0];
            const nextFileVer = info.version.split("|")[0];
            lastKnownVersion = info.version;
            const isOwnOoSave = Boolean(
              info.lastOnlyOfficeSessionKey &&
                detail?.onlyofficeSessionKey &&
                info.lastOnlyOfficeSessionKey === detail.onlyofficeSessionKey,
            );
            if (isOwnOoSave) {
              // This disk write came from our own current ONLYOFFICE forcesave — just refresh sidebar without reloading iframe!
              ooPendingDiskFlush = false;
              void refreshSideData(curPath);
            } else if (prevFileVer !== nextFileVer && !ooDirty) {
              if (mode === "onlyoffice") {
                const patchMeta = info.lastAgentPatch;
                const canInPlace =
                  Boolean(patchMeta) &&
                  patchMeta!.version === nextFileVer &&
                  patchMeta!.patches.length > 0 &&
                  patchMeta!.patches.every((p) => p.inPlaceSafe) &&
                  ooPluginReady &&
                  Boolean(ooIframe);
                if (canInPlace && patchMeta) {
                  if (pendingInPlacePatch) window.clearTimeout(pendingInPlacePatch.timer);
                  const fallbackBlockId = patchMeta.patches[0]?.blockId ?? lastDispatchedBlockId;
                  const timer = window.setTimeout(() => {
                    if (pendingInPlacePatch?.version === nextFileVer) {
                      pendingInPlacePatch = null;
                      void seamlessReloadOnlyOffice(curPath, fallbackBlockId);
                    }
                  }, 2500);
                  pendingInPlacePatch = { relPath: curPath, version: nextFileVer, timer, fallbackBlockId };
                  suppressOoDirtyUntil = Date.now() + 2500;
                  sendCommandToOnlyOffice({
                    type: "apply-patches",
                    version: nextFileVer,
                    patches: patchMeta.patches,
                  });
                } else {
                  fastPollUntil = 0;
                  void seamlessReloadOnlyOffice(curPath, patchMeta?.patches[0]?.blockId ?? lastDispatchedBlockId);
                }
              } else {
                fastPollUntil = 0;
                void incrementalRefreshCanvas(curPath);
              }
            } else {
              void refreshSideData(curPath);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          schedulePoll();
        });
    }, delay);
  }
  schedulePoll();

  void reloadAll(true);

  return {
    setTheme(colors) {
      applyTheme(colors);
    },
    setLocale(nextLocale) {
      const norm = normalizeUiLocale(nextLocale);
      if (norm === currentLocale) return;
      currentLocale = norm;
      applyStaticLocaleLabels();
      lastFooterAgentsSig = "";
      renderToolbar();
      renderSide();
      renderStatusBar();
      if (mode === "canvas") {
        const prevScroll = stage.scrollTop;
        renderStage();
        stage.scrollTop = prevScroll;
      } else if (mode === "onlyoffice" && selectedRelPath && ooIframe && engine?.onlyofficeAvailable) {
        void seamlessReloadOnlyOffice(selectedRelPath);
      }
    },
    setAgentStatus(status) {
      agentStatus = status;
      renderStatusBar();
    },
    selectDocument(relPath) {
      if (relPath && relPath !== selectedRelPath) {
        void loadDoc(relPath);
      }
    },
    destroy() {
      destroyed = true;
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      if (clickTimer !== null) window.clearTimeout(clickTimer);
      if (textLayoutTimer !== null) window.clearTimeout(textLayoutTimer);
      if (chatViewportSyncTimer !== null) window.clearTimeout(chatViewportSyncTimer);
      if (ooAutoFlushTimer !== null) window.clearTimeout(ooAutoFlushTimer);
      if (readPosSaveTimer !== null) window.clearTimeout(readPosSaveTimer);
      if (pendingInPlacePatch) window.clearTimeout(pendingInPlacePatch.timer);
      chatResizeObserver?.disconnect();
      activeMarqueeCleanup?.();
      clearStagingIframe();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("mousemove", onResizerMove);
      window.removeEventListener("mouseup", onResizerUp);
      window.removeEventListener("mouseup", onCanvasTextMouseUp);
      closePicker();
      closePopover();
      closeModal();
      emitChatViewport({ visible: false, agentId: null, left: 0, top: 0, width: 0, height: 0 });
      pageNodes.clear();
      host.innerHTML = "";
    },
  };
}
