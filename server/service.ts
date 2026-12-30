import { readFileRoles } from "./file-roles";
import { withFileLock } from "./office-sync";
import { extractPptxSlideElements } from "./pptx";
import { prepareNoteFiles } from "./note-files";
import { buildVisuals } from "./selection-visuals";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  findNearestHeading,
  findNeighborContext,
  formatBlockKindLabel,
  matchTextToBlock,
} from "../shared/block-locate";
import { isWordParagraphPin } from "../shared/word-pins";
import {
  buildAgentFeedbackPrompt,
  buildTargetedAskPrompt,
  buildTargetedEditPrompt,
} from "../shared/prompts";
import type { EditorSettings } from "../shared/settings";
import {
  type AgentPatchItem,
  type DocBlock,
  type DocSummary,
  type DocumentDetail,
  type LastAgentPatch,
  type NativeComment,
  type TrackedChange,
  type UserEditRecord,
  getConvertTargetExt,
  isAiNativeComment,
  isEditableBlocksExt,
  isEditableOoxmlExt,
  isHtmlExt,
  isImageExt,
  isOfficeExt,
} from "../shared/types";
import type { LocalBridgeServer } from "./bridge";
import { checkOnlyofficeHealth } from "./bridge";
import {
  computeBlockDiffs,
  inspectOoxmlBadges,
  type OoxmlBadgeSummary,
  parseOoxmlBuffer,
  patchOoxmlBuffer,
  type BlockPatch,
} from "./ooxml";
import { attachPageUrls, convertLegacyDocument, renderDocumentPages } from "./renderer";
import * as store from "./store";
import { makeFileVersion, resolveDocPath, scanWorkspaceDocs } from "./workspace";

const MAX_BADGE_CACHE_ENTRIES = 2000;
const MAX_LIST_INSPECT_BYTES = 24 * 1024 * 1024;
const COLD_LIST_BADGE_BUDGET_MS = 450;

interface CachedBadgeEntry {
  version: string;
  summary: OoxmlBadgeSummary;
}

const ooxmlBadgeCache = new Map<string, CachedBadgeEntry>();
const inFlightListQueries = new Map<string, Promise<{ documents: DocSummary[]; version: string }>>();

function recordOoxmlBadgeCache(absPath: string, version: string, summary: OoxmlBadgeSummary): void {
  if (ooxmlBadgeCache.has(absPath)) {
    ooxmlBadgeCache.delete(absPath);
  } else if (ooxmlBadgeCache.size >= MAX_BADGE_CACHE_ENTRIES) {
    const oldestKey = ooxmlBadgeCache.keys().next().value;
    if (oldestKey) ooxmlBadgeCache.delete(oldestKey);
  }
  ooxmlBadgeCache.set(absPath, { version, summary });
}

export function clearOoxmlBadgeCache(): void {
  ooxmlBadgeCache.clear();
}

async function getCachedOrInspectBadges(
  absPath: string,
  ext: DocSummary["ext"],
  version: string,
  size: number,
  allowDiskRead: boolean,
): Promise<OoxmlBadgeSummary | null> {
  if (!isEditableOoxmlExt(ext)) return null;
  const cached = ooxmlBadgeCache.get(absPath);
  if (cached && cached.version === version) {
    return cached.summary;
  }
  if (!allowDiskRead || size > MAX_LIST_INSPECT_BYTES) return null;
  try {
    const buf = await readFile(absPath);
    const summary = await inspectOoxmlBadges(ext, buf);
    recordOoxmlBadgeCache(absPath, version, summary);
    return summary;
  } catch {
    return null;
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx]!, idx);
      }
    }),
  );
  return results;
}

function mergeNativeCommentResolutions(
  comments: readonly NativeComment[],
  resolutions: Record<string, store.NativeCommentResolution>,
  initialIds?: readonly string[],
): NativeComment[] {
  const initSet = initialIds ? new Set(initialIds) : null;
  return comments.map((c) => {
    const override = resolutions[c.id];
    const isNewSinceOpen = initSet ? !initSet.has(c.id) : false;
    return {
      ...c,
      resolved: c.resolved || Boolean(override?.resolved),
      ...(override?.resolution ? { resolution: override.resolution } : {}),
      isNewSinceOpen,
    };
  });
}

