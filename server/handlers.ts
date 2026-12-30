import { setVisualRoot } from "./selection-visuals";
import { captureReview, restoreReview } from "./review-snapshot";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  addAnnotationRpc,
  clearAcknowledgedEditsRpc,
  clearResolvedAnnotationsRpc,
  convertToDocxRpc,
  deleteAnnotationRpc,
  dispatchBlockEditRpc,
  downloadDocumentRpc,
  editBlockTextRpc,
  reviewOfficeConflictRpc,
  acknowledgeOfficePatchRpc,
  forceSaveOnlyofficeRpc,
  getDocumentRpc,
  getDocumentVersionRpc,
  getEngineStatusRpc,
  getFontSyncStatusRpc,
  getHtmlSourceRpc,
  getPageImageRpc,
  getWorkspaceSessionRpc,
  listDocumentsRpc,
  startLabelingRpc,
  labelingProgressRpc,
  setFileRoleRpc,
  listHomeRpc,
  prepareFeedbackRpc,
  confirmDeliveryRpc,
  captureReviewRpc,
  restoreReviewRpc,
  saveWorkspaceSessionRpc,
  setNativeCommentsResolvedRpc,
  syncFontsRpc,
  updateAnnotationRpc,
  uploadChatAttachmentRpc,
  uploadFontFileRpc,
} from "../shared/rpc";
import {
  MAX_ATTACHMENT_BYTES,
  getImageMimeType,
  isEditableBlocksExt,
  isHtmlExt,
  isImageExt,
  sanitizeUploadFileName,
} from "../shared/types";
import type { EditorSettings } from "../shared/settings";
import {
  checkOnlyofficeHealth,
  type LocalBridgeServer,
} from "./bridge";
import { inspectFontSyncStatus, runFontSync, saveUploadedFontFile } from "./fonts";
import { prepareLiveHtmlForFrame } from "./html";
import { readImageDimensions } from "./image-meta";
import { parseOoxmlBuffer } from "./ooxml";
import { detectLibreOffice, renderDocumentPages } from "./renderer";
import {
  convertDocumentToDocx,
  editDocumentBlocks,
  reviewOfficeConflict,
  getDocumentVersionInfo,
  listWorkspaceDocSummaries,
  loadDocumentDetail,
  mapWithConcurrency,
  prepareAgentFeedback,
  prepareTargetedBlockDispatch,
} from "./service";
import * as store from "./store";
import { labelingProgress, startLabeling } from "./auto-label";
import { updateFileRoles } from "./file-roles";
import { readDocumentChunk } from "./document-download";
import { listWorkspaces, makeFileVersion, resolveDocPath, workspaceRoot } from "./workspace";

