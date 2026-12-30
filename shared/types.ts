import { z } from "zod";

export const WORD_EXTENSIONS = ["docx", "doc", "wps", "rtf", "odt"] as const;
export const SLIDE_EXTENSIONS = ["pptx", "ppt", "dps", "odp"] as const;
export const HTML_EXTENSIONS = ["html", "htm"] as const;
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"] as const;
export const DOC_EXTENSIONS = [
  ...WORD_EXTENSIONS,
  ...SLIDE_EXTENSIONS,
  ...HTML_EXTENSIONS,
  ...IMAGE_EXTENSIONS,
] as const;
export const docExtSchema = z.enum(DOC_EXTENSIONS);
export type DocExt = z.infer<typeof docExtSchema>;

const WORD_EXT_SET = new Set<string>(WORD_EXTENSIONS);
const SLIDE_EXT_SET = new Set<string>(SLIDE_EXTENSIONS);
const HTML_EXT_SET = new Set<string>(HTML_EXTENSIONS);
const IMAGE_EXT_SET = new Set<string>(IMAGE_EXTENSIONS);

export function isWordExt(ext: string): boolean {
  return WORD_EXT_SET.has(ext.toLowerCase());
}

export function isSlideExt(ext: string): boolean {
  return SLIDE_EXT_SET.has(ext.toLowerCase());
}

export function isHtmlExt(ext: string): boolean {
  return HTML_EXT_SET.has(ext.toLowerCase());
}

export function isImageExt(ext: string): boolean {
  return IMAGE_EXT_SET.has(ext.toLowerCase());
}

export function isOfficeExt(ext: string): boolean {
  return isWordExt(ext) || isSlideExt(ext);
}

/** Visual / interactive formats (PPT slides, HTML pages, raster/vector images) use region box selection instead of Word prose popups. */
export function isVisualMediaExt(ext: string): boolean {
  return isSlideExt(ext) || isHtmlExt(ext) || isImageExt(ext);
}

export function isEditableOoxmlExt(ext: string): boolean {
  const low = ext.toLowerCase();
  return low === "docx" || low === "pptx";
}

export function isEditableBlocksExt(ext: string): boolean {
  return isEditableOoxmlExt(ext) || isHtmlExt(ext);
}

export function getImageMimeType(ext: string): string {
  const low = ext.toLowerCase().replace(/^\./, "");
  switch (low) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "svg":
      return "image/svg+xml";
    default:
      return "image/png";
  }
}

export function getOnlyOfficeDocumentType(ext: string): "word" | "slide" {
  return isSlideExt(ext) ? "slide" : "word";
}

export function getConvertTargetExt(ext: string): "docx" | "pptx" {
  return isSlideExt(ext) ? "pptx" : "docx";
}

export const editorModeSchema = z.enum(["onlyoffice", "canvas"]);
export type EditorMode = z.infer<typeof editorModeSchema>;

export const preferredModeSchema = z.enum(["auto", "onlyoffice", "canvas"]);
export type PreferredMode = z.infer<typeof preferredModeSchema>;

export const annotationStatusSchema = z.enum(["open", "sent", "resolved"]);
export type AnnotationStatus = z.infer<typeof annotationStatusSchema>;

export const FILE_ROLES = ["target", "demo", "reference", "process"] as const;
export const fileRoleSchema = z.enum(FILE_ROLES);
export type FileRole = z.infer<typeof fileRoleSchema>;
export const fileLabelSchema = z.object({ role: fileRoleSchema, source: z.enum(["manual", "ai"]) });
export type FileLabel = z.infer<typeof fileLabelSchema>;

export const docSummarySchema = z.object({
  fileLabel: fileLabelSchema.optional(),
  relPath: z.string(),
  name: z.string(),
  folder: z.string(),
  ext: docExtSchema,
  size: z.number(),
  mtimeMs: z.number(),
  version: z.string(),
  openAnnotations: z.number().int(),
  nativeComments: z.number().int(),
  trackedChanges: z.number().int(),
  pendingUserEdits: z.number().int(),
});
export type DocSummary = z.infer<typeof docSummarySchema>;