function countPendingAiBadgeComments(
  summary: OoxmlBadgeSummary | null,
  resolutions: Record<string, store.NativeCommentResolution>,
  sent?: Record<string,string>,
): { nativeComments: number; trackedChanges: number } {
  if (!summary) return { nativeComments: 0, trackedChanges: 0 };
  let nativeComments = 0;
  for (const c of summary.nativeComments) {
    const resolved = c.resolved || Boolean(resolutions[c.id]?.resolved);
    if (!resolved && sent?.[c.id] !== c.text && isAiNativeComment(c.text)) nativeComments += 1;
  }
  return { nativeComments, trackedChanges: summary.trackedChangesCount };
}

export interface ListSummariesOptions {
  /** Skip uncached disk ZIP reads (ideal for multi-workspace Home screen to stay < 60ms). */
  fastMode?: boolean;
  /** Time budget in ms for cold-cache ZIP badge inspection within a single workspace. */
  badgeBudgetMs?: number;
}

export async function listWorkspaceDocSummaries(
  root: string,
  opts?: ListSummariesOptions,
): Promise<{ documents: DocSummary[]; version: string }> {
  const fastMode = Boolean(opts?.fastMode);
  const dedupKey = `${root}|${fastMode ? "fast" : "full"}`;
  const existing = inFlightListQueries.get(dedupKey);
  if (existing) return existing;

  const task = (async () => {
    // Label data is optional when browsing. Updates always require an intact catalog.
    const labels = await readFileRoles(root).catch(() => new Map<string, NonNullable<DocSummary["fileLabel"]>>());
    const scanned = await scanWorkspaceDocs(root, {
      labels,
      maxFiles: fastMode ? 240 : 360,
      maxImages: fastMode ? 40 : 120,
    });
    const deadline = Date.now() + (opts?.badgeBudgetMs ?? COLD_LIST_BADGE_BUDGET_MS);

    const documents: DocSummary[] = await mapWithConcurrency(scanned, fastMode ? 8 : 4, async (doc) => {
      const state = await store.readDocState(root, doc.relPath);
      const openAnnotations = state.annotations.filter(a => a.status === "open").length;
      const pendingUserEdits = state.userEdits.filter((e) => !e.acknowledged && !e.sentToAgent).length;

      const allowDiskRead = !fastMode && Date.now() < deadline;
      const badgeSummary = await getCachedOrInspectBadges(
        doc.absPath,
        doc.ext,
        doc.version,
        doc.size,
        allowDiskRead,
      );
      const { nativeComments, trackedChanges } = countPendingAiBadgeComments(
        badgeSummary,
        state.nativeCommentResolutions,
        state.sentComments,
      );

      return {
        relPath: doc.relPath,
        fileLabel: labels.get(doc.relPath),
        name: doc.name,
        folder: doc.folder,
        ext: doc.ext,
        size: doc.size,
        mtimeMs: doc.mtimeMs,
        version: doc.version,
        openAnnotations,
        nativeComments,
        trackedChanges,
        pendingUserEdits,
      };
    });

    const version = documents
      .map((d) => `${d.relPath}:${d.version}:${d.openAnnotations}:${d.pendingUserEdits}:${d.nativeComments}:${d.fileLabel?.role ?? ""}:${d.fileLabel?.source ?? ""}`)
      .join("|");
    return { documents, version };
  })();

  inFlightListQueries.set(dedupKey, task);
  try {
    return await task;
  } finally {
    inFlightListQueries.delete(dedupKey);
  }
}

