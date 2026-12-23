import { defineTranslations, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useCallback } from "react";
import {
  type MessageKey,
  PASEO_TRANSLATION_RESOURCES,
  resolveUiLocale,
  tr,
  type UiLocale,
} from "../shared/i18n";
import { DEFAULT_SETTINGS, editorSettings } from "../shared/settings";

export const pluginMessages = defineTranslations({
  resources: PASEO_TRANSLATION_RESOURCES,
});

export function usePluginI18n(): {
  locale: UiLocale;
  hostLocale: string;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
} {
  const { locale: hostLocale } = useTranslation(pluginMessages);
  const settingsState = useSettings(editorSettings);
  const uiLanguage =
    settingsState.status === "ready" ? settingsState.values.uiLanguage : DEFAULT_SETTINGS.uiLanguage;
  const locale = resolveUiLocale(uiLanguage, hostLocale);

  const t = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => tr(locale, key, params),
    [locale],
  );

  return { locale, hostLocale, t };
}
