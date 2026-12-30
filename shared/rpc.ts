import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  annotationSchema,
  noteUploadSchema,
  preparedNoteFileSchema,
  deliverySchema,
  regionsSchema,
  visualBundleSchema,
  annotationStatusSchema,
  docSummarySchema,
  fileRoleSchema,
  fileLabelSchema,
  documentDetailSchema,
  engineStatusSchema,
  fontSyncStatusSchema,
  lastAgentPatchSchema,
  userEditRecordSchema,
} from "./types";

const workspaceInput = z.object({
  workspaceId: z.string().min(1),
});

const docInput = workspaceInput.extend({
  relPath: z.string().min(1),
});

export const getEngineStatusRpc = defineRpc({
  name: "doc_editor.get_engine_status",
  input: z.object({}),
  output: engineStatusSchema,
});

const downloadChunkSchema = z.object({
  name: z.string().min(1),
  mimeType: z.string().min(1),
  size: z.number().int().positive(),
  revision: z.string().length(64),
  offset: z.number().int().nonnegative(),
  data: z.string().min(1),
});
export type DownloadChunk = z.infer<typeof downloadChunkSchema>;
export const downloadDocumentRpc = defineRpc({
  name: "doc_editor.download_document",
  input: docInput.extend({
    offset: z.number().int().nonnegative(),
    revision: z.string().length(64).optional(),
  }),
  output: downloadChunkSchema,
});