export async function loadDocumentDetail(input: {
  root: string;
  relPath: string;
  settings: EditorSettings;
  bridge: LocalBridgeServer;
  renderPages?: boolean;
  includeOnlyoffice?: boolean;
  darkTheme?: boolean;
  darkPaper?: boolean;
  locale?: string;
}): Promise<DocumentDetail> {
  const { absPath, relPath, ext } = await resolveDocPath(input.root, input.relPath);
  const st = await stat(absPath);
  const version = makeFileVersion(st.size, st.mtimeMs);
  const state = await store.readDocState(input.root, relPath);

  let slideBoxes: DocumentDetail["slideBoxes"];
  let blocks: DocBlock[] = [];
  let nativeComments: NativeComment[] = [];
  let trackedChanges: TrackedChange[] = [];

  if (isEditableBlocksExt(ext)) {
    const buf = await readFile(absPath);
    const parsed = await parseOoxmlBuffer(ext, buf);
    if (ext === "pptx" && input.renderPages === false) {
      slideBoxes = await extractPptxSlideElements(buf).then(map => Object.fromEntries(map)).catch(() => undefined);
    }
    blocks = parsed.blocks;
    if (isEditableOoxmlExt(ext)) {
      recordOoxmlBadgeCache(absPath, version, {
        nativeComments: parsed.nativeComments.map((c) => ({ id: c.id, text: c.text, resolved: c.resolved })),
        trackedChangesCount: parsed.trackedChanges.length,
      });
    }

    // Record/sync baseline blocks whenever the disk file version changed externally
    // (e.g., Agent Python script, local Word/WPS, or sync), while keeping initialNativeCommentIds sticky.
    let initialIds = state.initialNativeCommentIds;
    if (!state.baselineVersion || state.baselineVersion !== version || initialIds === undefined) {
      if (initialIds === undefined) initialIds = parsed.nativeComments.map((c) => c.id);
      await store.updateBaseline(input.root, relPath, version, blocks, initialIds);
    }

    nativeComments = mergeNativeCommentResolutions(
      parsed.nativeComments,
      state.nativeCommentResolutions,
      initialIds,
    );
    nativeComments = nativeComments.map(c => ({ ...c, sentToAgent: state.sentComments?.[c.id] === c.text }));
    trackedChanges = parsed.trackedChanges;
    // Keep review-only text out of the on-disk baseline and agent-facing blocks.
    const review = parsed.reviewTextByBlock;
    if (review) blocks = blocks.map(b => review.has(b.id) ? { ...b, reviewText: review.get(b.id) } : b);
  }

  let pages: DocumentDetail["pages"] = [];
  let renderError: string | null = null;
  const shouldRenderPages = isImageExt(ext) || input.renderPages !== false;
  if (shouldRenderPages) {
    try {
      await input.bridge.ensureStarted();
      const rendered = await renderDocumentPages(absPath, version, input.settings.renderDpi, blocks);
      pages = attachPageUrls(rendered.pages, (pngPath) => input.bridge.registerPageImage(pngPath));
    } catch (err) {
      renderError = err instanceof Error ? err.message : String(err);
    }
  }

  let onlyofficeEditorUrl: string | null = null;
  let onlyofficeEditorPath: string | null = null;
  let onlyofficeSessionKey: string | null = null;
  let htmlPreviewUrl: string | null = null;
  let htmlPreviewPath: string | null = null;
  let bridgeCandidateOrigins: string[] = [];

  if (isHtmlExt(ext)) {
    await input.bridge.ensureStarted();
    const htmlSess = input.bridge.createHtmlPreviewSession({
      workspaceRoot: input.root,
      relPath,
      absPath,
      version,
    });
    htmlPreviewUrl = htmlSess.previewUrl;
    htmlPreviewPath = htmlSess.previewPath;
    bridgeCandidateOrigins = input.bridge.getCandidateOrigins();
  } else if (isOfficeExt(ext) && input.includeOnlyoffice !== false) {
    const health = await checkOnlyofficeHealth(input.settings.onlyofficeUrl);
    if (health.available) {
      await input.bridge.ensureStarted();
      const session = input.bridge.createOnlyOfficeSession({
        workspaceRoot: input.root,
        relPath,
        absPath,
        ext,
        version,
        darkTheme: input.darkTheme ?? false,
        darkPaper: input.darkPaper ?? input.settings.darkPaper,
        locale: input.locale ?? (input.settings.uiLanguage !== "auto" ? input.settings.uiLanguage : undefined),
      });
      onlyofficeEditorUrl = session.editorUrl;
      onlyofficeEditorPath = session.editorPath;
      onlyofficeSessionKey = session.sessionKey;
      bridgeCandidateOrigins = input.bridge.getCandidateOrigins();
    }
  }

  return {
    relPath,
    name: path.basename(absPath),
    ext,
    size: st.size,
    mtimeMs: st.mtimeMs,
    version,
    canDirectEditBlocks: isEditableBlocksExt(ext),
    blocks,
    annotations: state.annotations,
    nativeComments,
    trackedChanges,
    userEdits: state.userEdits,
    pages,
    slideBoxes,
    renderError,
    onlyofficeEditorUrl,
    onlyofficeEditorPath,
    onlyofficeSessionKey,
    htmlPreviewUrl,
    htmlPreviewPath,
    bridgeCandidateOrigins,
    bridgeId: input.bridge.getBridgeId(),
  };
}

