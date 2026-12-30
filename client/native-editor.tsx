import { SelectionImages, liveCapture } from "./visual-delivery";
import {
  type PluginHostProps,
  useComposers,
  usePaseo,
  useRpc,
} from "@getpaseo/plugin/client";
import {
  AgentChat,
  HtmlFrame,
  type HtmlFrameErrorEvent,
  type HtmlFrameHandle,
  Icon,
  Modal,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  buildBlockPageIndex,
  findNextPageBlockId,
  hitTestPageBoxes,
} from "../shared/block-locate";
import { previewAnnotations, type PreviewAnnotation } from "../shared/word-pins";
import {
  type DocCategoryFilter,
  type DocFormatKind,
  formatDocTypeBadge,
  formatAttachmentSize,
  groupDocsByRecency,
  matchesRole, defaultDocPath, type RoleFilter,
  matchesDocCategory,
  matchesDocQuery,
} from "../shared/doc-organize";
import {
  addAnnotationRpc,
  clearAcknowledgedEditsRpc,
  deleteAnnotationRpc,
  dispatchBlockEditRpc,
  editBlockTextRpc,
  getDocumentRpc,
  getDocumentVersionRpc,
  getHtmlSourceRpc,
  getPageImageRpc,
  getWorkspaceSessionRpc,
  listDocumentsRpc, setFileRoleRpc, startLabelingRpc, labelingProgressRpc,
  prepareFeedbackRpc,
  confirmDeliveryRpc,
  saveWorkspaceSessionRpc,
  updateAnnotationRpc,
} from "../shared/rpc";
import {
  type Annotation,
  type DocBlock,
  type DocSummary,
  type DocumentDetail,
  type NativeComment,
  type PageBox,
  isAiNativeComment,
  noteDelivery,
  annotationParts,
  pendingNoteFileCount,
  MAX_REGIONS,
  type Region,
  type Delivery,
  isHtmlExt,
  isImageExt,
  isSlideExt,
  isVisualMediaExt,
  isWordExt,
  matchRegionToNativeElements,
  projectAnnotationOnPage,
  resolveAnnotationPage,
  sortAnnotationsForDisplay,
} from "../shared/types";
import {
  clampSlidePage,
  classifySlideshowSwipe,
  classifySlideshowTapZone,
  collectSlideSpeakerNotes,
  computePrefetchSlidePages,
  computeSlideFitRect,
} from "../shared/slideshow";
import {
  buildMobilePageFrameHtml,
  type MobileFrameTheme,
  type MobilePageCommentMarker,
  type MobilePageFrameEvent,
  type MobilePageHostMessage,
  type MobilePagePinItem,
  type MobilePageSummaryItem,
} from "../shared/mobile-reader-html";
import {
  type MobileSelection, asRegion, distinctSelections, groupSelections, objectSelection,
  dispatchRegions, pickObject, selectionKey,
} from "../shared/mobile-selection";
import { describeRegions } from "../shared/prompts";
import { isChineseLocale } from "../shared/i18n";
import { AutoLabelRun, labelCandidates, noLabelRun } from "./auto-label";
import { type AgentOption, editorRecipient, loadEditorRecipients, listWorkspaceAgents, sendMessageToAgent } from "./agents";
import { ImeSafeTextInput } from "./ime-safe-input";
import { usePluginI18n } from "./i18n";
import {
  DEFAULT_VIEWPORT_CROP_RECT,
  NativeCropOverlay,
  NativeDrawOverlay,
  fitDrawRect,
  type ViewportCropRect,
  type ViewportPoint,
} from "./native-crop-overlay";
import { DocumentPickerRow, RoleFilters, useDocumentDownload } from "./native-document-download";
import { NativeViewerSurface } from "./native-viewer-surface";
import { MobileSelectionTray } from "./native-selection-tray";
import { useMobileInsets } from "./native-insets";
import {
  CROP_MARGIN_ZOOM,
  type NativeTapPoint,
  useNativePinchZoom,
} from "./native-pinch-zoom";

interface NativeDocEditorProps {
  theme: PluginHostProps["theme"];
  layout: PluginHostProps["layout"];
  workspaceId: string;
  initialRelPath: string | null;
  agentId?: string;
  onOpenAgent?: (id: string) => void;
  onBack?: () => void;
}

type MobileTab = "pages" | "chat" | "feedback";
type MobileComposerMode = "edit" | "ask";

const ASK_BLUE = "#2563eb";
const HIT_SLOP = 4;

// Persistent in-session draft caches so dismissing/exiting input without saving never loses typed text.
const mobilePinDraftCache = new Map<string, string>();
const mobileAnnEditDraftCache = new Map<string, string>();
const mobileComposeDraftCache = new Map<string, string>();
const mobileBlockEditDraftCache = new Map<string, string>();

function isRenderableComponent(value: unknown): boolean {
  return (
    typeof value === "function" ||
    (typeof value === "object" && value !== null && "$$typeof" in value)
  );
}

