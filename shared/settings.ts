import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { UI_LANGUAGE_VALUES } from "./i18n";
import { preferredModeSchema } from "./types";

export const editorSettingsSchema = z.object({
  uiLanguage: z.enum(UI_LANGUAGE_VALUES).default("auto"),
  preferredMode: preferredModeSchema.default("auto"),
  onlyofficeUrl: z.string().trim().default("http://127.0.0.1:8088"),
  onlyofficeUserName: z.string().trim().default("Reviewer"),
  onlyofficeJwtSecret: z.string().default(""),
  onlyofficeHostForContainer: z.string().trim().default(""),
  darkPaper: z.boolean().default(false),
  autoBackup: z.boolean().default(true),
  renderDpi: z.number().int().min(96).max(220).default(150),
});

export type EditorSettings = z.infer<typeof editorSettingsSchema>;

export const DEFAULT_SETTINGS: EditorSettings = editorSettingsSchema.parse({});

export const editorSettings = defineSettings({
  id: "dark-doc-editor-settings",
  scope: "host",
  version: 1,
  schema: editorSettingsSchema,
});

/**
 * Prevents settings form drafts from being clobbered on every render when `useSettings()`
 * returns a fresh wrapper object reference with the same persisted revision.
 */
export function shouldSyncSettingsDraft(
  status: string,
  revision: string | null,
  lastSyncedRevision: string | null,
): boolean {
  return status === "ready" && revision !== null && revision !== lastSyncedRevision;
}
