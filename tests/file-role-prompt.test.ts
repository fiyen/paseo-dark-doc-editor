import { describe, it, expect, vi } from "vitest";
import contribute from "../index.server";

vi.mock("../server/bridge", () => ({
  DEFAULT_BRIDGE_PORT: 0,
  LocalBridgeServer: class { async ensureStarted() {} async close() {} },
}));
vi.mock("../server/fonts", () => ({ startFontDirectoryWatcher: () => () => {} }));
vi.mock("../server/handlers", () => ({ registerHandlers: vi.fn() }));

describe("workspace output prompt", () => {
  it("adds the file role tool and prompt only to capable interactive sessions, retaining other instructions", async () => {
    const addHook = vi.fn(() => () => {});
    const stop = contribute({ registerSettings: vi.fn(), addHook } as never);
    try {
      const [event, hook] = addHook.mock.calls[0] as unknown as [string, (value: unknown) => Promise<{
        tools: { name: string }[]; appendSystemPrompt: string[];
      }>];
      expect(event).toBe("agent.open.before");
      const request = { purpose: "interactive", appendSystemPrompt: ["existing"], tools: [{name:"first"}],
        capabilities: { tools: true, appendSystemPrompt: true } };
      const result = await hook({request});
      expect(result.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(["first", "doc_editor_file_roles", "doc_editor_auto_label"]));
      expect(result.appendSystemPrompt[0]).toBe("existing");
      const prompt = result.appendSystemPrompt.join(" ");
      expect(prompt).toContain("[DarkDoc快改]");
      expect(prompt).toContain("doc_editor_file_roles");
      expect(prompt).toContain("same authorized target path");
      expect(prompt).toContain("every generated workspace output");
      const limited = await hook({request: {...request, capabilities: { tools: false, appendSystemPrompt: true }}});
      expect(limited.appendSystemPrompt.join(" ")).not.toContain("doc_editor_file_roles");
      expect(await hook({request: {...request, purpose: "summary"}})).toBeUndefined();
    } finally {
      await stop();
    }
  });
});
