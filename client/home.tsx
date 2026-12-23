import {
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { type ComponentType, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { formatRelativeTime, isTempOrBackupDoc, matchesDocQuery } from "../shared/doc-organize";
import { getEngineStatusRpc, listHomeRpc } from "../shared/rpc";
import { DEFAULT_SETTINGS, editorSettings } from "../shared/settings";
import { DOC_SCREEN_ID, HOME_SCREEN_ID, SETTINGS_ID } from "./handoff";
import { usePluginI18n } from "./i18n";
import { NativeDocEditor } from "./native-editor";
import { useDocEditorApi } from "./panel";
import { WebDocWorkspaceHost } from "./web-workspace";

export function HomeSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const active =
    currentScreen?.screenId === HOME_SCREEN_ID || currentScreen?.screenId === DOC_SCREEN_ID;
  return (
    <SidebarRow
      icon="FilePenLine"
      active={active}
      onPress={() => openScreen({ screenId: HOME_SCREEN_ID })}
    />
  );
}

export function createHomeScreen(client: PluginClientContext): ComponentType<PluginScreenProps> {
  return function DocHomeScreen({ theme, layout, openScreen }: PluginScreenProps) {
    const colors = theme.colors;
    const { locale, t } = usePluginI18n();
    const callListHome = useRpc(listHomeRpc);
    const callEngineStatus = useRpc(getEngineStatusRpc);
    const [filter, setFilter] = useState("");
    const [hideTemp, setHideTemp] = useState(true);

    const homeQuery = useQuery({
      queryKey: ["dark-doc-editor", "home"],
      queryFn: () => callListHome({}),
      refetchInterval: 10_000,
    });

    const engineQuery = useQuery({
      queryKey: ["dark-doc-editor", "engine"],
      queryFn: () => callEngineStatus({}),
      staleTime: 15_000,
    });

    const workspaces = homeQuery.data?.workspaces ?? [];
    const hasQuery = filter.trim().length > 0;
    const totalTempCount = workspaces.reduce(
      (sum, ws) => sum + ws.documents.filter((d) => isTempOrBackupDoc(d)).length,
      0,
    );
    const visibleWorkspaces = workspaces
      .map((ws) => ({
        ...ws,
        documents: ws.documents.filter((d) => {
          if (hasQuery) {
            return (
              matchesDocQuery(d, filter) ||
              ws.project.toLowerCase().includes(filter.trim().toLowerCase()) ||
              ws.workspace.toLowerCase().includes(filter.trim().toLowerCase())
            );
          }
          if (hideTemp && isTempOrBackupDoc(d)) return false;
          return true;
        }),
      }))
      .filter((ws) => ws.documents.length > 0);

    const totalDocs = visibleWorkspaces.reduce((sum, ws) => sum + ws.documents.length, 0);

    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{
          padding: layout.compact ? 10 : 24,
          paddingBottom: layout.compact ? 36 : 28,
          gap: layout.compact ? 10 : 14,
          maxWidth: 960,
        }}
      >
        {!layout.compact ? (
          <>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    color: colors.foreground,
                    fontSize: theme.fontSize?.xl ?? 20,
                    fontWeight: "700",
                  }}
                >
                  {t("home.title")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, marginTop: 3 }}>
                  {t("home.subtitle", { count: totalDocs })}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => void client.openSettings?.(SETTINGS_ID)}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 12.5 }}>
                  {t("home.settingsBtn")}
                </Text>
              </Pressable>
            </View>

            <View
              style={{
                backgroundColor: colors.surface1,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 10,
                padding: 12,
                gap: 4,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
                {engineQuery.data
                  ? t("home.engineBanner", {
                      oo: engineQuery.data.onlyofficeAvailable
                        ? t("home.engineOoOnline")
                        : t("home.engineOoOffline"),
                      canvas: engineQuery.data.libreofficeAvailable
                        ? t("home.engineCanvasReady")
                        : t("home.engineCanvasMissing"),
                    })
                  : t("settings.statusChecking")}
              </Text>
              {engineQuery.data && !engineQuery.data.onlyofficeAvailable ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                  {t("home.engineStartTip", { path: engineQuery.data.startScriptPath })}
                </Text>
              ) : null}
            </View>
          </>
        ) : null}

        <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder={
              layout.compact
                ? t("home.searchCompact", { count: totalDocs })
                : t("home.searchFull")
            }
            placeholderTextColor={colors.foregroundMuted}
            style={{
              flex: 1,
              backgroundColor: colors.surface1,
              color: colors.foreground,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: layout.compact ? 8 : 9,
              fontSize: 13.5,
            }}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => setHideTemp((v) => !v)}
            style={{
              paddingHorizontal: layout.compact ? 9 : 10,
              paddingVertical: layout.compact ? 8 : 9,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: hideTemp ? colors.accent : colors.border,
              backgroundColor: hideTemp ? colors.surface2 : colors.surface1,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 12 }}>
              {hideTemp
                ? layout.compact
                  ? t("home.hideTempCompact")
                  : t("home.hideTempFull", { count: totalTempCount })
                : t("home.showTemp")}
            </Text>
          </Pressable>
          {layout.compact ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("home.settingsBtn")}
              onPress={() => void client.openSettings?.(SETTINGS_ID)}
              style={{
                width: 36,
                height: 36,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="Settings" size={16} color={colors.foreground} />
            </Pressable>
          ) : null}
        </View>

        {homeQuery.isLoading ? (
          <View style={{ paddingVertical: 32, alignItems: "center", gap: 8 }}>
            <ActivityIndicator color={colors.accent} />
            <Text style={{ color: colors.foregroundMuted }}>{t("home.scanning")}</Text>
          </View>
        ) : visibleWorkspaces.length === 0 ? (
          <View
            style={{
              backgroundColor: colors.surface1,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 10,
              padding: 20,
              gap: 6,
            }}
          >
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>
              {t("home.emptyTitle")}
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
              {t("home.emptyDesc")}
            </Text>
          </View>
        ) : (
          visibleWorkspaces.map((ws) => (
            <View key={ws.workspaceId} style={{ gap: 8 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, fontWeight: "600" }}>
                {ws.project}
                {ws.workspace && ws.workspace !== ws.project ? ` · ${ws.workspace}` : ""} ({ws.documents.length})
              </Text>
              {ws.documents.map((doc) => {
                const pending = doc.openAnnotations + doc.nativeComments;
                return (
                  <Pressable
                    key={`${ws.workspaceId}:${doc.relPath}`}
                    accessibilityRole="button"
                    onPress={() =>
                      openScreen({
                        screenId: DOC_SCREEN_ID,
                        params: { workspaceId: ws.workspaceId, relPath: doc.relPath },
                      })
                    }
                    style={{
                      backgroundColor: colors.surface1,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 10,
                      padding: 13,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text
                        numberOfLines={1}
                        style={{ color: colors.foreground, fontWeight: "600", fontSize: 14 }}
                      >
                        {doc.name}
                      </Text>
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                        {doc.folder ? `${doc.folder}/ · ` : ""}
                        {formatRelativeTime(doc.mtimeMs, undefined, locale)} ·{" "}
                        {Math.max(1, Math.round(doc.size / 1024))} KB
                      </Text>
                    </View>
                    {pending > 0 ? (
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 999,
                          backgroundColor: colors.accent,
                        }}
                      >
                        <Text style={{ color: colors.accentForeground, fontSize: 11.5, fontWeight: "700" }}>
                          {t("home.pendingCount", { count: pending })}
                        </Text>
                      </View>
                    ) : (
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                        {t("home.openAction")}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          ))
        )}
      </ScrollView>
    );
  };
}

export function createDocScreen(client: PluginClientContext): ComponentType<PluginScreenProps> {
  return function DocScreen({ theme, layout, params, openScreen, navigation }: PluginScreenProps) {
    const { t } = usePluginI18n();
    const workspaceId = params.workspaceId ?? "";
    const relPath = params.relPath ?? null;

    if (!workspaceId) {
      return (
        <View style={{ flex: 1, padding: 20, backgroundColor: theme.colors.surface0 }}>
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("home.missingWorkspace")}</Text>
        </View>
      );
    }

    if (Platform.OS !== "web") {
      return (
        <NativeDocEditor
          theme={theme}
          layout={layout}
          workspaceId={workspaceId}
          initialRelPath={relPath}
          onBack={() => openScreen({ screenId: HOME_SCREEN_ID })}
        />
      );
    }

    return (
      <WebDocScreen
        client={client}
        theme={theme}
        workspaceId={workspaceId}
        relPath={relPath}
        openAgent={navigation?.openAgent ? (targetId) => navigation.openAgent({ agentId: targetId }) : undefined}
      />
    );
  };
}

function WebDocScreen({
  client,
  theme,
  workspaceId,
  relPath,
  openAgent,
}: {
  client: PluginClientContext;
  theme: PluginScreenProps["theme"];
  workspaceId: string;
  relPath: string | null;
  openAgent?: (agentId: string) => void;
}) {
  const settingsState = useSettings(editorSettings);
  const { locale } = usePluginI18n();
  const darkPaperDefault =
    settingsState.status === "ready" ? settingsState.values.darkPaper : DEFAULT_SETTINGS.darkPaper;

  const api = useDocEditorApi(
    workspaceId,
    null,
    () => {
      void client.openSettings?.(SETTINGS_ID);
    },
    openAgent,
    locale,
  );

  return (
    <WebDocWorkspaceHost
      api={api}
      theme={theme}
      locale={locale}
      initialRelPath={relPath}
      initialDarkPaper={darkPaperDefault}
    />
  );
}
