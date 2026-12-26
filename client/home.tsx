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
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, View } from "react-native";
import {
  type DocCategoryFilter,
  type DocFormatKind,
  docPendingCount,
  formatDocTypeBadge,
  formatFileSize,
  formatModifiedDateTime,
  isTempOrBackupDoc,
  matchesDocCategory,
  matchesDocQuery,
} from "../shared/doc-organize";
import { getEngineStatusRpc, listHomeRpc } from "../shared/rpc";
import { DEFAULT_SETTINGS, editorSettings } from "../shared/settings";
import { DOC_SCREEN_ID, HOME_SCREEN_ID, SETTINGS_ID } from "./handoff";
import { usePluginI18n } from "./i18n";
import { ImeSafeTextInput } from "./ime-safe-input";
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
    const [filterResetSeq, setFilterResetSeq] = useState(0);
    const [category, setCategory] = useState<DocCategoryFilter>("all");
    const [hideTemp, setHideTemp] = useState(true);

    const homeQuery = useQuery({
      queryKey: ["dark-doc-editor", "home"],
      queryFn: () => callListHome({}),
      refetchInterval: 30_000,
      retry: 1,
    });

    const engineQuery = useQuery({
      queryKey: ["dark-doc-editor", "engine"],
      queryFn: () => callEngineStatus({}),
      staleTime: 15_000,
    });

    const workspaces = homeQuery.data?.workspaces ?? [];
    const hasQuery = filter.trim().length > 0;
    const totalAllRawDocs = workspaces.reduce((sum, ws) => sum + ws.documents.length, 0);
    const totalTempCount = workspaces.reduce(
      (sum, ws) => sum + ws.documents.filter((d) => isTempOrBackupDoc(d)).length,
      0,
    );

    const baseWorkspaces = workspaces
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

    let allCategoryCount = 0;
    let wordCategoryCount = 0;
    let pptCategoryCount = 0;
    let htmlCategoryCount = 0;
    let imageCategoryCount = 0;
    for (const ws of baseWorkspaces) {
      for (const d of ws.documents) {
        allCategoryCount += 1;
        if (matchesDocCategory(d, "ppt")) pptCategoryCount += 1;
        else if (matchesDocCategory(d, "html")) htmlCategoryCount += 1;
        else if (matchesDocCategory(d, "image")) imageCategoryCount += 1;
        else wordCategoryCount += 1;
      }
    }

    const visibleWorkspaces = baseWorkspaces
      .map((ws) => ({
        ...ws,
        documents: ws.documents.filter((d) => matchesDocCategory(d, category)),
      }))
      .filter((ws) => ws.documents.length > 0)
      .sort((a, b) => (b.documents[0]?.mtimeMs ?? 0) - (a.documents[0]?.mtimeMs ?? 0));

    const totalDocs = visibleWorkspaces.reduce((sum, ws) => sum + ws.documents.length, 0);
    const kindColor = (kind: DocFormatKind): string => {
      if (kind === "ppt") return colors.statusWarning ?? colors.accent;
      if (kind === "html") return colors.statusSuccess ?? colors.accent;
      if (kind === "image") return "#a855f7";
      return colors.accent;
    };

    const categoryChips: Array<{ id: DocCategoryFilter; label: string; color: string }> = [
      { id: "all", label: t("home.filterAll", { count: allCategoryCount }), color: colors.accent },
      { id: "word", label: t("home.filterWord", { count: wordCategoryCount }), color: kindColor("word") },
      { id: "ppt", label: t("home.filterPpt", { count: pptCategoryCount }), color: kindColor("ppt") },
      { id: "html", label: t("home.filterHtml", { count: htmlCategoryCount }), color: kindColor("html") },
      { id: "image", label: t("home.filterImage", { count: imageCategoryCount }), color: kindColor("image") },
    ];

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
          <View
            style={{
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: colors.surface1,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingRight: filter ? 6 : 0,
            }}
          >
            <ImeSafeTextInput
              initialValue={filter}
              resetKey={filterResetSeq}
              onValueChange={setFilter}
              placeholder={
                layout.compact
                  ? t("home.searchCompact", { count: allCategoryCount })
                  : t("home.searchFull")
              }
              placeholderTextColor={colors.foregroundMuted}
              style={{
                flex: 1,
                color: colors.foreground,
                paddingHorizontal: 10,
                paddingVertical: layout.compact ? 8 : 9,
                fontSize: 13.5,
              }}
            />
            {filter ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setFilter("");
                  setFilterResetSeq((n) => n + 1);
                }}
                style={{ padding: 4 }}
              >
                <Icon name="X" size={14} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("home.refreshBtn")}
            onPress={() => void homeQuery.refetch()}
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
            {homeQuery.isFetching ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Icon name="RefreshCw" size={15} color={colors.foreground} />
            )}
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

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {categoryChips.map((chip) => {
            const active = category === chip.id;
            const activeColor = chip.color;
            return (
              <Pressable
                key={chip.id}
                accessibilityRole="button"
                onPress={() => setCategory(chip.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: active ? activeColor : colors.border,
                  backgroundColor: active ? colors.surface2 : colors.surface1,
                }}
              >
                <Text
                  style={{
                    color: active ? activeColor : colors.foreground,
                    fontSize: 12,
                    fontWeight: active ? "700" : "500",
                  }}
                >
                  {chip.label}
                </Text>
              </Pressable>
            );
          })}

          <Pressable
            accessibilityRole="button"
            onPress={() => setHideTemp((v) => !v)}
            style={{
              marginLeft: "auto",
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: hideTemp && !hasQuery ? colors.accent : colors.border,
              backgroundColor: hideTemp && !hasQuery ? colors.surface2 : colors.surface1,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, fontWeight: "500" }}>
              {hideTemp
                ? layout.compact
                  ? t("home.hideTempCompact")
                  : t("home.hideTempFull", { count: totalTempCount })
                : t("home.showTemp")}
            </Text>
          </Pressable>
        </View>

        {homeQuery.isError ? (
          <View
            style={{
              backgroundColor: colors.surface1,
              borderColor: colors.statusDanger,
              borderWidth: 1,
              borderRadius: 10,
              padding: 12,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <Text style={{ flex: 1, color: colors.statusDanger, fontSize: 12.5 }}>
              {t("home.loadError", {
                error:
                  homeQuery.error instanceof Error
                    ? homeQuery.error.message
                    : String(homeQuery.error),
              })}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void homeQuery.refetch()}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 7,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {t("home.retryBtn")}
              </Text>
            </Pressable>
          </View>
        ) : null}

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
              {totalAllRawDocs > 0 ? t("home.emptyFilterTitle") : t("home.emptyTitle")}
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
              {totalAllRawDocs > 0 ? t("home.emptyFilterDesc") : t("home.emptyDesc")}
            </Text>
          </View>
        ) : (
          visibleWorkspaces.map((ws) => {
            const latestMtime = ws.documents[0]?.mtimeMs;
            return (
              <View key={ws.workspaceId} style={{ gap: 7 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingHorizontal: 2,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12.5, fontWeight: "600" }}
                  >
                    {ws.project}
                    {ws.workspace && ws.workspace !== ws.project ? ` · ${ws.workspace}` : ""} ({ws.documents.length})
                  </Text>
                  {latestMtime ? (
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                      {t("home.workspaceLatest", {
                        time: formatModifiedDateTime(latestMtime, undefined, locale),
                      })}
                    </Text>
                  ) : null}
                </View>
                {ws.documents.map((doc) => {
                  const pending = docPendingCount(doc);
                  const badge = formatDocTypeBadge(doc.ext);
                  const badgeColor = kindColor(badge.kind);
                  const isTemp = isTempOrBackupDoc(doc);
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
                        paddingHorizontal: layout.compact ? 11 : 13,
                        paddingVertical: layout.compact ? 10 : 12,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <View style={{ flex: 1, gap: 4 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <View
                            style={{
                              paddingHorizontal: 5,
                              paddingVertical: 1.5,
                              borderRadius: 4,
                              borderWidth: 1,
                              borderColor: badgeColor,
                              backgroundColor: colors.surface2,
                            }}
                          >
                            <Text style={{ color: badgeColor, fontSize: 10, fontWeight: "700" }}>
                              {badge.label}
                            </Text>
                          </View>
                          <Text
                            numberOfLines={layout.compact ? 2 : 1}
                            style={{
                              flex: 1,
                              color: colors.foreground,
                              fontWeight: "600",
                              fontSize: layout.compact ? 13.5 : 14,
                            }}
                          >
                            {doc.name}
                          </Text>
                        </View>
                        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                          {formatModifiedDateTime(doc.mtimeMs, undefined, locale)} · {formatFileSize(doc.size)}
                          {doc.folder ? ` · ${doc.folder}/` : ""}
                          {isTemp ? ` · ${t("web.pickerTempBadge")}` : ""}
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
            );
          })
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