export async function getDocumentVersionInfo(
  root: string,
  relPathInput: string,
  bridge?: LocalBridgeServer,
) {
  const { absPath, relPath, ext } = await resolveDocPath(root, relPathInput);
  const st = await stat(absPath);
  const state = await store.readDocState(root, relPath);
  const fileVer = makeFileVersion(st.size, st.mtimeMs);
  let nativeComments = 0;
  if (isEditableOoxmlExt(ext) && st.size <= 32 * 1024 * 1024) {
    const badgeSummary = await getCachedOrInspectBadges(absPath, ext, fileVer, st.size, true);
    if (badgeSummary) {
      nativeComments = badgeSummary.nativeComments.filter(
        (c) => !(c.resolved || Boolean(state.nativeCommentResolutions[c.id]?.resolved)),
      ).length;
    }
  }
  const openAnnotations = state.annotations.filter(a => a.status === "open").length;
  const sentAnnotations = state.annotations.filter((a) => a.status === "sent").length;
  const annStamp = state.annotations.reduce(
    (mx, a) => Math.max(mx, a.updatedAt ?? 0, a.resolvedAt ?? 0, a.sentAt ?? 0, a.createdAt ?? 0),
    0,
  );
  const pendingUserEdits = state.userEdits.filter((e) => !e.acknowledged && !e.sentToAgent).length;
  const conflictStamp = state.lastStaleConflict?.at ?? 0;
  const stateVer = `${state.annotations.length}:${openAnnotations}:${sentAnnotations}:${pendingUserEdits}:${nativeComments}:${conflictStamp}:${annStamp}`;
  const lastAgentPatch =
    state.lastAgentPatch && state.lastAgentPatch.version === fileVer ? state.lastAgentPatch : null;
  const lastOoSave = bridge?.getLastOnlyOfficeSave(absPath);
  const lastOnlyOfficeSessionKey =
    lastOoSave && lastOoSave.version === fileVer ? lastOoSave.sessionKey : null;
  return {
    version: `${fileVer}|${stateVer}`,
    mtimeMs: st.mtimeMs,
    openAnnotations,
    pendingUserEdits,
    nativeComments,
    lastAgentPatch,
    lastOnlyOfficeSessionKey,
    lastStaleConflict: state.lastStaleConflict ?? null,
  };
}

