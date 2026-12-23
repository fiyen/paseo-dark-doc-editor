import { type PluginHostProps, useComposers } from "@getpaseo/plugin/client";
import { AgentChat } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { UiLocale } from "../shared/i18n";
import { usePluginI18n } from "./i18n";
import {
  type ChatViewportState,
  type DocEditorApi,
  type DocEditorHandle,
  mountDocWorkspace,
} from "./web";
import { toWebTheme } from "./panel";

export interface WebDocWorkspaceHostProps {
  api: DocEditorApi;
  theme: PluginHostProps["theme"];
  locale?: UiLocale;
  initialRelPath: string | null;
  initialAgentId?: string | null;
  lockedRelPath?: string | null;
  initialDarkPaper?: boolean;
  agentStatus?: string | null;
  onRelPathChange?: (relPath: string | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onHandle?: (handle: DocEditorHandle | null) => void;
}

const HIDDEN_VIEWPORT: ChatViewportState = {
  visible: false,
  agentId: null,
  left: 0,
  top: 0,
  width: 0,
  height: 0,
  hideComposer: false,
};

export function WebDocWorkspaceHost({
  api,
  theme,
  locale: localeProp,
  initialRelPath,
  initialAgentId,
  lockedRelPath,
  initialDarkPaper,
  agentStatus,
  onRelPathChange,
  onDirtyChange,
  onHandle,
}: WebDocWorkspaceHostProps) {
  const { locale: hookLocale, t } = usePluginI18n();
  const locale = localeProp ?? hookLocale;
  const hostRef = useRef<View>(null);
  const handleRef = useRef<DocEditorHandle | null>(null);
  const [chatViewport, setChatViewport] = useState<ChatViewportState>(HIDDEN_VIEWPORT);

  const composerSelector = useMemo(
    () => (chatViewport.agentId ? { agentId: chatViewport.agentId } : { focused: true as const }),
    [chatViewport.agentId],
  );
  const activeComposers = typeof useComposers === "function" ? useComposers(composerSelector) : [];
  const activeComposerRef = useRef(activeComposers);
  activeComposerRef.current = activeComposers;

  const insertToNativeComposer = useCallback((text: string): boolean => {
    const target = activeComposerRef.current[0];
    if (!target) return false;
    try {
      const existing = target.prompt?.trim() ?? "";
      const payload = existing ? `\n\n${text}\n` : `${text}\n`;
      target.insertText(payload);
      void target.focus().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }, []);

  const latestRef = useRef({ onRelPathChange, onDirtyChange, onHandle, insertToNativeComposer });
  latestRef.current = { onRelPathChange, onDirtyChange, onHandle, insertToNativeComposer };

  const handleChatViewportChange = useCallback((next: ChatViewportState) => {
    setChatViewport((prev) => {
      if (
        prev.visible === next.visible &&
        prev.agentId === next.agentId &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height &&
        Boolean(prev.hideComposer) === Boolean(next.hideComposer)
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const host = hostRef.current;
    if (!host) return;

    const handle = mountDocWorkspace({
      host,
      api,
      theme: toWebTheme(theme.colors),
      locale,
      initialRelPath,
      initialAgentId,
      lockedRelPath,
      initialDarkPaper,
      onRelPathChange: (relPath) => latestRef.current.onRelPathChange?.(relPath),
      onDirtyChange: (dirty) => latestRef.current.onDirtyChange?.(dirty),
      onChatViewportChange: handleChatViewportChange,
      onInsertToNativeComposer: (text) => latestRef.current.insertToNativeComposer(text),
    });
    handleRef.current = handle;
    latestRef.current.onHandle?.(handle);

    return () => {
      latestRef.current.onHandle?.(null);
      handle.destroy();
      handleRef.current = null;
      setChatViewport(HIDDEN_VIEWPORT);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, initialAgentId, lockedRelPath]);

  useEffect(() => {
    handleRef.current?.setTheme(toWebTheme(theme.colors));
  }, [theme]);

  useEffect(() => {
    handleRef.current?.setLocale?.(locale);
  }, [locale]);

  useEffect(() => {
    handleRef.current?.setAgentStatus(agentStatus ?? null);
  }, [agentStatus]);

  const canRenderAgentChat =
    typeof AgentChat === "function" ||
    (typeof AgentChat === "object" && AgentChat !== null && "$$typeof" in AgentChat);
  const showDockedChat =
    chatViewport.visible &&
    Boolean(chatViewport.agentId) &&
    chatViewport.width > 40 &&
    chatViewport.height > 40;

  return (
    <View style={{ flex: 1, position: "relative", overflow: "hidden" }}>
      <View ref={hostRef} style={{ flex: 1, position: "relative", overflow: "hidden" }} />

      {chatViewport.agentId ? (
        <View
          pointerEvents={showDockedChat ? "auto" : "none"}
          style={{
            position: "absolute",
            left: showDockedChat ? chatViewport.left : -99999,
            top: showDockedChat ? chatViewport.top : 0,
            width: Math.max(chatViewport.width, 260),
            height: Math.max(chatViewport.height, 160),
            opacity: showDockedChat ? 1 : 0,
            backgroundColor: theme.colors.surface0,
            zIndex: 15,
            overflow: "hidden",
          }}
        >
          {canRenderAgentChat ? (
            <AgentChat
              key={chatViewport.agentId}
              agentId={chatViewport.agentId}
              {...(chatViewport.hideComposer ? { composer: false } : {})}
            />
          ) : (
            <View style={{ flex: 1, padding: 16, justifyContent: "center", alignItems: "center", gap: 10 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>
                {t("common.embedUnsupported")}
              </Text>
              {api.openAgent ? (
                <Pressable
                  onPress={() => api.openAgent?.(chatViewport.agentId!)}
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 7,
                    backgroundColor: theme.colors.accent,
                  }}
                >
                  <Text style={{ color: theme.colors.accentForeground, fontSize: 12.5, fontWeight: "600" }}>
                    {t("common.openSession")}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}
