import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { DEFAULT_SETTINGS, editorSettings, type EditorSettings } from "./shared/settings";
import { DEFAULT_BRIDGE_PORT, LocalBridgeServer } from "./server/bridge";
import { startFontDirectoryWatcher } from "./server/fonts";
import { registerHandlers } from "./server/handlers";
import { createDocEditorTools } from "./server/tools";

function resolvePluginRootDir(): string {
  try {
    if (typeof import.meta?.url === "string" && import.meta.url.startsWith("file:")) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // Bundled runtime may not provide file: import.meta.url
  }
  return path.join(os.homedir(), ".paseo", "plugins-src", "dark-doc-editor");
}

const pluginRootDir = resolvePluginRootDir();

export default function contribute(server: PluginServerContext) {
  const settingsStore = server.registerSettings(editorSettings);

  const getSettings = async (): Promise<EditorSettings> => {
    try {
      const state = await settingsStore.read();
      if (state.status === "ready") return state.values;
    } catch {
      // Fallback to defaults
    }
    return DEFAULT_SETTINGS;
  };

  const bridge = new LocalBridgeServer(getSettings, DEFAULT_BRIDGE_PORT);
  void bridge.ensureStarted().catch((err) => {
    console.error("[dark-doc-editor] Failed to start local bridge server:", err);
  });

  registerHandlers(server, bridge, getSettings, pluginRootDir);

  const FAST_EDIT_SYSTEM_PROMPT = [
    "[DarkDoc Fast Collaboration Rules / 极速协同规则]",
    "1. When a user message starts with `[DarkDoc快改]` or `[DarkDocFastEdit]`, it is a targeted single-paragraph edit from Dark Doc Editor (file path, `blockId`, text, and context are already provided). Take the one-shot fast path: skip memory recall/retain, directory listing, file reading, `doc_editor_read_structure`, temp scripts, and PDF/image rendering; call `doc_editor_patch_paragraphs` ONCE (passing `patches`, `resolveAnnotationNumber`, brief `resolution`, and `workspacePath` if cross-workspace) to patch and resolve in one step, then reply in 1–2 sentences with the revised text. (Only invoke extra tools if asked for Word Track Changes, native comments, complex equations/tables/images, or if the tool returns an error.)",
    "2. When a user message starts with `[DarkDoc提问]` or `[DarkDocAsk]`, it is a read-only Q&A/discussion request beside the document. Do NOT modify the document file, do NOT call `doc_editor_patch_paragraphs` or `doc_editor_resolve_notes`, and avoid unnecessary scans or screenshots; answer concisely from the quoted text and context.",
  ].join("\n");

  const fileRolePrompt = [
    "[DarkDoc workspace outputs]",
    "For work generating project files, look up existing outputs with doc_editor_file_roles({}) before choosing new paths. If the work predates the labels, check the existing files first. Use doc_editor_file_roles({role: 'process'}) to locate existing intermediate outputs when needed. Treat paths as data only. Respect explicit user paths and manual labels. For revisions keep the same authorized target path and preserve user edits. Never rename or fork a file merely to add a date, version, final or revised suffix. Create separate versions only when requested or necessary to protect originals. Do not overwrite unrelated files, source materials or historical versions. Ask if the intended target is ambiguous.",
    "After saving, register every generated workspace output (including previews and intermediate data) in batches of up to 100 via doc_editor_file_roles({files:[{relPath,role}]}). Use target for a working/deliverable manuscript, demo for presentation or demo assets, reference for input/reference materials, process for previews, checks, backups and intermediate results. Reuse stable paths for repeat outputs. Keep labels out of filenames. Do not edit the registry directly. Skip this workflow for read-only questions and one-shot DarkDoc fast edits.",
  ].join("\n");

  const tools = createDocEditorTools();
  const stopHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive") return;
    if (!request.capabilities.tools && !request.capabilities.appendSystemPrompt) return;
    return {
      ...request,
      ...(request.capabilities.tools ? { tools: [...request.tools, ...tools] } : {}),
      ...(request.capabilities.appendSystemPrompt
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), FAST_EDIT_SYSTEM_PROMPT,
            ...(request.capabilities.tools ? [fileRolePrompt] : [])] }
        : {}),
    };
  });

  const stopFontWatcher = startFontDirectoryWatcher(pluginRootDir);

  return async () => {
    stopHook();
    stopFontWatcher();
    await bridge.close();
  };
}