// The client supplies only an event timestamp. Never accept a path to a recovery
// copy from a client, or follow a sidecar/symlink out of this document's folder.
export async function reviewOfficeConflict(root: string, file: string, at: number) {
  const { absPath, relPath, ext } = await resolveDocPath(root, file);
  const notice = (await store.readDocState(root, relPath)).lastStaleConflict;
  if (!notice || notice.at !== at || ext !== "docx") throw new Error("Conflict changed");
  const dir = path.join(await realpath(root), ".paseo-doc-editor", "conflicts", store.docKey(relPath));
  const snapshot = await realpath(path.resolve(root, notice.snapshotPath));
  if (path.dirname(snapshot) !== dir || !snapshot.endsWith("_stale_oo_" + path.basename(absPath))) {
    throw new Error("Invalid conflict snapshot");
  }
  const st = await stat(absPath);
  const version = makeFileVersion(st.size, st.mtimeMs);
  const [disk, editor] = await Promise.all([absPath, snapshot].map(async p =>
    parseOoxmlBuffer("docx", await readFile(p))));
  const aligned = disk.blocks.length === editor.blocks.length && disk.blocks.every((b,i) => b.id === editor.blocks[i]!.id);
  const protectedIds = new Set([...disk.trackedChanges, ...editor.trackedChanges,
    ...disk.nativeComments, ...editor.nativeComments].map(c => c.blockId));
  const rows = [];
  for (const [i, b] of disk.blocks.entries()) {
    const other = editor.blocks[i];
    if (other && b.text !== other.text) {
      const safe = aligned && !protectedIds.has(b.id) && !b.hasImage && !b.hasMath &&
        !other.hasImage && !other.hasMath && b.text.length <= 5000 && other.text.length <= 5000;
      rows.push({ blockId: b.id, disk: b.text.slice(0,5000), editor: other.text.slice(0,5000), safe });
    }
    if (rows.length === 30) break;
  }
  return { version, rows };
}

export async function editDocumentBlocks(input: {
  root: string;
  relPath: string;
  patches: readonly BlockPatch[];
  source: "canvas" | "agent";
  autoBackup: boolean;
  expectedVersion?: string;
}): Promise<{
  version: string;
  edits: UserEditRecord[];
  appliedCount: number;
  applied: Array<{ blockId: string; before: string; after: string }>;
}> {
  const { absPath, relPath, ext } = await resolveDocPath(input.root, input.relPath);
  if (!isEditableBlocksExt(ext)) {
    const targetExt = getConvertTargetExt(ext);
    throw new Error(
      `Only .docx, .pptx, and .html/.htm support lossless direct block editing (got .${ext}${isOfficeExt(ext) ? `; convert to .${targetExt} first` : ""}).`,
    );
  }
  return withFileLock(absPath, () => editLocked(input, absPath, relPath, ext));
}