export function registerHandlers(
  server: PluginServerContext,
  bridge: LocalBridgeServer,
  getSettings: () => Promise<EditorSettings>,
  pluginRootDir: string,
): void {
  setVisualRoot(pluginRootDir);
  server.handle(getEngineStatusRpc, async () => {
    const settings = await getSettings();
    await bridge.ensureStarted();
    const [oo, lo] = await Promise.all([
      checkOnlyofficeHealth(settings.onlyofficeUrl),
      detectLibreOffice(),
    ]);
    const recommendedMode: "onlyoffice" | "canvas" =
      settings.preferredMode === "canvas"
        ? "canvas"
        : settings.preferredMode === "onlyoffice"
          ? oo.available
            ? "onlyoffice"
            : "canvas"
          : oo.available
            ? "onlyoffice"
            : "canvas";

    return {
      onlyofficeUrl: settings.onlyofficeUrl,
      onlyofficeAvailable: oo.available,
      onlyofficeMessage: oo.message,
      libreofficeAvailable: lo.available,
      libreofficeVersion: lo.version,
      bridgeOrigin: bridge.getLocalOrigin(),
      bridgeContainerOrigin: bridge.getContainerOrigin(settings.onlyofficeHostForContainer),
      startScriptPath: path.join(pluginRootDir, "scripts", "start-onlyoffice.sh"),
      recommendedMode,
    };
  });

  server.handle(downloadDocumentRpc, async ({ workspaceId, relPath, offset, revision }, { paseo }) =>
    readDocumentChunk(await workspaceRoot(paseo, workspaceId), relPath, offset, revision));

  server.handle(startLabelingRpc, async ({ workspaceId, agentId, files }, { paseo }) =>
    startLabeling(await workspaceRoot(paseo, workspaceId), workspaceId, agentId, files));
  server.handle(labelingProgressRpc, async ({ workspaceId, batchId }) => labelingProgress(workspaceId, batchId));

  server.handle(setFileRoleRpc, async ({ workspaceId, relPath, role }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const [updated] = await updateFileRoles(root, [{ relPath, role }], "manual");
    return { fileLabel: updated.fileLabel };
  });

  server.handle(listDocumentsRpc, async ({ workspaceId }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    return listWorkspaceDocSummaries(root);
  });

  server.handle(listHomeRpc, async (_input, { paseo }) => {
    const workspaces = await listWorkspaces(paseo);
    const items = await mapWithConcurrency(workspaces, 6, async (ws) => {
      // Use fastMode on multi-workspace Home scan so hundreds of MB of cold DOCX/PPTX files never stall RPCs.
      const { documents } = await listWorkspaceDocSummaries(ws.directory, { fastMode: true }).catch(() => ({
        documents: [],
      }));
      return {
        workspaceId: ws.id,
        project: ws.project,
        workspace: ws.name,
        directory: ws.directory,
        documents,
      };
    });
    items.sort((a, b) => {
      const aLatest = a.documents[0]?.mtimeMs ?? 0;
      const bLatest = b.documents[0]?.mtimeMs ?? 0;
      return bLatest - aLatest;
    });
    return { workspaces: items };
  });

  server.handle(getPageImageRpc, async ({ workspaceId, relPath, page }, { paseo }) => {
    const [root, settings] = await Promise.all([workspaceRoot(paseo, workspaceId), getSettings()]);
    const { absPath, ext } = await resolveDocPath(root, relPath);
    if (isImageExt(ext)) {
      if (page !== 1) {
        throw new Error(`Page ${page} not found (total 1)`);
      }
      const [dims, bytes] = await Promise.all([readImageDimensions(absPath, ext), readFile(absPath)]);
      return {
        page: 1,
        width: dims.width,
        height: dims.height,
        mimeType: getImageMimeType(ext),
        base64: bytes.toString("base64"),
      };
    }
    const st = await stat(absPath);
    const version = makeFileVersion(st.size, st.mtimeMs);
    const blocks = async () => isEditableBlocksExt(ext) ? (await parseOoxmlBuffer(ext, await readFile(absPath))).blocks : [];
    const rendered = await renderDocumentPages(absPath, version, settings.renderDpi, blocks);
    const target = rendered.pages.find((p) => p.page === page);
    if (!target) {
      throw new Error(`Page ${page} not found (total ${rendered.pages.length})`);
    }
    const bytes = await readFile(target.pngPath);
    return {
      page: target.page,
      width: target.width,
      height: target.height,
      mimeType: "image/png",
      base64: bytes.toString("base64"),
    };
  });

  server.handle(getHtmlSourceRpc, async ({ workspaceId, relPath }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, ext } = await resolveDocPath(root, relPath);
    if (!isHtmlExt(ext)) {
      throw new Error(`Not an HTML document: ${relPath}`);
    }
    const [st, bundled] = await Promise.all([stat(absPath), prepareLiveHtmlForFrame(absPath, root)]);
    return {
      html: bundled.html,
      version: makeFileVersion(st.size, st.mtimeMs),
      resourceDomains: bundled.resourceDomains,
      connectDomains: bundled.connectDomains,
    };
  });

  server.handle(getWorkspaceSessionRpc, async ({ workspaceId }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    return store.readWorkspaceSession(root);
  });

  server.handle(saveWorkspaceSessionRpc, async ({ workspaceId, lastRelPath, lastAgentId, docPath, docPos }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    return store.saveWorkspaceSession(root, {
      ...(lastRelPath !== undefined ? { lastRelPath } : {}),
      ...(lastAgentId !== undefined ? { lastAgentId } : {}),
      ...(docPath ? { docPath } : {}),
      ...(docPos ? { docPos } : {}),
    });
  });

  server.handle(getDocumentRpc, async (input, { paseo }) => {
    const [root, settings] = await Promise.all([workspaceRoot(paseo, input.workspaceId), getSettings()]);
    return loadDocumentDetail({
      root,
      relPath: input.relPath,
      settings,
      bridge,
      renderPages: input.renderPages,
      includeOnlyoffice: input.includeOnlyoffice,
      darkTheme: input.darkTheme,
      darkPaper: input.darkPaper,
      locale: input.locale,
    });
  });

  server.handle(getDocumentVersionRpc, async ({ workspaceId, relPath }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    return getDocumentVersionInfo(root, relPath, bridge);
  });

  server.handle(addAnnotationRpc, async (input, { paseo }) => {
    const root = await workspaceRoot(paseo, input.workspaceId);
    const { relPath } = await resolveDocPath(root, input.relPath);
    const annotation = await store.addAnnotation(root, relPath, {
      uploads: input.uploads,
      page: input.page,
      x: input.x,
      y: input.y,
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
      blockId: input.blockId,
      quote: input.quote,
      body: input.body,
    });
    return { annotation };
  });

  server.handle(updateAnnotationRpc, async (input, { paseo }) => {
    const root = await workspaceRoot(paseo, input.workspaceId);
    const { relPath } = await resolveDocPath(root, input.relPath);
    const annotation = await store.updateAnnotation(root, relPath, input.id, {
      body: input.body,
      status: input.status,
      resolution: input.resolution,
    });
    return { annotation };
  });

  server.handle(deleteAnnotationRpc, async ({ workspaceId, relPath, id }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const resolved = await resolveDocPath(root, relPath);
    await store.deleteAnnotation(root, resolved.relPath, id);
    return {};
  });

  server.handle(editBlockTextRpc, async (input, { paseo }) => {
    const [root, settings] = await Promise.all([workspaceRoot(paseo, input.workspaceId), getSettings()]);
    const res = await editDocumentBlocks({
      root,
      relPath: input.relPath,
      patches: [{ blockId: input.blockId, newText: input.newText }],
      source: "canvas",
      autoBackup: settings.autoBackup,
      expectedVersion: input.expectedVersion,
    });
    return {
      version: res.version,
      edit: res.edits[0] ?? null,
    };
  });

  server.handle(convertToDocxRpc, async ({ workspaceId, relPath }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const newRelPath = await convertDocumentToDocx(root, relPath);
    return { newRelPath };
  });

  server.handle(captureReviewRpc, async (input, {paseo}) =>
    captureReview(await workspaceRoot(paseo, input.workspaceId), input.relPath, input.expectedVersion));
  server.handle(restoreReviewRpc, async (input, {paseo}) =>
    restoreReview(await workspaceRoot(paseo, input.workspaceId), input.relPath, input.expectedVersion, input.snapshotId));

  server.handle(confirmDeliveryRpc, async ({ workspaceId, relPath, delivery }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const doc = await resolveDocPath(root, relPath);
    await store.confirmDelivery(root, doc.relPath, delivery);
    return {};
  });

  server.handle(prepareFeedbackRpc, async (input, { paseo }) => {
    const root = await workspaceRoot(paseo, input.workspaceId);
    return prepareAgentFeedback({
      root,
      expectedVersion: input.expectedVersion,
      renderDpi: input.expectedVersion ? (await getSettings()).renderDpi : undefined,
      relPath: input.relPath,
      annotationIds: input.annotationIds,
      nativeCommentIds: input.nativeCommentIds,
      userEditIds: input.userEditIds,
      includeNativeComments: input.includeNativeComments,
      includeTrackedChanges: input.includeTrackedChanges,
      includeUserEdits: input.includeUserEdits,
      extraInstruction: input.extraInstruction,

      locale: input.locale,
    });
  });

  server.handle(dispatchBlockEditRpc, async (input, { paseo }) => {
    const root = await workspaceRoot(paseo, input.workspaceId);
    return prepareTargetedBlockDispatch({
      root,
      expectedVersion: input.expectedVersion,
      renderDpi: input.expectedVersion ? (await getSettings()).renderDpi : undefined,
      relPath: input.relPath,
      blockId: input.blockId,
      page: input.page,
      x: input.x,
      y: input.y,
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
      selectorHint: input.selectorHint,
      selectedText: input.selectedText,
      paragraphText: input.paragraphText,
      prevText: input.prevText,
      nextText: input.nextText,
      instruction: input.instruction,
      targetAgentId: input.targetAgentId,
      targetAgentTitle: input.targetAgentTitle,
      recordAnnotation: input.recordAnnotation,
      intent: input.intent,
      locale: input.locale,
    });
  });

  server.handle(setNativeCommentsResolvedRpc, async ({ workspaceId, relPath, ids, resolved, resolution }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const resolvedDoc = await resolveDocPath(root, relPath);
    const updated = await store.setNativeCommentsResolved(root, resolvedDoc.relPath, ids, resolved, resolution);
    return { updated };
  });

  server.handle(clearAcknowledgedEditsRpc, async ({ workspaceId, relPath, includeAll, ids }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const resolved = await resolveDocPath(root, relPath);
    await store.clearAcknowledgedEdits(root, resolved.relPath, { includeAll, ids });
    return {};
  });

  server.handle(clearResolvedAnnotationsRpc, async ({ workspaceId, relPath }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const resolved = await resolveDocPath(root, relPath);
    const removed = await store.clearResolvedAnnotations(root, resolved.relPath);
    return { removed };
  });

  server.handle(reviewOfficeConflictRpc, async ({ workspaceId, relPath, at }, { paseo }) =>
    reviewOfficeConflict(await workspaceRoot(paseo, workspaceId), relPath, at));

  server.handle(acknowledgeOfficePatchRpc, async ({ workspaceId, relPath, sessionKey, version }, { paseo }) => {
    const { absPath } = await resolveDocPath(await workspaceRoot(paseo, workspaceId), relPath);
    return { ok: await bridge.acknowledgeOfficePatch(absPath, sessionKey, version) };
  });

  server.handle(forceSaveOnlyofficeRpc, async ({ workspaceId, relPath, sessionKey }, { paseo }) => {
    const { absPath } = await resolveDocPath(await workspaceRoot(paseo, workspaceId), relPath);
    return bridge.forceSave(absPath, sessionKey);
  });

  server.handle(getFontSyncStatusRpc, async ({ workspaceId, relPath }, { paseo }) => {
    const settings = await getSettings();
    let absPath: string | undefined;
    let ext: string | undefined;
    if (workspaceId && relPath) {
      try {
        const root = await workspaceRoot(paseo, workspaceId);
        const resolved = await resolveDocPath(root, relPath);
        absPath = resolved.absPath;
        ext = resolved.ext;
      } catch {
        // optional doc context
      }
    }
    return inspectFontSyncStatus({
      absPath,
      ext,
      onlyofficeUrl: settings.onlyofficeUrl,
      pluginRootDir,
    });
  });

  server.handle(uploadFontFileRpc, async ({ fileName, base64 }) => {
    return saveUploadedFontFile(fileName, base64);
  });

  server.handle(uploadChatAttachmentRpc, async ({ workspaceId, fileName, mimeType, base64 }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const buf = Buffer.from(base64, "base64");
    const maxBytes = MAX_ATTACHMENT_BYTES;
    if (buf.length === 0) {
      throw new Error("上传文件为空");
    }
    if (buf.length > maxBytes) {
      throw new Error("单个附件大小不能超过 25 MB");
    }
    const id = randomBytes(8).toString("hex");
    const safeName = sanitizeUploadFileName(fileName);
    const uploadsDir = path.join(root, ".paseo-doc-editor", "uploads");
    await mkdir(uploadsDir, { recursive: true });
    const storedName = `${Date.now()}-${id}-${safeName}`;
    const absPath = path.join(uploadsDir, storedName);
    await writeFile(absPath, buf);
    const relPath = path.relative(root, absPath).split(path.sep).join("/");
    return {
      id,
      fileName: safeName,
      mimeType,
      size: buf.length,
      path: absPath,
      relPath,
    };
  });

  server.handle(syncFontsRpc, async () => {
    return runFontSync(pluginRootDir);
  });
}
