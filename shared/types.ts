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

export const docSummarySchema = z.object({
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

export const annotationSchema = z.object({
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
  anchorText: z.string().max(200).optional(),
  scrollRatio: z.number().min(0).max(1).optional(),
  blockId: z.string().nullable(),
  quote: z.string(),
  body: z.string(),
  createdAt: z.number(),
  sentAt: z.number().optional(),
  resolvedAt: z.number().optional(),
  resolution: z.string().optional(),
  targetAgentId: z.string().optional(),
  targetAgentTitle: z.string().optional(),
});
export type Annotation = z.infer<typeof annotationSchema>;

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