async function editLocked(input: Parameters<typeof editDocumentBlocks>[0], absPath: string, relPath: string,
  ext: Parameters<typeof patchOoxmlBuffer>[0]): ReturnType<typeof editDocumentBlocks> {
  const stBefore = await stat(absPath);
  const curFileVer = makeFileVersion(stBefore.size, stBefore.mtimeMs);
  if (input.expectedVersion && input.expectedVersion.split("|")[0] !== curFileVer) {
    throw new Error("Document was modified externally on disk. Please refresh before saving.");
  }

  const originalBytes = await readFile(absPath);
  const parsedBefore = await parseOoxmlBuffer(ext, originalBytes);
  const { buffer: nextBytes, applied } = await patchOoxmlBuffer(ext, originalBytes, input.patches);

  if (applied.length === 0) {
    return { version: curFileVer, edits: [], appliedCount: 0, applied: [] };
  }

  if (input.autoBackup) {
    await store.backupDocument(input.root, absPath, relPath).catch(() => {});
  }
  const latest = await stat(absPath);
  if (makeFileVersion(latest.size, latest.mtimeMs) !== curFileVer) {
    throw new Error("Document changed while applying edits. Refresh before saving.");
  }
  await store.atomicWriteFile(absPath, nextBytes);
  const stAfter = await stat(absPath);
  const nextVersion = makeFileVersion(stAfter.size, stAfter.mtimeMs);
  const parsedAfter = await parseOoxmlBuffer(ext, nextBytes);
  if (isEditableOoxmlExt(ext)) {
    recordOoxmlBadgeCache(absPath, nextVersion, {
      nativeComments: parsedAfter.nativeComments.map((c) => ({ id: c.id, text: c.text, resolved: c.resolved })),
      trackedChangesCount: parsedAfter.trackedChanges.length,
    });
  }

  if (input.source === "canvas") {
    const diffs = computeBlockDiffs(parsedBefore.blocks, parsedAfter.blocks, "canvas", Date.now());
    await store.appendUserEdits(input.root, relPath, diffs, nextVersion, parsedAfter.blocks);
    return { version: nextVersion, edits: diffs, appliedCount: applied.length, applied };
  }

  // Record exact patch metadata so ONLYOFFICE can apply in-place partial updates without full reload
  const beforeBlockMap = new Map(parsedBefore.blocks.map((b) => [b.id, b]));
  const trackedBlockIds = new Set(
    parsedBefore.trackedChanges.map((tc) => tc.blockId).filter((id): id is string => Boolean(id)),
  );
  const patchItems: AgentPatchItem[] = applied.map((item) => {
    const blk = beforeBlockMap.get(item.blockId);
    const neighbors = findNeighborContext(parsedBefore.blocks, item.blockId);
    const inPlaceSafe = Boolean(blk && !blk.hasMath && !blk.hasImage && !trackedBlockIds.has(item.blockId));
    return {
      blockId: item.blockId,
      before: item.before,
      after: item.after,
      prevText: neighbors.prevText ?? "",
      nextText: neighbors.nextText ?? "",
      inPlaceSafe,
    };
  });
  const lastAgentPatch: LastAgentPatch = {
    baseVersion: curFileVer,
    version: nextVersion,
    at: Date.now(),
    patches: patchItems,
  };

  // Agent edits update baseline without polluting userEdits
  await store.updateBaseline(input.root, relPath, nextVersion, parsedAfter.blocks, undefined, lastAgentPatch);
  return { version: nextVersion, edits: [], appliedCount: applied.length, applied };
}

export async function convertDocumentToDocx(root: string, relPathInput: string): Promise<string> {
  const { absPath, ext } = await resolveDocPath(root, relPathInput);
  if (isEditableOoxmlExt(ext)) return relPathInput;
  const convertedAbs = await convertLegacyDocument(absPath, getConvertTargetExt(ext));
  return path.relative(root, convertedAbs).split(path.sep).join("/");
}

