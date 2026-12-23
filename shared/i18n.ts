import { enMessages, type MessageKey } from "./locales/en";
import { jaMessages } from "./locales/ja";
import { koMessages } from "./locales/ko";
import { zhCnMessages } from "./locales/zh-cn";
import { zhTwMessages } from "./locales/zh-tw";

export type { MessageKey };

export const SUPPORTED_LOCALES = ["en", "zh-CN", "zh-TW", "ja", "ko"] as const;
export type UiLocale = (typeof SUPPORTED_LOCALES)[number];
export type UiLanguageSetting = "auto" | UiLocale;

export const UI_LANGUAGE_VALUES = ["auto", "en", "zh-CN", "zh-TW", "ja", "ko"] as const;

export const MESSAGES: Record<UiLocale, Record<MessageKey, string>> = {
  en: enMessages,
  "zh-CN": zhCnMessages,
  "zh-TW": zhTwMessages,
  ja: jaMessages,
  ko: koMessages,
};

export interface NestedTranslationResource {
  readonly [key: string]: string | NestedTranslationResource;
}

/**
 * Converts flat dot-separated dictionaries (`{ "app.name": "..." }`) into the nested
 * object shape required by Paseo's `defineTranslations()` / i18next runtime.
 */
export function nestFlatMessages(flat: Readonly<Record<string, string>>): NestedTranslationResource {
  const root: Record<string, unknown> = {};
  for (const [dottedKey, value] of Object.entries(flat)) {
    const parts = dottedKey.split(".");
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const existing = cur[seg];
      if (!existing || typeof existing !== "object") {
        cur[seg] = {};
      }
      cur = cur[seg] as Record<string, unknown>;
    }
    cur[parts[parts.length - 1]!] = value;
  }
  return root as NestedTranslationResource;
}

function buildAppSection(dict: Readonly<Record<MessageKey, string>>) {
  return {
    app: {
      name: dict["app.name"],
      screenTitle: dict["app.screenTitle"],
      panelTitle: dict["app.panelTitle"],
      slashDesc: dict["app.slashDesc"],
      slashHint: dict["app.slashHint"],
      cmdOpenPanel: dict["app.cmdOpenPanel"],
      cmdOpenHome: dict["app.cmdOpenHome"],
      pillLabel: dict["app.pillLabel"],
      pillLabelPending: dict["app.pillLabelPending"],
    },
  } as const;
}

/**
 * Strictly typed nested resource map for Paseo `defineTranslations()` host registrations
 * (`pluginMessages.message("app.*")`). Includes `"zh"` alongside `"zh-CN"` so generic
 * Chinese host locales resolve to Simplified Chinese.
 */
export const PASEO_TRANSLATION_RESOURCES = {
  en: buildAppSection(enMessages),
  zh: buildAppSection(zhCnMessages),
  "zh-CN": buildAppSection(zhCnMessages),
  "zh-TW": buildAppSection(zhTwMessages),
  ja: buildAppSection(jaMessages),
  ko: buildAppSection(koMessages),
} as const;

/**
 * Full nested resource map across every message key in all supported locales,
 * suitable for validating placeholder and key parity through Paseo's `defineTranslations()`.
 */
export const FULL_NESTED_TRANSLATION_RESOURCES = {
  en: nestFlatMessages(enMessages),
  zh: nestFlatMessages(zhCnMessages),
  "zh-CN": nestFlatMessages(zhCnMessages),
  "zh-TW": nestFlatMessages(zhTwMessages),
  ja: nestFlatMessages(jaMessages),
  ko: nestFlatMessages(koMessages),
} as const;

export function normalizeUiLocale(raw?: string | null): UiLocale {
  const s = (raw ?? "").trim().replace(/_/g, "-").toLowerCase();
  if (!s) return "en";
  if (s === "zh-tw" || s === "zh-hk" || s === "zh-mo" || s.startsWith("zh-hant")) {
    return "zh-TW";
  }
  if (s === "zh" || s.startsWith("zh-")) {
    return "zh-CN";
  }
  if (s === "ja" || s.startsWith("ja-")) {
    return "ja";
  }
  if (s === "ko" || s.startsWith("ko-")) {
    return "ko";
  }
  return "en";
}

export function resolveUiLocale(
  setting: UiLanguageSetting | string | undefined | null,
  hostLocale: string | undefined | null,
): UiLocale {
  if (setting && setting !== "auto") {
    return normalizeUiLocale(setting);
  }
  return normalizeUiLocale(hostLocale);
}

export function isChineseLocale(locale?: string | null): boolean {
  const norm = normalizeUiLocale(locale);
  return norm === "zh-CN" || norm === "zh-TW";
}

export function toOnlyOfficeLang(locale?: string | null): string {
  const norm = normalizeUiLocale(locale);
  switch (norm) {
    case "zh-CN":
      return "zh";
    case "zh-TW":
      return "zh-TW";
    case "ja":
      return "ja";
    case "ko":
      return "ko";
    default:
      return "en";
  }
}

export function tr(
  locale: UiLocale | string | undefined | null,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const norm = normalizeUiLocale(locale);
  const template = MESSAGES[norm]?.[key] ?? enMessages[key] ?? key;
  if (!params) return template;
  return template.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (_m, name: string) => {
    const v = params[name];
    return v === undefined || v === null ? "" : String(v);
  });
}

export function createTranslator(locale: UiLocale | string | undefined | null) {
  const norm = normalizeUiLocale(locale);
  return (key: MessageKey, params?: Record<string, string | number>) => tr(norm, key, params);
}