export const docBlockSchema = z.object({
  id: z.string(),
  kind: z.enum(["heading", "paragraph", "table_cell", "slide_note"]),
  level: z.number().int().optional(),
  slideNumber: z.number().int().optional(),
  shapeIndex: z.number().int().optional(),
  tableIndex: z.number().int().optional(),
  rowIndex: z.number().int().optional(),
  colIndex: z.number().int().optional(),
  text: z.string(),
  // Locator only. Edits, prompts and baselines must keep using the current text.
  reviewText: z.string().optional(),
  hasMath: z.boolean(),
  hasImage: z.boolean(),
  styleName: z.string().optional(),
});
export type DocBlock = z.infer<typeof docBlockSchema>;

export const nativeCommentSchema = z.object({
  id: z.string(),
  author: z.string(),
  date: z.string(),
  text: z.string(),
  quotedText: z.string(),
  blockId: z.string().nullable(),
  resolved: z.boolean(),
  resolution: z.string().optional(),
  sentToAgent: z.boolean().optional(),
  isNewSinceOpen: z.boolean().optional(),
});
export type NativeComment = z.infer<typeof nativeCommentSchema>;

export const trackedChangeSchema = z.object({
  id: z.string(),
  kind: z.enum(["insert", "delete"]),
  author: z.string(),
  date: z.string(),
  text: z.string(),
  blockId: z.string().nullable(),
});
export type TrackedChange = z.infer<typeof trackedChangeSchema>;

export const deliverySchema = z.object({
  notes: z.array(z.object({ id: z.string(), revision: z.number() })),
  edits: z.array(z.object({ id: z.string(), revision: z.number() })),
  comments: z.array(z.object({ id: z.string(), text: z.string() })),
});
export type Delivery = z.infer<typeof deliverySchema>;
export function noteDelivery(a: Annotation): Delivery {
  return { notes: [{ id: a.id, revision: a.updatedAt ?? a.createdAt }], edits: [], comments: [] };
}

export const MAX_REGIONS = 24;
export const liveCaptureSchema = z.object({
  id: z.string().min(1).max(100),
  width: z.number().int().positive().max(65536),
  height: z.number().int().positive().max(65536),
});
export type LiveCapture = z.infer<typeof liveCaptureSchema>;

export const visualBundleSchema = z.object({
  version: z.string(),
  images: z.array(z.object({ data: z.string(), mimeType: z.string() })),
  items: z.array(z.object({
    page: z.number(), index: z.number(), note: z.number().optional(),
    width: z.number(), height: z.number(),
    left: z.number(), top: z.number(), right: z.number(), bottom: z.number(),
    image: z.number().optional(), tile: z.number().optional(), live: z.string().optional(), slide: z.boolean().optional(),
  })),
  overview: z.number().optional(),
  incomplete: z.boolean(),
});
export type VisualBundle = z.infer<typeof visualBundleSchema>;

export const regionsSchema = z.array(z.object({
  capture: liveCaptureSchema.optional(),
  visual: z.boolean().optional(),
  version: z.string().max(128).optional(),
  page: z.number().int().positive(),
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  w: z.number().positive().max(1), h: z.number().positive().max(1),
  ids: z.array(z.string().max(400)).max(8).optional(),
  // x/y/w/h stay in page (HTML viewport) coordinates. Keep binding-relative data separately.
  binding: z.object({
    coordSpace: z.enum(["viewport", "stage", "element", "element_box"]),
    x: z.number().min(0).max(1), y: z.number().min(0).max(1),
    w: z.number().min(0).max(1), h: z.number().min(0).max(1),
    anchorSelector: z.string().max(400).optional(),
    anchorText: z.string().max(200).optional(),
    timingStep: z.number().int().min(0).optional(),
    htmlHash: z.string().max(240).optional(),
    htmlPageSig: z.string().max(260).optional(),
    scrollRatio: z.number().min(0).max(1).optional(),
  }).optional(),
  blockIds: z.array(z.string().max(240)).max(32).optional(),
  quote: z.string().max(250).optional(),
})).max(MAX_REGIONS);
export type Region = z.infer<typeof regionsSchema>[number];

// Only these references belong in document state. File bytes travel at save/send time.
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const noteFileInfo = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(160),
});
export const noteUploadSchema = noteFileInfo.extend({
  base64: z.string().min(1).max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4),
});
export type NoteUpload = z.infer<typeof noteUploadSchema>;
export const noteFileSchema = noteFileInfo.extend({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
});
export type NoteFile = z.infer<typeof noteFileSchema>;
export const preparedNoteFileSchema = noteFileSchema.extend({
  note: z.number().int().positive(),
  payload: z.discriminatedUnion("type", [
    z.object({ type: z.literal("image"), data: z.string().min(1) }),
    z.object({ type: z.literal("uploaded_file"), path: z.string().min(1) }),
  ]),
});
export type PreparedNoteFile = z.infer<typeof preparedNoteFileSchema>;

