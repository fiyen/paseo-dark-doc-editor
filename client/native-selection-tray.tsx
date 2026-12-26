import { useState } from "react";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { MobileSelection } from "../shared/mobile-selection";
import { usePluginI18n } from "./i18n";

interface SelectionTrayProps {
  colors: PluginHostProps["theme"]["colors"];
  parts: MobileSelection[];
  width: number;
  height: number;
  managing: boolean;
  busy: boolean;
  canRedraw: boolean;
  dockTop: boolean;
  allowFlip: boolean;
  onManage: () => void;
  onAdd?: () => void;
  onRedraw: () => void;
  onClose: () => void;
  onNote: () => void;
  onAsk: () => void;
  onEdit: () => void;
  onRemove: (index: number) => void;
  onJump: (item: MobileSelection) => void;
}

export function MobileSelectionTray(p: SelectionTrayProps) {
  const { t } = usePluginI18n();
  const { colors: c, parts, managing, busy } = p;
  const wide = p.width >= 610;
  const pages = [...new Set(parts.map(s => s.page))].join(", ");
  const count = t("review.selection", { count: parts.length });
  const [flipped, setFlipped] = useState(false);
  const top = p.dockTop !== (p.allowFlip && flipped);
  const hint = busy ? t("review.inProgress") :
    parts.some(s => s.isRegion) && parts.length === 1 ? t("review.visualSend") :
    parts.length > 1 ? t("review.targets", { pages }) :
    parts[0]?.selectedText || parts[0]?.quote || t("review.targets", { pages });
  const button = (label: string, press: () => void, icon?: "Plus" | "List" | "Bookmark" | "Pencil" | "MessageCircle", primary = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={busy} onPress={press}
      style={{ flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", flexDirection: "row",
        borderRadius: 10, backgroundColor: primary ? c.accent : c.surface2, gap: 4, paddingHorizontal: 4, opacity: busy ? 0.55 : 1 }}>
      {icon && (wide || p.width >= 350) ? <Icon name={icon} size={15} color={primary ? c.accentForeground : c.foreground} /> : null}
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, fontWeight: "600", color: primary ? c.accentForeground : c.foreground }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ position: "absolute", ...(top ? { top: 6 } : { bottom: 6 }), left: 6, right: 6, zIndex: 30, elevation: 10,
      padding: 6, borderRadius: 15, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
      {managing ? (
        <ScrollView style={{ maxHeight: Math.max(60, Math.min(280, p.height * 0.48)) }} keyboardShouldPersistTaps="handled">
          {parts.map((s, i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", minHeight: 44 }}>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => p.onJump(s)}
                style={{ flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 6 }}>
                <Text style={{ color: c.accent, fontWeight: "700", fontSize: 13 }}>{i+1}</Text>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: c.foreground }}>
                  {s.htmlHash || t("review.targets", { pages: s.page })} · {s.selectedText || s.quote || t("review.area")}
                </Text>
                <Icon name="Locate" size={16} color={c.foregroundMuted} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={t("review.removeArea")+" "+(i+1)} disabled={busy}
                onPress={() => p.onRemove(i)} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
                <Icon name="CircleMinus" size={18} color={c.foreground} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: wide ? "row" : "column", alignItems: "stretch", gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", width: wide ? "43%" : "100%" }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("review.manage")+" · "+count}
            accessibilityState={{ expanded: managing }} onPress={p.onManage}
            style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, minHeight: 40 }}>
            <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: "700", color: c.accent }}>{count}</Text>
            <Icon name={managing ? "ChevronDown" : "ChevronUp"} size={16} color={c.accent} />
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: c.foregroundMuted }}>{hint}</Text>
          </Pressable>
          {p.allowFlip ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("review.flipTray")} onPress={() => setFlipped(v => !v)}
              style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
              <Icon name="ArrowUpDown" size={17} color={c.foreground} />
            </Pressable>
          ) : null}
          {p.canRedraw ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("review.selectAgain")} onPress={p.onRedraw}
              style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
              <Icon name="RotateCcw" size={17} color={c.foreground} />
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel={t("review.clearAll")} onPress={p.onClose}
            style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={19} color={c.foreground} />
          </Pressable>
        </View>
        <View style={{ flex: wide ? 1 : undefined, flexDirection: "row", gap: 5 }}>
          {p.onAdd ? button(t("review.addArea"), p.onAdd, "Plus") :
            button(t(managing ? "review.closed" : "review.detail"), p.onManage, "List")}
          {button(t("review.selectionPin"), p.onNote, "Bookmark")}
          {button(t("review.ask"), p.onAsk, "MessageCircle")}
          {button(t("review.change"), p.onEdit, "Pencil", true)}
        </View>
      </View>
    </View>
  );
}