export function NativeDocEditor({
  theme,
  layout,
  workspaceId,
  initialRelPath,
  agentId,
  onOpenAgent,
  onBack,
}: NativeDocEditorProps) {
  const colors = theme.colors;
  const { locale, t } = usePluginI18n();
  const paseo = usePaseo();
  const toast = useToast();
  const windowDims = useWindowDimensions();
  const {
    ref: rootRef,
    onLayout: onRootLayout,
    bottomInset,
    keyboardInset,
    keyboardVisible,
  } = useMobileInsets();

  const callListDocs = useRpc(listDocumentsRpc);
  const callGetDoc = useRpc(getDocumentRpc);
  const callGetDocVersion = useRpc(getDocumentVersionRpc);
  const callGetHtmlSource = useRpc(getHtmlSourceRpc);
  const callGetPageImage = useRpc(getPageImageRpc);
  const callGetWorkspaceSession = useRpc(getWorkspaceSessionRpc);
  const callSaveWorkspaceSession = useRpc(saveWorkspaceSessionRpc);
  const callAddAnn = useRpc(addAnnotationRpc);
  const callUpdateAnn = useRpc(updateAnnotationRpc);
  const callDeleteAnn = useRpc(deleteAnnotationRpc);
  const callEditBlock = useRpc(editBlockTextRpc);
  const confirmDelivery = useRpc(confirmDeliveryRpc);
  const loadEpoch = useRef(0);
  const dispatchBusy = useRef(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const callPrepareFeedback = useRpc(prepareFeedbackRpc);
  const callDispatchBlock = useRpc(dispatchBlockEditRpc);
  const callClearEdits = useRpc(clearAcknowledgedEditsRpc);

  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(initialRelPath);
  const selectedPathRef = useRef<string | null>(initialRelPath);
  selectedPathRef.current = selectedPath;
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const detailRef = useRef<DocumentDetail | null>(null);
  detailRef.current = detail;
  const docDraftKey = `${workspaceId}::${selectedPath ?? ""}`;
  const docDraftKeyRef = useRef(docDraftKey);
  docDraftKeyRef.current = docDraftKey;
  const [liveHtmlDoc, setLiveHtmlDoc] = useState<{
    relPath: string;
    version: string;
    html: string;
    resourceDomains: string[];
    connectDomains: string[];
  } | null>(null);
  const [liveHtmlReloadSeq, setLiveHtmlReloadSeq] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Default directly to original continuous Word pages ("文档")
  const [tab, setTab] = useState<MobileTab>("pages");
  const [currentPage, setCurrentPage] = useState(1);
  const currentPageRef = useRef(1);
  currentPageRef.current = currentPage;
  const [pageDraft, setPageDraft] = useState("1");
  const editingPageRef = useRef(false);
  const [pageDataUri, setPageDataUri] = useState<string | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const [pinMode, setPinMode] = useState(false);
  const [boxMode, setBoxMode] = useState(false);
  const boxModeRef = useRef(false);
  boxModeRef.current = boxMode;
  const [hasCropBox, setHasCropBox] = useState(false);
  const hasCropBoxRef = useRef(false);
  hasCropBoxRef.current = hasCropBox;
  const [gestureActive, setGestureActive] = useState(false);
  const [firstCorner, setFirstCorner] = useState<ViewportPoint | null>(null);
  const liveDrawing = useRef(false);
  const [landscapeMode, setLandscapeMode] = useState(false);
  const [slideshowMode, setSlideshowMode] = useState(false);
  const slideshowModeRef = useRef(false);
  slideshowModeRef.current = slideshowMode;
  const [slideshowHudVisible, setSlideshowHudVisible] = useState(true);
  const [slideshowNotesOpen, setSlideshowNotesOpen] = useState(false);
  const [slideshowImgCache, setSlideshowImgCache] = useState<Record<string, string>>({});
  const slideshowFetchingRef = useRef(new Map<string, Promise<string>>());
  const [slideError, setSlideError] = useState("");
  const [slideRetry, setSlideRetry] = useState(0);
  const slideshowSwipeStartRef = useRef<{ pageX: number; pageY: number; locX: number; at: number } | null>(null);
  const slideshowRailWidthRef = useRef(0);
  const [landscapeComposeSide, setLandscapeComposeSide] = useState<"right" | "left">("right");
  const [viewportCropRect, setViewportCropRect] = useState<ViewportCropRect>(DEFAULT_VIEWPORT_CROP_RECT);
  const viewportCropRectRef = useRef<ViewportCropRect>(DEFAULT_VIEWPORT_CROP_RECT);
  viewportCropRectRef.current = viewportCropRect;
  const [viewerSize, setViewerSize] = useState({ width: 0, height: 0 });
  const liveHtmlFrameRef = useRef<HtmlFrameHandle | null>(null);
  const liveHtmlReqSeqRef = useRef(0);
  const workspaceSessionRef = useRef<{
    lastRelPath: string | null;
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
  }>({ lastRelPath: null, docs: {} });
  const pendingRestorePosRef = useRef<{
    relPath: string;
    page?: number;
    scrollRatio?: number;
    scrollTop?: number;
    htmlHash?: string;
  } | null>(null);
  const scrollRatioRef = useRef(0);
  const scrollTopRef = useRef(0);
  const htmlHashRef = useRef("");
  const saveSessionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageCacheRef = useRef<Map<string, string>>(new Map());
  const inflightPageLoadsRef = useRef<Set<string>>(new Set());
  const initializedDocKeyRef = useRef<string>("");

  // Modal sheets (0dp chrome when closed)
  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerQueryResetSeq, setPickerQueryResetSeq] = useState(0);
  const [pickerCategory, setPickerCategory] = useState<DocCategoryFilter>("all");
  const [pickerRole, setPickerRole] = useState<RoleFilter>("working");
  const callSetRole = useRpc(setFileRoleRpc);
  const callStartLabeling = useRpc(startLabelingRpc);
  const callLabelingProgress = useRpc(labelingProgressRpc);
  const labeling = useMemo(() => new AutoLabelRun(), [workspaceId]);
  const [labelState, setLabelState] = useState(noLabelRun);
  const [labelRecipient, setLabelRecipient] = useState<string | null>(null);
  const [showLabelAgents, setShowLabelAgents] = useState(false);
  useEffect(() => {
    setLabelState(noLabelRun);
    return () => labeling.dispose();
  }, [labeling]);
  const [refreshingDocs, setRefreshingDocs] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);

  // Selected paragraph action modal & direct lossless edit state (uncontrolled refs for Android CJK IME safety)
  const [actionBlock, setActionBlock] = useState<DocBlock | null>(null);
  const [inlineEditing, setInlineEditing] = useState(false);
  const [editingBlockDraft, setEditingBlockDraft] = useState({ text: "", seq: 0 });
  const editingBlockTextRef = useRef("");
  const [savingBlock, setSavingBlock] = useState(false);

  const resetEditingBlock = useCallback((text: string) => {
    editingBlockTextRef.current = text;
    setEditingBlockDraft((prev) => ({ text, seq: prev.seq + 1 }));
  }, []);

  const [draftCacheTick, setDraftCacheTick] = useState(0);
  const bumpDraftCacheTick = useCallback(() => setDraftCacheTick((n) => n + 1), []);

  // Draft pin sheet (文档 pages view)
  type DraftPinState = {
    fromAreas?: boolean;
    regions?: Region[];
    page: number;
    x: number;
    y: number;
    w?: number;
    h?: number;
    blockId: string | null;
    quote: string;
    coordSpace?: "viewport" | "stage" | "element" | "element_box";
    anchorSelector?: string;
    anchorTargets?: string[];
    anchorText?: string;
    timingStep?: number;
    htmlHash?: string;
    htmlPageSig?: string;
    scrollRatio?: number;
  };
  const [draftPin, setDraftPin] = useState<DraftPinState | null>(null);
  const [draftPinDraft, setDraftPinDraft] = useState({ text: "", seq: 0 });
  const draftPinBodyRef = useRef("");
  const [draftPinHasText, setDraftPinHasText] = useState(false);
  const [draftPinRestored, setDraftPinRestored] = useState(false);

  const resetDraftPinBody = useCallback((text: string) => {
    draftPinBodyRef.current = text;
    setDraftPinHasText(text.trim().length > 0);
    setDraftPinDraft((prev) => ({ text, seq: prev.seq + 1 }));
  }, []);

  const pinCacheKey = useRef("");
  const savePinDraftToCache = useCallback((text: string) => {
    const key = pinCacheKey.current;
    if (!key) return;
    if (text.trim().length > 0) {
      mobilePinDraftCache.set(key, text);
    } else {
      mobilePinDraftCache.delete(key);
    }
  }, []);

  const openDraftPin = useCallback(
    (pin: DraftPinState) => {
      const key = JSON.stringify([docDraftKeyRef.current,detailRef.current?.version,pin.page,pin.blockId,
        pin.anchorSelector,pin.htmlHash,pin.htmlPageSig,pin.x,pin.y,pin.w,pin.h,pin.regions]);
      pinCacheKey.current = key;
      const cached = mobilePinDraftCache.get(key) ?? "";
      setDraftPin(pin);
      setDraftPinRestored(cached.trim().length > 0);
      resetDraftPinBody(cached);
    },
    [resetDraftPinBody],
  );

  // Edit existing annotation sheet (标记 tab & direct pin tap)
  const previewNotes = useMemo(() => previewAnnotations(detail),
    [detail?.ext, detail?.annotations, detail?.blocks, detail?.pages]);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const editingAnnotation = previewNotes.find(a => a.id === editingNoteId) ?? null;
  const [editAnnDraft, setEditAnnDraft] = useState({ text: "", seq: 0 });
  const editAnnBodyRef = useRef("");
  const [editAnnHasText, setEditAnnHasText] = useState(false);
  const [editAnnRestored, setEditAnnRestored] = useState(false);
  const [savingEditAnn, setSavingEditAnn] = useState(false);

  const resetEditAnnBody = useCallback((text: string) => {
    editAnnBodyRef.current = text;
    setEditAnnHasText(text.trim().length > 0);
    setEditAnnDraft((prev) => ({ text, seq: prev.seq + 1 }));
  }, []);

  const openEditAnnotation = useCallback(
    (ann: Annotation) => {
      const key = `${docDraftKeyRef.current}::${ann.id}`;
      const cached = mobileAnnEditDraftCache.get(key);
      const initial = cached !== undefined ? cached : ann.body;
      setEditingNoteId(ann.id);
      setEditAnnRestored(cached !== undefined && cached !== ann.body);
      resetEditAnnBody(initial);
    },
    [resetEditAnnBody],
  );

  // Direct tap-to-select, native long-press free selection, or visual region box selection
  const [pageSelection, setPageSelection] = useState<MobileSelection | null>(null);
  // A retained target is in document coordinates. Only the crop currently being dragged
  // is relative to the viewport and may follow scrolling or a zoom gesture.
  const [retained, setRetained] = useState<MobileSelection[]>([]);
  const [managing, setManaging] = useState(false);
  const [resolving, setResolving] = useState(false);
  const frameRequest = useRef(0);
  const parts = useMemo(() => distinctSelections(pageSelection ? [...retained,pageSelection] : retained), [pageSelection, retained]);
  const actionTarget = useMemo(() => groupSelections(parts), [parts]);
  const markedAreas = useMemo(() => (pageSelection?.isRegion && !hasCropBox ? parts : retained).map(asRegion),
    [parts,retained,hasCropBox,pageSelection]);
  const markerParts = useMemo<PreviewAnnotation[]>(() => previewNotes
    .filter(a => a.status !== "resolved" && a.paragraphLocation !== null)
    .flatMap(annotationParts), [previewNotes]);
  const visualCache = useMemo(() => new SelectionImages(), [docDraftKey, detail?.version]);
  const [quoteTrimOpen, setQuoteTrimOpen] = useState(false);
  const [quoteTrimDraft, setQuoteTrimDraft] = useState({ text: "", seq: 0 });
  const quoteTrimDraftRef = useRef("");
  const resetQuoteTrimDraft = useCallback((text: string) => {
    quoteTrimDraftRef.current = text;
    setQuoteTrimDraft((prev) => ({ text, seq: prev.seq + 1 }));
  }, []);
  const pinTappedAtRef = useRef(0);

  // Word native comment popup
  const [inspectComments, setInspectComments] = useState<NativeComment[] | null>(null);

  // HtmlFrame ref for native Android/iOS long-press free sentence selection (with seamless RN fallback)
  const pageFrameRef = useRef<HtmlFrameHandle>(null);
  const pageFrameReadyRef = useRef(false);
  const [htmlFrameFailed, setHtmlFrameFailed] = useState(false);
  const canUseHtmlFrame = isRenderableComponent(HtmlFrame) && !htmlFrameFailed;
  const canUseAgentChat = isRenderableComponent(AgentChat);

  // Selected target attached to chat/edit composer
  const [selectedTarget, setSelectedTarget] = useState<{
    regions?: Region[];
    blockId: string | null;
    page?: number;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    selectedText?: string;
    quote: string;
  } | null>(null);

  // Agents & composer state
  const [recipients, setRecipients] = useState<{ workspaceId: string; agents: AgentOption[]; id: string | null } | null>(null);
  const agentLoadSeq = useRef(0);
  const agents = recipients?.workspaceId === workspaceId ? recipients.agents : [];
  const preferredAgentId = recipients?.workspaceId === workspaceId ? recipients.id : null;
  const activeAgent = editorRecipient(agents, preferredAgentId);
  const selectedAgentId = activeAgent?.id ?? null;
  const recipientPrompt = t(preferredAgentId ? "common.recipientMissing" : "mobile.chooseSession");
  const [composerMode, setComposerMode] = useState<MobileComposerMode>("edit");
  const [inlineDocCompose, setInlineDocCompose] = useState<MobileComposerMode | null>(null);
  const [recentSentBanner, setRecentSentBanner] = useState<{
    agentTitle: string;
    mode: MobileComposerMode;
  } | null>(null);
  const [selectedNativeIds, setSelectedNativeIds] = useState<string[]>([]);
  const [selectedEditIds, setSelectedEditIds] = useState<string[]>([]);
  const [extraInstructionDraft, setExtraInstructionDraft] = useState({ text: "", seq: 0 });
  const extraInstructionRef = useRef("");
  const [extraInstructionHasText, setExtraInstructionHasText] = useState(false);
  const [sending, setSending] = useState(false);

  // Keep chat, separate crops and a collapsed selection from borrowing each other's input.
  const inlineDraftKey = useRef("");
  const selectionScope = useMemo(() => JSON.stringify([docDraftKey, detail?.version, parts.map(selectionKey)]),
    [docDraftKey,detail?.version,parts]);
  const resetExtraInstruction = useCallback((text: string, opts?: { preserveCache?: boolean }) => {
    extraInstructionRef.current = text;
    setExtraInstructionHasText(text.trim().length > 0);
    setExtraInstructionDraft((prev) => ({ text, seq: prev.seq + 1 }));
    if (!opts?.preserveCache) {
      const key = inlineDraftKey.current || docDraftKeyRef.current;
      if (key) {
        if (text.trim().length > 0) mobileComposeDraftCache.set(key, text);
        else mobileComposeDraftCache.delete(key);
      }
    }
  }, []);

  const saveComposeDraftToCache = useCallback((text: string) => {
    const key = inlineDraftKey.current || docDraftKeyRef.current;
    if (!key) return;
    if (text.trim().length > 0) mobileComposeDraftCache.set(key, text);
    else mobileComposeDraftCache.delete(key);
  }, []);

  const openInlineDocCompose = useCallback(
    (mode: MobileComposerMode, prefill?: string) => {
      inlineDraftKey.current = selectionScope;
      const cached = prefill || mobileComposeDraftCache.get(selectionScope) || "";
      resetExtraInstruction(cached);
      setComposerMode(mode);
      setInlineDocCompose(mode);
      setRecentSentBanner(null);
    },
    [resetExtraInstruction, selectionScope],
  );

  useEffect(() => {
    if (inlineDocCompose && tab === "pages") return;
    if (!inlineDraftKey.current) return;
    inlineDraftKey.current = "";
    setInlineDocCompose(null);
    resetExtraInstruction(mobileComposeDraftCache.get(docDraftKey) ?? "", { preserveCache: true });
  }, [inlineDocCompose, tab, docDraftKey, resetExtraInstruction]);

  const mobileComposerSelector = useMemo(
    () => (selectedAgentId ? { agentId: selectedAgentId } : { focused: true as const }),
    [selectedAgentId],
  );
  const mobileNativeComposers = typeof useComposers === "function" ? useComposers(mobileComposerSelector) : [];
  const mobileNativeComposersRef = useRef(mobileNativeComposers);
  mobileNativeComposersRef.current = activeAgent ? mobileNativeComposers : [];

  const insertTargetToNativeMobileComposer = useCallback(
    (override?: {
      target: {
        regions?: Region[];
        blockId: string | null;
        page?: number;
        x?: number;
        y?: number;
        w?: number;
        h?: number;
        selectedText?: string;
        quote: string;
      };
      mode: MobileComposerMode;
    }) => {
      const activeTarget = override?.target ?? selectedTarget;
      const activeMode = override?.mode ?? composerMode;
      if (!activeTarget) return;
      const composer = mobileNativeComposersRef.current[0];
      if (!composer) {
        if (override) {
          setSelectedTarget(activeTarget);
          setComposerMode(activeMode);
          setInlineDocCompose(null);
          setTab("chat");
        }
        notify(t("mobile.switchToNativeFirst"), "info");
        if (!override) setSelectedTarget(null);
        return;
      }
      const quote = (activeTarget.selectedText || activeTarget.quote || "").trim();
      const zh = isChineseLocale(locale);
      const hasBox = Boolean(activeTarget.w && activeTarget.w > 0.005 && activeTarget.h && activeTarget.h > 0.005);
      const tag =
        activeMode === "ask"
          ? zh
            ? "[DarkDoc提问]"
            : "[DarkDocAsk]"
          : hasBox
            ? zh
              ? "[DarkDoc框选修改]"
              : "[DarkDocRegionEdit]"
            : zh
              ? "[DarkDoc快改]"
              : "[DarkDocFastEdit]";
      const locBits: string[] = [];
      if (activeTarget.blockId) locBits.push(activeTarget.blockId);
      if (activeTarget.regions?.length) {
        locBits.push(describeRegions(activeTarget.regions, zh));
      } else if (hasBox) {
        const xPct = Math.round((activeTarget.x ?? 0) * 100);
        const yPct = Math.round((activeTarget.y ?? 0) * 100);
        const wPct = Math.round((activeTarget.w ?? 0) * 100);
        const hPct = Math.round((activeTarget.h ?? 0) * 100);
        locBits.push(
          zh
            ? `第 ${activeTarget.page ?? 1} 页 框选 (${xPct}%, ${yPct}%) ${wPct}%×${hPct}%`
            : `Page ${activeTarget.page ?? 1} box (${xPct}%, ${yPct}%) ${wPct}%×${hPct}%`,
        );
      }
      const locSuffix = locBits.length > 0 ? (zh ? `（${locBits.join(" · ")}）` : ` (${locBits.join(" · ")})`) : "";
      const citation = zh
        ? `${tag} 文件 \`${selectedPath ?? ""}\`${locSuffix}${quote ? `：\n> ${quote.slice(0, 500)}\n` : "\n"}`
        : `${tag} File \`${selectedPath ?? ""}\`${locSuffix}${quote ? `:\n> ${quote.slice(0, 500)}\n` : "\n"}`;
      try {
        const existing = composer.prompt?.trim() ?? "";
        composer.insertText(existing ? `\n\n${citation}\n` : `${citation}\n`);
        setSelectedTarget(null);
        setInlineDocCompose(null);
        if (override) setTab("chat");
        void composer.focus().catch(() => {});
        notify(t("mobile.insertedToNative"), "success");
      } catch {
        setSelectedTarget(null);
      }
    },
    [selectedTarget, composerMode, selectedPath, locale, t],
  );

  const toastRef = useRef(toast);
  toastRef.current = toast;
  const notify = useCallback(
    (msg: string, variant: "default" | "success" | "error" | "info" = "default") => {
      try {
        if (variant === "error") toastRef.current.error(msg);
        else toastRef.current.show(msg, { variant });
      } catch {
        // Ignore if host toast is unavailable
      }
    },
    [],
  );

  const downloads = useDocumentDownload(workspaceId, docPickerOpen, locale);

  const refreshAgentsList = useCallback(async (saved?: Promise<{ lastAgentId?: string | null } | null>) => {
    const seq = ++agentLoadSeq.current;
    try {
      const result = await loadEditorRecipients(preferredAgentId, agentId,
        () => saved ?? callGetWorkspaceSession({ workspaceId }),
        id => listWorkspaceAgents(paseo, workspaceId, id, locale));
      if (seq === agentLoadSeq.current) setRecipients({ workspaceId, ...result });
      return result.agents;
    } catch {
      return [] as AgentOption[];
    }
  }, [preferredAgentId, agentId, callGetWorkspaceSession, paseo, workspaceId, locale]);

  const chooseRecipient = (id: string) => {
    if (!editorRecipient(agents, id) || sending) return;
    const seq = ++agentLoadSeq.current;
    setRecipients({ workspaceId, agents, id });
    setAgentPickerOpen(false);
    void callSaveWorkspaceSession({ workspaceId, lastAgentId: id }).catch(() => {
      if (seq === agentLoadSeq.current) notify(t("common.recipientNotSaved"), "error");
    });
  };

  const refreshDocsOnly = useCallback(async () => {
    setRefreshingDocs(true);
    try {
      const listRes = await callListDocs({ workspaceId });
      setDocs(listRes.documents);
    } catch {
      // Keep existing list on transient refresh failure
    } finally {
      setRefreshingDocs(false);
    }
  }, [callListDocs, workspaceId]);

  const openDocPickerSheet = useCallback(() => {
    setLabelRecipient(null);
    setShowLabelAgents(false);
    setDocPickerOpen(true);
    void refreshDocsOnly();
    void refreshAgentsList();
  }, [refreshDocsOnly, refreshAgentsList]);

  const flushWorkspaceSession = useCallback(
    (override?: { relPath?: string | null }) => {
      if (saveSessionTimerRef.current) {
        clearTimeout(saveSessionTimerRef.current);
        saveSessionTimerRef.current = null;
      }
      const targetRel = override?.relPath !== undefined ? override.relPath : selectedPathRef.current;
      if (!targetRel) return;
      const docPos = targetRel
        ? {
            page: Math.max(1, currentPageRef.current),
            scrollRatio: Math.max(0, Math.min(1, scrollRatioRef.current)),
            ...(scrollTopRef.current > 0 ? { scrollTop: Math.round(scrollTopRef.current) } : {}),
            zoom: Math.max(0.5, Math.min(5, zoomRef.current)),
            ...(htmlHashRef.current ? { htmlHash: htmlHashRef.current } : {}),
          }
        : undefined;
      if (targetRel && docPos) {
        workspaceSessionRef.current.lastRelPath = targetRel;
        workspaceSessionRef.current.docs[targetRel] = {
          ...(workspaceSessionRef.current.docs[targetRel] ?? {}),
          ...docPos,
          updatedAt: Date.now(),
        };
      }
      void callSaveWorkspaceSession({
        workspaceId,
        ...(targetRel ? { lastRelPath: targetRel } : {}),
        ...(targetRel && docPos ? { docPath: targetRel, docPos } : {}),
      }).catch(() => {});
    },
    [callSaveWorkspaceSession, workspaceId],
  );

  const flushWorkspaceSessionRef = useRef(flushWorkspaceSession);
  flushWorkspaceSessionRef.current = flushWorkspaceSession;

  const scheduleSaveWorkspaceSession = useCallback(() => {
    if (!selectedPathRef.current) return;
    if (saveSessionTimerRef.current) clearTimeout(saveSessionTimerRef.current);
    saveSessionTimerRef.current = setTimeout(() => {
      saveSessionTimerRef.current = null;
      flushWorkspaceSessionRef.current();
    }, 650);
  }, []);

  useEffect(() => {
    return () => {
      agentLoadSeq.current++;
      flushWorkspaceSessionRef.current();
    };
  }, [workspaceId]);

  const lastKnownVersionRef = useRef<string>("");
  const fastPollUntilRef = useRef<number>(0);
  const refreshingDocRef = useRef<boolean>(false);
  const agentsLoadedForWsRef = useRef<string | null>(null);

  /** Lightweight single-document refresh: never re-fetches global sessions or scans all workspace files. */
  const refreshCurrentDoc = useCallback(
    async (opts?: { forceReloadHtml?: boolean; silent?: boolean }) => {
      const curPath = selectedPathRef.current;
      if (!curPath || refreshingDocRef.current) return;
      const epoch = loadEpoch.current;
      refreshingDocRef.current = true;
      if (!opts?.silent) setLoading(true);
      try {
        const ext = curPath.split(".").pop()?.toLowerCase() ?? "";
        const isHtml = isHtmlExt(ext);
        const shouldReloadHtml = Boolean(isHtml && opts?.forceReloadHtml);
        if (shouldReloadHtml) {
          pendingRestorePosRef.current = {
            relPath: curPath,
            page: currentPageRef.current,
            scrollRatio: scrollRatioRef.current,
            scrollTop: scrollTopRef.current,
            htmlHash: htmlHashRef.current || undefined,
          };
        }
        // Snapshot version BEFORE fetching detail so concurrent edits/resolves during fetch are never missed by the next poll.
        const verInfo = await callGetDocVersion({ workspaceId, relPath: curPath }).catch(() => null);
        const [rawDocDetail, htmlSrc] = await Promise.all([
          callGetDoc({
            workspaceId,
            relPath: curPath,
            renderPages: !isHtml,
            includeOnlyoffice: false,
            locale,
          }),
          shouldReloadHtml
            ? callGetHtmlSource({ workspaceId, relPath: curPath }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (selectedPathRef.current !== curPath) return;

        if (epoch !== loadEpoch.current) return;
        let docDetail = rawDocDetail;
        if (shouldReloadHtml && htmlSrc) {
          setLiveHtmlDoc({
            relPath: curPath,
            version: htmlSrc.version,
            html: htmlSrc.html,
            resourceDomains: htmlSrc.resourceDomains,
            connectDomains: htmlSrc.connectDomains,
          });
          setLiveHtmlReloadSeq((s) => s + 1);
        } else if (isHtml && !liveHtmlDoc && docDetail.pages.length === 0) {
          docDetail = await callGetDoc({
            workspaceId,
            relPath: curPath,
            renderPages: true,
            includeOnlyoffice: false,
            locale,
          });
          if (selectedPathRef.current !== curPath) return;
        }

        if (verInfo?.version) {
          lastKnownVersionRef.current = verInfo.version;
        }
        setDetail((prev) => {
          // For HTML live mode, keep existing rendered pages if any while updating annotations/blocks/state immediately
          if (prev && prev.relPath === docDetail.relPath && isHtml && docDetail.pages.length === 0 && prev.pages.length > 0) {
            return { ...docDetail, pages: prev.pages };
          }
          return docDetail;
        });
        setSelectedNativeIds(
          docDetail.nativeComments
            .filter((c) => !c.resolved && !c.sentToAgent && isAiNativeComment(c.text))
            .map((c) => c.id),
        );
        if (!opts?.silent) {
          setSelectedEditIds([]);
        }
      } catch (err) {
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        refreshingDocRef.current = false;
        if (!opts?.silent) setLoading(false);
      }
    },
    [callGetDoc, callGetDocVersion, callGetHtmlSource, liveHtmlDoc, locale, workspaceId],
  );

  const refreshCurrentDocRef = useRef(refreshCurrentDoc);
  refreshCurrentDocRef.current = refreshCurrentDoc;

  const loadListAndDoc = useCallback(
    async (targetPath: string | null, forceReloadHtml = false) => {
      if (dispatchBusy.current) return;
      const epoch = ++loadEpoch.current;
      // Save outgoing document's exact reading position before switching to another document
      if (selectedPathRef.current && targetPath && selectedPathRef.current !== targetPath) {
        flushWorkspaceSessionRef.current({ relPath: selectedPathRef.current });
      }
      setLoading(true);
      setError(null);
      try {
        const needAgents = agentsLoadedForWsRef.current !== workspaceId;
        const readSession = callGetWorkspaceSession({ workspaceId }).catch(() => null);
        const [listRes, savedSession] = await Promise.all([
          callListDocs({ workspaceId }),
          readSession,
          needAgents ? refreshAgentsList(readSession) : null,
        ]);
        if (epoch !== loadEpoch.current) return;
        if (savedSession) {
          workspaceSessionRef.current = {
            lastRelPath: savedSession.lastRelPath,
            docs: { ...savedSession.docs },
          };
        }
        setDocs(listRes.documents);
        if (needAgents) agentsLoadedForWsRef.current = workspaceId;

        const rememberedPath = savedSession?.lastRelPath ?? workspaceSessionRef.current.lastRelPath ?? null;
        const rememberedValid =
          rememberedPath && listRes.documents.some((d) => d.relPath === rememberedPath) ? rememberedPath : null;
        const chosen = targetPath ?? rememberedValid ?? defaultDocPath(listRes.documents) ?? null;
        if (!chosen) {
          setSelectedPath(null);
          selectedPathRef.current = null;
          lastKnownVersionRef.current = "";
          setDetail(null);
          setLiveHtmlDoc(null);
          return;
        }
        const savedPos = workspaceSessionRef.current.docs[chosen];
        const restoredZoom =
          typeof savedPos?.zoom === "number" && Number.isFinite(savedPos.zoom) && savedPos.zoom >= 1 && savedPos.zoom <= 4
            ? savedPos.zoom
            : 1;
        const chosenExt = chosen.split(".").pop()?.toLowerCase() ?? "";
        const chosenIsHtml = isHtmlExt(chosenExt);
        const [rawDocDetail, htmlSrc, verInfo] = await Promise.all([
          callGetDoc({
            workspaceId,
            relPath: chosen,
            renderPages: !chosenIsHtml,
            includeOnlyoffice: false,
            locale,
          }),
          chosenIsHtml
            ? callGetHtmlSource({ workspaceId, relPath: chosen }).catch(() => null)
            : Promise.resolve(null),
          callGetDocVersion({ workspaceId, relPath: chosen }).catch(() => null),
        ]);

        if (epoch !== loadEpoch.current) return;
        let docDetail = rawDocDetail;
        if (chosenIsHtml && htmlSrc) {
          setLiveHtmlDoc({
            relPath: chosen,
            version: htmlSrc.version,
            html: htmlSrc.html,
            resourceDomains: htmlSrc.resourceDomains,
            connectDomains: htmlSrc.connectDomains,
          });
          if (forceReloadHtml) {
            setLiveHtmlReloadSeq((s) => s + 1);
          }
        } else {
          if (chosenIsHtml && docDetail.pages.length === 0) {
            docDetail = await callGetDoc({
              workspaceId,
              relPath: chosen,
              renderPages: true,
              includeOnlyoffice: false,
              locale,
            });
          }
        }
        if (epoch !== loadEpoch.current || docDetail.relPath !== chosen) return;
        if (!chosenIsHtml || !htmlSrc) setLiveHtmlDoc(null);
        setSelectedPath(chosen);
        selectedPathRef.current = chosen;
        scrollRatioRef.current = typeof savedPos?.scrollRatio === "number" ? savedPos.scrollRatio : 0;
        scrollTopRef.current = typeof savedPos?.scrollTop === "number" ? savedPos.scrollTop : 0;
        htmlHashRef.current = typeof savedPos?.htmlHash === "string" ? savedPos.htmlHash : "";
        pendingRestorePosRef.current = savedPos
          ? {
              relPath: chosen,
              page: savedPos.page,
              scrollRatio: savedPos.scrollRatio,
              scrollTop: savedPos.scrollTop,
              htmlHash: savedPos.htmlHash,
            }
          : null;
        zoomRef.current = restoredZoom;
        setZoom(restoredZoom);

        lastKnownVersionRef.current = verInfo?.version ?? docDetail.version;
        setDetail(docDetail);
        setSelectedNativeIds(
          docDetail.nativeComments
            .filter((c) => !c.resolved && !c.sentToAgent && isAiNativeComment(c.text))
            .map((c) => c.id),
        );
        setSelectedEditIds([]);
        const targetInitialPage =
          docDetail.pages.length > 0
            ? Math.min(Math.max(1, savedPos?.page ?? 1), docDetail.pages.length)
            : 1;
        currentPageRef.current = targetInitialPage;
        setCurrentPage(targetInitialPage);
        setPageDraft(String(targetInitialPage));
        // Persist last opened file for this workspace right away
        workspaceSessionRef.current.lastRelPath = chosen;
        void callSaveWorkspaceSession({ workspaceId, lastRelPath: chosen }).catch(() => {});
      } catch (err) {
        if (epoch === loadEpoch.current) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (epoch === loadEpoch.current) setLoading(false);
      }
    },
    [
      callListDocs,
      callGetDoc,
      callGetDocVersion,
      callGetHtmlSource,
      callGetWorkspaceSession,
      callSaveWorkspaceSession,
      refreshAgentsList,
      workspaceId,
      locale,
    ],
  );

  const loadListAndDocRef = useRef(loadListAndDoc);
  loadListAndDocRef.current = loadListAndDoc;
  useEffect(() => {
    agentsLoadedForWsRef.current = null;
    lastKnownVersionRef.current = "";
    void loadListAndDocRef.current(initialRelPath);
  }, [workspaceId, initialRelPath]);

  // Lightweight background version polling (stat + state.json only; zero agent/file-list scans):
  // automatically reflects resolved notes in-place and reloads edited files while keeping reading position!
  useEffect(() => {
    if (!selectedPath) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (cancelled) return;
      const delay = Date.now() < fastPollUntilRef.current ? 900 : 2500;
      timer = setTimeout(() => {
        timer = null;
        if (cancelled) return;
        const curPath = selectedPathRef.current;
        if (!curPath || refreshingDocRef.current) {
          schedule();
          return;
        }
        void callGetDocVersion({ workspaceId, relPath: curPath })
          .then((info) => {
            if (cancelled || selectedPathRef.current !== curPath) return;
            const prevVer = lastKnownVersionRef.current;
            if (!prevVer) {
              lastKnownVersionRef.current = info.version;
              return;
            }
            if (info.version !== prevVer) {
              const prevFileVer = prevVer.split("|")[0];
              const nextFileVer = info.version.split("|")[0];
              lastKnownVersionRef.current = info.version;
              if (prevFileVer !== nextFileVer) {
                // Keep fast polling briefly after a file write so a follow-up doc_editor_resolve_notes call is caught within 900ms.
                fastPollUntilRef.current = Math.max(fastPollUntilRef.current, Date.now() + 15_000);
                void refreshCurrentDocRef.current({ forceReloadHtml: true, silent: true });
              } else {
                void refreshCurrentDocRef.current({ forceReloadHtml: false, silent: true });
              }
            }
          })
          .catch(() => {})
          .finally(() => {
            schedule();
          });
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [workspaceId, selectedPath, callGetDocVersion]);

  useEffect(() => {
    if (!editingPageRef.current) setPageDraft(String(currentPage));
  }, [currentPage]);

  useEffect(() => {
    setPageSelection(null);
    setRetained([]);
    setSelectedTarget(null);
    setSlideshowImgCache({});
    setShowCompleted(false);
    setInlineDocCompose(null);
    setRecentSentBanner(null);
    setBoxMode(false);
    setHasCropBox(false);
    liveDrawing.current = false;
    setGestureActive(false);
    setPinMode(false);
    setDraftPin(null);
    setEditingNoteId(null);
    setSlideshowMode(false);
    setSlideshowNotesOpen(false);
    setSlideshowHudVisible(true);
    const cachedCompose = mobileComposeDraftCache.get(`${workspaceId}::${selectedPath ?? ""}`) ?? "";
    resetExtraInstruction(cachedCompose, { preserveCache: true });
  }, [workspaceId, selectedPath, resetExtraInstruction]);

  const selectionDoc = useRef("");
  useEffect(() => {
    const key = docDraftKey + "::" + (detail?.version ?? "");
    if (selectionDoc.current === key) return;
    if (selectionDoc.current.startsWith(docDraftKey + "::") && (parts.length || draftPin))
      notify(t("review.changedSelection"), "info");
    selectionDoc.current = key;
    frameRequest.current++;
    liveHtmlReqSeqRef.current++;
    hasCropBoxRef.current = false;
    setResolving(false);
    setHasCropBox(false);
    setBoxMode(false);
    setManaging(false);
    setQuoteTrimOpen(false);
    liveDrawing.current = false;
    setGestureActive(false);
    setSelectedTarget(null);
    setRetained([]);
    setPageSelection(null);
    setDraftPin(null);
    setInlineDocCompose(null);
  }, [docDraftKey,detail?.version]);

  // Prioritize the visible slide. A rapid flip can reuse a pending prefetch.
  useEffect(() => {
    if (!slideshowMode || !detail || !selectedPath || !isSlideExt(detail.ext) || !detail.pages.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const key = (page: number) => selectedPath + ":" + detail.version + ":" + page;
    const nearby = computePrefetchSlidePages(currentPage, detail.pages.length).filter(pg => pg !== currentPage);
    setSlideError("");
    const fetchSlide = async (page: number) => {
      const id = key(page);
      const cached = pageCacheRef.current.get(id);
      if (cached) return cached;
      const pending = slideshowFetchingRef.current;
      const existing = pending.get(id);
      if (existing) return existing;
      const job = callGetPageImage({workspaceId, relPath:selectedPath, page}).then(res => {
        const uri = "data:" + res.mimeType + ";base64," + res.base64;
        pageCacheRef.current.set(id, uri);
        if (pageCacheRef.current.size > 32) {
          const oldest = pageCacheRef.current.keys().next().value;
          if (oldest) pageCacheRef.current.delete(oldest);
        }
        return uri;
      }).finally(() => pending.delete(id));
      pending.set(id, job);
      return job;
    };
    const load = async (attempt: number) => {
      try {
        const uri = await fetchSlide(currentPage);
        if (cancelled) return;
        setSlideshowImgCache({[key(currentPage)]: uri});
        for (const pg of nearby) {
          if (cancelled) break;
          await fetchSlide(pg).catch(() => undefined);
        }
      } catch {
        if (cancelled) return;
        setSlideError(key(currentPage));
        if (attempt < 3) timer = setTimeout(() => void load(attempt+1), [800,2000,4500][attempt]);
      }
    };
    void load(0);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [slideshowMode, detail?.version, detail?.pages.length, selectedPath, currentPage, workspaceId, callGetPageImage, slideRetry]);

  useEffect(() => {
    if (tab !== "pages") setLandscapeMode(false);
  }, [tab]);

  useEffect(() => {
    if (!parts.length) { setInlineDocCompose(null); setManaging(false); }
  }, [parts.length]);

  useEffect(() => {
    if (!recentSentBanner) return;
    const timer = setTimeout(() => setRecentSentBanner(null), 8000);
    return () => clearTimeout(timer);
  }, [recentSentBanner]);

  useEffect(() => {
    if (!canUseHtmlFrame) setPageSelection(null);
  }, [canUseHtmlFrame, currentPage]);

  // Load current page PNG for legacy non-HtmlFrame RN fallback (HtmlFrame uses continuous on-demand loading)
  useEffect(() => {
    if (canUseHtmlFrame) return;
    if (!detail || !selectedPath || detail.pages.length === 0) {
      setPageDataUri(null);
      return;
    }
    if (tab !== "pages") return;

    const cacheKey = `${selectedPath}:${detail.version}:${currentPage}`;
    const cached = pageCacheRef.current.get(cacheKey);
    if (cached) {
      setPageDataUri(cached);
      setPageLoading(false);
    } else {
      let cancelled = false;
      setPageLoading(true);
      void callGetPageImage({ workspaceId, relPath: selectedPath, page: currentPage })
        .then((res) => {
          const uri = `data:${res.mimeType};base64,${res.base64}`;
          pageCacheRef.current.set(cacheKey, uri);
          if (pageCacheRef.current.size > 24) {
            const firstKey = pageCacheRef.current.keys().next().value;
            if (firstKey) pageCacheRef.current.delete(firstKey);
          }
          if (!cancelled) setPageDataUri(uri);
        })
        .catch((err) => {
          if (!cancelled)
            notify(
              t("mobile.pageLoadFail", { error: err instanceof Error ? err.message : String(err) }),
              "error",
            );
        })
        .finally(() => {
          if (!cancelled) setPageLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    // Prefetch next page quietly
    const nextPage = currentPage + 1;
    if (nextPage <= detail.pages.length) {
      const nextKey = `${selectedPath}:${detail.version}:${nextPage}`;
      if (!pageCacheRef.current.has(nextKey)) {
        void callGetPageImage({ workspaceId, relPath: selectedPath, page: nextPage })
          .then((res) => {
            pageCacheRef.current.set(nextKey, `data:${res.mimeType};base64,${res.base64}`);
          })
          .catch(() => {});
      }
    }
    return undefined;
  }, [tab, detail?.version, detail?.pages.length, selectedPath, currentPage, workspaceId, callGetPageImage, notify]);

  const currentPageMeta = useMemo(
    () => detail?.pages.find((p) => p.page === currentPage) ?? null,
    [detail, currentPage],
  );

  const pendingFiles = useMemo(() => pendingNoteFileCount(detail?.annotations ?? []), [detail]);
  const openFeedbackCount = useMemo(() => {
    if (!detail) return 0;
    return (
      detail.annotations.filter(a => a.status === "open").length +
      detail.nativeComments.filter((c) => !c.resolved && selectedNativeIds.includes(c.id)).length +
      detail.userEdits.filter((e) => !e.acknowledged && selectedEditIds.includes(e.id)).length
    );
  }, [detail, selectedNativeIds, selectedEditIds]);

  const blockPageMap = useMemo(() => buildBlockPageIndex(detail?.pages ?? []), [detail]);

  const pinsByPage = useMemo(() => {
    const map = new Map<number, MobilePagePinItem[]>();
    const pages = detail?.pages ?? [];
    const boxesByPage = new Map(pages.map((p) => [p.page, p.boxes]));
    for (const a of markerParts) {
      const livePage = resolveAnnotationPage(a, pages);
      if (livePage === null) continue;
      const proj = projectAnnotationOnPage(a, boxesByPage.get(livePage) ?? []);
      if (!proj) continue;
      const list = map.get(livePage) ?? [];
      list.push({
        id: a.id, number: a.number, x: proj.x, y: proj.y, w: proj.w, h: proj.h, status: a.status,
        paragraph: a.paragraphLocation?.rect,
        textBox: !!a.blockId && !!proj.w && !!proj.h && isWordExt(detail?.ext ?? "") && !a.coordSpace,
      });
      map.set(livePage, list);
    }
    markedAreas.forEach((r,i) => {
      const list = map.get(r.page) ?? [];
      list.push({ id:"selected-"+i,number:i+1,status:"selected",x:r.x,y:r.y,w:r.w,h:r.h });
      map.set(r.page,list);
    });
    return map;
  }, [markerParts,detail?.pages,detail?.ext,markedAreas]);

  const pageAnns: Annotation[] = useMemo(
    () =>
      markerParts.filter(
        (a) => resolveAnnotationPage(a, detail?.pages ?? []) === currentPage,
      ),
    [markerParts, detail?.pages, currentPage],
  );

  // Word native remarks anchored to paragraphs across ALL pages (clickable "评" chips on every page!)
  const { commentsByPage, allCommentsByBlockId } = useMemo(() => {
    const byPage = new Map<number, Array<{ marker: MobilePageCommentMarker; comments: NativeComment[]; blockId: string }>>();
    const byBlock = new Map<string, NativeComment[]>();
    if (!detail) return { commentsByPage: byPage, allCommentsByBlockId: byBlock };
    for (const c of detail.nativeComments) {
      if (c.resolved || !c.blockId) continue;
      const arr = byBlock.get(c.blockId) ?? [];
      arr.push(c);
      byBlock.set(c.blockId, arr);
    }
    for (const [blockId, list] of byBlock) {
      const loc = blockPageMap.get(blockId);
      if (!loc) continue;
      const pageList = byPage.get(loc.page) ?? [];
      pageList.push({
        blockId,
        comments: list,
        marker: {
          id: blockId,
          x: Math.min(0.985, Math.max(0.14, loc.rect.x + loc.rect.w + 0.02)),
          y: Math.max(0.03, Math.min(0.97, loc.rect.y + loc.rect.h / 2)),
          count: list.length,
          isAi: list.some((c) => isAiNativeComment(c.text)),
        },
      });
      byPage.set(loc.page, pageList);
    }
    return { commentsByPage: byPage, allCommentsByBlockId: byBlock };
  }, [detail, blockPageMap]);

  const pageCommentGroups = useMemo(
    () => commentsByPage.get(currentPage) ?? [],
    [commentsByPage, currentPage],
  );

  const pageSummaries = useMemo<MobilePageSummaryItem[]>(() => {
    if (!detail) return [];
    return detail.pages.map((p) => ({
      page: p.page,
      aspectRatio: p.height > 0 ? p.width / p.height : 595 / 842,
      pins: pinsByPage.get(p.page) ?? [],
      comments: (commentsByPage.get(p.page) ?? []).map((g) => g.marker),
    }));
  }, [detail, pinsByPage, commentsByPage]);

  const aspectRatio =
    currentPageMeta && currentPageMeta.height > 0
      ? currentPageMeta.width / currentPageMeta.height
      : 595 / 842;

  const pageGutter = layout.compact ? 4 : 14;
  const basePageWidth = Math.max(240, windowDims.width - pageGutter * 2);
  const renderedPageWidth = Math.round(basePageWidth * zoom);
  const renderedPageHeight = Math.round(renderedPageWidth / aspectRatio);

  const handlePageSingleTap = useCallback(
    (pt: NativeTapPoint) => {
      if (!detail || !currentPageMeta) return;
      if (Date.now() - pinTappedAtRef.current < 400) return;

      // Visual & interactive media (HTML, PPT, images): casual taps browse without popping Word rewrite bars
      if (isVisualMediaExt(detail.ext) && !pinMode) {
        setPageSelection(null);
        return;
      }

      const hit = hitTestPageBoxes(currentPageMeta.boxes, pt.nx, pt.ny);

      if (pinMode) {
        const block = hit?.blockId ? detail.blocks.find((b) => b.id === hit.blockId) : null;
        openDraftPin({
          page: currentPage,
          x: pt.nx,
          y: pt.ny,
          coordSpace: isWordExt(detail.ext) ? "viewport" : undefined,
          blockId: hit?.blockId ?? null,
          quote: block?.text || hit?.box.text || "",
        });
        return;
      }

      if (!hit) {
        setPageSelection((prev) => {
          if (prev) return null;
          if (currentPageMeta.boxes.length === 0) {
            notify(t("mobile.noTextLayer"), "info");
          }
          return null;
        });
        return;
      }

      const block = hit.blockId ? detail.blocks.find((b) => b.id === hit.blockId) : null;
      const quote = (block?.text || hit.boxes.map((b) => b.text).join(" ")).trim();
      setPageSelection({
        page: currentPage,
        x: pt.nx,
        y: pt.ny,
        blockIds: hit.blockId ? [hit.blockId] : [],
        boxes: hit.boxes,
        quote,
      });
    },
    [detail, currentPageMeta, pinMode, currentPage, notify, t],
  );

  const expandPageSelectionNext = useCallback(() => {
    if (!detail || !pageSelection || pageSelection.blockIds.length === 0) return;
    const selPageMeta = detail.pages.find((p) => p.page === pageSelection.page) ?? currentPageMeta;
    if (!selPageMeta) return;
    const lastId = pageSelection.blockIds[pageSelection.blockIds.length - 1]!;
    const nextId = findNextPageBlockId(selPageMeta.boxes, lastId);
    if (!nextId || pageSelection.blockIds.includes(nextId)) {
      notify(t("mobile.noMoreBlocks"));
      return;
    }
    const nextBlockIds = [...pageSelection.blockIds, nextId];
    const nextBoxes = selPageMeta.boxes.filter((b) => b.blockId && nextBlockIds.includes(b.blockId));
    const quoteParts = nextBlockIds
      .map((id) => detail.blocks.find((b) => b.id === id)?.text.trim())
      .filter((t): t is string => Boolean(t));
    const nextSel = {
      ...pageSelection,
      blockIds: nextBlockIds,
      boxes: nextBoxes.length > 0 ? nextBoxes : pageSelection.boxes,
      selectedText: undefined,
      isFree: false,
      quote: quoteParts.join("\n"),
    };
    setPageSelection(nextSel);
    if (canUseHtmlFrame && pageFrameReadyRef.current) {
      pageFrameRef.current?.postMessage({
        type: "set-highlight",
        page: pageSelection.page,
        blockIds: nextBlockIds,
        boxes: nextSel.boxes,
      } satisfies MobilePageHostMessage);
    }
  }, [detail, currentPageMeta, pageSelection, notify, canUseHtmlFrame]);

  const frameTheme = useMemo<MobileFrameTheme>(
    () => ({
      surface0: colors.surface0,
      surface1: colors.surface1,
      surface2: colors.surface2,
      foreground: colors.foreground,
      foregroundMuted: colors.foregroundMuted,
      border: colors.border,
      accent: colors.accent,
      accentForeground: colors.accentForeground,
      statusSuccess: colors.statusSuccess,
      statusWarning: colors.statusWarning,
      statusDanger: colors.statusDanger,
    }),
    [
      colors.surface0,
      colors.surface1,
      colors.surface2,
      colors.foreground,
      colors.foregroundMuted,
      colors.border,
      colors.accent,
      colors.accentForeground,
      colors.statusSuccess,
      colors.statusWarning,
      colors.statusDanger,
    ],
  );

  const pageFrameHtml = useMemo(() => buildMobilePageFrameHtml(frameTheme, locale), [frameTheme, locale]);

  const postToPageFrame = useCallback((msg: MobilePageHostMessage) => {
    try {
      pageFrameRef.current?.postMessage(msg);
    } catch {
      // Ignore transient frame post failures
    }
  }, []);

  const loadAndPushPage = useCallback(
    (pageNum: number) => {
      if (!detail || !selectedPath || !pageFrameReadyRef.current) return;
      const pageMeta = detail.pages.find((p) => p.page === pageNum);
      if (!pageMeta) return;
      const docKey = `${selectedPath}:${detail.version}`;
      const cacheKey = `${docKey}:${pageNum}`;
      const cached = pageCacheRef.current.get(cacheKey);
      if (cached) {
        postToPageFrame({
          type: "page-content",
          page: pageNum,
          imageUri: cached,
          boxes: pageMeta.boxes,
        });
        return;
      }
      if (inflightPageLoadsRef.current.has(cacheKey)) return;
      inflightPageLoadsRef.current.add(cacheKey);
      void callGetPageImage({ workspaceId, relPath: selectedPath, page: pageNum })
        .then((res) => {
          const uri = `data:${res.mimeType};base64,${res.base64}`;
          pageCacheRef.current.set(cacheKey, uri);
          if (pageCacheRef.current.size > 32) {
            const firstKey = pageCacheRef.current.keys().next().value;
            if (firstKey) pageCacheRef.current.delete(firstKey);
          }
          if (pageFrameReadyRef.current && initializedDocKeyRef.current === docKey) {
            postToPageFrame({
              type: "page-content",
              page: pageNum,
              imageUri: uri,
              boxes: pageMeta.boxes,
            });
          }
        })
        .catch((err) => {
          if (pageFrameReadyRef.current && initializedDocKeyRef.current === docKey) {
            postToPageFrame({
              type: "page-content",
              page: pageNum,
              imageUri: null,
              errorText: t("mobile.pageNumLoadFail", {
                page: pageNum,
                error: err instanceof Error ? err.message : String(err),
              }),
            });
          }
        })
        .finally(() => {
          inflightPageLoadsRef.current.delete(cacheKey);
        });
    },
    [detail, selectedPath, workspaceId, callGetPageImage, postToPageFrame],
  );

  const loadAndPushPageRef = useRef(loadAndPushPage);
  loadAndPushPageRef.current = loadAndPushPage;

  const initPagesInFrame = useCallback(
    (centerOnZoom = false) => {
      if (!detail || !selectedPath || !pageFrameReadyRef.current) return;
      const docKey = `${selectedPath}:${detail.version}`;
      initializedDocKeyRef.current = docKey;
      const visualMode = isVisualMediaExt(detail.ext);
      const pendingPos =
        pendingRestorePosRef.current && pendingRestorePosRef.current.relPath === selectedPath
          ? pendingRestorePosRef.current
          : null;
      const initialScrollRatio = pendingPos?.scrollRatio;
      if (pendingPos) pendingRestorePosRef.current = null;
      postToPageFrame({
        type: "init-pages",
        docKey,
        pages: pageSummaries,
        initialPage: currentPageRef.current,
        ...(typeof initialScrollRatio === "number" && initialScrollRatio > 0.004 ? { initialScrollRatio } : {}),
        zoom,
        centerOnZoom,
        pinMode,
        boxMode: visualMode ? boxMode : false,
        visualMode,
        highlightPage: pageSelection && !pageSelection.isFree ? pageSelection.page : 0,
        highlightBlockIds: pageSelection && !pageSelection.isFree ? pageSelection.blockIds : [],
        highlightBoxes: pageSelection && !pageSelection.isFree ? pageSelection.boxes : [],
      });
    },
    [detail, selectedPath, pageSummaries, zoom, pinMode, boxMode, pageSelection, postToPageFrame],
  );

  const initPagesInFrameRef = useRef(initPagesInFrame);
  initPagesInFrameRef.current = initPagesInFrame;

  const jumpToPage = useCallback(
    (targetPage: number, openPagesTab = false, pin?: { x: number; y: number }) => {
      const total = Math.max(1, detail?.pages.length ?? 1);
      const clamped = Math.max(1, Math.min(total, targetPage));
      currentPageRef.current = clamped;
      setCurrentPage(clamped);
      setPageDraft(String(clamped));
      if (openPagesTab) {
        setTab("pages");
      }
      if (canUseHtmlFrame && pageFrameReadyRef.current) {
        const doScroll = () => postToPageFrame({ type: "scroll-to-page", page: clamped, pin });
        if (openPagesTab && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(doScroll);
        } else {
          doScroll();
        }
      }
      scheduleSaveWorkspaceSession();
    },
    [detail?.pages.length, canUseHtmlFrame, postToPageFrame, scheduleSaveWorkspaceSession],
  );

  useEffect(() => {
    if (!canUseHtmlFrame || !pageFrameReadyRef.current || !detail || !selectedPath) {
      return;
    }
    const docKey = `${selectedPath}:${detail.version}`;
    if (initializedDocKeyRef.current !== docKey) {
      initPagesInFrameRef.current(zoom > 1.02);
      return;
    }
    const visualMode = isVisualMediaExt(detail.ext);
    postToPageFrame({
      type: "update-overlays",
      pages: pageSummaries.map((p) => ({ page: p.page, pins: p.pins, comments: p.comments })),
      pinMode,
      visualMode,
    });
  }, [canUseHtmlFrame, detail, selectedPath, pageSummaries, pinMode, postToPageFrame]);

  const selectObjectAt = useCallback((page: number,x:number,y:number) => {
    if (dispatchBusy.current) return;
    const doc = detailRef.current;
    if (!doc || !isSlideExt(doc.ext)) return;
    const boxes = doc.pages.find(p => p.page === page)?.boxes ?? [];
    const obj = pickObject(boxes, x, y);
    setBoxMode(false);
    if (!slideshowModeRef.current) postToPageFrame({ type: "set-box-mode", boxMode: false });
    if (!obj) { notify(t("review.pickFailed"), "info"); return; }
    const pictures = [...new Set(boxes.filter(b => b.elementKind === "picture").map(b => b.elementId))];
    const label = obj.elementKind === "picture"
      ? t("review.pic", { n: pictures.indexOf(obj.elementId) + 1 })
      : t("review.area");
    setPageSelection(objectSelection(page,obj,label));
    setHasCropBox(false);
    setRecentSentBanner(null);
    setInlineDocCompose(null);
    setResolving(false);
  },[t,notify,postToPageFrame]);

  const handlePageFrameMessage = useCallback(
    (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const ev = raw as MobilePageFrameEvent;
      if ((inlineDocCompose || draftPin || dispatchBusy.current) &&
        ["tap-page","free-selection","clear-selection","box-select","picked-point","pin-drop"].includes(ev.type)) return;
      if (ev.type === "ready") {
        pageFrameReadyRef.current = true;
        initPagesInFrameRef.current(zoom > 1.02);
        return;
      }
      if (ev.type === "visible-pages") {
        let changed = false;
        if (typeof ev.currentPage === "number" && ev.currentPage >= 1 && ev.currentPage !== currentPageRef.current) {
          currentPageRef.current = ev.currentPage;
          setCurrentPage(ev.currentPage);
          changed = true;
        }
        if (typeof ev.scrollRatio === "number" && Number.isFinite(ev.scrollRatio)) {
          if (Math.abs(ev.scrollRatio - scrollRatioRef.current) > 0.01) changed = true;
          scrollRatioRef.current = ev.scrollRatio;
        }
        if (changed) scheduleSaveWorkspaceSession();
        if (Array.isArray(ev.needPages)) {
          for (const pg of ev.needPages) {
            if (typeof pg === "number" && pg >= 1) {
              loadAndPushPageRef.current(pg);
            }
          }
        }
        return;
      }
      if (ev.type === "zoom-change" && typeof ev.zoom === "number" && Number.isFinite(ev.zoom)) {
        zoomRef.current = ev.zoom;
        setZoom(ev.zoom);
        scheduleSaveWorkspaceSession();
        return;
      }
      if (ev.type === "viewport-changed") {
        if (!dispatchBusy.current && boxModeRef.current && hasCropBoxRef.current && canUseHtmlFrame && pageFrameReadyRef.current) {
          setResolving(true);
          const r = viewportCropRectRef.current;
          postToPageFrame({
            type: "resolve-viewport-box", requestId: ++frameRequest.current,
            left: r.x,
            top: r.y,
            width: r.w,
            height: r.h,
          });
        }
        return;
      }
      if (ev.type === "pin-tap") {
        const tapped = ev.id ? detailRef.current?.annotations.find((a) => a.id === ev.id) : null;
        if (tapped) {
          openEditAnnotation(tapped);
        } else {
          setTab("feedback");
        }
        return;
      }
      if (ev.type === "comment-tap") {
        const list = allCommentsByBlockId.get(ev.id);
        if (list && list.length > 0) {
          setInspectComments(list);
        }
        return;
      }
      if (ev.type === "clear-selection") {
        setPageSelection((prev) => (prev?.isFree ? null : prev));
        return;
      }
      if (ev.type === "pin-drop") {
        const targetPage = ev.page || currentPageRef.current;
        const pageMeta = detail?.pages.find((p) => p.page === targetPage) ?? currentPageMeta;
        const hit = pageMeta ? hitTestPageBoxes(pageMeta.boxes, ev.nx, ev.ny) : null;
        const bid = ev.blockId ?? hit?.blockId ?? null;
        const block = bid ? detail?.blocks.find((b) => b.id === bid) : null;
        openDraftPin({
          page: targetPage,
          x: ev.nx,
          y: ev.ny,
          coordSpace: detail && isWordExt(detail.ext) ? "viewport" : undefined,
          blockId: bid,
          quote: block?.text || hit?.box.text || "",
        });
        return;
      }
      if (ev.type === "free-selection") {
        const cleanSel = (ev.selectedText ?? "").trim();
        if (!cleanSel) return;
        const targetPage = ev.page || currentPageRef.current;
        const ids = Array.isArray(ev.blockIds) ? ev.blockIds : [];
        const paraParts = ids
          .map((id) => detail?.blocks.find((b) => b.id === id)?.text.trim())
          .filter((t): t is string => Boolean(t));
        const boxes = detail?.pages.find(p => p.page === targetPage)?.boxes ?? [];
        setPageSelection({
          page: targetPage,
          x: ev.nx,
          y: ev.ny,
          blockIds: ids,
          boxes: boxes.filter(b => b.blockId && ids.includes(b.blockId)),
          selectedText: cleanSel,
          quote: paraParts.length > 0 ? paraParts.join("\n") : cleanSel,
          isFree: true,
        });
        return;
      }
      if (ev.type === "picked-point" || ev.type === "box-select" || ev.type === "empty-box") {
        if ((ev.docKey && ev.docKey !== initializedDocKeyRef.current) ||
            (ev.requestId !== undefined && ev.requestId !== frameRequest.current) || dispatchBusy.current) return;
        setResolving(false);
        if (ev.type === "empty-box") {
          setPageSelection(null);
          setHasCropBox(false);
          setBoxMode(false);
          postToPageFrame({ type: "set-box-mode", boxMode: false });
          notify(t("review.pickFailed"), "info");
          return;
        }
        if (ev.type === "picked-point") { selectObjectAt(ev.page,ev.x,ev.y); return; }
      }
      if (ev.type === "box-select") {
        const targetPage = ev.page || currentPageRef.current;
        if (!detail) return;
        const bx = Math.max(0, Math.min(0.99, Number(ev.x) || 0));
        const by = Math.max(0, Math.min(0.99, Number(ev.y) || 0));
        const bw = Math.max(0.01, Math.min(1 - bx, Number(ev.w) || 0.05));
        const bh = Math.max(0.01, Math.min(1 - by, Number(ev.h) || 0.05));
        const pageMeta = detail.pages.find((p) => p.page === targetPage) ?? null;
        const nativeMatch = pageMeta
          ? matchRegionToNativeElements(pageMeta.boxes, { x: bx, y: by, w: bw, h: bh })
          : null;
        const ids = Array.isArray(ev.blockIds) ? ev.blockIds.filter(Boolean) : [];
        if (ids.length === 0 && nativeMatch?.blockId) ids.push(nativeMatch.blockId);
        const paraParts = ids
          .map((id) => detail.blocks.find((b) => b.id === id)?.text.trim())
          .filter((txt): txt is string => Boolean(txt));
        const cleanSel = String(ev.selectedText ?? "").trim() || nativeMatch?.anchorText || nativeMatch?.selectorHint || "";
        const regionBox: PageBox = {
          x: bx,
          y: by,
          w: bw,
          h: bh,
          text: cleanSel,
          blockId: ids[0] ?? null,
        };
        setPageSelection({
          page: targetPage,
          x: bx,
          y: by,
          w: bw,
          h: bh,
          saveX: nativeMatch?.normRect?.x,
          saveY: nativeMatch?.normRect?.y,
          saveW: nativeMatch?.normRect?.w,
          saveH: nativeMatch?.normRect?.h,
          coordSpace: nativeMatch?.primary ? nativeMatch.coordSpace : undefined,
          anchorSelector: nativeMatch?.anchorSelector,
          anchorTargets: nativeMatch?.anchorTargets,
          anchorText: nativeMatch?.anchorText,
          timingStep: nativeMatch?.timingStep,
          selectorHint: nativeMatch?.selectorHint,
          blockIds: ids,
          boxes: [regionBox],
          selectedText: cleanSel || undefined,
          quote: paraParts.length > 0 ? paraParts.join("\n") : cleanSel,
          isFree: false,
          isRegion: true,
        });
        if (!boxModeRef.current) {
          postToPageFrame({ type: "set-highlight", page: targetPage, blockIds: [], boxes: [regionBox] });
        }
        return;
      }
      if (ev.type === "tap-page") {
        const targetPage = ev.page || currentPageRef.current;
        const pageMeta = detail?.pages.find((p) => p.page === targetPage) ?? null;
        if (!detail || !pageMeta) return;
        // Visual & interactive media (HTML, PPT, images): casual taps browse smoothly with zero popups
        if (isVisualMediaExt(detail.ext)) {
          setPageSelection(null);
          postToPageFrame({ type: "set-highlight", page: targetPage, blockIds: [], boxes: [] });
          return;
        }
        const hit = hitTestPageBoxes(pageMeta.boxes, ev.nx, ev.ny);
        if (!hit) {
          setPageSelection(null);
          postToPageFrame({ type: "set-highlight", page: targetPage, blockIds: [], boxes: [] });
          if (pageMeta.boxes.length === 0) {
            notify(t("mobile.noTextLayer"), "info");
          }
          return;
        }
        const block = hit.blockId ? detail.blocks.find((b) => b.id === hit.blockId) : null;
        const quote = (block?.text || hit.boxes.map((b) => b.text).join(" ")).trim();
        const blockIds = hit.blockId ? [hit.blockId] : [];
        setPageSelection({
          page: targetPage,
          x: ev.nx,
          y: ev.ny,
          blockIds,
          boxes: hit.boxes,
          quote,
          isFree: false,
        });
        postToPageFrame({ type: "set-highlight", page: targetPage, blockIds, boxes: hit.boxes });
      }
    },
    [detail, currentPageMeta, zoom, canUseHtmlFrame, notify, postToPageFrame, allCommentsByBlockId, selectObjectAt, inlineDocCompose, draftPin],
  );

  // Keep HtmlFrame onMessage 100% referentially stable so toggling boxMode/zoom/selection NEVER reloads WebView
  const handlePageFrameMessageRef = useRef(handlePageFrameMessage);
  handlePageFrameMessageRef.current = handlePageFrameMessage;
  const stableOnPageFrameMessage = useCallback((raw: unknown) => {
    handlePageFrameMessageRef.current(raw);
  }, []);

  const isLiveHtmlActive = Boolean(
    detail && isHtmlExt(detail.ext) && canUseHtmlFrame && liveHtmlDoc && liveHtmlDoc.relPath === detail.relPath,
  );
  const isLiveHtmlActiveRef = useRef(false);
  isLiveHtmlActiveRef.current = isLiveHtmlActive;

  useEffect(() => {
    if (isLiveHtmlActive) {
      pageFrameReadyRef.current = false;
      initializedDocKeyRef.current = "";
    }
  }, [isLiveHtmlActive]);

  const liveHtmlCsp = useMemo(() => {
    if (!liveHtmlDoc) return undefined;
    const rd = liveHtmlDoc.resourceDomains;
    const cd = liveHtmlDoc.connectDomains;
    if (rd.length === 0 && cd.length === 0) return undefined;
    return {
      ...(rd.length > 0 ? { resourceDomains: rd } : {}),
      ...(cd.length > 0 ? { connectDomains: cd } : {}),
    };
  }, [liveHtmlDoc]);

  const postToLiveHtml = useCallback((msg: Record<string, unknown>) => {
    try {
      liveHtmlFrameRef.current?.postMessage({ source: "dark-doc-editor-paseo", ...msg });
    } catch {
      // ignore postMessage before WebView mounts
    }
  }, []);

  const liveHtmlMarkers = useMemo(() => {
    if (!detail || !isLiveHtmlActive) return [];
    const saved = markerParts.map((a) => ({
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
    return [...saved, ...markedAreas.map((r,i) => ({
      ...r, ...r.binding, anchorTargets:r.ids, status:"selected", id:"selected-"+i,number:i+1,
    }))];
  }, [detail,markerParts,markedAreas,isLiveHtmlActive]);

  const liveHtmlMarkersRef = useRef(liveHtmlMarkers);
  liveHtmlMarkersRef.current = liveHtmlMarkers;

  useEffect(() => {
    if (!isLiveHtmlActive) return;
    postToLiveHtml({ type: "set-markers", markers: liveHtmlMarkers });
  }, [isLiveHtmlActive, liveHtmlMarkers, postToLiveHtml]);

  const finishLiveDraw = useRef<(result: { rect: ViewportCropRect } | { corner: ViewportPoint }) => void>(() => {});
  const handleLiveHtmlMessage = useCallback(
    (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const ev = raw as Record<string, unknown>;
      if (ev.source !== "dark-doc-editor-mobile-html") return;
      if (ev.type === "touch-draw-start" || ev.type === "touch-draw-end") {
        const allowed = isLiveHtmlActiveRef.current && !boxModeRef.current && !hasCropBoxRef.current &&
          !inlineDocCompose && !draftPin && !dispatchBusy.current;
        if (ev.type === "touch-draw-start") {
          if (allowed) {
            liveDrawing.current = true;
            setGestureActive(true);
          }
          return;
        }
        if (!liveDrawing.current) return;
        liveDrawing.current = false;
        setGestureActive(false);
        if (!allowed) return;
        if (ev.armNext === true && ev.rect === null) {
          const x = ev.startX, y = ev.startY;
          if (typeof x === "number" && x >= 0 && x <= 1 && typeof y === "number" && y >= 0 && y <= 1) {
            finishLiveDraw.current({ corner: { x, y } });
          }
          return;
        }
        if (!ev.rect || typeof ev.rect !== "object") return;
        const { x, y, w, h } = ev.rect as ViewportCropRect;
        if (![x,y,w,h].every(Number.isFinite) || x < 0 || y < 0 || w < 0 || h < 0 ||
            x + w > 1.00001 || y + h > 1.00001 || (!w && !h)) return;
        finishLiveDraw.current({ rect: fitDrawRect(x, y, w, h) });
        return;
      }
      if (ev.type === "selection-preview") { visualCache.receive(ev); return; }
      if ((inlineDocCompose || draftPin || dispatchBusy.current) &&
        (ev.type === "free-selection" || ev.type === "clear-selection" || ev.type === "picked-object" || ev.type === "region-info")) return;
      if (ev.type === "ready") {
        postToLiveHtml({ type: "set-markers", markers: liveHtmlMarkersRef.current });
        const pending = pendingRestorePosRef.current;
        if (pending && pending.relPath === selectedPathRef.current) {
          pendingRestorePosRef.current = null;
          if (pending.htmlHash || (pending.scrollRatio && pending.scrollRatio > 0.002) || (pending.scrollTop && pending.scrollTop > 0)) {
            postToLiveHtml({
              type: "restore-position",
              ...(pending.htmlHash ? { hash: pending.htmlHash } : {}),
              ...(typeof pending.scrollRatio === "number" ? { scrollRatio: pending.scrollRatio } : {}),
              ...(typeof pending.scrollTop === "number" ? { scrollTop: pending.scrollTop } : {}),
            });
          }
        }
        return;
      }
      if (ev.type === "pin-tap") {
        const tapped = ev.id ? detailRef.current?.annotations.find((a) => a.id === ev.id) : null;
        if (tapped) {
          openEditAnnotation(tapped);
        } else {
          setTab("feedback");
        }
        return;
      }
      if (ev.type === "position-change") {
        let changed = false;
        if (typeof ev.scrollRatio === "number" && Number.isFinite(ev.scrollRatio)) {
          if (Math.abs(ev.scrollRatio - scrollRatioRef.current) > 0.008) changed = true;
          scrollRatioRef.current = ev.scrollRatio;
        }
        if (typeof ev.scrollTop === "number" && Number.isFinite(ev.scrollTop)) {
          if (Math.abs(ev.scrollTop - scrollTopRef.current) > 8) changed = true;
          scrollTopRef.current = ev.scrollTop;
        }
        if (typeof ev.hash === "string") {
          const nextH = ev.hash.trim();
          if (nextH !== htmlHashRef.current) changed = true;
          htmlHashRef.current = nextH;
        }
        if (changed) scheduleSaveWorkspaceSession();
        return;
      }
      if (ev.type === "region-info" || ev.type === "picked-object") {
        const reqId = typeof ev.requestId === "string" ? ev.requestId : "";
        if (dispatchBusy.current || (reqId && reqId !== String(liveHtmlReqSeqRef.current))) return;
        setResolving(false);
        const text = typeof ev.text === "string" ? ev.text.trim() : "";
        const selectorHint = typeof ev.selectorHint === "string" ? ev.selectorHint.trim() : "";
        const quote = selectorHint ? (text ? `${text}\n[${selectorHint}]` : `[${selectorHint}]`) : text;
        const coordSpace =
          ev.coordSpace === "stage" || ev.coordSpace === "element" || ev.coordSpace === "element_box" || ev.coordSpace === "viewport"
            ? ev.coordSpace
            : undefined;
        const anchorSelector = typeof ev.anchorSelector === "string" && ev.anchorSelector.trim() ? ev.anchorSelector.trim() : undefined;
        const anchorTargets = Array.isArray(ev.anchorTargets)
          ? ev.anchorTargets.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 8)
          : undefined;
        const anchorText = typeof ev.anchorText === "string" && ev.anchorText.trim() ? ev.anchorText.trim() : undefined;
        const evHash = typeof ev.htmlHash === "string" && ev.htmlHash.trim() ? ev.htmlHash.trim() : undefined;
        const evPageSig = typeof ev.htmlPageSig === "string" && ev.htmlPageSig.trim() ? ev.htmlPageSig.trim() : undefined;
        const evSr = typeof ev.scrollRatio === "number" && Number.isFinite(ev.scrollRatio) ? ev.scrollRatio : undefined;
        if (evHash) htmlHashRef.current = evHash;
        if (evSr !== undefined) scrollRatioRef.current = evSr;
        const nr = ev.normRect && typeof ev.normRect === "object" ? (ev.normRect as Record<string, unknown>) : null;
        const saveX = nr && typeof nr.x === "number" && Number.isFinite(nr.x) ? nr.x : undefined;
        const saveY = nr && typeof nr.y === "number" && Number.isFinite(nr.y) ? nr.y : undefined;
        const saveW = nr && typeof nr.w === "number" && Number.isFinite(nr.w) && nr.w > 0.005 ? nr.w : undefined;
        const saveH = nr && typeof nr.h === "number" && Number.isFinite(nr.h) && nr.h > 0.005 ? nr.h : undefined;
        if (ev.type === "picked-object") {
          setBoxMode(false);
          if (!anchorSelector) { notify(t("review.pickFailed"), "info"); return; }
          const x=Number(ev.left), y=Number(ev.top), w=Number(ev.width), h=Number(ev.height);
          if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return;
          setPageSelection({page:1,x,y,w,h,capture:liveCapture(ev.capture),saveX,saveY,saveW,saveH,coordSpace,anchorSelector,anchorTargets,anchorText,
            selectorHint,htmlHash:evHash,htmlPageSig:evPageSig,scrollRatio:evSr,blockIds:[],boxes:[],
            quote:text || selectorHint,selectedText:text,isRegion:true});
          setHasCropBox(false);
          return;
        }
        setPageSelection((prev) => {
          if (!prev || !prev.isRegion) return prev;
          return {
            ...prev,
            capture: liveCapture(ev.capture),
            selectedText: text || prev.selectedText,
            quote: quote || prev.quote,
            saveX: saveX ?? prev.saveX,
            saveY: saveY ?? prev.saveY,
            saveW: saveW ?? prev.saveW,
            saveH: saveH ?? prev.saveH,
            coordSpace: coordSpace ?? prev.coordSpace,
            anchorSelector: anchorSelector ?? prev.anchorSelector,
            anchorTargets: anchorTargets && anchorTargets.length > 0 ? anchorTargets : prev.anchorTargets,
            anchorText: anchorText ?? prev.anchorText,
            selectorHint: selectorHint || prev.selectorHint,
            htmlHash: evHash ?? prev.htmlHash,
            htmlPageSig: evPageSig ?? prev.htmlPageSig,
            scrollRatio: evSr ?? prev.scrollRatio,
          };
        });
        return;
      }
      if (ev.type === "free-selection") {
        if (boxModeRef.current || hasCropBoxRef.current) return;
        const selectedText = typeof ev.selectedText === "string" ? ev.selectedText.trim() : "";
        if (selectedText.length < 2) return;
        const paragraphText = typeof ev.paragraphText === "string" ? ev.paragraphText.trim() : "";
        const selectorHint = typeof ev.selectorHint === "string" ? ev.selectorHint.trim() : "";
        const baseQuote = paragraphText || selectedText;
        const quote = selectorHint ? `${baseQuote}\n[${selectorHint}]` : baseQuote;
        const normSel = selectedText.replace(/\s+/g, "").toLowerCase();
        const matchedBlock =
          normSel.length >= 4 && detail
            ? detail.blocks.find((b) => {
                const nt = b.text.replace(/\s+/g, "").toLowerCase();
                return nt.length > 0 && (nt.includes(normSel) || normSel.includes(nt));
              })
            : undefined;
        const sx = typeof ev.x === "number" && Number.isFinite(ev.x) ? ev.x : 0.5;
        const sy = typeof ev.y === "number" && Number.isFinite(ev.y) ? ev.y : 0.5;
        const sw = typeof ev.w === "number" && Number.isFinite(ev.w) && ev.w > 0.005 ? ev.w : undefined;
        const sh = typeof ev.h === "number" && Number.isFinite(ev.h) && ev.h > 0.005 ? ev.h : undefined;
        const coordSpace =
          ev.coordSpace === "stage" || ev.coordSpace === "element" || ev.coordSpace === "element_box" || ev.coordSpace === "viewport"
            ? ev.coordSpace
            : undefined;
        const anchorSelector = typeof ev.anchorSelector === "string" && ev.anchorSelector.trim() ? ev.anchorSelector.trim() : undefined;
        const anchorTargets = Array.isArray(ev.anchorTargets)
          ? ev.anchorTargets.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 8)
          : undefined;
        const anchorText = typeof ev.anchorText === "string" && ev.anchorText.trim() ? ev.anchorText.trim() : undefined;
        const evHash = typeof ev.htmlHash === "string" && ev.htmlHash.trim() ? ev.htmlHash.trim() : undefined;
        const evPageSig = typeof ev.htmlPageSig === "string" && ev.htmlPageSig.trim() ? ev.htmlPageSig.trim() : undefined;
        const evSr = typeof ev.scrollRatio === "number" && Number.isFinite(ev.scrollRatio) ? ev.scrollRatio : undefined;
        if (evHash) htmlHashRef.current = evHash;
        if (evSr !== undefined) scrollRatioRef.current = evSr;
        setRecentSentBanner(null);
        setPageSelection({
          page: 1,
          x: sx,
          y: sy,
          w: sw,
          h: sh,
          saveX: sx,
          saveY: sy,
          saveW: sw,
          saveH: sh,
          coordSpace,
          anchorSelector,
          anchorTargets: anchorTargets && anchorTargets.length > 0 ? anchorTargets : undefined,
          anchorText,
          selectorHint: selectorHint || undefined,
          htmlHash: evHash,
          htmlPageSig: evPageSig,
          scrollRatio: evSr,
          blockIds: matchedBlock ? [matchedBlock.id] : [],
          boxes: [],
          selectedText,
          quote,
          isFree: true,
          isRegion: false,
        });
        return;
      }
      if (ev.type === "clear-selection") {
        setPageSelection((prev) => (prev?.isFree ? null : prev));
      }
    },
    [detail, postToLiveHtml, scheduleSaveWorkspaceSession, inlineDocCompose, draftPin, notify, t, visualCache],
  );

  const handleLiveHtmlMessageRef = useRef(handleLiveHtmlMessage);
  handleLiveHtmlMessageRef.current = handleLiveHtmlMessage;
  const stableOnLiveHtmlMessage = useCallback((raw: unknown) => {
    handleLiveHtmlMessageRef.current(raw);
  }, []);

  const handleLiveHtmlFrameError = useCallback((_ev: HtmlFrameErrorEvent) => {
    // Do NOT kill live interactive HTML on optional external CSP / script notices!
  }, []);

  const onObjectPress = useCallback((rx:number,ry:number) => {
    if (dispatchBusy.current) return;
    if (isLiveHtmlActiveRef.current) {
      setResolving(true);
      postToLiveHtml({type:"pick-object",rx,ry,requestId:String(++liveHtmlReqSeqRef.current)});
    } else if (slideshowModeRef.current) selectObjectAt(currentPageRef.current,rx,ry);
    else if (detailRef.current && isSlideExt(detailRef.current.ext) && pageFrameReadyRef.current) {
      setResolving(true);
      postToPageFrame({type:"pick-point",rx,ry,requestId:++frameRequest.current});
    }
  }, [selectObjectAt,postToPageFrame,postToLiveHtml]);

  const resolveViewportCropToPage = useCallback(
    (rect: ViewportCropRect) => {
      if (slideshowModeRef.current && detailRef.current) {
        const pg = currentPageRef.current;
        const pageMeta = detailRef.current.pages.find((p) => p.page === pg) ?? null;
        const matched = pageMeta ? matchRegionToNativeElements(pageMeta.boxes, rect) : null;
        const quoteParts = pageMeta
          ? pageMeta.boxes
              .filter((b) => {
                const ix = Math.min(rect.x + rect.w, b.x + b.w) - Math.max(rect.x, b.x);
                const iy = Math.min(rect.y + rect.h, b.y + b.h) - Math.max(rect.y, b.y);
                return ix > 0 && iy > 0 && b.text.trim().length > 0;
              })
              .map((b) => b.text.trim())
              .slice(0, 6)
          : [];
        const quoteText = matched?.anchorText || quoteParts.join(" ").slice(0, 220);
        const regionBox: PageBox = {
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          text: quoteText,
          blockId: matched?.blockId ?? null,
        };
        setPageSelection({
          page: pg,
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          saveX: matched?.normRect ? matched.normRect.x : rect.x,
          saveY: matched?.normRect ? matched.normRect.y : rect.y,
          saveW: matched?.normRect ? matched.normRect.w : rect.w,
          saveH: matched?.normRect ? matched.normRect.h : rect.h,
          coordSpace: matched?.coordSpace,
          anchorSelector: matched?.anchorSelector,
          anchorTargets: matched?.anchorTargets,
          anchorText: matched?.anchorText,
          timingStep: matched?.timingStep,
          selectorHint: matched?.selectorHint,
          blockIds: matched?.blockId ? [matched.blockId] : [],
          boxes: [regionBox],
          quote: quoteText,
          selectedText: quoteText,
          isFree: false,
          isRegion: true,
        });
        return;
      }
      if (isLiveHtmlActiveRef.current) {
        setResolving(true);
        const reqId = String(++liveHtmlReqSeqRef.current);
        const regionBox: PageBox = {
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          text: "",
          blockId: null,
        };
        setPageSelection({
          page: 1,
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          blockIds: [],
          boxes: [regionBox],
          quote: "",
          selectedText: "",
          isFree: false,
          isRegion: true,
        });
        postToLiveHtml({
          type: "inspect-region",
          requestId: reqId,
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
        });
        return;
      }
      if (canUseHtmlFrame && pageFrameReadyRef.current) {
        setResolving(true);
        postToPageFrame({
          type: "resolve-viewport-box", requestId: ++frameRequest.current,
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
        });
        return;
      }
      const regionBox: PageBox = {
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        text: "",
        blockId: null,
      };
      setPageSelection({
        page: currentPageRef.current,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        blockIds: [],
        boxes: [regionBox],
        quote: "",
        isFree: false,
        isRegion: true,
      });
    },
    [canUseHtmlFrame, postToPageFrame, postToLiveHtml],
  );

  const handleHtmlFrameError = useCallback((ev: HtmlFrameErrorEvent) => {
    if (ev.type === "load" || ev.type === "csp") {
      setHtmlFrameFailed(true);
    }
  }, []);

  const { zoomTo, frameProps, outerProps, panProps, bodyProps } = useNativePinchZoom(
    zoom,
    setZoom,
    !canUseHtmlFrame && Boolean(pageDataUri),
    pageGutter,
    {
      onSingleTap: handlePageSingleTap,
      singleTapImmediate: pinMode,
    },
  );

  const applyPageZoom = useCallback(
    (nextZoom: number, center = true) => {
      if (canUseHtmlFrame && pageFrameReadyRef.current) {
        setZoom(nextZoom);
        postToPageFrame({ type: "set-zoom", zoom: nextZoom, center });
      } else {
        zoomTo(nextZoom, center);
      }
    },
    [canUseHtmlFrame, postToPageFrame, zoomTo],
  );

  const commitPageDraft = () => {
    editingPageRef.current = false;
    const trimmed = pageDraft.trim();
    if (!/^\d+$/.test(trimmed)) {
      setPageDraft(String(currentPage));
      return;
    }
    jumpToPage(Number(trimmed));
  };

  const sendPrepared = async (agent: string, result: {
    prompt: string;
    visuals?: import("../shared/types").VisualBundle;
    noteFiles?: import("../shared/types").PreparedNoteFile[];
  }) => {
    const outgoing = await visualCache.outgoing(result.prompt, result.visuals, locale, undefined, result.noteFiles);
    if (result.visuals && (selectedPathRef.current !== selectedPath ||
        detailRef.current?.version !== result.visuals.version)) throw new Error(t("review.changedSelection"));
    await sendMessageToAgent(paseo, agent, outgoing.prompt, outgoing.media);
    if (outgoing.incomplete) notify(t("review.visualMissing"), "info");
  };

  const handleSavePin = async () => {
    const cleanBody = draftPinBodyRef.current.trim();
    if (!selectedPath || !detail || detail.relPath !== selectedPath || loading || dispatchBusy.current || !draftPin || !cleanBody) return;
    dispatchBusy.current = true;
    try {
      const effectiveHash = draftPin.htmlHash || (!draftPin.regions && isLiveHtmlActive ? htmlHashRef.current || undefined : undefined);
      const effectiveSr = draftPin.scrollRatio ?? (!draftPin.regions && isLiveHtmlActive ? scrollRatioRef.current : undefined);
      const res = await callAddAnn({
        workspaceId,
        relPath: selectedPath,
        page: draftPin.page,
        x: draftPin.x,
        y: draftPin.y,
        w: draftPin.w,
        h: draftPin.h,
        ...(effectiveHash ? { htmlHash: effectiveHash } : {}),
        ...(draftPin.htmlPageSig ? { htmlPageSig: draftPin.htmlPageSig } : {}),
        ...(draftPin.coordSpace ? { coordSpace: draftPin.coordSpace } : {}),
        ...(draftPin.anchorSelector ? { anchorSelector: draftPin.anchorSelector } : {}),
        ...(draftPin.anchorTargets && draftPin.anchorTargets.length > 0 ? { anchorTargets: draftPin.anchorTargets } : {}),
        ...(draftPin.anchorText ? { anchorText: draftPin.anchorText } : {}),
        ...(typeof draftPin.timingStep === "number" ? { timingStep: draftPin.timingStep } : {}),
        ...(effectiveSr !== undefined ? { scrollRatio: effectiveSr } : {}),
        blockId: draftPin.blockId,
        regions: draftPin.regions,
        quote: draftPin.quote.slice(0,1000),
        body: cleanBody,
      });
      setDetail((prev) => (prev?.relPath === selectedPath ? { ...prev, annotations: [...prev.annotations, res.annotation] } : prev));
      setRetained([]);
      mobilePinDraftCache.delete(pinCacheKey.current);
      setDraftPin(null);
      setDraftPinRestored(false);
      resetDraftPinBody("");
      setPinMode(false);
      setBoxMode(false);
      setHasCropBox(false);
      setPageSelection(null);
      if (isLiveHtmlActive) {
        postToLiveHtml({ type: "clear-selection" });
      } else if (canUseHtmlFrame) {
        postToPageFrame({ type: "set-box-mode", boxMode: false });
        postToPageFrame({ type: "clear-selection" });
      }
      notify(t("mobile.pinAdded", { num: res.annotation.number }), "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      dispatchBusy.current = false;
    }
  };

  const dismissDraftPin = useCallback(() => {
    const curText = draftPinBodyRef.current;
    savePinDraftToCache(curText);
    setDraftPin(null);
    if (curText.trim().length > 0) {
      notify(t("mobile.draftSavedToast"), "info");
    }
  }, [notify, savePinDraftToCache, t]);

  const dismissEditAnnotation = useCallback(() => {
    if (editingAnnotation) {
      const key = `${docDraftKeyRef.current}::${editingAnnotation.id}`;
      const curText = editAnnBodyRef.current;
      if (curText.trim().length > 0 && curText !== editingAnnotation.body) {
        mobileAnnEditDraftCache.set(key, curText);
        bumpDraftCacheTick();
        notify(t("mobile.draftSavedToast"), "info");
      } else {
        mobileAnnEditDraftCache.delete(key);
        bumpDraftCacheTick();
      }
    }
    setEditingNoteId(null);
  }, [bumpDraftCacheTick, editingAnnotation, notify, t]);

  const handleSaveEditAnnotation = async (nextStatus?: "open") => {
    const cleanBody = editAnnBodyRef.current.trim();
    if (!selectedPath || !editingAnnotation || !cleanBody || savingEditAnn) return;
    setSavingEditAnn(true);
    try {
      const updated = await callUpdateAnn({
        workspaceId,
        relPath: selectedPath,
        id: editingAnnotation.id,
        body: cleanBody,
        ...(nextStatus ? { status: nextStatus } : {}),
      });
      const key = `${docDraftKeyRef.current}::${editingAnnotation.id}`;
      mobileAnnEditDraftCache.delete(key);
      bumpDraftCacheTick();
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              annotations: prev.annotations.map((a) =>
                a.id === updated.annotation.id ? updated.annotation : a,
              ),
            }
          : prev,
      );
      const num = updated.annotation.number;
      setEditingNoteId(null);
      setEditAnnRestored(false);
      resetEditAnnBody("");
      notify(
        nextStatus ? t("mobile.editNoteReopened", { num }) : t("mobile.editNoteUpdated", { num }),
        "success",
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSavingEditAnn(false);
    }
  };

  const handleSaveBlock = async () => {
    if (!selectedPath || !detail || !actionBlock) return;
    setSavingBlock(true);
    try {
      await callEditBlock({
        workspaceId,
        relPath: selectedPath,
        blockId: actionBlock.id,
        newText: editingBlockTextRef.current,
        expectedVersion: detail.version,
      });
      mobileBlockEditDraftCache.delete(`${docDraftKeyRef.current}::${actionBlock.id}`);
      setActionBlock(null);
      setInlineEditing(false);
      notify(t("mobile.savedDocx"), "success");
      await refreshCurrentDoc({ forceReloadHtml: true });
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSavingBlock(false);
    }
  };

  const recordDelivery = async (relPath: string, delivery: Delivery) => {
    try {
      await confirmDelivery({ workspaceId, relPath, delivery });
    } catch {
      setTimeout(() => notify(t("review.receipt"), "info"), 600);
    }
  };
  const handleSendToAgent = async (forceBatch = false) => {
    if (sending || loading || dispatchBusy.current || selectedPath !== detail?.relPath) return;
    const isAsk = !forceBatch && composerMode === "ask";
    if (!isAsk && (!selectedPath || !detail)) return;
    dispatchBusy.current = true;
    setSending(true);
    try {
      const targetAgentId = selectedAgentId;
      if (!targetAgentId) {
        throw new Error(t("common.noActiveAgentError"));
      }
      const chosen = agents.find((a) => a.id === targetAgentId);
      const zh = isChineseLocale(locale);

      if (isAsk) {
        const cleanInst = extraInstructionRef.current.trim();
        if (!cleanInst) throw new Error(t("mobile.needAskInput"));
        if (selectedTarget && selectedPath && detail) {
          const loc = selectedTarget.blockId ? blockPageMap.get(selectedTarget.blockId) : null;
          const res = await callDispatchBlock({
            expectedVersion: detail.version,
            workspaceId,
            relPath: selectedPath,
            blockId: selectedTarget.blockId,
            regions: selectedTarget.regions,
            page: selectedTarget.page ?? loc?.page ?? 1,
            x: selectedTarget.x ?? loc?.rect.x ?? 0.5,
            y: selectedTarget.y ?? loc?.rect.y ?? 0.5,
            w: selectedTarget.w ?? loc?.rect.w,
            h: selectedTarget.h ?? loc?.rect.h,
            selectedText: selectedTarget.selectedText,
            paragraphText: selectedTarget.quote,
            instruction: cleanInst,
            targetAgentId,
            targetAgentTitle: chosen?.title,
            recordAnnotation: false,
            intent: "ask",
            locale,
          });
          await sendPrepared(targetAgentId, res);
          setSelectedTarget(null);
        } else {
          const askPrompt = zh
            ? selectedPath
              ? `[DarkDoc提问] （当前阅读文档：\`${selectedPath}\`，纯对话模式：不要修改文档原件，不要调用 doc_editor_patch_paragraphs 或 doc_editor_resolve_notes）\n\n${cleanInst}`
              : `[DarkDoc提问] （纯对话模式：不要修改任何文档原件）\n\n${cleanInst}`
            : selectedPath
              ? `[DarkDocAsk] (Currently reading \`${selectedPath}\`. Read-only Q&A mode: do NOT modify the document or call doc_editor_patch_paragraphs / doc_editor_resolve_notes.)\n\n${cleanInst}`
              : `[DarkDocAsk] (Read-only Q&A mode: do NOT modify any document files.)\n\n${cleanInst}`;
          await sendMessageToAgent(paseo, targetAgentId, askPrompt);
        }
        resetExtraInstruction("");
        setTab("chat");
        notify(t("mobile.askedNotice", { title: chosen?.title ?? targetAgentId.slice(0, 8) }), "info");
        return;
      }

      if (!selectedPath || !detail) return;
      if (!forceBatch && selectedTarget) {
        const cleanInst = extraInstructionRef.current.trim();
        if (!cleanInst) throw new Error(t("mobile.needEditInput"));
        const loc = selectedTarget.blockId ? blockPageMap.get(selectedTarget.blockId) : null;
        const res = await callDispatchBlock({
          expectedVersion: detail.version,
          workspaceId,
          relPath: selectedPath,
          blockId: selectedTarget.blockId,
          regions: selectedTarget.regions,
          page: selectedTarget.page ?? loc?.page ?? 1,
          x: selectedTarget.x ?? loc?.rect.x ?? 0.5,
          y: selectedTarget.y ?? loc?.rect.y ?? 0.5,
          w: selectedTarget.w ?? loc?.rect.w,
          h: selectedTarget.h ?? loc?.rect.h,
          selectedText: selectedTarget.selectedText,
          paragraphText: selectedTarget.quote,
          instruction: cleanInst,
          targetAgentId,
          targetAgentTitle: chosen?.title,
          recordAnnotation: true,
          intent: "edit",
          locale,
        });
        await sendPrepared(targetAgentId, res);
        fastPollUntilRef.current = Date.now() + 60_000;
        if (res.annotation) {
          await recordDelivery(selectedPath, noteDelivery(res.annotation));
          const sent = { ...res.annotation, status: "sent" as const };
          setDetail(prev => prev?.relPath === selectedPath ? { ...prev, annotations: [...prev.annotations.filter(a => a.id !== sent.id), sent] } : prev);
        }
        setSelectedTarget(null);
        resetExtraInstruction("");
        setTab("chat");
        notify(t("mobile.dispatchedNotice", { title: chosen?.title ?? targetAgentId.slice(0, 8) }), "success");
        return;
      }

      const prepared = await callPrepareFeedback({
        expectedVersion: detail.version,
        workspaceId,
        relPath: selectedPath,
        nativeCommentIds: selectedNativeIds,
        userEditIds: selectedEditIds,
        includeNativeComments: selectedNativeIds.length > 0,
        includeTrackedChanges: false,
        includeUserEdits: selectedEditIds.length > 0,
        extraInstruction: extraInstructionRef.current.trim() || undefined,
        annotationIds: detail.annotations.filter(a => a.status === "open").map(a => a.id),
        locale,
      });
      if (!Object.values(prepared.counts).some(Boolean) && !extraInstructionRef.current.trim()) return;
      await sendPrepared(targetAgentId, prepared);
      await recordDelivery(selectedPath, prepared.delivery);
      setSelectedEditIds([]);
      setSelectedNativeIds([]);
      setDetail(prev => prev?.relPath === selectedPath ? { ...prev, annotations: prev.annotations.map(a =>
        a.status === "open" && prepared.delivery.notes.some(n => n.id === a.id) ? { ...a, status: "sent" as const } : a) } : prev);
      fastPollUntilRef.current = Date.now() + 60_000;
      resetExtraInstruction("");
      setTab("chat");
      notify(t("mobile.batchSentNotice", { title: chosen?.title ?? "Agent" }), "success");
      await refreshCurrentDoc({ forceReloadHtml: false, silent: true });
    } catch (err) {
      notify(t("review.failure") + " · " + (err instanceof Error ? err.message : String(err)), "error");
    } finally {
      dispatchBusy.current = false;
      setSending(false);
    }
  };

  // Send directly from the in-place Document tab composer WITHOUT forcing the user off the Doc tab!
  const handleSendInlineSelection = async () => {
    if (sending || loading || resolving || dispatchBusy.current || !actionTarget || !inlineDocCompose || !selectedPath || !detail || detail.relPath !== selectedPath) return;
    const cleanInst = extraInstructionRef.current.trim();
    const isAsk = inlineDocCompose === "ask";
    if (!cleanInst) {
      notify(isAsk ? t("mobile.needAskInput") : t("mobile.needEditInput"), "info");
      return;
    }
    const targetAgentId = selectedAgentId;
    if (!targetAgentId) {
      notify(t("common.noActiveAgentError"), "error");
      return;
    }
    const chosen = agents.find((a) => a.id === targetAgentId);
    const agentTitle = chosen?.title ?? targetAgentId.slice(0, 8);
    dispatchBusy.current = true;
    setSending(true);
    try {
      const primaryBlockId = actionTarget.blockIds[0] ?? null;
      const loc = primaryBlockId ? blockPageMap.get(primaryBlockId) : null;
      const pageRect = loc?.page === actionTarget.page ? loc.rect : undefined;
      const effectiveHash = actionTarget.htmlHash || (!actionTarget.regions && isLiveHtmlActive ? htmlHashRef.current || undefined : undefined);
      const effectiveSr = actionTarget.scrollRatio ?? (!actionTarget.regions && isLiveHtmlActive ? scrollRatioRef.current : undefined);
      const res = await callDispatchBlock({
        expectedVersion: detail.version,
        workspaceId,
        relPath: selectedPath,
        blockId: primaryBlockId,
        regions: dispatchRegions(actionTarget, detail.version),
        page: actionTarget.page ?? loc?.page ?? 1,
        x: actionTarget.saveX ?? actionTarget.x ?? loc?.rect.x ?? 0.5,
        y: actionTarget.saveY ?? actionTarget.y ?? loc?.rect.y ?? 0.5,
        w: actionTarget.saveW ?? actionTarget.w ?? pageRect?.w,
        h: actionTarget.saveH ?? actionTarget.h ?? pageRect?.h,
        ...(effectiveHash ? { htmlHash: effectiveHash } : {}),
        ...(actionTarget.htmlPageSig ? { htmlPageSig: actionTarget.htmlPageSig } : {}),
        ...(actionTarget.coordSpace ? { coordSpace: actionTarget.coordSpace } : {}),
        ...(actionTarget.anchorSelector ? { anchorSelector: actionTarget.anchorSelector } : {}),
        ...(actionTarget.anchorTargets && actionTarget.anchorTargets.length > 0 ? { anchorTargets: actionTarget.anchorTargets } : {}),
        ...(actionTarget.anchorText ? { anchorText: actionTarget.anchorText } : {}),
        ...(typeof actionTarget.timingStep === "number" ? { timingStep: actionTarget.timingStep } : {}),
        ...(actionTarget.selectorHint ? { selectorHint: actionTarget.selectorHint } : {}),
        ...(effectiveSr !== undefined ? { scrollRatio: effectiveSr } : {}),
        selectedText: actionTarget.selectedText,
        paragraphText: actionTarget.quote,
        instruction: cleanInst,
        targetAgentId,
        targetAgentTitle: chosen?.title,
        recordAnnotation: !isAsk,
        intent: inlineDocCompose,
        locale,
      });
      await sendPrepared(targetAgentId, res);
      if (!isAsk) {
        fastPollUntilRef.current = Date.now() + 60_000;
      }
      if (!isAsk && res.annotation) {
        await recordDelivery(selectedPath, noteDelivery(res.annotation));
        const sent = { ...res.annotation, status: "sent" as const };
        setDetail(prev => prev?.relPath === selectedPath ? { ...prev, annotations: [...prev.annotations.filter(a => a.id !== sent.id), sent] } : prev);
      }
      resetExtraInstruction("");
      setInlineDocCompose(null);
      setPageSelection(null);
      setRetained([]);
      setBoxMode(false);
      setHasCropBox(false);
      if (isLiveHtmlActive) {
        postToLiveHtml({ type: "clear-selection" });
      } else if (canUseHtmlFrame) {
        postToPageFrame({ type: "set-box-mode", boxMode: false });
        postToPageFrame({ type: "clear-selection" });
      }
      setRecentSentBanner({ agentTitle, mode: inlineDocCompose });
    } catch (err) {
      notify(t("review.failure") + " · " + (err instanceof Error ? err.message : String(err)), "error");
    } finally {
      dispatchBusy.current = false;
      setSending(false);
    }
  };

  const attachTargetAndGoChat = (
    target: {
      blockId: string | null;
      page?: number;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      selectedText?: string;
      quote: string;
    },
    mode: MobileComposerMode,
    prefill?: string,
  ) => {
    if (target === draftPin && draftPin.fromAreas && tab === "pages" && actionTarget) {
      // The pin sheet already represents the frozen targets. Re-adding its summary would
      // create a spurious third area when sending a two-area request.
      openInlineDocCompose(mode, prefill);
      mobilePinDraftCache.delete(pinCacheKey.current);
      setDraftPin(null);
      setDraftPinRestored(false);
      resetDraftPinBody("");
      return;
    }
    setComposerMode(mode);
    if (prefill) resetExtraInstruction(prefill);
    setActionBlock(null);
    setInlineEditing(false);
    if (target === draftPin) mobilePinDraftCache.delete(pinCacheKey.current);
    setDraftPin(null);
    setDraftPinRestored(false);
    resetDraftPinBody("");
    setInspectComments(null);
    setQuoteTrimOpen(false);
    // Keep the user right on the Document tab with the in-place composer so they can see the doc/image while typing!
    if (tab === "pages" && detail) {
      setRetained([]);
      const hasBox = Boolean(target.w && target.h && target.w > 0.005 && target.h > 0.005);
      setPageSelection({
        page: target.page ?? currentPage,
        x: target.x ?? 0.5,
        y: target.y ?? 0.5,
        w: target.w,
        h: target.h,
        blockIds: target.blockId ? [target.blockId] : [],
        boxes: hasBox
          ? [{ x: target.x ?? 0, y: target.y ?? 0, w: target.w!, h: target.h!, text: target.selectedText ?? "", blockId: target.blockId }]
          : [],
        selectedText: target.selectedText,
        quote: target.quote,
        isFree: false,
        isRegion: hasBox,
      });
      setInlineDocCompose(mode);
      setRecentSentBanner(null);
      return;
    }
    setSelectedTarget(target);
    setTab("chat");
  };

  // Even a single-file workspace needs the picker for its download button.
  const canSwitchDoc = docs.length > 0 || !!detail || Boolean(onBack);
  const croppedActive = zoom > 1.05;
  const pageCount = Math.max(1, detail?.pages.length ?? 1);
  const docDisplayTitle = detail?.name ?? selectedPath?.split("/").pop() ?? t("app.screenTitle");

  const renderDocSwitcherPill = (compact = false) => {
    const activeExt = detail?.ext ?? docs.find((d) => d.relPath === selectedPath)?.ext ?? null;
    const badge = activeExt ? formatDocTypeBadge(activeExt) : null;
    const badgeColor =
      badge?.kind === "ppt"
        ? (colors.statusWarning ?? colors.accent)
        : badge?.kind === "html"
          ? (colors.statusSuccess ?? colors.accent)
          : badge?.kind === "image"
            ? "#a855f7"
            : colors.accent;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.switchDocTitle")}
        disabled={!canSwitchDoc}
        onPress={openDocPickerSheet}
        style={{
          flex: 1,
          minWidth: compact ? 84 : 120,
          flexDirection: "row",
          alignItems: "center",
          gap: compact ? 5 : 6,
          height: compact ? 32 : 34,
          paddingHorizontal: compact ? 7 : 8,
          borderRadius: 8,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        {badge ? (
          <View
            style={{
              paddingHorizontal: 4,
              paddingVertical: 1,
              borderRadius: 4,
              borderWidth: 1,
              borderColor: badgeColor,
              backgroundColor: colors.surface2,
            }}
          >
            <Text style={{ color: badgeColor, fontSize: 9, fontWeight: "700" }}>{badge.label}</Text>
          </View>
        ) : (
          <Icon name="FileText" size={14} color={colors.foregroundMuted} />
        )}
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            color: colors.foreground,
            fontSize: compact ? 12.5 : 13.5,
            fontWeight: "600",
          }}
        >
          {docDisplayTitle}
        </Text>
        {!compact && canSwitchDoc && docs.length > 0 ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{docs.length}</Text>
        ) : null}
        {canSwitchDoc ? <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} /> : null}
      </Pressable>
    );
  };

  const iconBtnStyle = (active = false, accentFill = false) => ({
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: accentFill ? colors.accent : active ? colors.surface2 : "transparent",
  });

  const isTrueLandscape = Boolean(
    tab === "pages" &&
      detail &&
      viewerSize.width > 0 &&
      viewerSize.height > 0 &&
      windowDims.width > windowDims.height,
  );
  // In Paseo's portrait-locked Activity, Android/iOS system IME stays portrait. Pause software 90° rotation
  // ONLY while typing/modal-editing so text & keyboard align upright, then auto-resume 90° landscape on send/close!
  // On true OS landscape (tablets / force-rotate), system IME is also landscape -> keep side-docked composer live!
  const softwareLandscapePausedForInput = Boolean(
    landscapeMode &&
      windowDims.height >= windowDims.width &&
      (inlineDocCompose !== null ||
        draftPin !== null ||
        editingAnnotation !== null ||
        inlineEditing ||
        quoteTrimOpen),
  );
  const isLandscapeRotated = Boolean(
    landscapeMode &&
      !softwareLandscapePausedForInput &&
      tab === "pages" &&
      detail &&
      viewerSize.width > 0 &&
      viewerSize.height > 0 &&
      windowDims.height >= windowDims.width,
  );
  const isWideSideLayout = isLandscapeRotated || isTrueLandscape;
  const isSlideshowActive = Boolean(
    slideshowMode && tab === "pages" && detail && isSlideExt(detail.ext) && detail.pages.length > 0,
  );
  const isFullscreenChromeHidden =
    tab === "pages" && (isSlideshowActive || isLandscapeRotated || (landscapeMode && isTrueLandscape));
  const activeViewerWidth = isLandscapeRotated ? viewerSize.height : viewerSize.width;
  const activeViewerHeight = isLandscapeRotated ? viewerSize.width : viewerSize.height;
  // A pending corner belongs to exactly one viewport, before any pan or zoom.
  useEffect(() => {
    setFirstCorner(null);
  }, [docDraftKey, detail?.version, tab, activeViewerWidth, activeViewerHeight, isSlideshowActive, currentPage, zoom]);
  const waitingToDraw = boxMode && !hasCropBox && !pageSelection;
  const drawHint = firstCorner ? "review.tapOpposite"
    : retained.length ? "review.dragNext"
    : isLiveHtmlActive ? "review.selectItem" : "review.dragBox";
  const drawingQuiet = gestureActive || waitingToDraw || (hasCropBox && resolving);
  const showViewerControls = !drawingQuiet && !hasCropBox && !pageSelection && !inlineDocCompose && !draftPin;
  const trayClearance = (activeViewerWidth >= 610 ? 60 : 104) + 24;
  const cropNearTop = viewportCropRect.y * activeViewerHeight < trayClearance;
  const cropNearBottom = (1 - viewportCropRect.y - viewportCropRect.h) * activeViewerHeight < trayClearance;

  // Hide floating chrome without resizing the viewport or remounting either reader.
  useEffect(() => {
    if (isSlideshowActive || !canUseHtmlFrame) return;
    const message = { type: "set-drawing" as const, active: drawingQuiet };
    if (isLiveHtmlActive) postToLiveHtml(message);
    else postToPageFrame(message);
  }, [drawingQuiet, isLiveHtmlActive, isSlideshowActive, canUseHtmlFrame, postToLiveHtml, postToPageFrame]);

  useEffect(() => {
    if (parts.length > MAX_REGIONS) {
      frameRequest.current++;
      liveHtmlReqSeqRef.current++;
      setResolving(false);
      notify(t("review.limit"), "info");
      setPageSelection(null);
      setHasCropBox(false);
      setBoxMode(false);
      postToPageFrame({ type: "set-box-mode", boxMode: false });
      postToPageFrame({ type: "clear-selection" });
    }
  }, [parts.length, notify, t, postToPageFrame]);

  // A disconnected WebView can lose the answer. Never submit a stale or unresolved box.
  useEffect(() => {
    if (!resolving) return;
    const timer = setTimeout(() => {
      frameRequest.current++;
      liveHtmlReqSeqRef.current++;
      setResolving(false);
      setPageSelection(null);
      setBoxMode(false);
      setHasCropBox(false);
      postToPageFrame({ type: "set-box-mode", boxMode: false });
      notify(t("review.pickFailed"), "info");
    }, 4000);
    return () => clearTimeout(timer);
  }, [resolving, postToPageFrame, notify, t]);

  // Freeze a crop before the keyboard, a page switch or a new gesture can move the viewport.
  const clearActive = (armNext = false) => {
    const draw = armNext && !!detail && isVisualMediaExt(detail.ext);
    frameRequest.current++;
    liveHtmlReqSeqRef.current++;
    hasCropBoxRef.current = false;
    boxModeRef.current = draw;
    setFirstCorner(null);
    liveDrawing.current = false;
    if (draw) setPinMode(false);
    setPageSelection(null);
    setHasCropBox(false);
    setBoxMode(draw);
    setResolving(false);
    setManaging(false);
    setInlineDocCompose(null);
    setGestureActive(false);
    setRecentSentBanner(null);
    if (isLiveHtmlActive) postToLiveHtml({ type: "clear-selection" });
    else if (canUseHtmlFrame && !isSlideshowActive) {
      postToPageFrame({ type: "set-box-mode", boxMode: draw });
      postToPageFrame({ type: "clear-selection" });
    }
  };

  const retainAreas = (items: MobileSelection[], armNext = false) => {
    const next = distinctSelections(items);
    if (dispatchBusy.current) return false;
    if (next.length > MAX_REGIONS) {
      notify(t("review.limit"), "info");
      return false;
    }
    clearActive(armNext);
    setRetained(next);
    return true;
  };

  // Explicit selection actions are one-shot. The very next drag draws, even on a fast swipe.
  const armDraw = () => {
    if (!dispatchBusy.current && !resolving) clearActive(true);
  };

  const pinFirstCorner = (x: number, y: number) => {
    if (dispatchBusy.current || resolving) return;
    clearActive(true);
    setFirstCorner({ x, y });
  };

  const addArea = () => {
    if (resolving || dispatchBusy.current) return;
    if (parts.length >= MAX_REGIONS) {
      notify(t("review.limit"), "info");
      return;
    }
    retainAreas(parts, true);
  };

  const commitDraw = (rect: ViewportCropRect) => {
    if (dispatchBusy.current) return;
    setFirstCorner(null);
    viewportCropRectRef.current = rect;
    setViewportCropRect(rect);
    boxModeRef.current = true;
    hasCropBoxRef.current = true;
    setBoxMode(true);
    setHasCropBox(true);
    setInlineDocCompose(null);
    setRecentSentBanner(null);
    if (!boxMode && !isLiveHtmlActive && !isSlideshowActive && canUseHtmlFrame && pageFrameReadyRef.current) {
      postToPageFrame({ type: "set-box-mode", boxMode: true });
    }
    resolveViewportCropToPage(rect);
  };

  finishLiveDraw.current = (result) => {
    if ("rect" in result) commitDraw(result.rect);
    else pinFirstCorner(result.corner.x, result.corner.y);
  };

  const jumpToArea = (item: MobileSelection) => {
    if (!retainAreas(parts)) return;
    if (isLiveHtmlActive) {
      postToLiveHtml({ type: "restore-position", hash: item.htmlHash ?? "", scrollRatio: item.scrollRatio ?? 0,
        anchorSelector: item.anchorSelector, anchorText: item.anchorText, selectedArea: true });
    } else jumpToPage(item.page);
  };

  const noteSelection = () => {
    if (!detail || !actionTarget || resolving || !retainAreas(parts)) return;
    openDraftPin({
      ...actionTarget, fromAreas: true, regions: dispatchRegions(actionTarget, detail.version), x: actionTarget.saveX ?? actionTarget.x, y: actionTarget.saveY ?? actionTarget.y,
      w: actionTarget.saveW ?? actionTarget.w, h: actionTarget.saveH ?? actionTarget.h,
      blockId: actionTarget.blockIds[0] ?? null, quote: actionTarget.selectedText || actionTarget.quote,
    });
  };

  const composeSelection = (mode: MobileComposerMode) => {
    if (!actionTarget || resolving || !retainAreas(parts)) return;
    openInlineDocCompose(mode);
  };

  useEffect(() => {
    if (!isLiveHtmlActive) return;
    const t1 = setTimeout(() => postToLiveHtml({ type: "trigger-resize" }), 90);
    const t2 = setTimeout(() => postToLiveHtml({ type: "trigger-resize" }), 280);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [isLandscapeRotated, isTrueLandscape, isLiveHtmlActive, postToLiveHtml]);

  return (
    <View
      ref={rootRef}
      onLayout={onRootLayout}
      style={{ flex: 1, backgroundColor: colors.surface0 }}
    >
      <View
        style={{
          flex: 1,
          minHeight: 0,
          // When <AgentChat /> renders Paseo's own native composer (tab === "chat" && !selectedTarget),
          // Paseo handles Android keyboard avoidance natively; only add our inset for custom RN inputs.
          paddingBottom: Platform.OS === "android" && !(tab === "chat" && !selectedTarget) ? keyboardInset : 0,
        }}
      >
      {/* Single ultra-compact 44dp contextual top bar (collapsed via style in landscape so HtmlFrame NEVER unmounts!) */}
      <View
        style={{
          height: isFullscreenChromeHidden ? 0 : 44,
          overflow: "hidden",
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 8,
          gap: 4,
          backgroundColor: colors.surface0,
          borderBottomWidth: isFullscreenChromeHidden ? 0 : 1,
          borderBottomColor: colors.border,
        }}
      >
        {isFullscreenChromeHidden ? null : tab === "pages" && drawingQuiet ? (
          <View pointerEvents="none" style={{ flex: 1, flexDirection: "row", gap: 7, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Square" size={15} color={colors.accent} />
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 13, flexShrink: 1 }}>
              {t(waitingToDraw && !gestureActive ? drawHint : "review.box")}
            </Text>
          </View>
        ) : tab === "pages" && detail && (isLiveHtmlActive || detail.pages.length > 0) ? (
          <>
            {/* Always-accessible document/PPT/HTML/image switcher right on the leftmost Doc tab! */}
            {renderDocSwitcherPill(true)}

            {/* Compact jumpable page nav only when the file actually has >1 page */}
            {pageCount > 1 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.prevPage")}
                  hitSlop={HIT_SLOP}
                  disabled={currentPage <= 1}
                  onPress={() => jumpToPage(currentPage - 1)}
                  style={[iconBtnStyle(), { width: 24, height: 32, opacity: currentPage <= 1 ? 0.35 : 1 }]}
                >
                  <Icon name="ChevronLeft" size={15} color={colors.foreground} />
                </Pressable>
                <TextInput
                  value={pageDraft}
                  onChangeText={(txt) => {
                    editingPageRef.current = true;
                    setPageDraft(txt);
                  }}
                  onSubmitEditing={commitPageDraft}
                  onBlur={commitPageDraft}
                  keyboardType="number-pad"
                  returnKeyType="done"
                  selectTextOnFocus
                  maxLength={5}
                  style={{
                    width: Math.max(28, String(pageCount).length * 8 + 10),
                    height: 28,
                    paddingHorizontal: 3,
                    paddingVertical: 0,
                    textAlign: "center",
                    color: colors.foreground,
                    fontSize: 12,
                    fontVariant: ["tabular-nums"],
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 6,
                  }}
                />
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, marginHorizontal: 1 }}>
                  /{pageCount}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.nextPage")}
                  hitSlop={HIT_SLOP}
                  disabled={currentPage >= pageCount}
                  onPress={() => jumpToPage(currentPage + 1)}
                  style={[iconBtnStyle(), { width: 24, height: 32, opacity: currentPage >= pageCount ? 0.35 : 1 }]}
                >
                  <Icon name="ChevronRight" size={15} color={colors.foreground} />
                </Pressable>
              </View>
            ) : null}

            {isVisualMediaExt(detail.ext) ? (
              <>
                {!isLiveHtmlActive && croppedActive ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("mobile.cropDisable")}
                    hitSlop={HIT_SLOP}
                    onPress={() => applyPageZoom(1, false)}
                    style={{
                      height: 32,
                      paddingHorizontal: 7,
                      borderRadius: 7,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 3,
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Icon name="Minimize2" size={13} color={colors.accent} />
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "700" }}>
                      {t("mobile.cropShortFit")}
                    </Text>
                  </Pressable>
                ) : null}

                {isSlideExt(detail.ext) && detail.pages.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("slide.playBtn")}
                    hitSlop={HIT_SLOP}
                    onPress={() => {
                      if (resolving || !retainAreas(parts)) return;
                      setPinMode(false);
                      setSlideshowHudVisible(true);
                      setSlideshowMode(true);
                    }}
                    style={{
                      height: 32,
                      paddingHorizontal: 9,
                      borderRadius: 8,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      backgroundColor: colors.accent,
                    }}
                  >
                    <Icon name="Play" size={12} color={colors.accentForeground} />
                    <Text style={{ fontSize: 11.5, fontWeight: "700", color: colors.accentForeground }}>
                      {t("slide.playBtn")}
                    </Text>
                  </Pressable>
                ) : null}

                {!actionTarget && (isLiveHtmlActive || !canUseHtmlFrame) ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("mobile.boxModeBtn")}
                    hitSlop={HIT_SLOP}
                    onPress={armDraw}
                    style={{
                      height: 32,
                      paddingHorizontal: 9,
                      borderRadius: 8,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      backgroundColor: colors.surface1,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Icon
                      name="Square"
                      size={12}
                      color={colors.foreground}
                    />
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontWeight: "700",
                        color: colors.foreground,
                      }}
                    >
                      {t("mobile.boxModeBtn")}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={landscapeMode ? t("mobile.portraitBtn") : t("mobile.landscapeBtn")}
                  hitSlop={HIT_SLOP}
                  onPress={() => setLandscapeMode((prev) => !prev)}
                  style={[iconBtnStyle(landscapeMode), { width: 32, height: 32 }]}
                >
                  <Icon
                    name={landscapeMode ? "RotateCcw" : "RotateCw"}
                    size={15}
                    color={landscapeMode ? colors.accent : colors.foreground}
                  />
                </Pressable>
              </>
            ) : (
              <>
                {/* Word A4 whitespace crop / fit toggle */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={croppedActive ? t("mobile.cropDisable") : t("mobile.cropEnable")}
                  hitSlop={HIT_SLOP}
                  onPress={() => applyPageZoom(croppedActive ? 1 : CROP_MARGIN_ZOOM, true)}
                  style={[iconBtnStyle(croppedActive), { width: 32, height: 32 }]}
                >
                  <Icon
                    name={croppedActive ? "Minimize2" : "Maximize2"}
                    size={15}
                    color={croppedActive ? colors.accent : colors.foreground}
                  />
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={pinMode ? t("mobile.exitPinMode") : t("mobile.enterPinMode")}
                  hitSlop={HIT_SLOP}
                  onPress={() => {
                    const next = !pinMode;
                    setPinMode(next);
                    if (next) notify(t("mobile.pinModeOnToast"), "info");
                  }}
                  style={[iconBtnStyle(pinMode, pinMode), { width: 32, height: 32 }]}
                >
                  <Icon
                    name="MapPin"
                    size={15}
                    color={pinMode ? colors.accentForeground : colors.foreground}
                  />
                </Pressable>
              </>
            )}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.refresh")}
              hitSlop={HIT_SLOP}
              onPress={() => void refreshCurrentDoc({ forceReloadHtml: true })}
              style={[iconBtnStyle(), { width: 30, height: 32 }]}
            >
              {loading ? (
                <ActivityIndicator size="small" color={colors.foregroundMuted} />
              ) : (
                <Icon name="RefreshCw" size={14} color={colors.foregroundMuted} />
              )}
            </Pressable>
          </>
        ) : tab === "chat" ? (
          <>
            <Pressable
              accessibilityRole="button"
              onPress={() => setAgentPickerOpen(true)}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                height: 34,
                paddingHorizontal: 8,
                borderRadius: 8,
                backgroundColor: colors.surface1,
              }}
            >
              <Icon name="MessageSquare" size={14} color={colors.accent} />
              <Text
                numberOfLines={1}
                style={{ flex: 1, color: colors.foreground, fontSize: 13, fontWeight: "600" }}
              >
                {activeAgent?.title ?? recipientPrompt}
              </Text>
              <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.refreshSessions")}
              hitSlop={HIT_SLOP}
              onPress={() => {
                void refreshAgentsList().then((list) =>
                  notify(t("mobile.refreshedSessions", { count: list.length })),
                );
              }}
              style={iconBtnStyle()}
            >
              <Icon name="RefreshCw" size={15} color={colors.foregroundMuted} />
            </Pressable>
          </>
        ) : (
          <>
            {renderDocSwitcherPill(false)}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.refresh")}
              hitSlop={HIT_SLOP}
              onPress={() => void refreshCurrentDoc({ forceReloadHtml: false })}
              style={iconBtnStyle()}
            >
              {loading ? (
                <ActivityIndicator size="small" color={colors.foregroundMuted} />
              ) : (
                <Icon name="RefreshCw" size={15} color={colors.foregroundMuted} />
              )}
            </Pressable>
          </>
        )}
      </View>

      {error ? (
        <View style={{ padding: 14, backgroundColor: colors.surface1 }}>
          <Text style={{ color: colors.statusDanger, fontSize: 13 }}>{error}</Text>
        </View>
      ) : null}

      {/* Main Content Body */}
      <View style={{ flex: 1, minHeight: 0 }}>
        {tab === "chat" ? (
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === "ios" && Boolean(selectedTarget) ? "padding" : undefined}
            keyboardVerticalOffset={Platform.OS === "ios" && layout.compact ? 88 : 0}
          >
            {!selectedTarget && openFeedbackCount > 0 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  backgroundColor: colors.surface1,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                  gap: 8,
                }}
              >
                <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 12 }}>
                  {t("web.pendingBarText", { count: openFeedbackCount })}
                  {pendingFiles > 0 ? t("web.attachBadge", { count: pendingFiles }) : null}
                </Text>
                <Pressable
                  disabled={sending || !activeAgent}
                  onPress={() => void handleSendToAgent(true)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 12,
                    backgroundColor: colors.accent,
                    opacity: sending || !activeAgent ? 0.45 : 1,
                  }}
                >
                  <Text style={{ color: colors.accentForeground, fontSize: 11.5, fontWeight: "700" }}>
                    {sending ? t("web.sending") : t("web.sendBatchBtn")}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            <View style={{ flex: 1, minHeight: 0 }}>
              {selectedAgentId && canUseAgentChat ? (
                <AgentChat
                  key={selectedAgentId}
                  agentId={selectedAgentId}
                  {...(selectedTarget ? { composer: false } : {})}
                />
              ) : (
                <View style={{ flex: 1, padding: 24, alignItems: "center", justifyContent: "center", gap: 8 }}>
                  <Icon name="MessageSquare" size={24} color={colors.foregroundMuted} />
                  <Text style={{ color: colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>
                    {selectedAgentId ? t("mobile.noChatEmbed") : preferredAgentId || agents.length ? recipientPrompt : t("mobile.noActiveSession")}
                  </Text>
                </View>
              )}
            </View>

            {/* Show compact targeted card ONLY when a document paragraph is actively selected;
                otherwise Paseo's 100% native <AgentChat /> composer owns input (camera, photos, files, voice, model). */}
            {selectedTarget ? (
              <View
                style={{
                  backgroundColor: colors.surface0,
                  paddingHorizontal: 10,
                  paddingTop: 6,
                  paddingBottom: 8,
                  gap: 6,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 12,
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderLeftWidth: 3,
                    borderLeftColor: composerMode === "ask" ? ASK_BLUE : colors.accent,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{ flex: 1, color: colors.foreground, fontSize: 12 }}
                  >
                    <Text
                      style={{
                        color: composerMode === "ask" ? ASK_BLUE : colors.accent,
                        fontWeight: "700",
                      }}
                    >
                      {composerMode === "ask" ? t("mobile.quoteAskLabel") : t("mobile.editBlockLabel")}
                      {selectedTarget.blockId
                        ? ` ${selectedTarget.blockId}`
                        : selectedTarget.w && selectedTarget.h
                          ? ` (${Math.round(selectedTarget.w * 100)}%×${Math.round(selectedTarget.h * 100)}%)`
                          : ""}
                      :{" "}
                    </Text>
                    {selectedTarget.selectedText ||
                      selectedTarget.quote ||
                      (selectedTarget.w && selectedTarget.h
                        ? t("mobile.regionTitle", {
                            page: selectedTarget.page ?? 1,
                            w: Math.round(selectedTarget.w * 100),
                            h: Math.round(selectedTarget.h * 100),
                          })
                        : t("block.empty"))}
                  </Text>
                  <Pressable
                    hitSlop={6}
                    onPress={() => insertTargetToNativeMobileComposer()}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 3,
                      borderRadius: 8,
                      backgroundColor: colors.surface0,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
                      {t("mobile.nativeComposerBtn")}
                    </Text>
                  </Pressable>
                  <Pressable hitSlop={6} onPress={() => setSelectedTarget(null)}>
                    <Icon name="X" size={14} color={colors.foregroundMuted} />
                  </Pressable>
                </View>

                <View
                  style={{
                    backgroundColor: colors.surface1,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 18,
                    paddingHorizontal: 12,
                    paddingTop: 9,
                    paddingBottom: 8,
                    gap: 6,
                  }}
                >
                  <ImeSafeTextInput
                    multiline
                    initialValue={extraInstructionDraft.text}
                    resetKey={extraInstructionDraft.seq}
                    valueRef={extraInstructionRef}
                    onValueChange={saveComposeDraftToCache}
                    onNonEmptyChange={setExtraInstructionHasText}
                    placeholder={
                      composerMode === "ask"
                        ? t("mobile.askSelectedPlaceholder")
                        : t("mobile.editSelectedPlaceholder")
                    }
                    placeholderTextColor={colors.foregroundMuted}
                    style={{
                      minHeight: 40,
                      maxHeight: 112,
                      color: colors.foreground,
                      paddingHorizontal: 2,
                      paddingVertical: 2,
                      fontSize: 14.5,
                      lineHeight: 20,
                      textAlignVertical: "top",
                    }}
                  />

                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}>
                      {(["edit", "ask"] as const).map((m) => {
                        const active = composerMode === m;
                        const activeBg = m === "ask" ? ASK_BLUE : colors.accent;
                        return (
                          <Pressable
                            key={m}
                            onPress={() => setComposerMode(m)}
                            style={{
                              paddingHorizontal: 9,
                              paddingVertical: 4,
                              borderRadius: 12,
                              backgroundColor: active ? activeBg : colors.surface0,
                              borderWidth: 1,
                              borderColor: active ? activeBg : colors.border,
                            }}
                          >
                            <Text
                              style={{
                                color: active
                                  ? m === "ask"
                                    ? "#ffffff"
                                    : colors.accentForeground
                                  : colors.foregroundMuted,
                                fontSize: 11.5,
                                fontWeight: "600",
                              }}
                            >
                              {m === "edit" ? t("web.intentEdit") : t("web.intentAsk")}
                            </Text>
                          </Pressable>
                        );
                      })}
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                        {composerMode === "ask" ? t("mobile.noEditsBadge") : t("mobile.editsDocBadge")}
                      </Text>
                    </View>

                    <Pressable
                      disabled={sending || !activeAgent || !extraInstructionHasText}
                      onPress={() => void handleSendToAgent(false)}
                      style={{
                        height: 34,
                        paddingHorizontal: 13,
                        borderRadius: 17,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 4,
                        backgroundColor: composerMode === "ask" ? ASK_BLUE : colors.accent,
                        opacity: sending || !activeAgent || !extraInstructionHasText ? 0.4 : 1,
                      }}
                    >
                      <Icon
                        name="ArrowUp"
                        size={14}
                        color={composerMode === "ask" ? "#ffffff" : colors.accentForeground}
                      />
                      <Text
                        style={{
                          color: composerMode === "ask" ? "#ffffff" : colors.accentForeground,
                          fontWeight: "700",
                          fontSize: 12.5,
                        }}
                      >
                        {sending ? "..." : composerMode === "ask" ? t("mobile.askShort") : t("mobile.editShort")}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            ) : null}
          </KeyboardAvoidingView>
        ) : null}

        {tab !== "chat" && !detail && loading ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10 }}>
            <ActivityIndicator color={colors.accent} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{t("mobile.loadingDoc")}</Text>
          </View>
        ) : tab !== "chat" && !detail ? (
          <View style={{ flex: 1, padding: 24, alignItems: "center", justifyContent: "center", gap: 8 }}>
            <Icon name="FileX" size={24} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>
              {t("mobile.noDocsHint")}
            </Text>
          </View>
        ) : null}

        {/* Keep Document pages view ALWAYS mounted once detail loads (hidden via display:none on Chat/Notes tabs)
            so switching Doc <-> Chat <-> Notes preserves scroll position, zoom, text selection, AND crop box! */}
        {detail ? (
          <View
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              if (width > 0 && height > 0) {
                setViewerSize((prev) =>
                  Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
                    ? prev
                    : { width, height },
                );
              }
            }}
            style={{ flex: 1, position: "relative", display: tab === "pages" ? "flex" : "none" }}
          >
            <NativeViewerSurface visual={isVisualMediaExt(detail.ext)}>
            <View
              style={
                isLandscapeRotated
                  ? {
                      position: "absolute",
                      left: (viewerSize.width - viewerSize.height) / 2,
                      top: (viewerSize.height - viewerSize.width) / 2,
                      width: viewerSize.height,
                      height: viewerSize.width,
                      transform: [{ rotate: "90deg" }],
                    }
                  : { flex: 1, minHeight: 0, position: "relative" }
              }
            >
            {isLiveHtmlActive && liveHtmlDoc ? (
              <View style={{ flex: 1, minHeight: 0 }}>
                <HtmlFrame
                  key={`${liveHtmlDoc.relPath}:${liveHtmlDoc.version}:${liveHtmlReloadSeq}`}
                  ref={liveHtmlFrameRef}
                  html={liveHtmlDoc.html}
                  csp={liveHtmlCsp}
                  fill
                  scrollEnabled
                  onMessage={stableOnLiveHtmlMessage}
                  onError={handleLiveHtmlFrameError}
                  testID="dark-doc-mobile-live-html-frame"
                />
              </View>
            ) : canUseHtmlFrame ? (
              <View style={{ flex: 1, minHeight: 0 }}>
                <HtmlFrame
                  ref={pageFrameRef}
                  html={pageFrameHtml}
                  fill
                  scrollEnabled
                  onMessage={stableOnPageFrameMessage}
                  onError={handleHtmlFrameError}
                  testID="dark-doc-mobile-page-frame"
                />
              </View>
            ) : (
              <View {...frameProps}>
                <ScrollView
                  {...outerProps}
                  style={{ flex: 1 }}
                  contentContainerStyle={{
                    padding: pageGutter,
                    paddingBottom: pageGutter + (pageSelection ? 16 : 12),
                    flexGrow: 1,
                    alignItems: zoom <= 1.02 ? "center" : "flex-start",
                  }}
                >
                  <ScrollView {...panProps} horizontal showsHorizontalScrollIndicator={zoom > 1.02}>
                    <View {...bodyProps}>
                      <View
                        style={{
                          width: renderedPageWidth,
                          height: renderedPageHeight,
                          backgroundColor: "#ffffff",
                          borderRadius: 4,
                          overflow: "hidden",
                          position: "relative",
                        }}
                      >
                        {pageDataUri ? (
                          <Image
                            source={{ uri: pageDataUri }}
                            style={{ width: renderedPageWidth, height: renderedPageHeight }}
                            resizeMode="contain"
                          />
                        ) : (
                          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8 }}>
                            <ActivityIndicator color={colors.accent} />
                            <Text style={{ color: "#475569", fontSize: 12 }}>
                              {pageLoading
                                ? t("mobile.loadingPage", { page: currentPage })
                                : detail.renderError ?? t("mobile.noPreview")}
                            </Text>
                          </View>
                        )}

                        {!drawingQuiet && pageSelection && pageSelection.page === currentPage
                          ? pageSelection.boxes.map((box, idx) => (
                              <View
                                key={`sel-${idx}-${box.x}-${box.y}`}
                                pointerEvents="none"
                                style={{
                                  position: "absolute",
                                  left: Math.max(0, box.x * renderedPageWidth - 2),
                                  top: Math.max(0, box.y * renderedPageHeight - 1),
                                  width: Math.min(renderedPageWidth, box.w * renderedPageWidth + 4),
                                  height: Math.max(10, box.h * renderedPageHeight + 2),
                                  backgroundColor: "rgba(37, 99, 235, 0.22)",
                                  borderWidth: 1,
                                  borderColor: "rgba(37, 99, 235, 0.65)",
                                  borderRadius: 2,
                                }}
                              />
                            ))
                          : null}

                        {pinMode ? (
                          <View
                            pointerEvents="none"
                            style={{
                              position: "absolute",
                              top: 8,
                              right: 8,
                              paddingHorizontal: 9,
                              paddingVertical: 4,
                              borderRadius: 999,
                              backgroundColor: colors.accent,
                            }}
                          >
                            <Text style={{ color: colors.accentForeground, fontSize: 11, fontWeight: "700" }}>
                              {t("mobile.tapToPinBadge")}
                            </Text>
                          </View>
                        ) : null}

                        {!drawingQuiet && pageAnns.map((ann, i) => (
                          <Pressable
                            key={ann.id+"-"+i}
                            onPress={() => {
                              pinTappedAtRef.current = Date.now();
                              setTab("feedback");
                            }}
                            style={{
                              position: "absolute",
                              left: Math.max(4, ann.x * renderedPageWidth - (ann.blockId && ann.w && !ann.coordSpace ? 30 : 13)),
                              top: Math.max(4, ann.y * renderedPageHeight - 13),
                              width: 26,
                              height: 26,
                              borderRadius: 13,
                              backgroundColor:
                                ann.status === "resolved"
                                  ? "#22c55e"
                                  : ann.status === "sent"
                                    ? ASK_BLUE
                                    : "#f59e0b",
                              borderWidth: 2,
                              borderColor: "#ffffff",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Text
                              style={{
                                color: ann.status === "sent" ? "#ffffff" : "#111827",
                                fontWeight: "700",
                                fontSize: 11,
                              }}
                            >
                              {ann.number}
                            </Text>
                          </Pressable>
                        ))}

                        {/* Clickable Word remark badges on offline fallback view */}
                        {!drawingQuiet && pageCommentGroups.map((grp) => (
                          <Pressable
                            key={`cm-${grp.blockId}`}
                            onPress={() => {
                              pinTappedAtRef.current = Date.now();
                              setInspectComments(grp.comments);
                            }}
                            style={{
                              position: "absolute",
                              left: Math.max(4, Math.min(renderedPageWidth - 36, grp.marker.x * renderedPageWidth - 32)),
                              top: Math.max(4, grp.marker.y * renderedPageHeight - 11),
                              height: 22,
                              paddingHorizontal: 7,
                              borderRadius: 11,
                              backgroundColor: grp.marker.isAi ? ASK_BLUE : "#d97706",
                              borderWidth: 1.5,
                              borderColor: "#ffffff",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 10.5 }}>
                              {grp.comments.length > 1
                                ? t("mobile.commentChipMulti", { count: grp.comments.length })
                                : t("mobile.commentChipSingle")}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  </ScrollView>
                </ScrollView>
              </View>
            )}

            {/* PPT Slideshow Cinema Stage (supports seamless portrait <-> 90° landscape toggle, swipe/tap navigation, speaker notes, and live box-select!) */}
            {isSlideshowActive && selectedPath && currentPageMeta ? (() => {
              const stageW = activeViewerWidth > 0 ? activeViewerWidth : windowDims.width;
              const stageH = activeViewerHeight > 0 ? activeViewerHeight : windowDims.height;
              const fit = computeSlideFitRect(stageW, stageH, currentPageMeta.width, currentPageMeta.height, 0, 0);
              const slideKey = `${selectedPath}:${detail.version}:${currentPage}`;
              const slideUri = slideshowImgCache[slideKey] ?? pageCacheRef.current.get(slideKey) ?? null;
              const slideNotes = collectSlideSpeakerNotes(detail.blocks, currentPage);
              const slidePins = markerParts.filter(
                (a) => a.status !== "resolved" && (resolveAnnotationPage(a, detail.pages) ?? a.page) === currentPage,
              );
              const goSlide = (target: number) => {
                const next = clampSlidePage(target, pageCount);
                if (next === currentPageRef.current) return;
                setBoxMode(false);
                hasCropBoxRef.current = false;
                setHasCropBox(false);
                setPageSelection(null);
                setInlineDocCompose(null);
                jumpToPage(next);
              };
              // Keep the responder mounted throughout a hold, even when the HUD disappears.
              const interactiveNavEnabled = !boxMode && !hasCropBox && !pageSelection && !inlineDocCompose && !draftPin;
              const navigateTap = (x: number) => {
                const zone = classifySlideshowTapZone(stageW > 0 ? x / stageW : 0.5);
                if (zone === "next") goSlide(currentPageRef.current + 1);
                else if (zone === "prev") goSlide(currentPageRef.current - 1);
                else setSlideshowHudVisible((v) => !v);
              };
              const navigateSwipe = (dx: number, dy: number) => {
                const swipe = classifySlideshowSwipe(dx, dy, isLandscapeRotated, 40);
                if (swipe) goSlide(currentPageRef.current + (swipe === "next" ? 1 : -1));
              };

              return (
                <View
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    zIndex: 18,
                    backgroundColor: "#060911",
                  }}
                >
                  {/* Full-stage touch surface for swipe left/right & edge tap navigation */}
                  <View
                    onStartShouldSetResponder={() => interactiveNavEnabled || waitingToDraw}
                    onMoveShouldSetResponder={() => interactiveNavEnabled}
                    onResponderGrant={(evt) => {
                      const pt =
                        evt.nativeEvent.touches && evt.nativeEvent.touches.length > 0
                          ? evt.nativeEvent.touches[0]!
                          : evt.nativeEvent;
                      slideshowSwipeStartRef.current = {
                        pageX: Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX,
                        pageY: Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY,
                        locX: Number.isFinite(evt.nativeEvent.locationX) ? evt.nativeEvent.locationX : stageW / 2,
                        at: Date.now(),
                      };
                    }}
                    onResponderRelease={(evt) => {
                      const st = slideshowSwipeStartRef.current;
                      slideshowSwipeStartRef.current = null;
                      // The slide handles its own touches. A tap in the letterbox also exits Add.
                      if (st && waitingToDraw) {
                        clearActive();
                        return;
                      }
                      if (!st || !interactiveNavEnabled) return;
                      if (!slideUri && slideKey === slideError) {
                        setSlideRetry(v => v + 1);
                        return;
                      }
                      const pt =
                        evt.nativeEvent.changedTouches && evt.nativeEvent.changedTouches.length > 0
                          ? evt.nativeEvent.changedTouches[0]!
                          : evt.nativeEvent;
                      const endX = Number.isFinite(pt.pageX) ? pt.pageX : evt.nativeEvent.pageX;
                      const endY = Number.isFinite(pt.pageY) ? pt.pageY : evt.nativeEvent.pageY;
                      const rawDx = endX - st.pageX;
                      const rawDy = endY - st.pageY;
                      if (Math.hypot(rawDx, rawDy) < 18 && Date.now() - st.at < 450) navigateTap(st.locX);
                      else navigateSwipe(rawDx, rawDy);
                    }}
                    onResponderTerminate={() => {
                      slideshowSwipeStartRef.current = null;
                    }}
                    style={{
                      flex: 1,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <View
                      style={{
                        width: fit.width,
                        height: fit.height,
                        backgroundColor: "#ffffff",
                        borderRadius: isLandscapeRotated || isTrueLandscape ? 2 : 6,
                        overflow: "hidden",
                        position: "relative",
                      }}
                    >
                      {slideUri ? (
                        <Image
                          source={{ uri: slideUri }}
                          style={{ width: fit.width, height: fit.height }}
                          resizeMode="contain"
                        />
                      ) : (
                        <View style={{ flex: 1, backgroundColor: "#111827", alignItems: "center", justifyContent: "center", gap: 8 }}>
                          <ActivityIndicator color={colors.accent} />
                          <Text style={{ color: "#94a3b8", fontSize: 12 }}>
                            {slideError === slideKey ? t("review.retry") : t("mobile.loadingPage", { page: currentPage })}
                          </Text>
                        </View>
                      )}

                      {markedAreas.map((r,index) => r.page === currentPage ? (
                        <View key={"selected-"+index} pointerEvents="none" style={{
                          position:"absolute", left:r.x*fit.width,top:r.y*fit.height,width:r.w*fit.width,height:r.h*fit.height,
                          borderWidth:2,borderRadius:3,borderColor:ASK_BLUE,
                        }}>
                          {!drawingQuiet && <Text style={{alignSelf:"flex-start",backgroundColor:ASK_BLUE,color:"#fff",fontSize:10,paddingHorizontal:3}}>{index+1}</Text>}
                        </View>
                      ) : null)}
                      {/* Unresolved #N pins projected onto the live slide (tap to edit!) */}
                      {!drawingQuiet && !hasCropBox && slidePins.map((ann, index) => {
                        const proj = projectAnnotationOnPage(ann, currentPageMeta.boxes);
                        if (!proj) return null;
                        const hasBox = Boolean(proj.w && proj.h && proj.w > 0.008 && proj.h > 0.008);
                        const pinColor = ann.status === "sent" ? ASK_BLUE : "#d97706";
                        return (
                          <View key={ann.id+"-"+index} pointerEvents="box-none" style={{ position: "absolute", zIndex: 20, top: 0, left: 0, right: 0, bottom: 0 }}>
                            {hasBox ? (
                              <View
                                pointerEvents="none"
                                style={{
                                  position: "absolute",
                                  left: Math.max(0, proj.x * fit.width),
                                  top: Math.max(0, proj.y * fit.height),
                                  width: Math.max(12, proj.w! * fit.width),
                                  height: Math.max(12, proj.h! * fit.height),
                                  borderWidth: 2,
                                  borderStyle: "dashed",
                                  borderColor: pinColor,
                                  borderRadius: 4,
                                  backgroundColor: ann.status === "sent" ? "rgba(37, 99, 235, 0.12)" : "rgba(217, 119, 6, 0.14)",
                                }}
                              />
                            ) : null}
                            <Pressable
                              hitSlop={6}
                              onPress={() => openEditAnnotation(ann)}
                              style={{
                                position: "absolute",
                                left: Math.max(2, Math.min(fit.width - 26, proj.x * fit.width - (hasBox ? 4 : 11))),
                                top: Math.max(2, Math.min(fit.height - 22, proj.y * fit.height - (hasBox ? 10 : 11))),
                                minWidth: 22,
                                height: 20,
                                paddingHorizontal: 5,
                                borderRadius: 10,
                                backgroundColor: pinColor,
                                borderWidth: 1.5,
                                borderColor: "#ffffff",
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <Text style={{ color: "#ffffff", fontSize: 10, fontWeight: "700" }}>#{ann.number}</Text>
                            </Pressable>
                          </View>
                        );
                      })}

                      {/* Keep both the initial hold and subsequent adjustments in slide coordinates. */}
                      {hasCropBox ? (
                        <NativeCropOverlay
                          rect={viewportCropRect}
                          containerWidth={fit.width}
                          containerHeight={fit.height}
                          rotated90={isLandscapeRotated}
                          onGestureChange={setGestureActive}
                          onChange={(next) => {
                            viewportCropRectRef.current = next;
                            setViewportCropRect(next);
                          }}
                          onCommit={(finalRect) => {
                            viewportCropRectRef.current = finalRect;
                            setViewportCropRect(finalRect);
                            resolveViewportCropToPage(finalRect);
                          }}
                        />
                      ) : boxMode || (slideUri && interactiveNavEnabled) ? (
                        <NativeDrawOverlay
                          containerWidth={fit.width}
                          containerHeight={fit.height}
                          rotated90={isLandscapeRotated}
                          immediate={boxMode}
                          firstCorner={waitingToDraw ? firstCorner : null}
                          onGestureChange={setGestureActive}
                          onCancel={clearActive}
                          onObjectPress={boxMode ? pinFirstCorner : onObjectPress}
                          onQuickTap={(rx, ry) => {
                            if (!boxMode) navigateTap(fit.offsetX + rx * fit.width);
                            else if (retained.length) clearActive();
                            else onObjectPress(rx, ry);
                          }}
                          onSwipe={navigateSwipe}
                          onDrawComplete={commitDraw}
                        />
                      ) : null}
                    </View>
                  </View>

                  {/* Top Slideshow HUD (Exit, Page Counter, Notes, Box Select, Portrait <-> Landscape Rotation) */}
                  {slideshowHudVisible && showViewerControls ? (
                    <View
                      style={{
                        position: "absolute",
                        top: 8,
                        left: 10,
                        right: 10,
                        zIndex: 22,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("slide.exitBtn")}
                        hitSlop={HIT_SLOP}
                        onPress={() => {
                          if (!retainAreas(parts)) return;
                          setSlideshowMode(false);
                          setSlideshowNotesOpen(false);
                          if (canUseHtmlFrame && pageFrameReadyRef.current) {
                            postToPageFrame({ type: "scroll-to-page", page: currentPageRef.current });
                          }
                        }}
                        style={{
                          height: 32,
                          paddingHorizontal: 10,
                          borderRadius: 999,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          backgroundColor: "rgba(15, 23, 42, 0.80)",
                          borderWidth: 1,
                          borderColor: "rgba(255, 255, 255, 0.22)",
                        }}
                      >
                        <Icon name="ArrowLeft" size={13} color="#ffffff" />
                        <Text style={{ color: "#ffffff", fontSize: 12, fontWeight: "700" }}>
                          {t("slide.exitBtn")}
                        </Text>
                      </Pressable>

                      <View
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 999,
                          backgroundColor: "rgba(15, 23, 42, 0.78)",
                          borderWidth: 1,
                          borderColor: "rgba(255, 255, 255, 0.16)",
                        }}
                      >
                        <Text style={{ color: "#f8fafc", fontSize: 12, fontWeight: "700" }}>
                          {currentPage} / {pageCount}
                        </Text>
                      </View>

                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        {slideNotes.length > 0 ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t("slide.notesBtn")}
                            hitSlop={HIT_SLOP}
                            onPress={() => setSlideshowNotesOpen((v) => !v)}
                            style={{
                              height: 32,
                              paddingHorizontal: 9,
                              borderRadius: 999,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              backgroundColor: slideshowNotesOpen ? colors.accent : "rgba(15, 23, 42, 0.80)",
                              borderWidth: 1,
                              borderColor: slideshowNotesOpen ? colors.accent : "rgba(255, 255, 255, 0.22)",
                            }}
                          >
                            <Icon name="FileText" size={12} color="#ffffff" />
                            <Text style={{ color: "#ffffff", fontSize: 11.5, fontWeight: "700" }}>
                              {t("slide.notesBtn")}
                            </Text>
                          </Pressable>
                        ) : null}

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("mobile.boxModeBtn")}
                          hitSlop={HIT_SLOP}
                          onPress={armDraw}
                          style={{
                            height: 32,
                            paddingHorizontal: 9,
                            borderRadius: 999,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            backgroundColor: "rgba(15, 23, 42, 0.80)",
                            borderWidth: 1,
                            borderColor: "rgba(255, 255, 255, 0.22)",
                          }}
                        >
                          <Icon name="Square" size={12} color="#ffffff" />
                          <Text style={{ color: "#ffffff", fontSize: 11.5, fontWeight: "700" }}>
                            {t("mobile.boxModeBtn")}
                          </Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={landscapeMode ? t("slide.rotatePortrait") : t("slide.rotateLandscape")}
                          hitSlop={HIT_SLOP}
                          onPress={() => setLandscapeMode((prev) => !prev)}
                          style={{
                            height: 32,
                            paddingHorizontal: 10,
                            borderRadius: 999,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            backgroundColor: landscapeMode ? colors.accent : "rgba(15, 23, 42, 0.82)",
                            borderWidth: 1,
                            borderColor: landscapeMode ? colors.accent : "rgba(255, 255, 255, 0.26)",
                          }}
                        >
                          <Icon name={landscapeMode ? "RotateCcw" : "RotateCw"} size={13} color="#ffffff" />
                          <Text style={{ color: "#ffffff", fontSize: 11.5, fontWeight: "700" }}>
                            {landscapeMode ? t("slide.rotatePortrait") : t("slide.rotateLandscape")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : null}

                  {/* Speaker Notes Drawer (when open) */}
                  {!drawingQuiet && slideshowNotesOpen && slideNotes.length > 0 && !actionTarget ? (
                    <View
                      style={{
                        position: "absolute",
                        left: 12,
                        right: 12,
                        bottom: slideshowHudVisible ? 68 : 14,
                        zIndex: 21,
                        maxHeight: isWideSideLayout ? 110 : 160,
                        borderRadius: 12,
                        backgroundColor: "rgba(15, 23, 42, 0.90)",
                        borderWidth: 1,
                        borderColor: "rgba(255, 255, 255, 0.18)",
                        padding: 10,
                      }}
                    >
                      <ScrollView showsVerticalScrollIndicator>
                        <Text style={{ color: "#e2e8f0", fontSize: 12.5, lineHeight: 19 }}>
                          {slideNotes.join("\n\n")}
                        </Text>
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* Bottom Slideshow Controls: Prev / Tap-to-Seek Progress Rail / Next */}
                  {slideshowHudVisible && !drawingQuiet && !actionTarget && !boxMode && !hasCropBox ? (
                    <View
                      style={{
                        position: "absolute",
                        left: 12,
                        right: 12,
                        bottom: Math.max(10, isLandscapeRotated ? 10 : bottomInset + 6),
                        zIndex: 22,
                        gap: 6,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 10,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderRadius: 999,
                          backgroundColor: "rgba(15, 23, 42, 0.82)",
                          borderWidth: 1,
                          borderColor: "rgba(255, 255, 255, 0.18)",
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("slide.prevBtn")}
                          disabled={currentPage <= 1}
                          hitSlop={8}
                          onPress={() => goSlide(currentPage - 1)}
                          style={{
                            width: 32,
                            height: 30,
                            borderRadius: 15,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: "rgba(255, 255, 255, 0.10)",
                            opacity: currentPage <= 1 ? 0.32 : 1,
                          }}
                        >
                          <Icon name="ChevronLeft" size={16} color="#ffffff" />
                        </Pressable>

                        <Pressable
                          onLayout={(e) => {
                            slideshowRailWidthRef.current = e.nativeEvent.layout.width;
                          }}
                          onPress={(e) => {
                            const rw = slideshowRailWidthRef.current;
                            if (rw <= 10 || pageCount <= 1) return;
                            const ratio = Math.max(0, Math.min(1, e.nativeEvent.locationX / rw));
                            const target = clampSlidePage(Math.floor(ratio * pageCount) + 1, pageCount);
                            goSlide(target);
                          }}
                          style={{
                            flex: 1,
                            height: 22,
                            justifyContent: "center",
                          }}
                        >
                          <View
                            style={{
                              height: 5,
                              borderRadius: 3,
                              backgroundColor: "rgba(255, 255, 255, 0.22)",
                              overflow: "hidden",
                            }}
                          >
                            <View
                              style={{
                                width: `${Math.max(4, Math.round((currentPage / Math.max(1, pageCount)) * 100))}%`,
                                height: "100%",
                                borderRadius: 3,
                                backgroundColor: colors.accent,
                              }}
                            />
                          </View>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("slide.nextBtn")}
                          disabled={currentPage >= pageCount}
                          hitSlop={8}
                          onPress={() => goSlide(currentPage + 1)}
                          style={{
                            width: 32,
                            height: 30,
                            borderRadius: 15,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: "rgba(255, 255, 255, 0.10)",
                            opacity: currentPage >= pageCount ? 0.32 : 1,
                          }}
                        >
                          <Icon name="ChevronRight" size={16} color="#ffffff" />
                        </Pressable>
                      </View>
                      {!isWideSideLayout ? (
                        <Text style={{ color: "rgba(226, 232, 240, 0.65)", fontSize: 11, textAlign: "center" }}>
                          {t("slide.swipeHint")}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })() : null}

            {/* Keep the live page interactive until the user explicitly selects, or
                releases a stationary long press and starts a new native drag. */}
            {isVisualMediaExt(detail.ext) && !isSlideshowActive ? (
              hasCropBox ? (
                <NativeCropOverlay
                  rect={viewportCropRect}
                  containerWidth={activeViewerWidth}
                  containerHeight={activeViewerHeight}
                  rotated90={isLandscapeRotated}
                  onGestureChange={setGestureActive}
                  onChange={(next) => {
                    viewportCropRectRef.current = next;
                    setViewportCropRect(next);
                  }}
                  onCommit={(finalRect) => {
                    viewportCropRectRef.current = finalRect;
                    setViewportCropRect(finalRect);
                    resolveViewportCropToPage(finalRect);
                  }}
                />
              ) : !inlineDocCompose && !draftPin && (boxMode || (canUseHtmlFrame && !isLiveHtmlActive)) ? (
                <NativeDrawOverlay
                  containerWidth={activeViewerWidth}
                  containerHeight={activeViewerHeight}
                  rotated90={isLandscapeRotated}
                  immediate={boxMode}
                  firstCorner={waitingToDraw ? firstCorner : null}
                  onGestureChange={setGestureActive}
                  onCancel={clearActive}
                  onObjectPress={(rx, ry) => {
                    if (boxMode || isImageExt(detail.ext)) pinFirstCorner(rx, ry);
                    else if (isSlideExt(detail.ext) && pageFrameReadyRef.current) onObjectPress(rx, ry);
                  }}
                  onDrawComplete={commitDraw}
                  onPanStart={() => {
                    if (isLiveHtmlActive) {
                      postToLiveHtml({ type: "pan-start" });
                    } else if (canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "pan-start" });
                    }
                  }}
                  onPanBy={(dx, dy) => {
                    if (isLiveHtmlActive) {
                      postToLiveHtml({ type: "pan-by", dx, dy });
                    } else if (canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "pan-by", dx, dy });
                    }
                  }}
                  onPanEnd={(vx, vy) => {
                    if (isLiveHtmlActive) {
                      postToLiveHtml({ type: "pan-end", vx, vy });
                    } else if (canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "pan-end", vx, vy });
                    }
                  }}
                  onQuickTap={(rx, ry) => {
                    if (boxMode) {
                      if (retained.length || (!isLiveHtmlActive && (!isSlideExt(detail.ext) || !pageFrameReadyRef.current))) clearActive();
                      else onObjectPress(rx, ry);
                    } else if (canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "tap-at", rx, ry });
                    }
                  }}
                  onPinchStart={(rx, ry) => {
                    setFirstCorner(null);
                    if (!isLiveHtmlActive && canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "pinch-start", rx, ry });
                    }
                  }}
                  onPinchMove={(rx, ry, ratio) => {
                    if (!isLiveHtmlActive && canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "pinch-move", rx, ry, ratio });
                    }
                  }}
                  onPinchEnd={() => {
                    if (!isLiveHtmlActive && canUseHtmlFrame && pageFrameReadyRef.current) {
                      postToPageFrame({ type: "pinch-end" });
                    }
                  }}
                />
              ) : null
            ) : null}

            {/* Dock away from the current box. Hide all floating actions during direct manipulation. */}
            {drawingQuiet ? null : !inlineDocCompose && parts.length > 0 && (isWideSideLayout || retained.length > 0 || pageSelection?.isRegion) ? (
              <MobileSelectionTray
                colors={colors} width={activeViewerWidth} height={activeViewerHeight}
                parts={parts}
                managing={managing} busy={resolving || loading || sending}
                canRedraw={!!pageSelection?.isRegion}
                dockTop={hasCropBox && cropNearBottom && viewportCropRect.y + viewportCropRect.h / 2 > 0.5}
                allowFlip={hasCropBox && cropNearTop && cropNearBottom}
                onManage={() => setManaging(m => !m)} onAdd={pageSelection || isVisualMediaExt(detail.ext) ? addArea : undefined} onRedraw={armDraw}
                onClose={() => retainAreas([])} onNote={noteSelection}
                onAsk={() => composeSelection("ask")} onEdit={() => composeSelection("edit")}
                onJump={jumpToArea}
                onRemove={(index) => {
                  const rest = parts.filter((_,i) => i !== index);
                  if (retainAreas(rest)) setManaging(rest.length > 0);
                }}
              />
            ) : actionTarget ? (
              isWideSideLayout && inlineDocCompose ? (
                <View
                  style={{
                    position: "absolute",
                    top: 44,
                    bottom: 8,
                    ...(landscapeComposeSide === "left" ? { left: 8 } : { right: 8 }),
                    width: Math.min(284, Math.max(198, Math.round(activeViewerWidth * 0.46))),
                    zIndex: 22,
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: inlineDocCompose === "ask" ? ASK_BLUE : colors.accent,
                    borderRadius: 12,
                    paddingHorizontal: 9,
                    paddingVertical: 7,
                    gap: 6,
                    elevation: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <Text numberOfLines={1} style={{ flex: 1, color: ASK_BLUE, fontSize: 11.5, fontWeight: "700" }}>
                      {actionTarget.regions ? t("review.selection", { count: parts.length }) : actionTarget.isRegion
                        ? `${Math.round((actionTarget.w ?? 0) * 100)}%×${Math.round((actionTarget.h ?? 0) * 100)}%`
                        : actionTarget.selectedText || actionTarget.quote || t("mobile.selectedSentence")}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      hitSlop={6}
                      onPress={() => setLandscapeComposeSide((s) => (s === "right" ? "left" : "right"))}
                      style={{
                        paddingHorizontal: 5,
                        paddingVertical: 2,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                        borderWidth: 1,
                        borderColor: colors.border,
                      }}
                    >
                      <Icon name="ArrowLeftRight" size={13} color={colors.foreground} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.collapseComposer")}
                      hitSlop={6}
                      onPress={() => setInlineDocCompose(null)}
                      style={{ padding: 2 }}
                    >
                      <Icon name="ChevronDown" size={15} color={colors.foregroundMuted} />
                    </Pressable>
                    <Pressable
                      hitSlop={6}
                      onPress={() => retainAreas([])}
                      style={{ padding: 2 }}
                    >
                      <Icon name="X" size={15} color={colors.foregroundMuted} />
                    </Pressable>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {(["edit", "ask"] as const).map((m) => {
                      const active = inlineDocCompose === m;
                      const activeBg = m === "ask" ? ASK_BLUE : colors.accent;
                      return (
                        <Pressable
                          key={m}
                          onPress={() => {
                            setComposerMode(m);
                            setInlineDocCompose(m);
                          }}
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 3,
                            borderRadius: 9,
                            backgroundColor: active ? activeBg : colors.surface0,
                            borderWidth: 1,
                            borderColor: active ? activeBg : colors.border,
                          }}
                        >
                          <Text
                            style={{
                              color: active ? (m === "ask" ? "#ffffff" : colors.accentForeground) : colors.foregroundMuted,
                              fontSize: 10.5,
                              fontWeight: "700",
                            }}
                          >
                            {m === "ask" ? t("mobile.askShort") : t("mobile.editShort")}
                          </Text>
                        </Pressable>
                      );
                    })}
                    <Pressable
                      onPress={() => setAgentPickerOpen(true)}
                      style={{
                        flex: 1,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 2,
                        paddingHorizontal: 6,
                        paddingVertical: 3,
                        borderRadius: 7,
                        backgroundColor: colors.surface0,
                        borderWidth: 1,
                        borderColor: colors.border,
                      }}
                    >
                      <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 10.5 }}>
                        {activeAgent?.title ?? recipientPrompt}
                      </Text>
                      <Icon name="ChevronDown" size={10} color={colors.foregroundMuted} />
                    </Pressable>
                  </View>

                  <View
                    style={{
                      flex: 1,
                      minHeight: 54,
                      backgroundColor: colors.surface0,
                      borderColor: inlineDocCompose === "ask" ? ASK_BLUE : colors.accent,
                      borderWidth: 1,
                      borderRadius: 10,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                    }}
                  >
                    <ImeSafeTextInput
                      multiline
                      autoFocus
                      initialValue={extraInstructionDraft.text}
                      resetKey={extraInstructionDraft.seq}
                      valueRef={extraInstructionRef}
                      onValueChange={saveComposeDraftToCache}
                      onNonEmptyChange={setExtraInstructionHasText}
                      placeholder={
                        inlineDocCompose === "ask"
                          ? t("review.askAreas")
                          : t("review.placeholder")
                      }
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        flex: 1,
                        minHeight: 44,
                        color: colors.foreground,
                        paddingHorizontal: 0,
                        paddingVertical: 2,
                        fontSize: 13,
                        lineHeight: 18,
                        textAlignVertical: "top",
                      }}
                    />
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <View />
                    <Pressable
                      disabled={sending || !activeAgent || !extraInstructionHasText}
                      onPress={() => void handleSendInlineSelection()}
                      style={{
                        height: 32,
                        paddingHorizontal: 14,
                        borderRadius: 9,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        backgroundColor: inlineDocCompose === "ask" ? ASK_BLUE : colors.accent,
                        opacity: sending || !activeAgent || !extraInstructionHasText ? 0.4 : 1,
                      }}
                    >
                      <Icon
                        name="Send"
                        size={12}
                        color={inlineDocCompose === "ask" ? "#ffffff" : colors.accentForeground}
                      />
                      <Text
                        style={{
                          color: inlineDocCompose === "ask" ? "#ffffff" : colors.accentForeground,
                          fontWeight: "700",
                          fontSize: 12,
                        }}
                      >
                        {sending ? "..." : inlineDocCompose === "ask" ? t("mobile.askShort") : t("mobile.editShort")}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
              <View
                style={{
                  position: "absolute",
                  left: 8,
                  right: 8,
                  bottom: 8,
                  zIndex: 20,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: ASK_BLUE,
                  borderRadius: 12,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  gap: 6,
                  elevation: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Pressable
                    onPress={() => {
                      if (!pageSelection || actionTarget.isRegion) return;
                      resetQuoteTrimDraft(actionTarget.selectedText || actionTarget.quote);
                      setQuoteTrimOpen(true);
                    }}
                    style={{ flex: 1, gap: 1 }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{ color: colors.foreground, fontSize: 12.5 }}
                    >
                      <Text style={{ color: ASK_BLUE, fontWeight: "700" }}>
                        {actionTarget.regions ? t("review.selection", { count: parts.length }) : actionTarget.isRegion
                          ? isImageExt(detail.ext)
                            ? t("mobile.regionImageTitle", {
                                w: Math.round((actionTarget.w ?? 0) * 100),
                                h: Math.round((actionTarget.h ?? 0) * 100),
                              })
                            : t("mobile.regionTitle", {
                                page: actionTarget.page,
                                w: Math.round((actionTarget.w ?? 0) * 100),
                                h: Math.round((actionTarget.h ?? 0) * 100),
                              })
                          : actionTarget.isFree
                            ? t("mobile.selectedSentence")
                            : actionTarget.blockIds.length > 1
                              ? t("mobile.selectedMultiBlocks", { count: actionTarget.blockIds.length })
                              : actionTarget.blockIds[0]
                                ? actionTarget.blockIds[0]
                                : t("mobile.selectedRegion")}
                        {actionTarget.isRegion && !actionTarget.selectedText && !actionTarget.quote ? "" : " · "}
                      </Text>
                      {actionTarget.isRegion
                        ? actionTarget.selectedText || actionTarget.quote || ""
                        : actionTarget.selectedText || actionTarget.quote || t("mobile.tapToExcerpt")}
                    </Text>
                  </Pressable>
                  {!inlineDocCompose ? (
                    <Pressable accessibilityRole="button" onPress={addArea}
                      style={{ minHeight: 38, justifyContent: "center", paddingHorizontal: 6 }}>
                      <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "600" }}>{t("review.addArea")}</Text>
                    </Pressable>
                  ) : null}
                  {!inlineDocCompose && !actionTarget.isRegion && !actionTarget.isFree && actionTarget.blockIds.length > 0 ? (
                    <Pressable
                      onPress={expandPageSelectionNext}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 11.5, fontWeight: "600" }}>
                        {t("mobile.addNextBlock")}
                      </Text>
                    </Pressable>
                  ) : null}
                  {inlineDocCompose ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.collapseComposer")}
                      hitSlop={6}
                      onPress={() => setInlineDocCompose(null)}
                      style={{ padding: 2 }}
                    >
                      <Icon name="ChevronDown" size={16} color={colors.foregroundMuted} />
                    </Pressable>
                  ) : null}
                  <Pressable
                    hitSlop={6}
                    onPress={() => retainAreas([])}
                    style={{ padding: 2 }}
                  >
                    <Icon name="X" size={16} color={colors.foregroundMuted} />
                  </Pressable>
                </View>

                {inlineDocCompose ? (
                  /* In-place inline prompt composer right on the Document tab — write while seeing the doc/image/crop box! */
                  <View style={{ gap: 6 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                      {(["edit", "ask"] as const).map((m) => {
                        const active = inlineDocCompose === m;
                        const activeBg = m === "ask" ? ASK_BLUE : colors.accent;
                        return (
                          <Pressable
                            key={m}
                            onPress={() => {
                              setComposerMode(m);
                              setInlineDocCompose(m);
                            }}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 3.5,
                              borderRadius: 10,
                              backgroundColor: active ? activeBg : colors.surface0,
                              borderWidth: 1,
                              borderColor: active ? activeBg : colors.border,
                            }}
                          >
                            <Text
                              style={{
                                color: active ? (m === "ask" ? "#ffffff" : colors.accentForeground) : colors.foregroundMuted,
                                fontSize: 11,
                                fontWeight: "700",
                              }}
                            >
                              {m === "ask" ? t("mobile.askShort") : t("mobile.editShort")}
                            </Text>
                          </Pressable>
                        );
                      })}
                      <Pressable
                        onPress={() => setAgentPickerOpen(true)}
                        style={{
                          flex: 1,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 3,
                          paddingHorizontal: 7,
                          paddingVertical: 3.5,
                          borderRadius: 8,
                          backgroundColor: colors.surface0,
                          borderWidth: 1,
                          borderColor: colors.border,
                        }}
                      >
                        <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 11 }}>
                          {activeAgent?.title ?? recipientPrompt}
                        </Text>
                        <Icon name="ChevronDown" size={11} color={colors.foregroundMuted} />
                      </Pressable>
                      <Pressable
                        hitSlop={4}
                        onPress={() =>
                          insertTargetToNativeMobileComposer({
                            target: {
                              blockId: actionTarget.blockIds[0] ?? null,
                              regions: dispatchRegions(actionTarget, detail.version),
                              page: actionTarget.page,
                              x: actionTarget.x,
                              y: actionTarget.y,
                              w: actionTarget.w,
                              h: actionTarget.h,
                              selectedText: actionTarget.selectedText,
                              quote: actionTarget.quote,
                            },
                            mode: inlineDocCompose,
                          })
                        }
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 3.5,
                          borderRadius: 8,
                          backgroundColor: colors.surface0,
                          borderWidth: 1,
                          borderColor: colors.border,
                        }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 10.5, fontWeight: "600" }}>
                          {t("mobile.nativeComposerBtn")}
                        </Text>
                      </Pressable>
                    </View>

                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "flex-end",
                        gap: 6,
                        backgroundColor: colors.surface0,
                        borderColor: inlineDocCompose === "ask" ? ASK_BLUE : colors.accent,
                        borderWidth: 1,
                        borderRadius: 12,
                        paddingLeft: 10,
                        paddingRight: 6,
                        paddingVertical: 5,
                      }}
                    >
                      <ImeSafeTextInput
                        multiline
                        autoFocus
                        initialValue={extraInstructionDraft.text}
                        resetKey={extraInstructionDraft.seq}
                        valueRef={extraInstructionRef}
                        onValueChange={saveComposeDraftToCache}
                        onNonEmptyChange={setExtraInstructionHasText}
                        placeholder={
                          inlineDocCompose === "ask"
                            ? t("review.askAreas")
                            : t("review.placeholder")
                        }
                        placeholderTextColor={colors.foregroundMuted}
                        style={{
                          flex: 1,
                          minHeight: 34,
                          maxHeight: 92,
                          color: colors.foreground,
                          paddingHorizontal: 0,
                          paddingVertical: 4,
                          fontSize: 13.5,
                          lineHeight: 19,
                          textAlignVertical: "top",
                        }}
                      />
                      <Pressable
                        disabled={sending || !activeAgent || !extraInstructionHasText}
                        onPress={() => void handleSendInlineSelection()}
                        style={{
                          height: 32,
                          paddingHorizontal: 12,
                          borderRadius: 10,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          backgroundColor: inlineDocCompose === "ask" ? ASK_BLUE : colors.accent,
                          opacity: sending || !activeAgent || !extraInstructionHasText ? 0.4 : 1,
                        }}
                      >
                        <Icon
                          name="Send"
                          size={12}
                          color={inlineDocCompose === "ask" ? "#ffffff" : colors.accentForeground}
                        />
                        <Text
                          style={{
                            color: inlineDocCompose === "ask" ? "#ffffff" : colors.accentForeground,
                            fontWeight: "700",
                            fontSize: 12,
                          }}
                        >
                          {sending ? "..." : inlineDocCompose === "ask" ? t("mobile.askShort") : t("mobile.editShort")}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Pressable
                      onPress={() => openInlineDocCompose("ask")}
                      style={{
                        flex: 1.2,
                        paddingVertical: 9,
                        borderRadius: 8,
                        backgroundColor: ASK_BLUE,
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 12.5 }}>
                        {t("web.askSelectionBtn")}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => openInlineDocCompose("edit")}
                      style={{
                        flex: 1.2,
                        paddingVertical: 9,
                        borderRadius: 8,
                        backgroundColor: colors.accent,
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 12.5 }}>
                        {t("web.editSelectionBtn")}
                      </Text>
                    </Pressable>
                    {(() => {
                      const matchedComments = detail.nativeComments.filter(
                        (c) => !c.resolved && c.blockId && actionTarget.blockIds.includes(c.blockId),
                      );
                      if (matchedComments.length > 0) {
                        return (
                          <Pressable
                            onPress={() => setInspectComments(matchedComments)}
                            style={{
                              flex: 1,
                              paddingVertical: 9,
                              borderRadius: 8,
                              backgroundColor: "#d97706",
                              alignItems: "center",
                            }}
                          >
                            <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 12.5 }}>
                              {t("mobile.viewCommentsBtn", { count: matchedComments.length })}
                            </Text>
                          </Pressable>
                        );
                      }
                      return (
                        <Pressable
                          onPress={() => {
                            openDraftPin({
                              page: actionTarget.page,
                              x: actionTarget.saveX ?? actionTarget.x,
                              y: actionTarget.saveY ?? actionTarget.y,
                              w: actionTarget.saveW ?? actionTarget.w,
                              h: actionTarget.saveH ?? actionTarget.h,
                              blockId: actionTarget.blockIds[0] ?? null,
                              quote: actionTarget.selectedText || actionTarget.quote,
                              coordSpace: actionTarget.coordSpace,
                              anchorSelector: actionTarget.anchorSelector,
                              anchorTargets: actionTarget.anchorTargets,
                              anchorText: actionTarget.anchorText,
                              timingStep: actionTarget.timingStep,
                              htmlHash: actionTarget.htmlHash,
                              htmlPageSig: actionTarget.htmlPageSig,
                              scrollRatio: actionTarget.scrollRatio,
                            });
                          }}
                          style={{
                            flex: 0.9,
                            paddingVertical: 9,
                            borderRadius: 8,
                            backgroundColor: colors.surface2,
                            alignItems: "center",
                          }}
                        >
                          <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12.5 }}>
                            {t("mobile.pinShort")}
                          </Text>
                        </Pressable>
                      );
                    })()}
                    {!actionTarget.isRegion && detail.canDirectEditBlocks && actionTarget.blockIds.length === 1 ? (
                      <Pressable
                        onPress={() => {
                          const blk = detail.blocks.find((b) => b.id === actionTarget.blockIds[0]);
                          if (!blk) return;
                          setActionBlock(blk);
                          resetEditingBlock(blk.text);
                          setInlineEditing(true);
                        }}
                        style={{
                          flex: 0.9,
                          paddingVertical: 9,
                          borderRadius: 8,
                          backgroundColor: colors.surface2,
                          alignItems: "center",
                        }}
                      >
                        <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12.5 }}>
                          {t("mobile.editTextShort")}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                )}
              </View>
              )
            ) : recentSentBanner ? (
              <View
                style={{
                  position: "absolute",
                  left: 10,
                  right: 10,
                  bottom: 10,
                  zIndex: 20,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: 12,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: recentSentBanner.mode === "ask" ? ASK_BLUE : colors.statusSuccess,
                  elevation: 6,
                }}
              >
                <Icon
                  name="CheckCircle2"
                  size={15}
                  color={recentSentBanner.mode === "ask" ? ASK_BLUE : colors.statusSuccess}
                />
                <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  {t("mobile.sentStayToast", { title: recentSentBanner.agentTitle })}
                </Text>
                <Pressable
                  onPress={() => {
                    setRecentSentBanner(null);
                    setTab("chat");
                  }}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: recentSentBanner.mode === "ask" ? ASK_BLUE : colors.accent,
                  }}
                >
                  <Text
                    style={{
                      color: recentSentBanner.mode === "ask" ? "#ffffff" : colors.accentForeground,
                      fontSize: 11.5,
                      fontWeight: "700",
                    }}
                  >
                    {t("mobile.viewChatReplyBtn")}
                  </Text>
                </Pressable>
                <Pressable hitSlop={6} onPress={() => setRecentSentBanner(null)} style={{ padding: 2 }}>
                  <Icon name="X" size={14} color={colors.foregroundMuted} />
                </Pressable>
              </View>
            ) : null}

            {/* Floating ultra-compact Landscape mini-toolbar (non-slideshow fullscreen only) */}
            {isFullscreenChromeHidden && !isSlideshowActive && showViewerControls ? (
              <View
                style={{
                  position: "absolute",
                  top: 8,
                  right: 10,
                  zIndex: 25,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                {isSlideExt(detail.ext) && detail.pages.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("slide.playBtn")}
                    hitSlop={HIT_SLOP}
                    onPress={() => {
                      setBoxMode(false);
                      hasCropBoxRef.current = false;
                      setHasCropBox(false);
                      setPageSelection(null);
                      setInlineDocCompose(null);
                      setSlideshowHudVisible(true);
                      setSlideshowMode(true);
                    }}
                    style={{
                      height: 30,
                      paddingHorizontal: 10,
                      borderRadius: 999,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      backgroundColor: colors.accent,
                    }}
                  >
                    <Icon name="Play" size={12} color={colors.accentForeground} />
                    <Text style={{ color: colors.accentForeground, fontSize: 11.5, fontWeight: "700" }}>
                      {t("slide.playBtn")}
                    </Text>
                  </Pressable>
                ) : null}
                {isVisualMediaExt(detail.ext) ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("mobile.boxModeBtn")}
                    hitSlop={HIT_SLOP}
                    onPress={armDraw}
                    style={{
                      height: 30,
                      paddingHorizontal: 9,
                      borderRadius: 999,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      backgroundColor: "rgba(15, 23, 42, 0.72)",
                      borderWidth: 1,
                      borderColor: "rgba(255, 255, 255, 0.24)",
                    }}
                  >
                    <Icon name="Square" size={12} color="#ffffff" />
                    <Text style={{ color: "#ffffff", fontSize: 11.5, fontWeight: "700" }}>
                      {t("mobile.boxModeBtn")}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("common.refresh")}
                  hitSlop={HIT_SLOP}
                  onPress={() => void refreshCurrentDoc({ forceReloadHtml: true })}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "rgba(15, 23, 42, 0.72)",
                    borderWidth: 1,
                    borderColor: "rgba(255, 255, 255, 0.24)",
                  }}
                >
                  <Icon name="RefreshCw" size={13} color="#ffffff" />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.portraitBtn")}
                  hitSlop={HIT_SLOP}
                  onPress={() => setLandscapeMode(false)}
                  style={{
                    height: 30,
                    paddingHorizontal: 10,
                    borderRadius: 999,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    backgroundColor: "rgba(15, 23, 42, 0.78)",
                    borderWidth: 1,
                    borderColor: "rgba(255, 255, 255, 0.28)",
                  }}
                >
                  <Icon name="RotateCcw" size={13} color="#ffffff" />
                  <Text style={{ color: "#ffffff", fontSize: 11.5, fontWeight: "700" }}>
                    {t("mobile.portraitBtn")}
                  </Text>
                </Pressable>
              </View>
            ) : null}
            </View>
            </NativeViewerSurface>
          </View>
        ) : null}

        {tab === "feedback" && detail ? (
          /* Feedback & Batch-Send Center */
          <View style={{ flex: 1 }}>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 10, paddingBottom: 20 }}>
              <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13 }}>
                {t("mobile.pageNotesHeader", { count: detail.annotations.length })}
              </Text>
              {detail.annotations.some(a => a.status === "resolved") && (
                <Pressable accessibilityRole="button" onPress={() => setShowCompleted(v => !v)} style={{paddingVertical: 10}}>
                  <Text style={{color: colors.foregroundMuted, fontSize: 13}}>
                    {showCompleted ? t("web.collapseResolved") : t("web.expandResolved", {count: detail.annotations.filter(a => a.status === "resolved").length})}
                  </Text>
                </Pressable>
              )}
              {detail.annotations.length === 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
                  {t("mobile.pageNotesEmpty")}
                </Text>
              ) : (
                (() => {
                  // Unresolved annotations ALWAYS appear first (`open` -> `sent` -> `resolved` newest-first)
                  void draftCacheTick;
                  const sortedAnns = sortAnnotationsForDisplay(previewNotes);
                  const unresolvedCount = sortedAnns.filter((a) => a.status !== "resolved").length;
                  const resolvedCount = sortedAnns.length - unresolvedCount;
                  const showSectionHeaders = unresolvedCount > 0 && resolvedCount > 0;
                  let renderedResolvedHeader = false;
                  return sortedAnns.filter(a => showCompleted || a.status !== "resolved").map((ann, idx) => {
                    const livePage = resolveAnnotationPage(ann, detail.pages) ?? ann.page;
                    const hasEditDraft = mobileAnnEditDraftCache.has(`${docDraftKey}::${ann.id}`);
                    const showUnresolvedHeader = showSectionHeaders && idx === 0;
                    const showResolvedHeaderNow =
                      showSectionHeaders && ann.status === "resolved" && !renderedResolvedHeader;
                    if (showResolvedHeaderNow) renderedResolvedHeader = true;
                    return (
                      <View key={ann.id} style={{ gap: 6 }}>
                        {showUnresolvedHeader ? (
                          <Text style={{ color: colors.statusWarning, fontSize: 11.5, fontWeight: "700" }}>
                            {t("mobile.unresolvedSection", { count: unresolvedCount })}
                          </Text>
                        ) : null}
                        {showResolvedHeaderNow ? (
                          <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, fontWeight: "700", marginTop: 4 }}>
                            {t("mobile.resolvedSection", { count: resolvedCount })}
                          </Text>
                        ) : null}
                        <View
                          style={{
                            backgroundColor: colors.surface1,
                            borderColor:
                              ann.status === "open"
                                ? colors.statusWarning
                                : ann.status === "sent"
                                  ? ASK_BLUE
                                  : colors.border,
                            borderWidth: 1,
                            borderRadius: 9,
                            padding: 10,
                            gap: 5,
                            opacity: ann.status === "resolved" ? 0.85 : 1,
                          }}
                        >
                          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 6 }}>
                            <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                              #{ann.number} · {ann.paragraphLocation === null ? t("block.unplaced") : t("block.pageLabel", { page: livePage })}
                              {ann.blockId ? ` · ${ann.blockId}` : ""}
                            </Text>
                            <Text
                              style={{
                                color:
                                  ann.status === "resolved"
                                    ? colors.statusSuccess
                                    : ann.status === "sent"
                                      ? ASK_BLUE
                                      : colors.statusWarning,
                                fontSize: 11.5,
                                fontWeight: "600",
                              }}
                            >
                              {ann.status === "resolved"
                                ? t("common.resolved")
                                : ann.status === "sent"
                                  ? ann.targetAgentTitle
                                    ? t("web.statusSentNamed", { title: ann.targetAgentTitle.slice(0, 10) })
                                    : t("web.statusSent")
                                  : t("web.statusPending")}
                            </Text>
                          </View>
                          {ann.quote ? (
                            <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }} numberOfLines={2}>
                              “{ann.quote}”
                            </Text>
                          ) : null}
                          <Text style={{ color: colors.foreground, fontSize: 13 }}>{ann.body}</Text>
                          {ann.attachments?.map((file, i) => (
                            <View key={i} style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
                              <Icon name="Paperclip" size={13} color={colors.foregroundMuted} />
                              <Text style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
                                {file.fileName} · {formatAttachmentSize(file.size)}
                              </Text>
                            </View>
                          ))}
                          {ann.resolution ? (
                            <Text style={{ color: colors.statusSuccess, fontSize: 12 }}>✓ {ann.resolution}</Text>
                          ) : null}
                          <View style={{ flexDirection: "row", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
                            {ann.paragraphLocation !== null && <Pressable
                              onPress={() => {
                                if (isLiveHtmlActive) {
                                  setTab("pages");
                                  if (
                                    ann.htmlHash ||
                                    ann.anchorSelector ||
                                    ann.anchorText ||
                                    (typeof ann.scrollRatio === "number" && ann.scrollRatio > 0)
                                  ) {
                                    setTimeout(() => {
                                      postToLiveHtml({
                                        type: "restore-position",
                                        ...(ann.htmlHash ? { hash: ann.htmlHash } : {}),
                                        ...(ann.anchorSelector ? { anchorSelector: ann.anchorSelector } : {}),
                                        ...(ann.anchorText ? { anchorText: ann.anchorText } : {}),
                                        ...(typeof ann.scrollRatio === "number" ? { scrollRatio: ann.scrollRatio } : {}),
                                      });
                                    }, 60);
                                  }
                                } else {
                                  jumpToPage(livePage, true, ann.paragraphLocation ? { x: ann.x, y: ann.y } : undefined);
                                }
                              }}
                              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: colors.surface2 }}
                            >
                              <Text style={{ color: colors.foreground, fontSize: 12 }}>
                                {t("mobile.viewPageBtn", { page: livePage })}
                              </Text>
                            </Pressable>}
                            <Pressable
                              onPress={() => openEditAnnotation(ann)}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 6,
                                backgroundColor: hasEditDraft ? colors.accent : colors.surface2,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                              }}
                            >
                              <Text
                                style={{
                                  color: hasEditDraft ? colors.accentForeground : colors.foreground,
                                  fontSize: 12,
                                  fontWeight: hasEditDraft ? "700" : "500",
                                }}
                              >
                                {hasEditDraft ? `${t("common.edit")} · ${t("mobile.draftBadge")}` : t("common.edit")}
                              </Text>
                            </Pressable>
                            {ann.targetAgentId && (onOpenAgent || ann.targetAgentId === selectedAgentId) && agents.some(a => a.id === ann.targetAgentId) ? (
                              <Pressable
                                onPress={() => {
                                  if (ann.targetAgentId === selectedAgentId) setTab("chat");
                                  else onOpenAgent?.(ann.targetAgentId!);
                                }}
                                style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: colors.surface2 }}
                              >
                                <Text style={{ color: colors.foreground, fontSize: 12 }}>
                                  {t("common.viewSession")}
                                </Text>
                              </Pressable>
                            ) : null}
                            <Pressable
                              onPress={async () => {
                                if (!selectedPath) return;
                                const nextStatus = ann.status === "resolved" ? "open" : "resolved";
                                const updated = await callUpdateAnn({
                                  workspaceId,
                                  relPath: selectedPath,
                                  id: ann.id,
                                  status: nextStatus,
                                });
                                setDetail((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        annotations: prev.annotations.map((a) =>
                                          a.id === updated.annotation.id ? updated.annotation : a,
                                        ),
                                      }
                                    : prev,
                                );
                              }}
                              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: colors.surface2 }}
                            >
                              <Text style={{ color: colors.foreground, fontSize: 12 }}>
                                {ann.status === "resolved" ? t("common.reopen") : t("common.markResolved")}
                              </Text>
                            </Pressable>
                            <Pressable
                              onPress={async () => {
                                if (!selectedPath) return;
                                await callDeleteAnn({ workspaceId, relPath: selectedPath, id: ann.id });
                                mobileAnnEditDraftCache.delete(`${docDraftKey}::${ann.id}`);
                                bumpDraftCacheTick();
                                setDetail((prev) =>
                                  prev ? { ...prev, annotations: prev.annotations.filter((a) => a.id !== ann.id) } : prev,
                                );
                              }}
                              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: colors.surface2 }}
                            >
                              <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                                {t("common.delete")}
                              </Text>
                            </Pressable>
                          </View>
                        </View>
                      </View>
                    );
                  });
                })()
              )}

              {detail.nativeComments.length > 0 ? (
                <>
                  <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13, marginTop: 6 }}>
                    {t("mobile.wordCommentsHeader", {
                      selected: selectedNativeIds.length,
                      total: detail.nativeComments.length,
                    })}
                  </Text>
                  {[
                    ...detail.nativeComments.filter((c) => !c.resolved),
                    ...detail.nativeComments.filter((c) => c.resolved),
                  ]
                    .slice(0, 50)
                    .map((c) => {
                    const picked = selectedNativeIds.includes(c.id);
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => {
                          if (c.resolved) return;
                          setSelectedNativeIds((prev) =>
                            prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                          );
                        }}
                        style={{
                          backgroundColor: colors.surface1,
                          borderColor: picked ? colors.accent : colors.border,
                          borderWidth: 1,
                          borderRadius: 9,
                          padding: 10,
                          gap: 4,
                        }}
                      >
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                          {picked ? t("mobile.queuedTag") : t("mobile.docNoteTag")} · [{c.id}]{" "}
                          {c.author || t("common.user")} ·{" "}
                          {c.resolved
                            ? t("common.resolved")
                            : isAiNativeComment(c.text)
                              ? t("mobile.aiCmdTag")
                              : t("mobile.humanNoteTag")}
                        </Text>
                        {c.quotedText ? (
                          <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }} numberOfLines={2}>
                            “{c.quotedText}”
                          </Text>
                        ) : null}
                        <Text style={{ color: colors.foreground, fontSize: 13 }}>{c.text}</Text>
                      </Pressable>
                    );
                  })}
                </>
              ) : null}

              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6 }}>
                <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13 }}>
                  {t("mobile.editsHeader", { count: detail.userEdits.length })}
                </Text>
                {detail.userEdits.length > 0 && selectedPath ? (
                  <Pressable
                    onPress={async () => {
                      await callClearEdits({ workspaceId, relPath: selectedPath, includeAll: true });
                      setSelectedEditIds([]);
                      setDetail((prev) => (prev ? { ...prev, userEdits: [] } : prev));
                    }}
                    style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.surface2 }}
                  >
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                      {t("common.clear")}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {detail.userEdits.length === 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
                  {t("mobile.editsEmpty")}
                </Text>
              ) : (
                [
                  ...detail.userEdits.filter((e) => !e.acknowledged),
                  ...detail.userEdits.filter((e) => e.acknowledged),
                ].map((ed) => {
                  const picked = !ed.acknowledged && selectedEditIds.includes(ed.id);
                  return (
                    <Pressable
                      key={ed.id}
                      onPress={() => {
                        if (ed.acknowledged) return;
                        setSelectedEditIds((prev) =>
                          prev.includes(ed.id) ? prev.filter((x) => x !== ed.id) : [...prev, ed.id],
                        );
                      }}
                      style={{
                        backgroundColor: colors.surface1,
                        borderColor: picked ? colors.accent : colors.border,
                        borderWidth: 1,
                        borderRadius: 9,
                        padding: 10,
                        gap: 4,
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                        {picked ? t("mobile.queuedTag") : t("mobile.recordedOnlyTag")} · [{ed.blockId}]{" "}
                        {ed.acknowledged
                          ? t("web.editStatusAck")
                          : picked
                            ? t("web.editStatusPicked")
                            : t("web.editStatusDirect")}
                      </Text>
                      {ed.before ? (
                        <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                          {t("mobile.beforePrefix", { text: ed.before.slice(0, 160) })}
                        </Text>
                      ) : null}
                      {ed.after ? (
                        <Text style={{ color: colors.statusSuccess, fontSize: 12 }}>
                          {t("mobile.afterPrefix", { text: ed.after.slice(0, 160) })}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })
              )}
            </ScrollView>

            {/* Fixed bottom batch-send bar */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 8,
                backgroundColor: colors.surface1,
                borderTopWidth: 1,
                borderTopColor: colors.border,
              }}
            >
              <Pressable
                onPress={() => setAgentPickerOpen(true)}
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  height: 36,
                  paddingHorizontal: 8,
                  borderRadius: 8,
                  backgroundColor: colors.surface0,
                  borderWidth: 1,
                  borderColor: colors.border,
                }}
              >
                <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 12 }}>
                  {activeAgent?.title ?? recipientPrompt}
                </Text>
                <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
              </Pressable>
              <Pressable
                disabled={sending || !activeAgent || openFeedbackCount === 0}
                onPress={() => void handleSendToAgent(true)}
                style={{
                  height: 36,
                  paddingHorizontal: 14,
                  borderRadius: 8,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.accent,
                  opacity: sending || !activeAgent || openFeedbackCount === 0 ? 0.4 : 1,
                }}
              >
                <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 12.5 }}>
                  {sending ? t("web.sending") : t("mobile.sendCountBtn", { count: openFeedbackCount })}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>

      {/* Native Android-style Bottom Navigation Bar (hidden while soft keyboard or full-screen landscape is active) */}
      {!keyboardVisible && !isFullscreenChromeHidden ? (
        <View
          style={{
            flexDirection: "row",
            backgroundColor: colors.surface1,
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingBottom: bottomInset,
            paddingTop: 5,
          }}
        >
          {(
            [
              { id: "pages", label: t("mobile.tabDoc"), icon: "FileText" },
              { id: "chat", label: t("mobile.tabChat"), icon: "MessageSquare" },
              { id: "feedback", label: t("mobile.tabNotes"), icon: "ClipboardList", badge: openFeedbackCount },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            const tint = active ? colors.accent : colors.foregroundMuted;
            const badge = "badge" in item ? item.badge : 0;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => setTab(item.id)}
                style={{
                  flex: 1,
                  height: 44,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 2,
                }}
              >
                <View style={{ position: "relative" }}>
                  <Icon name={item.icon} size={19} color={tint} />
                  {badge > 0 ? (
                    <View
                      style={{
                        position: "absolute",
                        top: -4,
                        right: -10,
                        minWidth: 15,
                        height: 15,
                        paddingHorizontal: 3,
                        borderRadius: 8,
                        backgroundColor: colors.accent,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Text style={{ color: colors.accentForeground, fontSize: 9.5, fontWeight: "700" }}>
                        {badge > 99 ? "99+" : badge}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text style={{ color: tint, fontSize: 10.5, fontWeight: active ? "700" : "500" }}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      </View>

      {/* Modal 1: Paragraph Action Sheet (read-only menu; direct text edit switches to keyboard-safe overlay below) */}
      <Modal
        title={
          actionBlock
            ? t("mobile.modalBlockActionsTitle", {
                id: actionBlock.id,
                page: blockPageMap.get(actionBlock.id)
                  ? ` · ${t("block.pageLabel", { page: blockPageMap.get(actionBlock.id)!.page })}`
                  : "",
              })
            : ""
        }
        open={actionBlock !== null && !inlineEditing}
        onOpenChange={(open) => {
          if (!open && !inlineEditing) {
            setActionBlock(null);
          }
        }}
      >
        <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
          {actionBlock ? (
            <>
              <View
                style={{
                  backgroundColor: colors.surface1,
                  borderLeftWidth: 3,
                  borderLeftColor: colors.accent,
                  borderRadius: 6,
                  padding: 10,
                }}
              >
                <Text selectable style={{ color: colors.foreground, fontSize: 13.5, lineHeight: 21 }}>
                  {actionBlock.text || t("block.emptyMedia")}
                </Text>
              </View>

              {(() => {
                const blockComments = (detail?.nativeComments ?? []).filter(
                  (c) => !c.resolved && c.blockId === actionBlock.id,
                );
                if (blockComments.length === 0) return null;
                return (
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: colors.statusWarning, fontSize: 12, fontWeight: "700" }}>
                      {t("mobile.blockCommentsHeader", { count: blockComments.length })}
                    </Text>
                    {blockComments.map((c) => (
                      <View
                        key={c.id}
                        style={{
                          backgroundColor: colors.surface1,
                          borderColor: isAiNativeComment(c.text) ? ASK_BLUE : colors.statusWarning,
                          borderWidth: 1,
                          borderRadius: 8,
                          padding: 9,
                          gap: 4,
                        }}
                      >
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                          [{c.id}] {c.author || t("common.user")} ·{" "}
                          {isAiNativeComment(c.text) ? t("mobile.aiCmdTag") : t("mobile.humanNoteTag")}
                        </Text>
                        <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
                          {c.text}
                        </Text>
                      </View>
                    ))}
                  </View>
                );
              })()}

              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  onPress={() => {
                    const loc = blockPageMap.get(actionBlock.id);
                    attachTargetAndGoChat(
                      {
                        blockId: actionBlock.id,
                        page: loc?.page,
                        x: loc?.rect.x,
                        y: loc?.rect.y,
                        quote: actionBlock.text,
                      },
                      "ask",
                    );
                  }}
                  style={{
                    flex: 1,
                    paddingVertical: 11,
                    borderRadius: 8,
                    backgroundColor: ASK_BLUE,
                    alignItems: "center",
                  }}
                >
                  <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 13 }}>
                    {t("mobile.askBlockBtn")}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    const loc = blockPageMap.get(actionBlock.id);
                    attachTargetAndGoChat(
                      {
                        blockId: actionBlock.id,
                        page: loc?.page,
                        x: loc?.rect.x,
                        y: loc?.rect.y,
                        quote: actionBlock.text,
                      },
                      "edit",
                    );
                  }}
                  style={{
                    flex: 1,
                    paddingVertical: 11,
                    borderRadius: 8,
                    backgroundColor: colors.accent,
                    alignItems: "center",
                  }}
                >
                  <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 13 }}>
                    {t("mobile.reviseBlockBtn")}
                  </Text>
                </Pressable>
              </View>

              <View style={{ flexDirection: "row", gap: 8 }}>
                {detail?.canDirectEditBlocks ? (
                  <Pressable
                    onPress={() => {
                      const cached = mobileBlockEditDraftCache.get(`${docDraftKey}::${actionBlock.id}`);
                      resetEditingBlock(cached !== undefined ? cached : actionBlock.text);
                      setInlineEditing(true);
                    }}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.surface2,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 13 }}>
                      {t("mobile.manualEditBtn")}
                    </Text>
                  </Pressable>
                ) : null}
                {blockPageMap.get(actionBlock.id) ? (
                  <Pressable
                    onPress={() => {
                      const page = blockPageMap.get(actionBlock.id)!.page;
                      setActionBlock(null);
                      jumpToPage(page, true);
                    }}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.surface2,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 13 }}>
                      {t("mobile.jumpToPageBtn", { page: blockPageMap.get(actionBlock.id)!.page })}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Keyboard-safe In-Panel Overlay: Direct Block Lossless Edit (sits flush above Android/iOS IME) */}
      {actionBlock !== null && inlineEditing ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: Platform.OS === "android" ? keyboardInset : 0,
            zIndex: 80,
            backgroundColor: "rgba(0,0,0,0.48)",
            justifyContent: "flex-end",
          }}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={{ flex: 1, justifyContent: "flex-end" }}
          >
            <Pressable
              style={{ flex: 1 }}
              onPress={() => {
                const key = `${docDraftKey}::${actionBlock.id}`;
                const cur = editingBlockTextRef.current;
                if (cur !== actionBlock.text) {
                  mobileBlockEditDraftCache.set(key, cur);
                  notify(t("mobile.draftSavedToast"), "info");
                } else {
                  mobileBlockEditDraftCache.delete(key);
                }
                setInlineEditing(false);
              }}
            />
            <View
              style={{
                backgroundColor: colors.surface0,
                borderTopLeftRadius: 16,
                borderTopRightRadius: 16,
                borderTopWidth: 1,
                borderColor: colors.border,
                maxHeight: "92%",
                paddingBottom: keyboardVisible ? 6 : Math.max(12, bottomInset),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingTop: 10,
                  paddingBottom: 6,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                  gap: 8,
                }}
              >
                <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: "700" }}>
                  {t("mobile.modalEditBlockTitle", { id: actionBlock.id })}
                </Text>
                <Pressable
                  hitSlop={6}
                  onPress={() => {
                    mobileBlockEditDraftCache.delete(`${docDraftKey}::${actionBlock.id}`);
                    resetEditingBlock(actionBlock.text);
                  }}
                  style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: colors.surface2 }}
                >
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>{t("mobile.restoreOriginalBtn")}</Text>
                </Pressable>
                <Pressable
                  hitSlop={6}
                  onPress={() => {
                    const key = `${docDraftKey}::${actionBlock.id}`;
                    const cur = editingBlockTextRef.current;
                    if (cur !== actionBlock.text) {
                      mobileBlockEditDraftCache.set(key, cur);
                      notify(t("mobile.draftSavedToast"), "info");
                    } else {
                      mobileBlockEditDraftCache.delete(key);
                    }
                    setInlineEditing(false);
                  }}
                  style={{ padding: 4 }}
                >
                  <Icon name="X" size={18} color={colors.foregroundMuted} />
                </Pressable>
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 8, gap: 8 }}
              >
                {actionBlock.hasMath || actionBlock.hasImage ? (
                  <Text style={{ color: colors.statusWarning, fontSize: 11.5 }}>
                    {t("mobile.preserveMathImg")}
                  </Text>
                ) : null}
                <ImeSafeTextInput
                  multiline
                  autoFocus
                  scrollEnabled
                  initialValue={editingBlockDraft.text}
                  resetKey={`${actionBlock.id}:${editingBlockDraft.seq}`}
                  valueRef={editingBlockTextRef}
                  onValueChange={(txt) => {
                    const key = `${docDraftKeyRef.current}::${actionBlock.id}`;
                    if (txt !== actionBlock.text) mobileBlockEditDraftCache.set(key, txt);
                    else mobileBlockEditDraftCache.delete(key);
                  }}
                  style={{
                    minHeight: 96,
                    maxHeight: keyboardVisible ? 156 : 240,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 14,
                    lineHeight: 20,
                    textAlignVertical: "top",
                  }}
                />
                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                  <Pressable
                    onPress={() => {
                      const key = `${docDraftKey}::${actionBlock.id}`;
                      const cur = editingBlockTextRef.current;
                      if (cur !== actionBlock.text) mobileBlockEditDraftCache.set(key, cur);
                      else mobileBlockEditDraftCache.delete(key);
                      setInlineEditing(false);
                    }}
                    style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, backgroundColor: colors.surface2 }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 13 }}>{t("common.back")}</Text>
                  </Pressable>
                  <Pressable
                    disabled={savingBlock}
                    onPress={() => void handleSaveBlock()}
                    style={{
                      paddingHorizontal: 16,
                      paddingVertical: 9,
                      borderRadius: 8,
                      backgroundColor: colors.accent,
                      opacity: savingBlock ? 0.5 : 1,
                    }}
                  >
                    <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 13 }}>
                      {savingBlock ? t("settings.saving") : t("mobile.saveDocxBtn")}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </View>
      ) : null}

      {/* Keyboard-safe In-Panel Overlay: Draft Pin Sheet (never covered by Android/iOS IME; auto-caches draft on exit) */}
      {draftPin !== null ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: Platform.OS === "android" ? keyboardInset : 0,
            zIndex: 82,
            backgroundColor: "rgba(0,0,0,0.48)",
            justifyContent: "flex-end",
          }}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={{ flex: 1, justifyContent: "flex-end" }}
          >
            <Pressable style={{ flex: 1 }} onPress={dismissDraftPin} />
            <View
              style={{
                backgroundColor: colors.surface0,
                borderTopLeftRadius: 16,
                borderTopRightRadius: 16,
                borderTopWidth: 1,
                borderColor: colors.border,
                maxHeight: "92%",
                paddingBottom: keyboardVisible ? 6 : Math.max(12, bottomInset),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingTop: 10,
                  paddingBottom: 6,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                  gap: 8,
                }}
              >
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: "700", flexShrink: 1 }}>
                    {draftPin.regions ? t("review.selection", { count: draftPin.regions.length }) : t("mobile.pinModalTitle", {
                      page: draftPin.page,
                      block: draftPin.blockId ? ` · ${draftPin.blockId}` : "",
                    })}
                  </Text>
                  {draftPinRestored && draftPinHasText ? (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1.5,
                        borderRadius: 999,
                        backgroundColor: colors.surface2,
                        borderWidth: 1,
                        borderColor: colors.accent,
                      }}
                    >
                      <Text style={{ color: colors.accent, fontSize: 10, fontWeight: "700" }}>
                        {t("mobile.draftBadge")}
                      </Text>
                    </View>
                  ) : null}
                </View>
                {draftPinHasText ? (
                  <Pressable
                    hitSlop={6}
                    onPress={() => {
                      mobilePinDraftCache.delete(pinCacheKey.current);
                      setDraftPinRestored(false);
                      resetDraftPinBody("");
                    }}
                    style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: colors.surface2 }}
                  >
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>{t("common.clear")}</Text>
                  </Pressable>
                ) : null}
                <Pressable hitSlop={6} onPress={dismissDraftPin} style={{ padding: 4 }}>
                  <Icon name="X" size={18} color={colors.foregroundMuted} />
                </Pressable>
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 8, gap: 8 }}
              >
                {draftPin.quote ? (
                  <Text
                    numberOfLines={keyboardVisible ? 2 : 3}
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 12,
                      backgroundColor: colors.surface1,
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      borderRadius: 6,
                    }}
                  >
                    “{draftPin.quote}”
                  </Text>
                ) : null}
                <ImeSafeTextInput
                  multiline
                  autoFocus
                  initialValue={draftPinDraft.text}
                  resetKey={draftPinDraft.seq}
                  valueRef={draftPinBodyRef}
                  onValueChange={savePinDraftToCache}
                  onNonEmptyChange={setDraftPinHasText}
                  placeholder={t("mobile.pinInputPlaceholder")}
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    minHeight: 74,
                    maxHeight: keyboardVisible ? 132 : 200,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    borderColor: colors.accent,
                    borderWidth: 1,
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 14,
                    lineHeight: 20,
                    textAlignVertical: "top",
                  }}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Pressable
                    onPress={() => attachTargetAndGoChat(draftPin, "ask", draftPinBodyRef.current.trim() || undefined)}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: ASK_BLUE,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 12.5 }}>
                      {t("mobile.goAskBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => attachTargetAndGoChat(draftPin, "edit", draftPinBodyRef.current.trim() || undefined)}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.surface2,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12.5 }}>
                      {t("mobile.goEditBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={!draftPinHasText}
                    onPress={() => void handleSavePin()}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.accent,
                      alignItems: "center",
                      opacity: draftPinHasText ? 1 : 0.45,
                    }}
                  >
                    <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 12.5 }}>
                      {t("web.saveNoteBtn")}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </View>
      ) : null}

      {/* Keyboard-safe In-Panel Overlay: Edit Existing Annotation Sheet */}
      {editingAnnotation !== null ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: Platform.OS === "android" ? keyboardInset : 0,
            zIndex: 84,
            backgroundColor: "rgba(0,0,0,0.48)",
            justifyContent: "flex-end",
          }}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={{ flex: 1, justifyContent: "flex-end" }}
          >
            <Pressable style={{ flex: 1 }} onPress={dismissEditAnnotation} />
            <View
              style={{
                backgroundColor: colors.surface0,
                borderTopLeftRadius: 16,
                borderTopRightRadius: 16,
                borderTopWidth: 1,
                borderColor: colors.border,
                maxHeight: "92%",
                paddingBottom: keyboardVisible ? 6 : Math.max(12, bottomInset),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingTop: 10,
                  paddingBottom: 6,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                  gap: 8,
                }}
              >
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: "700", flexShrink: 1 }}>
                    {editingAnnotation.paragraphLocation === null
                      ? t("web.editNoteNumber", { num: editingAnnotation.number }) + " · " + t("block.unplaced")
                      : t("web.popoverEditTitle", {
                          num: editingAnnotation.number,
                          page: (detail ? resolveAnnotationPage(editingAnnotation, detail.pages) : null) ?? editingAnnotation.page,
                        })}
                  </Text>
                  {editAnnRestored ? (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1.5,
                        borderRadius: 999,
                        backgroundColor: colors.surface2,
                        borderWidth: 1,
                        borderColor: colors.accent,
                      }}
                    >
                      <Text style={{ color: colors.accent, fontSize: 10, fontWeight: "700" }}>
                        {t("mobile.draftBadge")}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Pressable
                  hitSlop={6}
                  onPress={() => {
                    mobileAnnEditDraftCache.delete(`${docDraftKeyRef.current}::${editingAnnotation.id}`);
                    bumpDraftCacheTick();
                    setEditAnnRestored(false);
                    resetEditAnnBody(editingAnnotation.body);
                  }}
                  style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: colors.surface2 }}
                >
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>{t("mobile.restoreOriginalBtn")}</Text>
                </Pressable>
                <Pressable hitSlop={6} onPress={dismissEditAnnotation} style={{ padding: 4 }}>
                  <Icon name="X" size={18} color={colors.foregroundMuted} />
                </Pressable>
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 8, gap: 8 }}
              >
                {editingAnnotation.quote ? (
                  <Text
                    numberOfLines={keyboardVisible ? 2 : 3}
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 12,
                      backgroundColor: colors.surface1,
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      borderRadius: 6,
                    }}
                  >
                    “{editingAnnotation.quote}”
                  </Text>
                ) : null}
                <ImeSafeTextInput
                  multiline
                  autoFocus
                  initialValue={editAnnDraft.text}
                  resetKey={`${editingAnnotation.id}:${editAnnDraft.seq}`}
                  valueRef={editAnnBodyRef}
                  onValueChange={(txt) => {
                    const key = `${docDraftKeyRef.current}::${editingAnnotation.id}`;
                    if (txt.trim().length > 0 && txt !== editingAnnotation.body) {
                      mobileAnnEditDraftCache.set(key, txt);
                    } else {
                      mobileAnnEditDraftCache.delete(key);
                    }
                  }}
                  onNonEmptyChange={setEditAnnHasText}
                  placeholder={t("mobile.pinInputPlaceholder")}
                  placeholderTextColor={colors.foregroundMuted}
                  style={{
                    minHeight: 74,
                    maxHeight: keyboardVisible ? 132 : 200,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    borderColor: colors.accent,
                    borderWidth: 1,
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 14,
                    lineHeight: 20,
                    textAlignVertical: "top",
                  }}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Pressable
                    onPress={dismissEditAnnotation}
                    style={{
                      flex: 0.8,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.surface2,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12.5 }}>
                      {t("common.cancel")}
                    </Text>
                  </Pressable>
                  {editingAnnotation.status !== "open" ? (
                    <Pressable
                      disabled={!editAnnHasText || savingEditAnn}
                      onPress={() => void handleSaveEditAnnotation("open")}
                      style={{
                        flex: 1.2,
                        paddingVertical: 10,
                        borderRadius: 8,
                        backgroundColor: ASK_BLUE,
                        alignItems: "center",
                        opacity: !editAnnHasText || savingEditAnn ? 0.45 : 1,
                      }}
                    >
                      <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 12.5 }}>
                        {editingAnnotation.status === "resolved"
                          ? t("mobile.saveAndReopenBtn")
                          : t("mobile.saveAndQueueBtn")}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    disabled={!editAnnHasText || savingEditAnn}
                    onPress={() => void handleSaveEditAnnotation()}
                    style={{
                      flex: 1.1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.accent,
                      alignItems: "center",
                      opacity: !editAnnHasText || savingEditAnn ? 0.45 : 1,
                    }}
                  >
                    <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 12.5 }}>
                      {savingEditAnn ? t("settings.saving") : t("common.save")}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </View>
      ) : null}

      {/* Modal 3: Document Switcher Sheet */}
      <Modal title={t("mobile.switchDocTitle")} open={docPickerOpen} onOpenChange={setDocPickerOpen}>
        <Modal.Content contentContainerStyle={{ padding: 14, gap: 10 }}>
          {(() => {
            const kindColor = (kind: DocFormatKind): string => {
              if (kind === "ppt") return colors.statusWarning ?? colors.accent;
              if (kind === "html") return colors.statusSuccess ?? colors.accent;
              if (kind === "image") return "#a855f7";
              return colors.accent;
            };
            const hasQuery = pickerQuery.trim().length > 0;
            // An older file opened directly may fall outside the bounded recent-file list.
            const available: DocSummary[] = detail && detail.relPath === selectedPath && !docs.some(d => d.relPath === selectedPath)
              ? [{ relPath: detail.relPath, name: detail.name, ext: detail.ext,
                  size: detail.size, mtimeMs: detail.mtimeMs, version: detail.version,
                  folder: detail.relPath.split("/").slice(0, -1).join("/"), trackedChanges: detail.trackedChanges.length,
                  openAnnotations: detail.annotations.filter(a => a.status === "open").length,
                  nativeComments: detail.nativeComments.filter(c => !c.resolved && !c.sentToAgent && isAiNativeComment(c.text)).length,
                  pendingUserEdits: detail.userEdits.filter(e => !e.acknowledged && !e.sentToAgent).length }, ...docs]
              : docs;
            const baseFiltered = available.filter(d => matchesDocQuery(d, pickerQuery) &&
              matchesRole(d, pickerRole, hasQuery || d.relPath === selectedPath));
            const allCount = baseFiltered.length;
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
            const visibleDocs = baseFiltered.filter((d) => matchesDocCategory(d, pickerCategory));
            const pendingLabels = labelCandidates(visibleDocs);
            const recipient = agents.find(a => a.isCurrentWorkspace && a.id === (labelRecipient ?? selectedAgentId));
            const canLabel = !labelState.busy && pendingLabels.length > 0 && !!recipient && !refreshingDocs;
            const groups = groupDocsByRecency(visibleDocs, new Set(selectedPath ? [selectedPath] : []), undefined, locale);
            const catChips: Array<{ id: DocCategoryFilter; label: string; color: string }> = [
              { id: "all", label: t("home.filterAll", { count: allCount }), color: colors.accent },
              { id: "word", label: t("home.filterWord", { count: wordCount }), color: kindColor("word") },
              { id: "ppt", label: t("home.filterPpt", { count: pptCount }), color: kindColor("ppt") },
              { id: "html", label: t("home.filterHtml", { count: htmlCount }), color: kindColor("html") },
              { id: "image", label: t("home.filterImage", { count: imageCount }), color: kindColor("image") },
            ];

            return (
              <>
                {onBack ? (
                  <Pressable
                    onPress={() => {
                      setDocPickerOpen(false);
                      onBack();
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 11,
                      paddingVertical: 9,
                      borderRadius: 8,
                      backgroundColor: colors.surface1,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Icon name="FolderOpen" size={15} color={colors.accent} />
                    <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 13 }}>
                      {t("mobile.backToAllDocs")}
                    </Text>
                  </Pressable>
                ) : null}

                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    style={{
                      flex: 1,
                      flexDirection: "row",
                      alignItems: "center",
                      backgroundColor: colors.surface1,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 8,
                      paddingRight: pickerQuery ? 6 : 0,
                    }}
                  >
                    <ImeSafeTextInput
                      initialValue={pickerQuery}
                      resetKey={pickerQueryResetSeq}
                      onValueChange={setPickerQuery}
                      placeholder={t("mobile.pickerSearchPlaceholder")}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        flex: 1,
                        color: colors.foreground,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 13,
                      }}
                    />
                    {pickerQuery ? (
                      <Pressable
                        onPress={() => {
                          setPickerQuery("");
                          setPickerQueryResetSeq((n) => n + 1);
                        }}
                        style={{ padding: 4 }}
                      >
                        <Icon name="X" size={14} color={colors.foregroundMuted} />
                      </Pressable>
                    ) : null}
                  </View>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("home.refreshBtn")}
                    onPress={() => void refreshDocsOnly()}
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface1,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {refreshingDocs ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <Icon name="RefreshCw" size={15} color={colors.foreground} />
                    )}
                  </Pressable>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Pressable accessibilityRole="button" accessibilityLabel={t("mobile.switchSessionTitle")}
                    disabled={labelState.busy}
                    onPress={() => { setShowLabelAgents(v => !v); if (!agents.length) void refreshAgentsList(); }}
                    style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 5, minHeight: 36 }}>
                    <Icon name="MessageSquare" size={14} color={colors.foregroundMuted} />
                    <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: 12 }}>
                      {recipient?.title ?? t("mobile.chooseSession")}
                    </Text>
                    <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canLabel, busy: labelState.busy }}
                    accessibilityHint={t("auto.scope", { count: pendingLabels.length })} disabled={!canLabel}
                    style={{ flexDirection: "row", gap: 6, alignItems: "center", minHeight: 36,
                      paddingHorizontal: 11, borderRadius: 8, backgroundColor: colors.accent, opacity: canLabel ? 1 : 0.55 }}
                    onPress={() => {
                      setShowLabelAgents(false);
                      void labeling.start({
                        startLabeling: (agentId, files) => callStartLabeling({ workspaceId, agentId, files }),
                        labelingProgress: batchId => callLabelingProgress({ workspaceId, batchId }),
                        sendToAgent: (text, id) => sendMessageToAgent(paseo, id, text),
                      }, recipient, pendingLabels, locale, (state, refresh) => {
                        setLabelState(state);
                        if (refresh) void refreshDocsOnly();
                      });
                    }}>
                    <Icon name="WandSparkles" size={15} color={colors.accentForeground} />
                    <Text style={{ color: colors.accentForeground, fontWeight: "600", fontSize: 12 }}>
                      {t("auto.button") + (labelState.busy ? "…" : " (" + pendingLabels.length + ")")}
                    </Text>
                  </Pressable>
                </View>
                {showLabelAgents ? (
                  <View style={{ gap: 3 }}>
                    {!agents.length ? <Text style={{ color: colors.foregroundMuted }}>{t("mobile.noActiveSession")}</Text> : null}
                    {agents.filter(a => a.isCurrentWorkspace).map(a => (
                      <Pressable key={a.id} accessibilityRole="button" onPress={() => {
                        setLabelRecipient(a.id);
                        setShowLabelAgents(false);
                      }} style={{ padding: 9, borderRadius: 6, backgroundColor: a.id === recipient?.id ? colors.surface2 : colors.surface1 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>
                          {a.title}{a.id === selectedAgentId ? t("common.currentTag") : ""}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                {labelState.message ? (
                  <Text accessibilityLiveRegion="polite" style={{ color: labelState.error ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>
                    {labelState.message}
                  </Text>
                ) : null}
                <RoleFilters theme={theme} locale={locale} value={pickerRole} onChange={setPickerRole} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  {catChips.map((chip) => {
                    const active = pickerCategory === chip.id;
                    const activeColor = chip.color;
                    return (
                      <Pressable
                        key={chip.id}
                        onPress={() => setPickerCategory(chip.id)}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 5,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: active ? activeColor : colors.border,
                          backgroundColor: active ? colors.surface2 : colors.surface1,
                        }}
                      >
                        <Text
                          style={{
                            color: active ? activeColor : colors.foreground,
                            fontSize: 11.5,
                            fontWeight: active ? "700" : "500",
                          }}
                        >
                          {chip.label}
                        </Text>
                      </Pressable>
                    );
                  })}

                </View>

                {downloads.error ? (
                  <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: theme.fontSize?.sm ?? 12 }}>
                    {downloads.error}
                  </Text>
                ) : null}

                {groups.length === 0 ? (
                  <View
                    style={{
                      padding: 16,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface1,
                      gap: 4,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 13 }}>
                      {t("mobile.pickerNoMatch")}
                    </Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                      {t("mobile.pickerShowTempTip")}
                    </Text>
                  </View>
                ) : (
                  groups.map((grp) => (
                    <View key={grp.id} style={{ gap: 6 }}>
                      <Text
                        style={{
                          color: colors.foregroundMuted,
                          fontSize: 11.5,
                          fontWeight: "600",
                          paddingHorizontal: 2,
                          marginTop: 2,
                        }}
                      >
                        {grp.id === "pinned" ? t("mobile.currentDocument") : grp.label}
                      </Text>
                      {grp.items.map((d) => (
                        <DocumentPickerRow
                          key={d.relPath}
                          doc={d}
                          theme={theme}
                          locale={locale}
                          current={d.relPath === selectedPath}
                          badgeColor={kindColor(formatDocTypeBadge(d.ext).kind)}
                          busy={downloads.busyPath === d.relPath}
                          progress={downloads.progress}
                          disabled={downloads.busyPath !== null || (savingBlock && d.relPath === selectedPath)}
                          onSetRole={async role => {
                            const { fileLabel } = await callSetRole({ workspaceId, relPath: d.relPath, role });
                            const next = { ...d, fileLabel: fileLabel ?? undefined };
                            setDocs(prev => prev.some(item => item.relPath === d.relPath)
                              ? prev.map(item => item.relPath === d.relPath ? next : item) : [next, ...prev]);
                          }}
                          onDownload={() => void downloads.download(d.relPath)}
                          onSelect={() => {
                            setDocPickerOpen(false);
                            if (d.relPath !== selectedPath) void loadListAndDoc(d.relPath);
                          }}
                        />
                      ))}
                    </View>
                  ))
                )}

                <Text style={{ color: colors.foregroundMuted, fontSize: 11, textAlign: "center", marginTop: 2 }}>
                  {refreshingDocs
                    ? t("mobile.pickerRefreshing")
                    : t("mobile.pickerFooterStats", { shown: visibleDocs.length, total: available.length })}
                </Text>
              </>
            );
          })()}
        </Modal.Content>
      </Modal>

      {/* Modal 4: Agent Session Switcher Sheet */}
      <Modal title={t("mobile.switchSessionTitle")} open={agentPickerOpen} onOpenChange={setAgentPickerOpen}>
        <Modal.Content contentContainerStyle={{ padding: 14, gap: 8 }}>
          {agents.length === 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
              {t("mobile.noActiveSession")}
            </Text>
          ) : (
            agents.map((a) => {
              const active = a.id === selectedAgentId;
              return (
                <Pressable
                  key={a.id}
                  onPress={() => {
                    chooseRecipient(a.id);
                  }}
                  style={{
                    padding: 11,
                    borderRadius: 8,
                    backgroundColor: active ? colors.surface2 : colors.surface1,
                    borderWidth: 1,
                    borderColor: active ? colors.accent : colors.border,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      color: colors.foreground,
                      fontWeight: active ? "700" : "500",
                      fontSize: 13.5,
                    }}
                  >
                    {a.isCurrentWorkspace ? "" : t("common.otherWorkspaceTag")}
                    {a.title}
                  </Text>
                  {active ? <Icon name="Check" size={16} color={colors.accent} /> : null}
                </Pressable>
              );
            })
          )}
        </Modal.Content>
      </Modal>

      {/* Keyboard-safe In-Panel Overlay: Precision Excerpt Sheet */}
      {quoteTrimOpen && pageSelection !== null ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: Platform.OS === "android" ? keyboardInset : 0,
            zIndex: 82,
            backgroundColor: "rgba(0,0,0,0.48)",
            justifyContent: "flex-end",
          }}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={{ flex: 1, justifyContent: "flex-end" }}
          >
            <Pressable style={{ flex: 1 }} onPress={() => setQuoteTrimOpen(false)} />
            <View
              style={{
                backgroundColor: colors.surface0,
                borderTopLeftRadius: 16,
                borderTopRightRadius: 16,
                borderTopWidth: 1,
                borderColor: colors.border,
                maxHeight: "92%",
                paddingBottom: keyboardVisible ? 6 : Math.max(12, bottomInset),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingTop: 10,
                  paddingBottom: 6,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }}>
                  {t("mobile.excerptModalTitle")}
                </Text>
                <Pressable hitSlop={6} onPress={() => setQuoteTrimOpen(false)} style={{ padding: 4 }}>
                  <Icon name="X" size={18} color={colors.foregroundMuted} />
                </Pressable>
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 8, gap: 8 }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {t("mobile.excerptModalHint")}
                </Text>
                <ImeSafeTextInput
                  multiline
                  initialValue={quoteTrimDraft.text}
                  resetKey={quoteTrimDraft.seq}
                  valueRef={quoteTrimDraftRef}
                  style={{
                    minHeight: 84,
                    maxHeight: keyboardVisible ? 140 : 220,
                    backgroundColor: colors.surface1,
                    color: colors.foreground,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 13.5,
                    lineHeight: 20,
                    textAlignVertical: "top",
                  }}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Pressable
                    onPress={() =>
                      attachTargetAndGoChat(
                        {
                          blockId: pageSelection.blockIds[0] ?? null,
                          page: pageSelection.page,
                          x: pageSelection.x,
                          y: pageSelection.y,
                          selectedText: quoteTrimDraftRef.current.trim() || undefined,
                          quote: pageSelection.quote,
                        },
                        "ask",
                      )
                    }
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: ASK_BLUE,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 13 }}>
                      {t("mobile.askBlockBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      attachTargetAndGoChat(
                        {
                          blockId: pageSelection.blockIds[0] ?? null,
                          page: pageSelection.page,
                          x: pageSelection.x,
                          y: pageSelection.y,
                          selectedText: quoteTrimDraftRef.current.trim() || undefined,
                          quote: pageSelection.quote,
                        },
                        "edit",
                      )
                    }
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: colors.accent,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 13 }}>
                      {t("mobile.reviseBlockBtn")}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </View>
      ) : null}

      {/* Modal 6: Word Remark / Comment Inspector */}
      <Modal
        title={t("mobile.commentInspectorTitle", { count: inspectComments?.length ?? 0 })}
        open={inspectComments !== null && inspectComments.length > 0}
        onOpenChange={(open) => {
          if (!open) setInspectComments(null);
        }}
      >
        <Modal.Content contentContainerStyle={{ padding: 14, gap: 10 }}>
          {(inspectComments ?? []).map((c) => {
            const picked = selectedNativeIds.includes(c.id);
            const blk = c.blockId ? detail?.blocks.find((b) => b.id === c.blockId) : null;
            const loc = c.blockId ? blockPageMap.get(c.blockId) : null;
            return (
              <View
                key={c.id}
                style={{
                  backgroundColor: colors.surface1,
                  borderColor: picked ? colors.accent : isAiNativeComment(c.text) ? ASK_BLUE : colors.border,
                  borderWidth: 1,
                  borderRadius: 9,
                  padding: 11,
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>
                    [{c.id}] {c.author || t("common.user")} ·{" "}
                    {isAiNativeComment(c.text) ? t("mobile.aiCmdTag") : t("mobile.humanNoteTag")}
                  </Text>
                  <Pressable
                    onPress={() => {
                      setSelectedNativeIds((prev) =>
                        prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                      );
                    }}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 999,
                      backgroundColor: picked ? colors.accent : colors.surface2,
                    }}
                  >
                    <Text
                      style={{
                        color: picked ? colors.accentForeground : colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: "600",
                      }}
                    >
                      {picked ? t("mobile.queuedForAgent") : t("mobile.addToQueue")}
                    </Text>
                  </Pressable>
                </View>
                {c.quotedText ? (
                  <Text
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 12,
                      backgroundColor: colors.surface0,
                      padding: 7,
                      borderRadius: 6,
                    }}
                  >
                    “{c.quotedText}”
                  </Text>
                ) : null}
                <Text selectable style={{ color: colors.foreground, fontSize: 13.5, lineHeight: 20 }}>
                  {c.text}
                </Text>
                <View style={{ flexDirection: "row", gap: 6, marginTop: 2 }}>
                  <Pressable
                    onPress={() =>
                      attachTargetAndGoChat(
                        {
                          blockId: c.blockId,
                          page: loc?.page,
                          x: loc?.rect.x,
                          y: loc?.rect.y,
                          selectedText: c.quotedText || undefined,
                          quote: blk?.text || c.quotedText || c.text,
                        },
                        "ask",
                        t("mobile.askCommentPrefill", { text: c.text }),
                      )
                    }
                    style={{
                      flex: 1,
                      paddingVertical: 8,
                      borderRadius: 7,
                      backgroundColor: ASK_BLUE,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 12 }}>
                      {t("mobile.askAboutCommentBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      attachTargetAndGoChat(
                        {
                          blockId: c.blockId,
                          page: loc?.page,
                          x: loc?.rect.x,
                          y: loc?.rect.y,
                          selectedText: c.quotedText || undefined,
                          quote: blk?.text || c.quotedText || c.text,
                        },
                        "edit",
                        c.text,
                      )
                    }
                    style={{
                      flex: 1,
                      paddingVertical: 8,
                      borderRadius: 7,
                      backgroundColor: colors.accent,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 12 }}>
                      {t("mobile.editByCommentBtn")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </Modal.Content>
      </Modal>
    </View>
  );
}