export const annotationSchema = z.object({
  attachments: z.array(noteFileSchema).optional(),
  id: z.string(),
  number: z.number().int(),
  status: annotationStatusSchema,
  page: z.number().int().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1).optional(),
  h: z.number().min(0).max(1).optional(),
  htmlHash: z.string().max(240).optional(),
  htmlPageSig: z.string().max(260).optional(),
  coordSpace: z.enum(["viewport", "stage", "element", "element_box"]).optional(),
  anchorSelector: z.string().max(400).optional(),
  regions: regionsSchema.optional(),
  anchorTargets: z.array(z.string().max(400)).max(8).optional(),
  anchorText: z.string().max(200).optional(),
  timingStep: z.number().int().min(0).optional(),
  scrollRatio: z.number().min(0).max(1).optional(),
  blockId: z.string().nullable(),
  quote: z.string(),
  body: z.string(),
  createdAt: z.number(),
  updatedAt: z.number().optional(),
  sentAt: z.number().optional(),
  resolvedAt: z.number().optional(),
  resolution: z.string().optional(),
  targetAgentId: z.string().optional(),
  targetAgentTitle: z.string().optional(),
});
export type Annotation = z.infer<typeof annotationSchema>;

export function pendingNoteFileCount(notes: readonly Annotation[]): number {
  return notes.reduce((n, a) => n + (a.status === "open" ? a.attachments?.length ?? 0 : 0), 0);
}

/** One note number, independently projected for every region on both clients. */
export function annotationParts(note: Annotation): Annotation[] {
  if (!note.regions?.length) return [note];
  return note.regions.map(({page, x, y, w, h, ids, binding, blockIds, quote}) => ({
    ...note, page, x, y, w, h, regions: undefined,
    anchorSelector: undefined, coordSpace: "viewport", timingStep: undefined, anchorText: undefined,
    htmlHash: binding ? undefined : note.htmlHash, htmlPageSig: binding ? undefined : note.htmlPageSig,
    scrollRatio: binding ? undefined : note.scrollRatio, ...binding,
    anchorTargets: ids, blockId: blockIds?.[0] ?? null, quote: quote ?? note.quote,
  }));
}

export const userEditRecordSchema = z.object({
  id: z.string(),
  source: z.enum(["canvas", "onlyoffice"]),
  blockId: z.string(),
  kind: z.enum(["modified", "added", "deleted"]),
  before: z.string(),
  after: z.string(),
  at: z.number(),
  sentToAgent: z.boolean(),
  acknowledged: z.boolean(),
});
export type UserEditRecord = z.infer<typeof userEditRecordSchema>;

export const agentPatchItemSchema = z.object({
  blockId: z.string(),
  before: z.string(),
  after: z.string(),
  prevText: z.string(),
  nextText: z.string(),
  inPlaceSafe: z.boolean(),
});
export type AgentPatchItem = z.infer<typeof agentPatchItemSchema>;

export const lastAgentPatchSchema = z.object({
  baseVersion: z.string().optional(),
  version: z.string(),
  at: z.number(),
  patches: z.array(agentPatchItemSchema),
});
export type LastAgentPatch = z.infer<typeof lastAgentPatchSchema>;

export const pageBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  text: z.string(),
  blockId: z.string().nullable(),
  elementId: z.string().max(240).optional(),
  elementName: z.string().max(200).optional(),
  elementKind: z.enum(["shape", "picture", "table", "chart", "group"]).optional(),
  timingStep: z.number().int().min(0).optional(),
  timingEffect: z.enum(["entrance", "emphasis", "exit", "path"]).optional(),
});
export type PageBox = z.infer<typeof pageBoxSchema>;

export const renderedPageSchema = z.object({
  page: z.number().int(),
  width: z.number(),
  height: z.number(),
  imageUrl: z.string(),
  boxes: z.array(pageBoxSchema),
});
export type RenderedPage = z.infer<typeof renderedPageSchema>;

export const engineStatusSchema = z.object({
  onlyofficeUrl: z.string(),
  onlyofficeAvailable: z.boolean(),
  onlyofficeMessage: z.string(),
  libreofficeAvailable: z.boolean(),
  libreofficeVersion: z.string().nullable(),
  bridgeOrigin: z.string(),
  bridgeContainerOrigin: z.string(),
  startScriptPath: z.string(),
  recommendedMode: editorModeSchema,
});
export type EngineStatus = z.infer<typeof engineStatusSchema>;