export async function prepareAgentFeedback(input: {
  root: string;
  expectedVersion?: string;
  renderDpi?: number;
  relPath: string;
  annotationIds?: readonly string[];
  nativeCommentIds?: readonly string[];
  userEditIds?: readonly string[];
  includeNativeComments?: boolean;
  includeTrackedChanges?: boolean;
  includeUserEdits?: boolean;
  extraInstruction?: string;
  locale?: string;
}) {
  const { absPath, relPath, ext } = await resolveDocPath(input.root, input.relPath);
  const state = await store.readDocState(input.root, relPath);

  let nativeComments: NativeComment[] = [];
  let trackedChanges: TrackedChange[] = [];
  if (isEditableOoxmlExt(ext)) {
    const parsed = await parseOoxmlBuffer(ext, await readFile(absPath));
    nativeComments = mergeNativeCommentResolutions(
      parsed.nativeComments,
      state.nativeCommentResolutions,
      state.initialNativeCommentIds,
    ).filter((c) => !c.resolved);
    trackedChanges = parsed.trackedChanges;
  }

  const wantedAnnIds = input.annotationIds ? new Set(input.annotationIds) : null;
  const annotations = state.annotations.filter(
    (a) => a.status === "open" && (wantedAnnIds === null || wantedAnnIds.has(a.id)),
  );
  const wantedNativeIds = input.nativeCommentIds ? new Set(input.nativeCommentIds) : null;
  const chosenNative =
    wantedNativeIds !== null
      ? nativeComments.filter((c) => wantedNativeIds.has(c.id))
      : input.includeNativeComments !== false
        ? nativeComments
        : [];
  const chosenTracked = input.includeTrackedChanges === true ? trackedChanges : [];
  const wantedEditIds = input.userEditIds ? new Set(input.userEditIds) : null;
  const chosenEdits =
    wantedEditIds !== null
      ? state.userEdits.filter((e) => !e.acknowledged && wantedEditIds.has(e.id))
      : input.includeUserEdits !== false
        ? state.userEdits.filter((e) => !e.acknowledged)
        : [];

  const noteFiles = await prepareNoteFiles(input.root, store.docKey(relPath), annotations, input.locale);
  const targets = annotations.flatMap(a => (a.regions ?? []).map((area,i) => ({area,index:i+1,note:a.number})).filter(t => t.area.visual));
  const visuals = input.expectedVersion
    ? await buildVisuals(absPath, ext, input.expectedVersion, input.renderDpi ?? 150, targets)
    : undefined;
  const prompt = buildAgentFeedbackPrompt({
    relPath,
    annotations,
    nativeComments: chosenNative,
    trackedChanges: chosenTracked,
    userEdits: chosenEdits,
    extraInstruction: input.extraInstruction,
    locale: input.locale,
  });

  return {
    prompt,
    visuals,
    ...(noteFiles.length ? { noteFiles } : {}),
    delivery: {
      notes: annotations.map(a => ({ id: a.id, revision: a.updatedAt ?? a.createdAt })),
      edits: chosenEdits.map(e => ({ id: e.id, revision: e.at })),
      comments: chosenNative.map(c => ({ id: c.id, text: c.text })),
    },
    counts: {
      annotations: annotations.length,
      nativeComments: chosenNative.length,
      trackedChanges: chosenTracked.length,
      userEdits: chosenEdits.length,
    },
  };
}

