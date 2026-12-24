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
  type Entry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];
  let entries: Entry[] = [];
  // Fetch ONLY current-workspace primary sessions (exclude subagents) so refresh never pulls hundreds of global sessions.
  try {
    const res = await paseo.agents.list({
      filter: { workspaceId, excludeSubagents: true },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 40 },
    });
    entries = res.entries;
  } catch {
    // Graceful fallback for older hosts without filter support
    const res = await paseo.agents.list({
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 40 },
    });
    entries = res.entries;
  }

  const mapEntries = (raw: Entry[]): AgentOption[] =>
    raw
      .map((e) => e.agent)
      .filter(
        (a) =>
          Boolean(a.workspaceId) &&
          !a.archivedAt &&
          !a.internal &&
          !a.background &&
          !a.labels?.parent_agent_id &&
          !a.labels?.parentAgentId,
      )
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

  let scoped = mapEntries(entries).filter((a) => a.isCurrentWorkspace || a.isCurrentAgent);

  // Only if the current workspace has zero sessions yet, show a small recent fallback list (max 15) so the user can still pick one.
  if (scoped.length === 0) {
    try {
      const fb = await paseo.agents.list({
        filter: { excludeSubagents: true },
        sort: [{ key: "updated_at", direction: "desc" }],
        page: { limit: 15 },
      });
      scoped = mapEntries(fb.entries);
    } catch {
      scoped = mapEntries(entries).slice(0, 15);
    }
  }

  scoped.sort((a, b) => {
    if (a.isCurrentAgent !== b.isCurrentAgent) return a.isCurrentAgent ? -1 : 1;
    if (a.isCurrentWorkspace !== b.isCurrentWorkspace) return a.isCurrentWorkspace ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  return scoped;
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
