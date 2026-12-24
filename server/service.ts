import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  findNearestHeading,
  findNeighborContext,
  formatBlockKindLabel,
  matchTextToBlock,
} from "../shared/block-locate";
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
  isAnnotationOpen,
  isEditableOoxmlExt,
} from "../shared/types";
import type { LocalBridgeServer } from "./bridge";
import { checkOnlyofficeHealth } from "./bridge";
import { computeBlockDiffs, parseOoxmlBuffer, patchOoxmlBuffer, type BlockPatch } from "./ooxml";
import { attachPageUrls, convertLegacyDocument, renderDocumentPages } from "./renderer";
import * as store from "./store";
import { makeFileVersion, resolveDocPath, scanWorkspaceDocs } from "./workspace";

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

export async function listWorkspaceDocSummaries(root: string): Promise<{ documents: DocSummary[]; version: string }> {
  const scanned = await scanWorkspaceDocs(root);
  const documents: DocSummary[] = await Promise.all(
    scanned.map(async (doc) => {
      const state = await store.readDocState(root, doc.relPath);
      const openAnnotations = state.annotations.filter(isAnnotationOpen).length;
      const pendingUserEdits = state.userEdits.filter((e) => !e.acknowledged).length;

      let nativeComments = 0;
      let trackedChanges = 0;
      if (isEditableOoxmlExt(doc.ext) && doc.size <= 32 * 1024 * 1024) {
        try {
          const buf = await readFile(doc.absPath);
          const parsed = await parseOoxmlBuffer(doc.ext, buf);
          const merged = mergeNativeCommentResolutions(parsed.nativeComments, state.nativeCommentResolutions);
          // Only @ai-prefixed comments count as pending Agent items in document badges; normal comments are for client review.
          nativeComments = merged.filter((c) => !c.resolved && isAiNativeComment(c.text)).length;
          trackedChanges = parsed.trackedChanges.length;
        } catch {
          // Ignore malformed docx in listing
        }
      }

      return {
        relPath: doc.relPath,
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
    }),
  );

  const version = documents
    .map((d) => `${d.relPath}:${d.version}:${d.openAnnotations}:${d.pendingUserEdits}:${d.nativeComments}`)
    .join("|");
  return { documents, version };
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

  let blocks: DocBlock[] = [];
  let nativeComments: NativeComment[] = [];
  let trackedChanges: TrackedChange[] = [];

  if (isEditableOoxmlExt(ext)) {
    const buf = await readFile(absPath);
    const parsed = await parseOoxmlBuffer(ext, buf);
    blocks = parsed.blocks;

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
    trackedChanges = parsed.trackedChanges;
  }

  let pages: DocumentDetail["pages"] = [];
  let renderError: string | null = null;
  if (input.renderPages !== false) {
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
  let bridgeCandidateOrigins: string[] = [];
  if (input.includeOnlyoffice !== false) {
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
    canDirectEditBlocks: isEditableOoxmlExt(ext),
    blocks,
    annotations: state.annotations,
    nativeComments,
    trackedChanges,
    userEdits: state.userEdits,
    pages,
    renderError,
    onlyofficeEditorUrl,
    onlyofficeEditorPath,
    onlyofficeSessionKey,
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
  let nativeComments = 0;
  if (isEditableOoxmlExt(ext) && st.size <= 32 * 1024 * 1024) {
    try {
      const parsed = await parseOoxmlBuffer(ext, await readFile(absPath));
      nativeComments = mergeNativeCommentResolutions(parsed.nativeComments, state.nativeCommentResolutions).filter(
        (c) => !c.resolved,
      ).length;
    } catch {
      // ignore
    }
  }
  const openAnnotations = state.annotations.filter(isAnnotationOpen).length;
  const pendingUserEdits = state.userEdits.filter((e) => !e.acknowledged).length;
  const fileVer = makeFileVersion(st.size, st.mtimeMs);
  const conflictStamp = state.lastStaleConflict?.at ?? 0;
  const stateVer = `${state.annotations.length}:${openAnnotations}:${pendingUserEdits}:${nativeComments}:${conflictStamp}`;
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
  if (!isEditableOoxmlExt(ext)) {
    const targetExt = getConvertTargetExt(ext);
    throw new Error(`Only .docx and .pptx support lossless direct block editing (got .${ext}; convert to .${targetExt} first).`);
  }
  const stBefore = await stat(absPath);
  const curFileVer = makeFileVersion(stBefore.size, stBefore.mtimeMs);
  if (input.expectedVersion && !input.expectedVersion.startsWith(curFileVer)) {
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
  await store.atomicWriteFile(absPath, nextBytes);
  const stAfter = await stat(absPath);
  const nextVersion = makeFileVersion(stAfter.size, stAfter.mtimeMs);
  const parsedAfter = await parseOoxmlBuffer(ext, nextBytes);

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
  relPath: string;
  annotationIds?: readonly string[];
  nativeCommentIds?: readonly string[];
  userEditIds?: readonly string[];
  includeNativeComments?: boolean;
  includeTrackedChanges?: boolean;
  includeUserEdits?: boolean;
  extraInstruction?: string;
  markSent?: boolean;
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
    (a) => isAnnotationOpen(a) && (wantedAnnIds === null || wantedAnnIds.has(a.id)),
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

  const prompt = buildAgentFeedbackPrompt({
    relPath,
    annotations,
    nativeComments: chosenNative,
    trackedChanges: chosenTracked,
    userEdits: chosenEdits,
    extraInstruction: input.extraInstruction,
    locale: input.locale,
  });

  if (input.markSent) {
    await store.markFeedbackSent(
      input.root,
      relPath,
      annotations.map((a) => a.id),
      chosenEdits.map((e) => e.id),
    );
  }

  return {
    prompt,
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
  relPath: string;
  blockId: string | null;
  page?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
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
  if (isEditableOoxmlExt(ext)) {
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
  if (!matchedBlock && blocks.length > 0 && (input.paragraphText || input.selectedText)) {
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
    annotation = await store.addAnnotation(input.root, relPath, {
      page: input.page ?? 1,
      x: input.x ?? 0.5,
      y: input.y ?? 0.5,
      w: input.w,
      h: input.h,
      blockId: resolvedBlockId,
      quote: quoteSource,
      body: input.instruction.trim(),
      status: "sent",
      targetAgentId: input.targetAgentId,
      targetAgentTitle: input.targetAgentTitle,
    });
  }

  const promptInput = {
    relPath,
    absPath,
    workspaceRoot: input.root,
    blockId: resolvedBlockId,
    blockKindLabel: matchedBlock ? formatBlockKindLabel(matchedBlock, input.locale ?? "zh-CN") : null,
    sectionHeading,
    page: input.page ?? null,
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
    resolvedBlockId,
    annotation,
  };
}