export async function prepareTargetedBlockDispatch(input: {
  root: string;
  expectedVersion?: string;
  renderDpi?: number;
  relPath: string;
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
  regions?: import("../shared/types").Region[];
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
  targetAgentId?: string;
  targetAgentTitle?: string;
  recordAnnotation?: boolean;
  intent?: "edit" | "ask";
  locale?: string;
}) {
  const { absPath, relPath, ext } = await resolveDocPath(input.root, input.relPath);
  let blocks: DocBlock[] = [];
  let trackedBlockIds = new Set<string>();
  const visualRegions = (input.regions ?? []).filter(r => r.visual);
  if (input.expectedVersion && visualRegions.some(r => r.version && r.version !== input.expectedVersion)) {
    throw new Error("文件已更新，请重新框选 / Document changed. Select again.");
  }
  const visuals = input.expectedVersion && visualRegions.length
    ? await buildVisuals(absPath, ext, input.expectedVersion, input.renderDpi ?? 150,
      visualRegions.map((area,i) => ({area,index:i+1}))) : undefined;
  // Region dispatch already carries the selected text and native anchors.
  if (!visuals && isEditableBlocksExt(ext)) {
    try {
      const parsed = await parseOoxmlBuffer(ext, await readFile(absPath));
      blocks = parsed.blocks;
      trackedBlockIds = new Set(
        parsed.trackedChanges.map((tc) => tc.blockId).filter((id): id is string => Boolean(id)),
      );
    } catch {
      blocks = [];
    }
  }

  let matchedBlock: DocBlock | null = null;
  if (input.blockId && blocks.length > 0) {
    matchedBlock = blocks.find((b) => b.id === input.blockId) ?? null;
  }
  if (!matchedBlock && !input.regions?.length && !input.anchorSelector && blocks.length > 0 && (input.paragraphText || input.selectedText)) {
    const matched = matchTextToBlock(blocks, {
      selectedText: input.selectedText,
      paragraphText: input.paragraphText,
      prevText: input.prevText,
      nextText: input.nextText,
    });
    if (matched) matchedBlock = matched.block;
  }

  const resolvedBlockId = matchedBlock?.id ?? input.blockId ?? null;
  const paragraphText = (matchedBlock?.text || input.paragraphText || input.selectedText || "").trim();
  const sectionHeading = resolvedBlockId ? findNearestHeading(blocks, resolvedBlockId) : null;
  const neighbors = resolvedBlockId
    ? findNeighborContext(blocks, resolvedBlockId)
    : { prevText: input.prevText?.trim() || null, nextText: input.nextText?.trim() || null };

  const isAsk = input.intent === "ask";
  const shouldRecord = !isAsk && input.recordAnnotation !== false;
  let annotation = null;
  if (shouldRecord) {
    const quoteSource = (input.selectedText?.trim() || paragraphText).slice(0, 900);
    // A manual retry after a transport error reuses the same pending mark.
    const prior = (await store.readDocState(input.root, relPath)).annotations.find(a =>
      a.status === "open" && a.targetAgentId === input.targetAgentId && a.body === input.instruction.trim()
      && a.page === (input.page ?? 1) && a.blockId === resolvedBlockId && a.quote === quoteSource
      && a.anchorSelector === input.anchorSelector && a.htmlHash === input.htmlHash
      && a.x === (input.x ?? 0.5) && a.y === (input.y ?? 0.5) && a.w === input.w && a.h === input.h
      && JSON.stringify(a.regions) === JSON.stringify(input.regions)
      && JSON.stringify(a.anchorTargets) === JSON.stringify(input.anchorTargets));
    annotation = prior ?? await store.addAnnotation(input.root, relPath, {
      page: input.page ?? 1,
      x: input.x ?? 0.5,
      y: input.y ?? 0.5,
      w: input.w,
      h: input.h,
      htmlHash: input.htmlHash,
      htmlPageSig: input.htmlPageSig,
      coordSpace: input.coordSpace,
      anchorSelector: input.anchorSelector,
      regions: input.regions,
      anchorTargets: input.anchorTargets,
      anchorText: input.anchorText,
      timingStep: input.timingStep,
      scrollRatio: input.scrollRatio,
      blockId: resolvedBlockId,
      quote: quoteSource,
      body: input.instruction.trim(),
      status: "open",
      targetAgentId: input.targetAgentId,
      targetAgentTitle: input.targetAgentTitle,
    });
  }

  const paragraphOnly = isWordParagraphPin(ext, { ...input, blockId: resolvedBlockId });
  const promptInput = {
    relPath,
    absPath,
    workspaceRoot: input.root,
    blockId: resolvedBlockId,
    blockKindLabel: matchedBlock ? formatBlockKindLabel(matchedBlock, input.locale ?? "zh-CN") : null,
    sectionHeading,
    page: paragraphOnly ? null : input.page ?? null,
    x: paragraphOnly ? null : input.x ?? null,
    y: paragraphOnly ? null : input.y ?? null,
    w: input.w ?? null,
    h: input.h ?? null,
    selectorHint: input.selectorHint ?? null,
    coordSpace: input.coordSpace,
    anchorSelector: input.anchorSelector ?? null,
    regions: input.regions,
    anchorTargets: input.anchorTargets ?? null,
    anchorText: input.anchorText ?? null,
    htmlHash: input.htmlHash ?? null,
    timingStep: input.timingStep ?? null,
    selectedText: input.selectedText ?? null,
    paragraphText,
    prevText: neighbors.prevText ?? input.prevText ?? null,
    nextText: neighbors.nextText ?? input.nextText ?? null,
    instruction: input.instruction,
    annotationNumber: annotation?.number ?? null,
    hasTrackedChanges: Boolean(resolvedBlockId && trackedBlockIds.has(resolvedBlockId)),
    locale: input.locale,
  };

  const prompt = isAsk ? buildTargetedAskPrompt(promptInput) : buildTargetedEditPrompt(promptInput);

  return {
    prompt,
    visuals,
    resolvedBlockId,
    annotation,
  };
}
