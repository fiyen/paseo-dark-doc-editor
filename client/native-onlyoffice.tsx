import type { PluginHostProps } from "@getpaseo/plugin/client";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Platform, Pressable, Text, View } from "react-native";
import { extractOriginHost, normalizeOrigin, probeFastestBridgeOrigin } from "../shared/bridge-probe";
import { usePluginI18n } from "./i18n";

export interface NativeOnlyOfficeViewProps {
  docName: string;
  editorPath: string;
  candidateOrigins: readonly string[];
  bridgeId: string | null;
  theme: PluginHostProps["theme"];
  syncing?: boolean;
  onConnected?: (origin: string, sessionToken: string) => void;
  onSyncSave?: () => Promise<void> | void;
  onFallbackToOffline?: () => void;
  onNotify?: (msg: string, variant?: "default" | "success" | "error" | "info") => void;
}

let cachedNativeBridge: { bridgeId: string | null; origin: string; host: string | null; verifiedAt: number } | null =
  null;

async function probeReachableOrigin(
  origins: readonly string[],
  expectedBridgeId: string | null,
): Promise<string | null> {
  const candidates = origins
    .map(normalizeOrigin)
    .filter((o) => {
      if (!o) return false;
      if (Platform.OS !== "web" && /\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(o)) {
        return false;
      }
      return true;
    });
  if (candidates.length === 0) return null;

  if (
    cachedNativeBridge &&
    expectedBridgeId &&
    cachedNativeBridge.bridgeId === expectedBridgeId &&
    candidates.includes(cachedNativeBridge.origin) &&
    Date.now() - cachedNativeBridge.verifiedAt < 5 * 60_000
  ) {
    return cachedNativeBridge.origin;
  }

  const found = await probeFastestBridgeOrigin({
    candidates,
    expectedBridgeId,
    preferredOrigin: cachedNativeBridge?.origin ?? null,
    preferredHost: cachedNativeBridge?.host ?? null,
    headStartMs: 250,
    timeoutMs: 3000,
  });
  if (found) {
    cachedNativeBridge = {
      bridgeId: expectedBridgeId,
      origin: found,
      host: extractOriginHost(found),
      verifiedAt: Date.now(),
    };
  }
  return found;
}