const labelingProgress = z.object({
  batchId: z.string(),
  total: z.number().int().nonnegative(),
  marked: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type LabelingProgress = z.infer<typeof labelingProgress>;

export const startLabelingRpc = defineRpc({
  name: "doc_editor.start_labeling",
  input: workspaceInput.extend({
    agentId: z.string().min(1),
    files: z.array(z.object({ relPath: z.string().min(1), version: z.string().min(1) })).min(1).max(361),
  }),
  output: labelingProgress,
});

export const labelingProgressRpc = defineRpc({
  name: "doc_editor.labeling_progress",
  input: workspaceInput.extend({ batchId: z.string().min(1) }),
  output: labelingProgress.nullable(),
});

export const setFileRoleRpc = defineRpc({
  name: "doc_editor.set_file_role",
  input: docInput.extend({ role: fileRoleSchema.nullable() }),
  output: z.object({ fileLabel: fileLabelSchema.nullable() }),
});

export const listDocumentsRpc = defineRpc({
  name: "doc_editor.list_documents",
  input: workspaceInput,
  output: z.object({
    documents: z.array(docSummarySchema),
    version: z.string(),
  }),
});

export const homeWorkspaceSchema = z.object({
  workspaceId: z.string(),
  project: z.string(),
  workspace: z.string(),
  directory: z.string(),
  documents: z.array(docSummarySchema),
});

export const listHomeRpc = defineRpc({
  name: "doc_editor.list_home",
  input: z.object({}),
  output: z.object({
    workspaces: z.array(homeWorkspaceSchema),
  }),
});

export const getPageImageRpc = defineRpc({
  name: "doc_editor.get_page_image",
  input: docInput.extend({
    page: z.number().int().min(1),
  }),
  output: z.object({
    page: z.number().int(),
    width: z.number(),
    height: z.number(),
    mimeType: z.string().min(1),
    base64: z.string(),
  }),
});

export const getHtmlSourceRpc = defineRpc({
  name: "doc_editor.get_html_source",
  input: docInput,
  output: z.object({
    html: z.string(),
    version: z.string(),
    resourceDomains: z.array(z.string()),
    connectDomains: z.array(z.string()),
  }),
});

export const getDocumentRpc = defineRpc({
  name: "doc_editor.get_document",
  input: docInput.extend({
    renderPages: z.boolean().optional(),
    includeOnlyoffice: z.boolean().optional(),
    darkTheme: z.boolean().optional(),
    darkPaper: z.boolean().optional(),
    locale: z.string().optional(),
  }),
  output: documentDetailSchema,
});

export const getDocumentVersionRpc = defineRpc({
  name: "doc_editor.get_document_version",
  input: docInput,
  output: z.object({
    version: z.string(),
    mtimeMs: z.number(),
    openAnnotations: z.number().int(),
    pendingUserEdits: z.number().int(),
    nativeComments: z.number().int(),
    lastAgentPatch: lastAgentPatchSchema.nullable().optional(),
    lastOnlyOfficeSessionKey: z.string().nullable().optional(),
    lastStaleConflict: z
      .object({
        at: z.number(),
        status: z.number(),
        snapshotPath: z.string(),
        droppedComments: z.array(z.string()),
        hadTextChanges: z.boolean(),
      })
      .nullable()
      .optional(),
  }),
});

export const addAnnotationRpc = defineRpc({
  name: "doc_editor.add_annotation",
  input: docInput.extend({
    uploads: z.array(noteUploadSchema).optional(),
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
    quote: z.string().max(1000),
    body: z.string().trim().min(1).max(4000),
  }),
  output: z.object({
    annotation: annotationSchema,
  }),
});

export const updateAnnotationRpc = defineRpc({
  name: "doc_editor.update_annotation",
  input: docInput.extend({
    id: z.string().min(1),
    body: z.string().trim().min(1).max(4000).optional(),
    status: annotationStatusSchema.optional(),
    resolution: z.string().max(1000).optional(),
  }),
  output: z.object({
    annotation: annotationSchema,
  }),
});

export const deleteAnnotationRpc = defineRpc({
  name: "doc_editor.delete_annotation",
  input: docInput.extend({
    id: z.string().min(1),
  }),
  output: z.object({}),
});

export const editBlockTextRpc = defineRpc({
  name: "doc_editor.edit_block_text",
  input: docInput.extend({
    blockId: z.string().min(1),
    newText: z.string().max(50000),
    expectedVersion: z.string().optional(),
  }),
  output: z.object({
    version: z.string(),
    edit: userEditRecordSchema.nullable(),
  }),
});

export const convertToDocxRpc = defineRpc({
  name: "doc_editor.convert_to_docx",
  input: docInput,
  output: z.object({
    newRelPath: z.string(),
  }),
});

export const captureReviewRpc = defineRpc({
  name: "doc_editor.capture_review",
  input: docInput.extend({expectedVersion: z.string().min(1)}),
  output: z.object({snapshotId: z.string().nullable()}),
});
export const restoreReviewRpc = defineRpc({
  name: "doc_editor.restore_review",
  input: docInput.extend({expectedVersion: z.string().min(1), snapshotId: z.string().uuid()}),
  output: z.object({}),
});

export const confirmDeliveryRpc = defineRpc({
  name: "doc_editor.confirm_delivery",
  input: docInput.extend({ delivery: deliverySchema }),
  output: z.object({}),
});

export const prepareFeedbackRpc = defineRpc({
  name: "doc_editor.prepare_feedback",
  input: docInput.extend({
    expectedVersion: z.string().optional(),
    annotationIds: z.array(z.string()).optional(),
    nativeCommentIds: z.array(z.string()).optional(),
    userEditIds: z.array(z.string()).optional(),
    includeNativeComments: z.boolean().optional(),
    includeTrackedChanges: z.boolean().optional(),
    includeUserEdits: z.boolean().optional(),
    extraInstruction: z.string().max(4000).optional(),

    locale: z.string().optional(),
  }),
  output: z.object({
    prompt: z.string(),
    visuals: visualBundleSchema.optional(),
    noteFiles: z.array(preparedNoteFileSchema).optional(),
    delivery: deliverySchema,
    counts: z.object({
      annotations: z.number().int(),
      nativeComments: z.number().int(),
      trackedChanges: z.number().int(),
      userEdits: z.number().int(),
    }),
  }),
});

export const dispatchBlockEditRpc = defineRpc({
  name: "doc_editor.dispatch_block_edit",
  input: docInput.extend({
    expectedVersion: z.string().optional(),
    blockId: z.string().nullable(),
    page: z.number().int().min(1).optional(),
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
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
    selectedText: z.string().max(4000).optional(),
    paragraphText: z.string().max(12000).optional(),
    prevText: z.string().max(1000).optional(),
    nextText: z.string().max(1000).optional(),
    selectorHint: z.string().max(1000).optional(),
    instruction: z.string().trim().min(1).max(4000),
    targetAgentId: z.string().min(1).optional(),
    targetAgentTitle: z.string().max(200).optional(),
    recordAnnotation: z.boolean().optional(),
    intent: z.enum(["edit", "ask"]).optional(),
    locale: z.string().optional(),
  }),
  output: z.object({
    prompt: z.string(),
    visuals: visualBundleSchema.optional(),
    resolvedBlockId: z.string().nullable(),
    annotation: annotationSchema.nullable(),
  }),
});

export const setNativeCommentsResolvedRpc = defineRpc({
  name: "doc_editor.set_native_comments_resolved",
  input: docInput.extend({
    ids: z.array(z.string().min(1)).min(1),
    resolved: z.boolean(),
    resolution: z.string().max(500).optional(),
  }),
  output: z.object({ updated: z.number().int() }),
});

export const clearAcknowledgedEditsRpc = defineRpc({
  name: "doc_editor.clear_acknowledged_edits",
  input: docInput.extend({
    includeAll: z.boolean().optional(),
    ids: z.array(z.string()).optional(),
  }),
  output: z.object({}),
});

export const clearResolvedAnnotationsRpc = defineRpc({
  name: "doc_editor.clear_resolved_annotations",
  input: docInput,
  output: z.object({ removed: z.number().int() }),
});

export const reviewOfficeConflictRpc = defineRpc({
  name: "doc_editor.review_office_conflict",
  input: docInput.extend({ at: z.number() }),
  output: z.object({
    version: z.string(),
    rows: z.array(z.object({
      blockId: z.string(), disk: z.string(), editor: z.string(), safe: z.boolean(),
    })),
  }),
});

export const acknowledgeOfficePatchRpc = defineRpc({
  name: "doc_editor.acknowledge_office_patch",
  input: docInput.extend({ sessionKey: z.string().min(1), version: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const forceSaveOnlyofficeRpc = defineRpc({
  name: "doc_editor.force_save_onlyoffice",
  input: docInput.extend({
    sessionKey: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    reload: z.boolean().optional(),
    snapshotPath: z.string().optional(),
  }),
});

export const getFontSyncStatusRpc = defineRpc({
  name: "doc_editor.get_font_sync_status",
  input: z.object({
    workspaceId: z.string().optional(),
    relPath: z.string().optional(),
  }),
  output: fontSyncStatusSchema,
});

export const uploadFontFileRpc = defineRpc({
  name: "doc_editor.upload_font_file",
  input: z.object({
    fileName: z.string().min(1).max(200),
    base64: z.string().min(1),
  }),
  output: z.object({
    savedPath: z.string(),
    size: z.number(),
  }),
});

export const uploadChatAttachmentRpc = defineRpc({
  name: "doc_editor.upload_chat_attachment",
  input: z.object({
    workspaceId: z.string().min(1),
    fileName: z.string().min(1).max(240),
    mimeType: z.string().min(1).max(160),
    base64: z.string().min(1),
  }),
  output: z.object({
    id: z.string(),
    fileName: z.string(),
    mimeType: z.string(),
    size: z.number().int().nonnegative(),
    path: z.string(),
    relPath: z.string(),
  }),
});

export const syncFontsRpc = defineRpc({
  name: "doc_editor.sync_fonts",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    hostCacheRefreshed: z.boolean(),
    onlyofficeSynced: z.boolean(),
    needsSudo: z.boolean(),
    command: z.string(),
    message: z.string(),
  }),
});

export const docReadingPositionSchema = z.object({
  page: z.number().int().min(1).optional(),
  scrollRatio: z.number().min(0).max(1).optional(),
  scrollTop: z.number().min(0).optional(),
  zoom: z.number().min(0.5).max(5).optional(),
  htmlHash: z.string().max(240).optional(),
  blockId: z.string().max(120).optional(),
  updatedAt: z.number(),
});

export const workspaceSessionStateSchema = z.object({
  lastRelPath: z.string().nullable(),
  lastAgentId: z.string().nullable().optional(),
  docs: z.record(z.string(), docReadingPositionSchema),
  updatedAt: z.number(),
});

export const getWorkspaceSessionRpc = defineRpc({
  name: "doc_editor.get_workspace_session",
  input: workspaceInput,
  output: workspaceSessionStateSchema,
});

export const saveWorkspaceSessionRpc = defineRpc({
  name: "doc_editor.save_workspace_session",
  input: workspaceInput.extend({
    lastRelPath: z.string().nullable().optional(),
    lastAgentId: z.string().nullable().optional(),
    docPath: z.string().optional(),
    docPos: docReadingPositionSchema.omit({ updatedAt: true }).optional(),
  }),
  output: workspaceSessionStateSchema,
});
