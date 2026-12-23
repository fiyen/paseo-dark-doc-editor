// Simple in-memory handoff so /docedit <path> can pass a target document directly to the mounted panel.

const pendingByAgent = new Map<string, string>();
const listenersByAgent = new Map<string, Set<(relPath: string) => void>>();

export const PANEL_ID = "doc-editor";
export const FILE_PANEL_ID = "doc-editor-file";
export const HOME_SCREEN_ID = "doc-editor-home";
export const DOC_SCREEN_ID = "doc-editor-doc";
export const SETTINGS_ID = "dark-doc-editor-settings";

export function handOffDocument(agentId: string, relPath: string): void {
  const listeners = listenersByAgent.get(agentId);
  if (listeners && listeners.size > 0) {
    for (const fn of listeners) fn(relPath);
    return;
  }
  pendingByAgent.set(agentId, relPath);
}

export function takeDocumentHandoff(agentId: string): string | undefined {
  const value = pendingByAgent.get(agentId);
  pendingByAgent.delete(agentId);
  return value;
}

export function listenDocumentHandoff(agentId: string, listener: (relPath: string) => void): () => void {
  const set = listenersByAgent.get(agentId) ?? new Set();
  set.add(listener);
  listenersByAgent.set(agentId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listenersByAgent.delete(agentId);
  };
}
