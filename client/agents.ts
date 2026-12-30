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

  const candidates = entries.map(e => e.agent);
  // A saved recipient can be older than the first page. Fetch just that agent
  // and apply the same workspace, archive and subagent checks as the list.
  if (currentAgentId && !candidates.some(a => a.id === currentAgentId)) {
    try {
      const extra = await paseo.agents.ref(currentAgentId).refresh();
      if (extra?.agent.id === currentAgentId) candidates.push(extra.agent);
    } catch {
      // Offline or archived. The UI must not silently select another chat.
    }
  }
  const scoped = candidates
      .filter(
        (a) =>
          a.workspaceId === workspaceId &&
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

  scoped.sort((a, b) => {
    if (a.isCurrentAgent !== b.isCurrentAgent) return a.isCurrentAgent ? -1 : 1;
    if (a.isCurrentWorkspace !== b.isCurrentWorkspace) return a.isCurrentWorkspace ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  return scoped;
}

type EditorSession = { lastAgentId?: string | null };

// Keep the chosen ID even if it temporarily disappears. Only a verified
// workspace member may be mounted as AgentChat or used for a send.
export async function loadEditorRecipients(
  current: string | null,
  opener: string | null | undefined,
  readSession: () => Promise<EditorSession | null>,
  list: (preferred: string | null) => Promise<AgentOption[]>,
) {
  const saved = current ? { lastAgentId: current } : await readSession().catch(() => null);
  // A failed preference read is different from a workspace with no preference.
  const preferred = saved ? saved.lastAgentId || opener || null : null;
  const agents = (await list(preferred)).filter(a => a.isCurrentWorkspace);
  const id = preferred ?? (saved && agents.length === 1 ? agents[0]!.id : null);
  return { agents, id };
}

export function editorRecipient(agents: readonly AgentOption[], id: string | null) {
  return agents.find(a => a.id === id && a.isCurrentWorkspace);
}

export async function sendMessageToAgent(
  paseo: PaseoApi,
  agentId: string,
  text: string,
  media?: ChatMediaPayload,
): Promise<void> {
  const ref = paseo.agents.ref(agentId);
  // A timeout can occur after acceptance. Never retry by interrupting an active turn.
  await ref.send(text, {
    activeTurnBehavior: "queue",
    ...(media?.images?.length ? { images: media.images } : {}),
    ...(media?.attachments?.length ? { attachments: media.attachments } : {}),
  });
}
