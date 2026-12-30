import {
  type PluginAgentPanelProps,
  type PluginClientContext,
  usePaseo,
  useRpc,
  useSettings,
  useTabState,
} from "@getpaseo/plugin/client";
import { type ComponentType, useEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";
import { z } from "zod";
import { tr, type UiLocale } from "../shared/i18n";
import {
  addAnnotationRpc,
  clearAcknowledgedEditsRpc,
  clearResolvedAnnotationsRpc,
  convertToDocxRpc,
  deleteAnnotationRpc,
  dispatchBlockEditRpc,
  editBlockTextRpc,
  reviewOfficeConflictRpc,
  acknowledgeOfficePatchRpc,
  forceSaveOnlyofficeRpc,
  getDocumentRpc,
  getDocumentVersionRpc,
  getEngineStatusRpc,
  getFontSyncStatusRpc,
  getPageImageRpc,
  getWorkspaceSessionRpc,
  listDocumentsRpc,
  startLabelingRpc,
  labelingProgressRpc,
  downloadDocumentRpc,
  setFileRoleRpc,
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
import { DEFAULT_SETTINGS, editorSettings } from "../shared/settings";
import { listWorkspaceAgents, sendMessageToAgent } from "./agents";
import { listenDocumentHandoff, SETTINGS_ID, takeDocumentHandoff } from "./handoff";
import { usePluginI18n } from "./i18n";
import { NativeDocEditor } from "./native-editor";
import { type DocEditorApi, type DocEditorHandle, type WebThemeColors } from "./web";
import { WebDocWorkspaceHost } from "./web-workspace";

const tabStateSchema = z.object({
  relPath: z.string().nullable(),
});

export function useDocEditorApi(
  workspaceId: string,
  openSettings?: () => void,
  openAgent?: (agentId: string) => void,
  locale: UiLocale = "en",
): DocEditorApi {
  const paseo = usePaseo();
  const calls = {
    getEngineStatus: useRpc(getEngineStatusRpc),
    listDocuments: useRpc(listDocumentsRpc),
    startLabeling: useRpc(startLabelingRpc),
    labelingProgress: useRpc(labelingProgressRpc),
    downloadDocument: useRpc(downloadDocumentRpc),
    setFileRole: useRpc(setFileRoleRpc),
    getDocument: useRpc(getDocumentRpc),
    getDocumentVersion: useRpc(getDocumentVersionRpc),
    getPageImage: useRpc(getPageImageRpc),
    getWorkspaceSession: useRpc(getWorkspaceSessionRpc),
    saveWorkspaceSession: useRpc(saveWorkspaceSessionRpc),
    addAnnotation: useRpc(addAnnotationRpc),
    updateAnnotation: useRpc(updateAnnotationRpc),
    deleteAnnotation: useRpc(deleteAnnotationRpc),
    editBlockText: useRpc(editBlockTextRpc),
    convertToDocx: useRpc(convertToDocxRpc),
    captureReview: useRpc(captureReviewRpc),
    restoreReview: useRpc(restoreReviewRpc),
    confirmDelivery: useRpc(confirmDeliveryRpc),
    prepareFeedback: useRpc(prepareFeedbackRpc),
    dispatchBlockEdit: useRpc(dispatchBlockEditRpc),
    setNativeCommentsResolved: useRpc(setNativeCommentsResolvedRpc),
    clearAcknowledgedEdits: useRpc(clearAcknowledgedEditsRpc),
    clearResolvedAnnotations: useRpc(clearResolvedAnnotationsRpc),
    reviewOfficeConflict: useRpc(reviewOfficeConflictRpc),
    acknowledgeOfficePatch: useRpc(acknowledgeOfficePatchRpc),
    forceSaveOnlyoffice: useRpc(forceSaveOnlyofficeRpc),
    getFontSyncStatus: useRpc(getFontSyncStatusRpc),
    uploadFontFile: useRpc(uploadFontFileRpc),
    uploadChatAttachment: useRpc(uploadChatAttachmentRpc),
    syncFonts: useRpc(syncFontsRpc),
  };

  const latest = useRef({ calls, paseo, openSettings, openAgent, locale });
  latest.current = { calls, paseo, openSettings, openAgent, locale };

  return useMemo<DocEditorApi>(
    () => ({
      getEngineStatus: () => latest.current.calls.getEngineStatus({}),
      listDocuments: () => latest.current.calls.listDocuments({ workspaceId }),
      startLabeling: (agentId, files) => latest.current.calls.startLabeling({ workspaceId, agentId, files }),
      labelingProgress: (batchId) => latest.current.calls.labelingProgress({ workspaceId, batchId }),
      readFileChunk: (relPath, offset, revision) => latest.current.calls.downloadDocument({ workspaceId, relPath, offset, revision }),
      setFileRole: (relPath, role) => latest.current.calls.setFileRole({ workspaceId, relPath, role }),
      getDocument: (relPath, opts) =>
        latest.current.calls.getDocument({
          workspaceId,
          relPath,
          locale: latest.current.locale,
          ...(opts ?? {}),
        }),
      getDocumentVersion: (relPath) => latest.current.calls.getDocumentVersion({ workspaceId, relPath }),
      getPageImage: (relPath, page) => latest.current.calls.getPageImage({ workspaceId, relPath, page }),
      getWorkspaceSession: () => latest.current.calls.getWorkspaceSession({ workspaceId }),
      saveWorkspaceSession: (patch) =>
        latest.current.calls.saveWorkspaceSession({ workspaceId, ...patch }).then(() => undefined),
      addAnnotation: async (relPath, input) =>
        (await latest.current.calls.addAnnotation({ workspaceId, relPath, ...input })).annotation,
      updateAnnotation: async (relPath, id, patch) =>
        (await latest.current.calls.updateAnnotation({ workspaceId, relPath, id, ...patch })).annotation,
      deleteAnnotation: async (relPath, id) => {
        await latest.current.calls.deleteAnnotation({ workspaceId, relPath, id });
      },
      editBlockText: (relPath, blockId, newText, expectedVersion) =>
        latest.current.calls.editBlockText({ workspaceId, relPath, blockId, newText, expectedVersion }),
      convertToDocx: (relPath) => latest.current.calls.convertToDocx({ workspaceId, relPath }),
      captureReview: (relPath, expectedVersion) => latest.current.calls.captureReview({workspaceId, relPath, expectedVersion}),
      restoreReview: (relPath, expectedVersion, snapshotId) =>
        latest.current.calls.restoreReview({workspaceId, relPath, expectedVersion, snapshotId}).then(() => undefined),
      confirmDelivery: (relPath, delivery) => latest.current.calls.confirmDelivery({ workspaceId, relPath, delivery }).then(() => undefined),
      prepareFeedback: (relPath, opts) =>
        latest.current.calls.prepareFeedback({ workspaceId, relPath, locale: latest.current.locale, ...opts }),
      dispatchBlockEdit: (relPath, opts) =>
        latest.current.calls.dispatchBlockEdit({ workspaceId, relPath, locale: latest.current.locale, ...opts }),
      setNativeCommentsResolved: async (relPath, ids, resolved, resolution) => {
        await latest.current.calls.setNativeCommentsResolved({ workspaceId, relPath, ids, resolved, resolution });
      },
      clearAcknowledgedEdits: async (relPath, opts) => {
        await latest.current.calls.clearAcknowledgedEdits({ workspaceId, relPath, ...(opts ?? {}) });
      },
      clearResolvedAnnotations: async (relPath) => {
        await latest.current.calls.clearResolvedAnnotations({ workspaceId, relPath });
      },
      reviewOfficeConflict: (relPath, at) => latest.current.calls.reviewOfficeConflict({ workspaceId, relPath, at }),
      acknowledgeOfficePatch: (relPath, sessionKey, version) =>
        latest.current.calls.acknowledgeOfficePatch({ workspaceId, relPath, sessionKey, version }),
      forceSaveOnlyoffice: (relPath, sessionKey) =>
        latest.current.calls.forceSaveOnlyoffice({ workspaceId, relPath, sessionKey }),
      getFontSyncStatus: (relPath) =>
        latest.current.calls.getFontSyncStatus({ workspaceId, ...(relPath ? { relPath } : {}) }),
      uploadFontFile: (fileName, base64) => latest.current.calls.uploadFontFile({ fileName, base64 }),
      uploadChatAttachment: (fileName, mimeType, base64) =>
        latest.current.calls.uploadChatAttachment({ workspaceId, fileName, mimeType, base64 }),
      syncFonts: () => latest.current.calls.syncFonts({}),
      listAgents: (preferredId) =>
        listWorkspaceAgents(
          latest.current.paseo,
          workspaceId,
          preferredId,
          latest.current.locale,
        ),
      sendToAgent: async (text, targetAgentId, media) => {
        const recipient = targetAgentId;
        if (!recipient) {
          throw new Error(tr(latest.current.locale, "common.noActiveAgentError"));
        }
        await sendMessageToAgent(latest.current.paseo, recipient, text, media);
      },
      openAgent: openAgent ? (targetId) => latest.current.openAgent?.(targetId) : undefined,
      openSettings: latest.current.openSettings,
    }),
    [workspaceId],
  );
}

export function createDocEditorPanel(client: PluginClientContext): ComponentType<PluginAgentPanelProps> {
  return function BoundDocEditorPanel(props) {
    return <DocEditorPanel {...props} client={client} />;
  };
}

export function toWebTheme(colors: PluginAgentPanelProps["theme"]["colors"]): WebThemeColors {
  return {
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
  };
}

function DocEditorPanel({
  theme,
  layout,
  workspaceId,
  params,
  tab,
  navigation,
  client,
}: PluginAgentPanelProps & { client: PluginClientContext }) {
  const agentId = params.agentId;
  const settingsState = useSettings(editorSettings);
  const { locale } = usePluginI18n();
  const [tabState, setTabState] = useTabState(tab, tabStateSchema, { relPath: null });

  const { setTitle, setModified } = tab;
  const handleRef = useRef<DocEditorHandle | null>(null);
  const handoffOnceRef = useRef<string | undefined>(takeDocumentHandoff(agentId));
  const initialPathRef = useRef<string | null>(handoffOnceRef.current ?? tabState.relPath);
  const latestRef = useRef({ setTabState, setTitle, setModified });
  latestRef.current = { setTabState, setTitle, setModified };

  const darkPaperDefault =
    settingsState.status === "ready" ? settingsState.values.darkPaper : DEFAULT_SETTINGS.darkPaper;

  const api = useDocEditorApi(
    workspaceId,
    () => {
      void client.openSettings?.(SETTINGS_ID);
    },
    navigation?.openAgent ? (targetId) => navigation.openAgent({ agentId: targetId }) : undefined,
    locale,
  );

  useEffect(() => {
    if (Platform.OS !== "web") return;
    return listenDocumentHandoff(agentId, (relPath) => {
      handleRef.current?.selectDocument(relPath);
    });
  }, [agentId]);

  if (Platform.OS !== "web") {
    return (
      <NativeDocEditor
        onOpenAgent={navigation?.openAgent ? id => navigation.openAgent({ agentId: id }) : undefined}
        theme={theme}
        layout={layout}
        workspaceId={workspaceId}
        initialRelPath={initialPathRef.current}
        agentId={agentId}
      />
    );
  }

  return (
    <WebDocWorkspaceHost
      api={api}
      theme={theme}
      locale={locale}
      initialRelPath={initialPathRef.current}
      initialAgentId={agentId}
      initialDarkPaper={darkPaperDefault}
      onHandle={(h) => {
        handleRef.current = h;
      }}
      onRelPathChange={(relPath) => {
        initialPathRef.current = relPath;
        latestRef.current.setTabState({ relPath });
        if (relPath) {
          const name = relPath.split("/").pop() ?? relPath;
          latestRef.current.setTitle(`Doc · ${name}`);
        } else {
          latestRef.current.setTitle(null);
        }
      }}
      onDirtyChange={(dirty) => {
        latestRef.current.setModified(dirty);
      }}
    />
  );
}
