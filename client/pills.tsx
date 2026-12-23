import {
  type PluginClientContext,
  type PluginComposerPillItemProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { listDocumentsRpc } from "../shared/rpc";
import { PANEL_ID } from "./handoff";
import { pluginMessages, usePluginI18n } from "./i18n";

export function registerDocEditorPill(client: PluginClientContext) {
  function DocEditorPill({ workspaceId, agentId }: PluginComposerPillItemProps) {
    const listDocs = useRpc(listDocumentsRpc);
    const layout = useWorkspaceLayout(workspaceId);
    const { t } = usePluginI18n();

    const query = useQuery({
      queryKey: ["dark-doc-editor", "pill-docs", workspaceId],
      queryFn: () => listDocs({ workspaceId }),
      staleTime: 15_000,
      refetchInterval: 30_000,
    });

    const docs = query.data?.documents ?? [];
    if (docs.length === 0) return null;

    const pending = docs.reduce((sum, d) => sum + d.openAnnotations + d.nativeComments, 0);

    return (
      <ComposerPill
        icon="FilePenLine"
        label={pending > 0 ? t("app.pillLabelPending", { count: pending }) : t("app.pillLabel")}
        onPress={() => {
          void layout.open({ panelId: PANEL_ID, params: { agentId } });
        }}
      />
    );
  }

  return client.addComposerPillItem({
    id: "doc-editor-pill",
    title: pluginMessages.message("app.name"),
    Component: DocEditorPill,
  });
}
