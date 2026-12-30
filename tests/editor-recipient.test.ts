import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { editorRecipient, listWorkspaceAgents, loadEditorRecipients, type AgentOption } from "../client/agents";
import { readWorkspaceSession, saveWorkspaceSession } from "../server/store";

const agent = (id: string): AgentOption => ({
  id, shortId: id, title: id, workspaceId: "project", status: "idle", updatedAt: 1,
  isCurrentWorkspace: true, isCurrentAgent: id === "opener",
});
const candidates = async () => [agent("opener"), agent("review"), agent("other")];

describe("editor recipient independent of the host tab", () => {
  it("uses the saved recipient on remount, keeps a live selection on refresh and only seeds with the opener once", async () => {
    const saved = vi.fn(async () => ({lastAgentId: "review"}));
    expect((await loadEditorRecipients(null, "opener", saved, candidates)).id).toBe("review");
    expect((await loadEditorRecipients(null, "other", saved, candidates)).id).toBe("review");
    expect((await loadEditorRecipients("other", "opener", saved, candidates)).id).toBe("other");
    expect(saved).toHaveBeenCalledTimes(2);
    expect((await loadEditorRecipients(null, "opener", async () => ({}), candidates)).id).toBe("opener");
    expect((await loadEditorRecipients(null, null, async () => ({}), candidates)).id).toBeNull();
    expect((await loadEditorRecipients(null, null, async () => ({}), async () => [agent("only")])).id).toBe("only");
  });

  it("blocks delivery instead of retargeting a missing selection or a failed preference read", async () => {
    const result = await loadEditorRecipients(null, "opener", async () => ({ lastAgentId: "hidden" }), candidates);
    expect(result.id).toBe("hidden");
    expect(editorRecipient(result.agents, result.id)).toBeUndefined();
    expect(editorRecipient([...result.agents, agent("hidden")], result.id)?.id).toBe("hidden");
    expect(editorRecipient([{...agent("hidden"),isCurrentWorkspace:false}], result.id)).toBeUndefined();
    const failed = await loadEditorRecipients(null, "opener", async () => { throw new Error("offline"); },
      async () => [agent("opener")]);
    expect(failed.id).toBeNull();
  });

  it("fetches a saved session beyond the recent page, but excludes archived, background and foreign chats", async () => {
    const entries = Array.from({length:40}, (_,i) => ({agent:agent("recent-" + i)}));
    const ref = vi.fn();
    const api = {agents:{list:async () => ({entries}), ref}};
    for (const overrides of [{}, {archivedAt:"yesterday"}, {background:true}, {workspaceId:"foreign"},
                              {labels:{parent_agent_id:"parent"}}]) {
      ref.mockReturnValue({refresh:async () => ({agent:{...agent("review"), ...overrides}})});
      const list = await listWorkspaceAgents(api as never, "project", "review");
      expect(list.some(a => a.id === "review")).toBe(!Object.keys(overrides).length);
    }
    expect(ref).toHaveBeenCalledTimes(5);
    await listWorkspaceAgents(api as never, "project", "recent-1");
    expect(ref).toHaveBeenCalledTimes(5);
  });

  it("keeps explicit switches and independent positions through concurrent saves and immediate reopen", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "darkdoc-choice-"));
    const save = (patch: Parameters<typeof saveWorkspaceSession>[1]) => saveWorkspaceSession(root, patch, 99);
    const [,,,snapshot] = await Promise.all([
      save({lastAgentId:"opener"}),
      save({docPath:"one.docx", docPos:{page:2}}),
      save({lastAgentId:"review"}),
      readWorkspaceSession(root),
      save({lastRelPath:"two.docx", docPath:"two.docx", docPos:{page:7}}),
    ]);
    expect(snapshot.lastAgentId).toBe("review");
    const session = await readWorkspaceSession(root);
    expect(session.lastAgentId).toBe("review");
    expect(session.docs["one.docx"]?.page).toBe(2);
    expect(session.docs["two.docx"]?.page).toBe(7);
    expect((await loadEditorRecipients(null, "opener", () => readWorkspaceSession(root), candidates)).id).toBe("review");
  });

  it("does not replace an unreadable preference with a position-only update", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "darkdoc-choice-"));
    await saveWorkspaceSession(root, {lastAgentId:"review"});
    const file = path.join(root, ".paseo-doc-editor", "workspace-session.json");
    await writeFile(file,"incomplete");
    await expect(saveWorkspaceSession(root, {lastRelPath:"test.docx"})).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("incomplete");
  });
});