export function NativeOnlyOfficeView({
  docName,
  editorPath,
  candidateOrigins,
  bridgeId,
  theme,
  syncing = false,
  onConnected,
  onSyncSave,
  onFallbackToOffline,
  onNotify,
}: NativeOnlyOfficeViewProps) {
  const colors = theme.colors;
  const { t } = usePluginI18n();
  const [probeState, setProbeState] = useState<"probing" | "ready" | "unreachable">("probing");
  const [activeOrigin, setActiveOrigin] = useState<string | null>(null);
  const [probeTick, setProbeTick] = useState(0);
  const [opening, setOpening] = useState(false);

  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  const sessionToken = useMemo(() => {
    const parts = editorPath.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? "";
  }, [editorPath]);

  const originsKey = candidateOrigins.join("|");

  useEffect(() => {
    let cancelled = false;
    setProbeState("probing");

    void probeReachableOrigin(candidateOrigins, bridgeId).then((found) => {
      if (cancelled) return;
      if (found) {
        setActiveOrigin(found);
        setProbeState("ready");
        onConnectedRef.current?.(found, sessionToken);
      } else {
        setActiveOrigin(null);
        setProbeState("unreachable");
      }
    });

    return () => {
      cancelled = true;
    };
  }, [originsKey, bridgeId, sessionToken, probeTick]);

  const mobileUrl = useMemo(() => {
    if (!activeOrigin || !editorPath) return null;
    const sep = editorPath.includes("?") ? "&" : "?";
    return `${activeOrigin}${editorPath}${sep}compact=1`;
  }, [activeOrigin, editorPath]);

  const openInBrowser = useCallback(async () => {
    if (!mobileUrl) return;
    setOpening(true);
    try {
      await Linking.openURL(mobileUrl);
    } catch (err) {
      onNotify?.(
        t("mobileOo.openFail", { error: err instanceof Error ? err.message : String(err) }),
        "error",
      );
    } finally {
      setOpening(false);
    }
  }, [mobileUrl, onNotify, t]);

  const copyMobileLink = useCallback(async () => {
    if (!mobileUrl) return;
    try {
      await copyText(mobileUrl);
      onNotify?.(t("mobileOo.copiedLink"), "success");
    } catch {
      onNotify?.(t("mobileOo.copyFail"), "error");
    }
  }, [mobileUrl, onNotify, t]);

  if (probeState === "probing") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 }}>
        <ActivityIndicator color={colors.accent} />
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          {t("mobileOo.probing")}
        </Text>
      </View>
    );
  }

  if (probeState === "unreachable" || !mobileUrl) {
    return (
      <View style={{ flex: 1, padding: 22, justifyContent: "center", alignItems: "center", gap: 12 }}>
        <Icon name="WifiOff" size={26} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 15, textAlign: "center" }}>
          {t("mobileOo.unreachableTitle")}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, textAlign: "center", lineHeight: 19 }}>
          {t("mobileOo.unreachableDesc")}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
          <Pressable
            onPress={() => setProbeTick((x) => x + 1)}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: 9,
              backgroundColor: colors.surface2,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Icon name="RefreshCw" size={14} color={colors.foreground} />
            <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 13 }}>
              {t("mobileOo.retry")}
            </Text>
          </Pressable>
          {onFallbackToOffline ? (
            <Pressable
              onPress={onFallbackToOffline}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: 9,
                backgroundColor: colors.accent,
              }}
            >
              <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 13 }}>
                {t("mobileOo.backToDoc")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }

  const hostLabel = activeOrigin?.replace(/^https?:\/\//i, "") ?? "";

  return (
    <View style={{ flex: 1, padding: 18, justifyContent: "center" }}>
      <View
        style={{
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 14,
          padding: 18,
          gap: 14,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              backgroundColor: colors.surface2,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon name="FileText" size={20} color={colors.accent} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: colors.foreground, fontWeight: "700", fontSize: 14.5 }}>
              {docName}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name="CheckCircle2" size={13} color={colors.statusSuccess} />
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {t("mobileOo.connected", { host: hostLabel })}
              </Text>
            </View>
          </View>
        </View>

        <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, lineHeight: 19 }}>
          {t("mobileOo.browserHint")}
        </Text>

        <Pressable
          accessibilityRole="button"
          disabled={opening}
          onPress={() => void openInBrowser()}
          style={{
            paddingVertical: 13,
            paddingHorizontal: 16,
            borderRadius: 10,
            backgroundColor: colors.accent,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            opacity: opening ? 0.7 : 1,
          }}
        >
          <Icon name="ExternalLink" size={16} color={colors.accentForeground} />
          <Text style={{ color: colors.accentForeground, fontWeight: "700", fontSize: 14 }}>
            {t("mobileOo.openBrowserBtn")}
          </Text>
        </Pressable>

        <View style={{ flexDirection: "row", gap: 8 }}>
          {onSyncSave ? (
            <Pressable
              accessibilityRole="button"
              disabled={syncing}
              onPress={() => void onSyncSave()}
              style={{
                flex: 1,
                paddingVertical: 10,
                paddingHorizontal: 10,
                borderRadius: 9,
                backgroundColor: colors.surface2,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                opacity: syncing ? 0.6 : 1,
              }}
            >
              {syncing ? (
                <ActivityIndicator size="small" color={colors.foreground} />
              ) : (
                <Icon name="RefreshCw" size={14} color={colors.foreground} />
              )}
              <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12.5 }}>
                {t("mobileOo.syncRefreshBtn")}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            onPress={() => void copyMobileLink()}
            style={{
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: 9,
              backgroundColor: colors.surface2,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
            }}
          >
            <Icon name="Copy" size={14} color={colors.foreground} />
            <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12.5 }}>
              {t("mobileOo.copyLinkBtn")}
            </Text>
          </Pressable>
        </View>

        {onFallbackToOffline ? (
          <Pressable
            accessibilityRole="button"
            onPress={onFallbackToOffline}
            style={{
              paddingVertical: 9,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
            }}
          >
            <Icon name="ArrowLeft" size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontWeight: "600", fontSize: 12.5 }}>
              {t("mobileOo.backToDocFull")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
