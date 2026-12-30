import {
  type PluginClientContext,
  type PluginFilePanelProps,
  useSettings,
} from "@getpaseo/plugin/client";
import { type ComponentType } from "react";
import { Platform } from "react-native";
import { DEFAULT_SETTINGS, editorSettings } from "../shared/settings";
import { SETTINGS_ID } from "./handoff";
import { usePluginI18n } from "./i18n";
import { NativeDocEditor } from "./native-editor";
import { useDocEditorApi } from "./panel";
import { WebDocWorkspaceHost } from "./web-workspace";

export function createDocFilePanel(client: PluginClientContext): ComponentType<PluginFilePanelProps> {
  return function DocFilePanel({ theme, layout, workspaceId, params, tab, navigation }: PluginFilePanelProps) {
    const settingsState = useSettings(editorSettings);
    const { locale } = usePluginI18n();
    const { setModified } = tab;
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

    if (Platform.OS !== "web") {
      return (
        <NativeDocEditor
          onOpenAgent={navigation?.openAgent ? id => navigation.openAgent({ agentId: id }) : undefined}
          theme={theme}
          layout={layout}
          workspaceId={workspaceId}
          initialRelPath={params.path}
        />
      );
    }

    return (
      <WebDocWorkspaceHost
        api={api}
        theme={theme}
        locale={locale}
        initialRelPath={params.path}
        lockedRelPath={params.path}
        initialDarkPaper={darkPaperDefault}
        onDirtyChange={(dirty) => setModified(dirty)}
      />
    );
  };
}
