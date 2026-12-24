import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  createTranslator,
  resolveUiLocale,
  UI_LANGUAGE_VALUES,
  type UiLanguageSetting,
} from "../shared/i18n";
import { getEngineStatusRpc, getFontSyncStatusRpc, syncFontsRpc } from "../shared/rpc";
import {
  DEFAULT_SETTINGS,
  editorSettings,
  type EditorSettings,
  shouldSyncSettingsDraft,
} from "../shared/settings";
import type { EngineStatus, FontSyncStatus, PreferredMode } from "../shared/types";
import { pluginMessages } from "./i18n";
import { ImeSafeTextInput } from "./ime-safe-input";

export function DocEditorSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(editorSettings);
  const { locale: hostLocale } = useTranslation(pluginMessages);
  const getEngineStatus = useRpc(getEngineStatusRpc);
  const getFontSyncStatus = useRpc(getFontSyncStatusRpc);
  const syncFonts = useRpc(syncFontsRpc);

  const [draft, setDraft] = useState<EditorSettings>(DEFAULT_SETTINGS);
  const [formResetSeq, setFormResetSeq] = useState(0);
  const syncedRevisionRef = useRef<string | null>(null);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [fontStatus, setFontStatus] = useState<FontSyncStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [syncingFonts, setSyncingFonts] = useState(false);
  const [fontNotice, setFontNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const readyRevision = settings.status === "ready" ? settings.revision : null;
  const readyValues = settings.status === "ready" ? settings.values : null;

  useEffect(() => {
    if (settings.status === "loading") {
      syncedRevisionRef.current = null;
      return;
    }
    if (
      readyValues &&
      shouldSyncSettingsDraft(settings.status, readyRevision, syncedRevisionRef.current)
    ) {
      syncedRevisionRef.current = readyRevision;
      setDraft(readyValues);
      setFormResetSeq((n) => n + 1);
    }
  }, [settings.status, readyRevision, readyValues]);

  const activeLocale = resolveUiLocale(draft.uiLanguage, hostLocale);
  const t = useMemo(() => createTranslator(activeLocale), [activeLocale]);

  const isDirty = useMemo(() => {
    if (!readyValues) return false;
    return (
      draft.uiLanguage !== readyValues.uiLanguage ||
      draft.preferredMode !== readyValues.preferredMode ||
      draft.onlyofficeUrl !== readyValues.onlyofficeUrl ||
      draft.onlyofficeUserName !== readyValues.onlyofficeUserName ||
      draft.onlyofficeJwtSecret !== readyValues.onlyofficeJwtSecret ||
      draft.onlyofficeHostForContainer !== readyValues.onlyofficeHostForContainer ||
      draft.darkPaper !== readyValues.darkPaper ||
      draft.autoBackup !== readyValues.autoBackup ||
      draft.renderDpi !== readyValues.renderDpi
    );
  }, [draft, readyValues]);

  const checkEngines = async () => {
    setChecking(true);
    try {
      const [status, fonts] = await Promise.all([
        getEngineStatus({}),
        getFontSyncStatus({}).catch(() => null),
      ]);
      setEngine(status);
      if (fonts) setFontStatus(fonts);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const handleSyncFonts = async () => {
    setSyncingFonts(true);
    setFontNotice(null);
    try {
      const res = await syncFonts({});
      setFontNotice(
        res.needsSudo
          ? t("settings.fontNeedSudo", { message: res.message, command: res.command })
          : res.message,
      );
      const latest = await getFontSyncStatus({}).catch(() => null);
      if (latest) setFontStatus(latest);
    } catch (err) {
      setFontNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingFonts(false);
    }
  };

  useEffect(() => {
    void checkEngines();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = async () => {
    if (settings.status !== "ready") return;
    setNotice(null);
    const toSave: EditorSettings = {
      ...draft,
      onlyofficeUrl: draft.onlyofficeUrl.trim(),
      onlyofficeUserName: draft.onlyofficeUserName.trim(),
      onlyofficeHostForContainer: draft.onlyofficeHostForContainer.trim(),
    };
    const ok = await settings.save(toSave, settings.revision);
    if (ok) {
      setDraft(toSave);
      setFormResetSeq((n) => n + 1);
      setNotice(t("settings.savedNotice"));
      void checkEngines();
    }
  };

  const handleReset = async () => {
    setNotice(null);
    const ok = await settings.reset();
    if (ok) {
      syncedRevisionRef.current = null;
      setDraft(DEFAULT_SETTINGS);
      setFormResetSeq((n) => n + 1);
      setNotice(t("settings.resetNotice"));
      void checkEngines();
    }
  };

  const languages: Array<{ value: UiLanguageSetting; label: string }> = UI_LANGUAGE_VALUES.map(
    (value) => ({
      value,
      label: t(`lang.${value}` as const),
    }),
  );

  const modes: Array<{ value: PreferredMode; label: string }> = [
    { value: "auto", label: t("settings.modeAuto") },
    { value: "onlyoffice", label: t("settings.modeOnlyoffice") },
    { value: "canvas", label: t("settings.modeCanvas") },
  ];

  const cardStyle = {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    marginBottom: 14,
  } as const;

  const inputStyle = {
    backgroundColor: theme.colors.surface0,
    color: theme.colors.foreground,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: theme.fontSize?.base ?? 14,
    marginTop: 6,
  } as const;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 14 : 22, maxWidth: 760 }}
    >
      <Text
        style={{
          color: theme.colors.foreground,
          fontSize: theme.fontSize?.xl ?? 20,
          fontWeight: "700",
          marginBottom: 6,
        }}
      >
        {t("settings.title")}
      </Text>
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: theme.fontSize?.sm ?? 13,
          marginBottom: 16,
        }}
      >
        {t("settings.subtitle")}
      </Text>

      {settings.status === "invalid" ? (
        <View style={{ ...cardStyle, borderColor: theme.colors.statusWarning }}>
          <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>
            {t("settings.invalidNotice", { error: settings.error })}
          </Text>
        </View>
      ) : settings.status === "error" ? (
        <View style={{ ...cardStyle, borderColor: theme.colors.statusDanger }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            {t("settings.errorNotice", { error: settings.error })}
          </Text>
        </View>
      ) : null}

      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", marginBottom: 4 }}>
          {t("settings.languageCardTitle")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginBottom: 10 }}>
          {t("settings.languageCardHint")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {languages.map((lang) => {
            const active = draft.uiLanguage === lang.value;
            return (
              <Pressable
                key={lang.value}
                accessibilityRole="button"
                onPress={() => setDraft((prev) => ({ ...prev, uiLanguage: lang.value }))}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.foreground,
                    fontSize: 13,
                    fontWeight: active ? "600" : "400",
                  }}
                >
                  {active ? "● " : "○ "}
                  {lang.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", marginBottom: 8 }}>
          {t("settings.engineCardTitle")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, marginBottom: 4 }}>
          {engine
            ? t("settings.onlyofficeStatus", {
                status: engine.onlyofficeAvailable
                  ? t("settings.statusOnline")
                  : t("settings.statusOffline"),
                message: engine.onlyofficeMessage,
              })
            : t("settings.onlyofficeStatus", {
                status: t("settings.statusChecking"),
                message: "...",
              })}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, marginBottom: 4 }}>
          {t("settings.libreofficeStatus", {
            status: engine
              ? engine.libreofficeAvailable
                ? engine.libreofficeVersion ?? t("settings.statusInstalled")
                : t("settings.statusMissing")
              : t("settings.statusChecking"),
          })}
        </Text>
        {engine ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginBottom: 10 }}>
            {t("settings.startScriptHint", { path: engine.startScriptPath })}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => void checkEngines()}
          style={{
            alignSelf: "flex-start",
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
            {checking ? t("settings.statusChecking") : t("settings.recheckEngines")}
          </Text>
        </Pressable>
      </View>

      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", marginBottom: 8 }}>
          {t("settings.fontCardTitle")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12.5, marginBottom: 4 }}>
          {fontStatus
            ? t("settings.fontIndexedCount", { count: fontStatus.onlyofficeTotalFonts })
            : t("settings.statusChecking")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12.5, marginBottom: 4 }}>
          {t("settings.fontCustomDir", {
            dir: fontStatus?.syncedCustomDir ?? "~/.local/share/fonts/00-dark-doc-editor-synced",
            count: fontStatus?.syncedFiles.length ?? 0,
          })}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginBottom: 10 }}>
          {t("settings.fontUploadHint")}
        </Text>
        {fontNotice ? (
          <Text style={{ color: theme.colors.foreground, fontSize: 12, marginBottom: 8 }}>
            {fontNotice}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={syncingFonts}
          onPress={() => void handleSyncFonts()}
          style={{
            alignSelf: "flex-start",
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
            opacity: syncingFonts ? 0.5 : 1,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
            {syncingFonts ? t("settings.fontSyncing") : t("settings.fontSyncBtn")}
          </Text>
        </Pressable>
      </View>

      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", marginBottom: 8 }}>
          {t("settings.defaultModeTitle")}
        </Text>
        {modes.map((m) => {
          const active = draft.preferredMode === m.value;
          return (
            <Pressable
              key={m.value}
              accessibilityRole="button"
              onPress={() => setDraft((prev) => ({ ...prev, preferredMode: m.value }))}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: active ? theme.colors.accent : theme.colors.border,
                backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                marginBottom: 6,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
                {active ? "● " : "○ "}
                {m.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", marginBottom: 8 }}>
          {t("settings.ooConfigTitle")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {t("settings.ooUrlLabel")}
        </Text>
        <ImeSafeTextInput
          style={inputStyle}
          initialValue={draft.onlyofficeUrl}
          resetKey={`ooUrl:${formResetSeq}`}
          onValueChange={(onlyofficeUrl) => setDraft((prev) => ({ ...prev, onlyofficeUrl }))}
          placeholder="http://127.0.0.1:8088"
          placeholderTextColor={theme.colors.foregroundMuted}
        />

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 10 }}>
          {t("settings.ooUserLabel")}
        </Text>
        <ImeSafeTextInput
          style={inputStyle}
          initialValue={draft.onlyofficeUserName}
          resetKey={`ooUser:${formResetSeq}`}
          onValueChange={(onlyofficeUserName) =>
            setDraft((prev) => ({ ...prev, onlyofficeUserName }))
          }
          placeholder="Reviewer"
          placeholderTextColor={theme.colors.foregroundMuted}
        />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, marginTop: 4 }}>
          {t("settings.ooUserHint")}
        </Text>

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 10 }}>
          {t("settings.ooJwtLabel")}
        </Text>
        <ImeSafeTextInput
          style={inputStyle}
          initialValue={draft.onlyofficeJwtSecret}
          resetKey={`ooJwt:${formResetSeq}`}
          onValueChange={(onlyofficeJwtSecret) =>
            setDraft((prev) => ({ ...prev, onlyofficeJwtSecret }))
          }
          placeholder={t("settings.ooJwtPlaceholder")}
          placeholderTextColor={theme.colors.foregroundMuted}
          secureTextEntry
        />

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 10 }}>
          {t("settings.ooContainerHostLabel")}
        </Text>
        <ImeSafeTextInput
          style={inputStyle}
          initialValue={draft.onlyofficeHostForContainer}
          resetKey={`ooHost:${formResetSeq}`}
          onValueChange={(onlyofficeHostForContainer) =>
            setDraft((prev) => ({ ...prev, onlyofficeHostForContainer }))
          }
          placeholder={t("settings.ooContainerHostPlaceholder")}
          placeholderTextColor={theme.colors.foregroundMuted}
        />
      </View>

      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", marginBottom: 8 }}>
          {t("settings.displaySafetyTitle")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => setDraft((prev) => ({ ...prev, darkPaper: !prev.darkPaper }))}
          style={{ paddingVertical: 8 }}
        >
          <Text style={{ color: theme.colors.foreground }}>
            [{draft.darkPaper ? "✓" : " "}] {t("settings.darkPaperToggle")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setDraft((prev) => ({ ...prev, autoBackup: !prev.autoBackup }))}
          style={{ paddingVertical: 8 }}
        >
          <Text style={{ color: theme.colors.foreground }}>
            [{draft.autoBackup ? "✓" : " "}] {t("settings.autoBackupToggle")}
          </Text>
        </Pressable>

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 8 }}>
          {t("settings.renderDpiLabel")}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 6 }}>
          {[110, 150, 200].map((dpi) => {
            const active = draft.renderDpi === dpi;
            return (
              <Pressable
                key={dpi}
                accessibilityRole="button"
                onPress={() => setDraft((prev) => ({ ...prev, renderDpi: dpi }))}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                }}
              >
                <Text style={{ color: theme.colors.foreground }}>{dpi} DPI</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {settings.saveError ? (
        <Text style={{ color: theme.colors.statusDanger, marginBottom: 8 }}>
          {settings.saveError}
        </Text>
      ) : null}
      {notice ? (
        <Text style={{ color: theme.colors.statusSuccess, marginBottom: 8 }}>{notice}</Text>
      ) : null}
      {isDirty && !notice ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 12.5, marginBottom: 8 }}>
          {t("settings.unsavedHint")}
        </Text>
      ) : null}

      <View style={{ flexDirection: "row", gap: 10, alignItems: "center", paddingBottom: 24 }}>
        <Pressable
          accessibilityRole="button"
          disabled={settings.status !== "ready" || settings.saving}
          onPress={() => void handleSave()}
          style={{
            paddingHorizontal: 18,
            paddingVertical: 10,
            borderRadius: 8,
            backgroundColor: theme.colors.accent,
            opacity: settings.status !== "ready" || settings.saving ? 0.5 : 1,
          }}
        >
          <Text style={{ color: theme.colors.accentForeground, fontWeight: "600" }}>
            {settings.saving ? t("settings.saving") : t("settings.saveBtn")}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          disabled={settings.saving}
          onPress={() => void handleReset()}
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            opacity: settings.saving ? 0.5 : 1,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
            {t("settings.resetBtn")}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
