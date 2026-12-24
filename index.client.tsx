import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DOC_EXTENSIONS } from "./shared/types";
import { createDocFilePanel } from "./client/file-panel";
import {
  DOC_SCREEN_ID,
  FILE_PANEL_ID,
  handOffDocument,
  HOME_SCREEN_ID,
  PANEL_ID,
  SETTINGS_ID,
} from "./client/handoff";
import { createDocScreen, createHomeScreen, HomeSidebarItem } from "./client/home";
import { pluginMessages } from "./client/i18n";
import { createDocEditorPanel } from "./client/panel";
import { registerDocEditorPill } from "./client/pills";
import { DocEditorSettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({
      id: HOME_SCREEN_ID,
      title: pluginMessages.message("app.screenTitle"),
      Component: createHomeScreen(client),
    }),
    client.addScreen({
      id: DOC_SCREEN_ID,
      title: pluginMessages.message("app.screenTitle"),
      Component: createDocScreen(client),
    }),
    client.addSidebarHeaderItem({
      id: HOME_SCREEN_ID,
      title: pluginMessages.message("app.screenTitle"),
      Component: HomeSidebarItem,
    }),
    client.addAgentPanel({
      id: PANEL_ID,
      title: pluginMessages.message("app.panelTitle"),
      icon: "FilePenLine",
      minWidth: 520,
      Component: createDocEditorPanel(client),
    }),
    client.addFilePanel({
      id: FILE_PANEL_ID,
      title: pluginMessages.message("app.name"),
      icon: "FilePenLine",
      files: { extensions: DOC_EXTENSIONS },
      minWidth: 520,
      Component: createDocFilePanel(client),
    }),
    client.addSlashCommand({
      name: "docedit",
      description: pluginMessages.message("app.slashDesc"),
      argumentHint: pluginMessages.message("app.slashHint"),
      context: "agent",
      async onSubmit({ args, agent, workspaceLayout }) {
        const target = args.trim();
        if (target) {
          handOffDocument(agent.id, target);
        }
        await workspaceLayout.open({ panelId: PANEL_ID, params: { agentId: agent.id } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-dark-doc-editor",
      title: pluginMessages.message("app.cmdOpenPanel"),
      icon: "FilePenLine",
      keywords: ["word", "wps", "docx", "doc", "ppt", "pptx", "dps", "odp", "html", "htm", "png", "jpg", "jpeg", "webp", "svg", "image", "slides", "editor", "onlyoffice", "文档", "幻灯片", "演示", "网页", "图片", "批注", "编辑"],
      context: "agent",
      onSelect: ({ agent, workspaceLayout }) => {
        void workspaceLayout.open({ panelId: PANEL_ID, params: { agentId: agent.id } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-dark-doc-editor-home",
      title: pluginMessages.message("app.cmdOpenHome"),
      icon: "FilePenLine",
      keywords: ["word", "wps", "docx", "doc", "ppt", "pptx", "dps", "odp", "html", "htm", "png", "jpg", "jpeg", "webp", "svg", "image", "slides", "editor", "文档", "幻灯片", "网页", "图片", "编辑"],
      context: "global",
      onSelect: ({ openScreen }) => {
        openScreen({ screenId: HOME_SCREEN_ID });
      },
    }),
    registerDocEditorPill(client),
    client.addSettingsScreen({
      id: SETTINGS_ID,
      title: pluginMessages.message("app.name"),
      icon: "FilePenLine",
      Component: DocEditorSettingsScreen,
    }),
  ];

  return () => {
    for (const stop of cleanups) stop();
  };
}