export const docFontStatusSchema = z.object({
  name: z.string(),
  inOnlyoffice: z.boolean(),
  inHost: z.boolean(),
});
export type DocFontStatus = z.infer<typeof docFontStatusSchema>;

export const syncedFontFileSchema = z.object({
  name: z.string(),
  size: z.number(),
});
export type SyncedFontFile = z.infer<typeof syncedFontFileSchema>;

export const fontSyncStatusSchema = z.object({
  docFonts: z.array(docFontStatusSchema),
  missingInOnlyoffice: z.array(z.string()),
  onlyofficeTotalFonts: z.number().int(),
  syncedCustomDir: z.string(),
  syncedFiles: z.array(syncedFontFileSchema),
  syncScriptPath: z.string(),
  canAutoExecDocker: z.boolean(),
});
export type FontSyncStatus = z.infer<typeof fontSyncStatusSchema>;

export const documentDetailSchema = z.object({
  relPath: z.string(),
  name: z.string(),
  ext: docExtSchema,
  size: z.number(),
  mtimeMs: z.number(),
  version: z.string(),
  canDirectEditBlocks: z.boolean(),
  blocks: z.array(docBlockSchema),
  annotations: z.array(annotationSchema),
  nativeComments: z.array(nativeCommentSchema),
  trackedChanges: z.array(trackedChangeSchema),
  userEdits: z.array(userEditRecordSchema),
  pages: z.array(renderedPageSchema),
  // Editing mode has no rendered pages. Keep native geometry independent of PDF pagination.
  slideBoxes: z.record(z.string(), z.array(pageBoxSchema)).optional(),
  renderError: z.string().nullable(),
  onlyofficeEditorUrl: z.string().nullable(),
  onlyofficeEditorPath: z.string().nullable().optional(),
  onlyofficeSessionKey: z.string().nullable(),
  htmlPreviewUrl: z.string().nullable().optional(),
  htmlPreviewPath: z.string().nullable().optional(),
  bridgeCandidateOrigins: z.array(z.string()).optional(),
  bridgeId: z.string().optional(),
});
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

export function isAnnotationOpen(a: Pick<Annotation, "status">): boolean {
  return a.status === "open" || a.status === "sent";
}

const AI_COMMENT_PREFIX_RE = /^[＠@]ai(?=$|[\s:：,，;；\-—]|[^\x00-\x7F])/i;

/** Only Word/ONLYOFFICE comments explicitly starting with @ai auto-enter the Agent queue; normal comments are for human/client review. */
export function isAiNativeComment(text: string): boolean {
  return AI_COMMENT_PREFIX_RE.test(text.trim());
}

export interface ChatImageAttachment {
  data: string;
  mimeType: string;
}

export interface ChatUploadedFileAttachment {
  type: "uploaded_file";
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  path: string;
  role?: "image";
}

export interface ChatMediaPayload {
  images?: ChatImageAttachment[];
  attachments?: ChatUploadedFileAttachment[];
}

export function sanitizeUploadFileName(fileName: string): string {
  const base = fileName.replace(/[\\/]+/g, "_").replace(/[^\w.\-\u4e00-\u9fa5 ]+/g, "_").trim();
  const collapsed = base.replace(/\s+/g, "_").slice(0, 120);
  return collapsed || "attachment.bin";
}

export function stripAiCommentPrefix(text: string): string {
  const trimmed = text.trim();
  const stripped = trimmed.replace(/^[＠@]ai(?:[\s:：,，;；\-—]+)?/i, "").trim();
  return stripped || trimmed;
}

export interface NativeElementRegionMatch {
  primary: PageBox | null;
  coordSpace: "element" | "element_box" | "viewport";
  anchorSelector?: string;
  anchorTargets?: string[];
  anchorText?: string;
  timingStep?: number;
  blockId: string | null;
  normRect: { x: number; y: number; w: number; h: number } | null;
  selectorHint?: string;
}

