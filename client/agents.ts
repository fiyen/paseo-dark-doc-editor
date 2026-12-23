import type { PluginCommandCapabilities } from "@getpaseo/plugin/client";
import { tr, type UiLocale } from "../shared/i18n";
import type { ChatMediaPayload } from "../shared/types";

type PaseoApi = PluginCommandCapabilities["paseo"];

export interface AgentOption {
  id: string;
  shortId: string;
  title: string;
  workspaceId: string;
  status: string;
  updatedAt: number;
  isCurrentWorkspace: boolean;
  isCurrentAgent: boolean;
}

export async function listWorkspaceAgents(
  paseo: PaseoApi,
  workspaceId: string,
  currentAgentId?: string | null,
  locale: UiLocale | string = "en",
): Promise<AgentOption[]> {
  const { entries } = await paseo.agents.list({
    sort: [{ key: "updated_at", direction: "desc" }],
    page: { limit: 150 },
  });

  const all: AgentOption[] = entries
    .map((e) => e.agent)
    .filter((a) => Boolean(a.workspaceId) && !a.archivedAt && !a.internal)
    .map((a) => {
      const shortId = a.id.slice(0, 8);
      const updated = Date.parse(a.updatedAt);
      return {
        id: a.id,
        shortId,
        title: a.title?.trim() || tr(locale, "common.unnamedSession", { shortId }),
        workspaceId: a.workspaceId!,
        status: a.status,
        updatedAt: Number.isFinite(updated) ? updated : 0,
        isCurrentWorkspace: a.workspaceId === workspaceId,
        isCurrentAgent: Boolean(currentAgentId && a.id === currentAgentId),
      };
    });

  // Current workspace agents first (current agent at top), then recent agents from other workspaces
  all.sort((a, b) => {
    if (a.isCurrentAgent !== b.isCurrentAgent) return a.isCurrentAgent ? -1 : 1;
    if (a.isCurrentWorkspace !== b.isCurrentWorkspace) return a.isCurrentWorkspace ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  return all;
}

export async function sendMessageToAgent(
  paseo: PaseoApi,
  agentId: string,
  text: string,
  media?: ChatMediaPayload,
): Promise<void> {
  const ref = paseo.agents.ref(agentId);
  const mediaOpts: Record<string, unknown> = {};
  if (media?.images && media.images.length > 0) {
    mediaOpts.images = media.images;
  }
  if (media?.attachments && media.attachments.length > 0) {
    mediaOpts.attachments = media.attachments;
  }
  try {
    await ref.send(text, { activeTurnBehavior: "queue", ...mediaOpts } as never);
  } catch {
    if (Object.keys(mediaOpts).length > 0) {
      await ref.send(text, mediaOpts as never);
    } else {
      await ref.send(text);
    }
  }
}