function clampUnit(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Match a normalized page marquee box against native document element boxes (e.g. PPTX OOXML shapes/pictures/tables).
 * Produces scale- and edit-resilient element anchors (`sld:<slideId>/sp:<shapeId>`) plus relative sub-box coordinates.
 */
export function matchRegionToNativeElements(
  boxes: readonly PageBox[],
  rect: { x: number; y: number; w: number; h: number },
): NativeElementRegionMatch {
  const nativeBoxes = boxes.filter((b) => Boolean(b.elementId) && b.w > 0.005 && b.h > 0.005);
  if (nativeBoxes.length === 0) {
    return { primary: null, coordSpace: "viewport", blockId: null, normRect: null };
  }
  const rx1 = rect.x;
  const ry1 = rect.y;
  const rx2 = rect.x + rect.w;
  const ry2 = rect.y + rect.h;
  const boxArea = Math.max(1e-6, rect.w * rect.h);

  let best: PageBox | null = null;
  let bestScore = 0;
  let bestIou = 0;
  let bestBoxCov = 0;
  let bestElCov = 0;
  const contained: Array<{ box: PageBox; elCov: number; area: number }> = [];

  for (const b of nativeBoxes) {
    const ix = Math.min(b.x + b.w, rx2) - Math.max(b.x, rx1);
    const iy = Math.min(b.y + b.h, ry2) - Math.max(b.y, ry1);
    if (ix <= 0.002 || iy <= 0.002) continue;
    const inter = ix * iy;
    const elArea = Math.max(1e-6, b.w * b.h);
    const boxCov = inter / boxArea;
    const elCov = inter / elArea;
    const iou = inter / Math.max(1e-6, elArea + boxArea - inter);
    if (elCov >= 0.55) contained.push({ box: b, elCov, area: elArea });

    // Prefer specific non-full-slide shapes over background rectangles
    const isFullBg = b.w > 0.92 && b.h > 0.92;
    const kindBonus = b.elementKind === "picture" || b.elementKind === "table" || b.elementKind === "chart" ? 1.12 : 1;
    const score = iou * kindBonus * (isFullBg ? 0.35 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = b;
      bestIou = iou;
      bestBoxCov = boxCov;
      bestElCov = elCov;
    }
  }

  const targetIds: string[] = [];
  // Prefer actual content to connectors and decorative shapes. Deduplicate PDF and native boxes.
  const rank = (b: PageBox) => ["picture", "chart", "table"].includes(b.elementKind ?? "") ? 2 : b.text.trim() ? 1 : 0;
  for (const c of contained.sort((a, b) => rank(b.box) - rank(a.box) || b.area - a.area)) {
    const id = c.box.elementId!;
    if (!targetIds.includes(id)) targetIds.push(id);
    if (targetIds.length >= 8) break;
  }

  if (!best || (bestIou < 0.15 && bestBoxCov < 0.45 && targetIds.length === 0)) {
    return { primary: null, coordSpace: "viewport", blockId: null, normRect: null };
  }

  const hintParts: string[] = [];
  if (best.elementId) hintParts.push(best.elementId);
  if (best.elementName) hintParts.push(best.elementName);
  if (typeof best.timingStep === "number" && best.timingStep > 0) {
    hintParts.push(`step:${best.timingStep}${best.timingEffect ? `/${best.timingEffect}` : ""}`);
  }
  const selectorHint = hintParts.join(" · ");
  const anchorText = (best.text || best.elementName || "").replace(/\s+/g, " ").trim().slice(0, 180) || undefined;

  // Tight match to a single native element -> bind directly to the element
  if (bestIou >= 0.45 && bestBoxCov >= 0.65 && bestElCov >= 0.65) {
    return {
      primary: best,
      coordSpace: "element",
      anchorSelector: best.elementId,
      ...(targetIds.length > 1 ? { anchorTargets: targetIds } : {}),
      anchorText,
      timingStep: best.timingStep,
      blockId: best.blockId,
      normRect: { x: 0, y: 0, w: 1, h: 1 },
      selectorHint,
    };
  }

  // Sub-box inside a larger native element (e.g. part of a table, chart, picture, or card)
  if (bestBoxCov >= 0.65) {
    const ex = clampUnit((rx1 - best.x) / best.w);
    const ey = clampUnit((ry1 - best.y) / best.h);
    const ex2 = clampUnit((Math.min(best.x + best.w, rx2) - best.x) / best.w);
    const ey2 = clampUnit((Math.min(best.y + best.h, ry2) - best.y) / best.h);
    const ew = clampUnit(ex2 - ex);
    const eh = clampUnit(ey2 - ey);
    return {
      primary: best,
      coordSpace: "element_box",
      anchorSelector: best.elementId,
      ...(targetIds.length > 1 ? { anchorTargets: targetIds } : {}),
      anchorText,
      timingStep: best.timingStep,
      blockId: best.blockId,
      normRect: { x: ex, y: ey, w: Math.max(0.02, ew), h: Math.max(0.02, eh) },
      selectorHint,
    };
  }

  // Cross-element marquee: keep page coordinates while binding all hit native elements
  return {
    primary: best,
    coordSpace: "viewport",
    anchorSelector: best.elementId,
    ...(targetIds.length > 0 ? { anchorTargets: targetIds } : {}),
    anchorText,
    timingStep: best.timingStep,
    blockId: best.blockId,
    normRect: null,
    selectorHint,
  };
}

/**
 * Extract the permanent PPTX slideId from a native slide element anchor (`sld:<slideId>/sp:<shapeId>`).
 */
export function extractSlideIdFromAnchor(anchorSelector: string | null | undefined): string | null {
  const m = /^sld:([^/\s]+)/.exec(String(anchorSelector ?? "").trim());
  return m?.[1] ?? null;
}

/**
 * Resolve which live 1-based page an annotation belongs to.
 * For PPTX annotations anchored with permanent `sld:<slideId>/...`, tracks the slide across
 * insertions, deletions, and reordering; returns `null` if the bound slide was deleted.
 */
export function resolveAnnotationPage(
  ann: Pick<Annotation, "page" | "anchorSelector">,
  pages: readonly Pick<RenderedPage, "page" | "boxes">[],
): number | null {
  const sldId = extractSlideIdFromAnchor(ann.anchorSelector);
  if (sldId && pages.length > 0) {
    const prefix = `sld:${sldId}/`;
    const exact = pages.find((p) => p.boxes.some((b) => b.elementId?.startsWith(prefix)));
    if (exact) return exact.page;
    const hasNativeSlides = pages.some((p) => p.boxes.some((b) => b.elementId?.startsWith("sld:")));
    if (hasNativeSlides) return null;
  }
  return ann.page;
}

/**
 * Project a saved annotation onto live page coordinates, dynamically following its bound native element
 * (e.g. PPTX shape) when `coordSpace` is `"element"` or `"element_box"`.
 * Returns `null` if the annotation is bound to a native `sld:...` shape on a page with native boxes
 * and that shape has been deleted (preventing full-slide `(0,0,1,1)` ghost overlays).
 */
export function projectAnnotationOnPage(
  ann: Pick<Annotation, "x" | "y" | "w" | "h" | "coordSpace" | "anchorSelector">,
  boxes: readonly PageBox[],
): { x: number; y: number; w?: number; h?: number } | null {
  if ((ann.coordSpace === "element" || ann.coordSpace === "element_box") && ann.anchorSelector) {
    const matched = boxes.find((b) => b.elementId === ann.anchorSelector);
    if (matched && matched.w > 0.005 && matched.h > 0.005) {
      if (ann.coordSpace === "element") {
        return { x: matched.x, y: matched.y, w: matched.w, h: matched.h };
      }
      const mx = clampUnit(ann.x);
      const my = clampUnit(ann.y);
      const mw = clampUnit(Math.min(ann.w ?? 1, 1 - mx));
      const mh = clampUnit(Math.min(ann.h ?? 1, 1 - my));
      return {
        x: matched.x + mx * matched.w,
        y: matched.y + my * matched.h,
        w: mw > 0.005 ? mw * matched.w : matched.w,
        h: mh > 0.005 ? mh * matched.h : matched.h,
      };
    }
    if (ann.anchorSelector.startsWith("sld:") && boxes.some((b) => b.elementId?.startsWith("sld:"))) {
      return null;
    }
  }
  return { x: ann.x, y: ann.y, w: ann.w, h: ann.h };
}

/**
 * Sort annotations with unresolved items first (`open` -> `sent` -> `resolved`).
 * Unresolved items preserve ascending number order; resolved items show most-recent first.
 */
export function sortAnnotationsForDisplay<T extends Pick<Annotation, "status" | "number">>(
  annotations: readonly T[],
): T[] {
  const rank = (status: AnnotationStatus): number =>
    status === "open" ? 0 : status === "sent" ? 1 : 2;
  return [...annotations].sort((a, b) => {
    const ra = rank(a.status);
    const rb = rank(b.status);
    if (ra !== rb) return ra - rb;
    return ra === 2 ? b.number - a.number : a.number - b.number;
  });
}
