import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { docPendingCount, formatDocTypeBadge, formatFileSize, formatModifiedDateTime, docRole, roleName, ROLE_FILTERS, type RoleFilter } from "../shared/doc-organize";
import { tr, type UiLocale } from "../shared/i18n";
import { downloadDocumentRpc } from "../shared/rpc";
import { transferFile, type ReadFileChunk } from "./file-transfer";
import { FILE_ROLES, type FileRole, type DocSummary } from "../shared/types";

// Paseo's mobile app uses Expo FileSystem and Sharing. The plugin SDK does not
// export its download store. Only use these capabilities when the app supplies both.
interface CacheFile {
  readonly uri: string;
  readonly size: number | null;
  create(options: { intermediates: boolean; overwrite: boolean }): void;
  write(data: string, options: { encoding: "base64"; append: boolean }): void;
}

interface MobileModules {
  FileSystem?: { cacheDirectory: string; FileSystemFile: new (uri: string) => CacheFile };
  ExpoSharing?: { shareAsync(uri: string, options: { mimeType: string; dialogTitle: string }): Promise<void> };
}

let cacheSequence = 0;
function mobileStorage() {
  const runtime = globalThis as typeof globalThis & { expo?: { modules?: MobileModules } };
  const modules = runtime.expo?.modules;
  const fs = modules?.FileSystem;
  const sharing = modules?.ExpoSharing;
  if (!fs?.cacheDirectory?.startsWith("file://") || typeof fs.FileSystemFile !== "function" ||
      typeof sharing?.shareAsync !== "function") return null;
  return {
    create(name: string) {
      // Give each tap a private cache subdirectory so repeated names never collide.
      const safeName = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_");
      if (!safeName || /^\.+$/.test(safeName)) throw new Error("Invalid file name");
      const dir = fs.cacheDirectory.replace(/\/+$/, "") + "/DarkDoc/" + Date.now() + "-" + (++cacheSequence);
      const file = new fs.FileSystemFile(dir + "/" + encodeURIComponent(safeName));
      file.create({ intermediates: true, overwrite: false });
      return file;
    },
    share(file: CacheFile, mimeType: string, name: string) {
      return sharing.shareAsync(file.uri, { mimeType, dialogTitle: name });
    },
  };
}

export function useDocumentDownload(workspaceId: string, open: boolean, locale: UiLocale,
  webSave?: (read: ReadFileChunk, path: string, active: () => boolean, progress: (percent: number) => void) => Promise<void>) {
  const read = useRpc(downloadDocumentRpc);
  const pending = useRef<object | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    setBusyPath(null);
    setProgress(null);
    return () => { pending.current = null; };
  }, [workspaceId, open]);

  async function download(relPath: string, scope = workspaceId) {
    if (!open || pending.current) return;
    const attempt = {};
    pending.current = attempt;
    setBusyPath(workspaceId ? relPath : JSON.stringify([scope, relPath]));
    setProgress(null);
    setError("");
    try {
      const active = () => pending.current === attempt;
      const readChunk: ReadFileChunk = (path, offset, revision) =>
        read({ workspaceId: scope, relPath: path, offset, revision });
      if (webSave) {
        await webSave(readChunk, relPath, active, setProgress);
        return;
      }
      const storage = mobileStorage();
      if (!storage) {
        setError(tr(locale, "mobile.downloadUnsupported"));
        return;
      }
      let file: CacheFile | undefined;
      const result = await transferFile(readChunk, relPath, active, (part, end) => {
        file ??= storage.create(part.name);
        file.write(part.data, { encoding: "base64", append: part.offset > 0 });
        if (file.size !== end) throw new Error("Incomplete write");
      }, setProgress);
      if (active() && result && file) await storage.share(file, result.mimeType, result.name);
    } catch {
      // A native exception may include a private path. Keep it out of the UI.
      if (pending.current === attempt) setError(tr(locale, "mobile.downloadFailed"));
    } finally {
      if (pending.current === attempt) {
        pending.current = null;
        setBusyPath(null);
        setProgress(null);
      }
    }
  }
  return { download, busyPath, progress, error };
}

export function RoleFilters({ theme, locale, value, onChange }: {
  theme: PluginHostProps["theme"]; locale: UiLocale; value: RoleFilter; onChange: (role: RoleFilter) => void;
}) {
  const c = theme.colors;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ gap: 5 }}>
      {ROLE_FILTERS.map(role => (
        <Pressable key={role} accessibilityRole="button" accessibilityState={{ selected: role === value }}
          onPress={() => onChange(role)} style={{
            paddingHorizontal: 9, paddingVertical: 8, borderRadius: 7,
            backgroundColor: role === value ? c.accent : c.surface2,
          }}>
          <Text style={{ color: role === value ? c.accentForeground : c.foreground, fontSize: 12, fontWeight: "600" }}>
            {roleName(role, locale)}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

type RowProps = {
  doc: DocSummary;
  theme: PluginHostProps["theme"];
  locale: UiLocale;
  badgeColor: string;
  current: boolean;
  busy: boolean;
  progress?: number | null;
  disabled: boolean;
  onSelect: () => void;
  onDownload: () => void;
  onSetRole: (role: FileRole | null) => Promise<void>;
};

export function DocumentPickerRow({ doc, theme, locale, badgeColor, current, busy, progress, disabled, onSelect, onDownload, onSetRole }: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const [savingRole, setSavingRole] = useState(false);
  const [failed, setFailed] = useState(false);
  const role = docRole(doc);
  async function assign(next: FileRole | null) {
    if (savingRole) return;
    setSavingRole(true);
    setFailed(false);
    try {
      await onSetRole(next);
      setExpanded(false);
    } catch { setFailed(true); }
    finally { setSavingRole(false); }
  }
  const colors = theme.colors;
  const pending = docPendingCount(doc);
  const iconColor = current ? colors.accentForeground : colors.foregroundMuted;
  return (
    <View style={{
      flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2, paddingRight: 3,
      borderRadius: 10, backgroundColor: current ? colors.surface2 : colors.surface1,
      borderWidth: 1, borderColor: current ? colors.accent : colors.border,
    }}>
      <Pressable accessibilityRole="button" accessibilityLabel={doc.relPath}
        accessibilityState={{ selected: current }} onPress={onSelect}
        style={{ flex: 1, minWidth: 0, paddingLeft: 11, paddingVertical: 10, gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <Text numberOfLines={2} style={{
            flex: 1, color: colors.foreground, fontWeight: current ? "700" : "600",
            fontSize: theme.fontSize?.base ?? 14,
          }}>{doc.name}</Text>
          {pending > 0 ? (
            <Text style={{
              paddingHorizontal: 6, paddingVertical: 2, borderRadius: 9, backgroundColor: colors.accent,
              color: colors.accentForeground, fontSize: 10.5, fontWeight: "700",
            }}>{tr(locale, "home.pendingCount", { count: pending })}</Text>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{
            paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1,
            borderColor: badgeColor, backgroundColor: colors.surface0,
          }}>
            <Text style={{ color: badgeColor, fontSize: 9.5, fontWeight: "700" }}>{formatDocTypeBadge(doc.ext).label}</Text>
          </View>
          <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, color: colors.foregroundMuted, fontSize: 11.5 }}>
            {formatModifiedDateTime(doc.mtimeMs, undefined, locale)} · {formatFileSize(doc.size)} ·{" "}
            {doc.folder ? doc.folder + "/" : tr(locale, "group.rootShort")}
          </Text>
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
        accessibilityLabel={tr(locale, "role.set") + " · " + roleName(role, locale) + " · " + doc.name}
        style={{ minWidth: 42, minHeight: 44, justifyContent: "center", alignItems: "center", gap: 3 }}>
        <Icon name={doc.fileLabel?.source === "manual" ? "LockKeyhole" : "Tag"} size={13}
          color={role === "target" ? colors.foreground : colors.foregroundMuted} />
        <Text style={{ fontSize: 10, fontWeight: role === "target" ? "600" : "400", color: role === "target" ? colors.foreground : colors.foregroundMuted }}>
          {roleName(role, locale)}
        </Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr(locale, "mobile.downloadLabel", { name: doc.relPath })}
        accessibilityState={{ disabled, busy }} disabled={disabled} onPress={onDownload}
        style={({ pressed }) => ({
          width: 44, height: 44, alignItems: "center", justifyContent: "center",
          opacity: disabled && !busy ? 0.5 : pressed ? 0.65 : 1,
        })}>
        <View style={{
          width: 28, height: 28, borderRadius: 7, alignItems: "center", justifyContent: "center",
          backgroundColor: current ? colors.accent : colors.surface2,
        }}>
          {!busy ? <Icon name="Download" size={15} color={iconColor} />
            : progress == null ? <ActivityIndicator size="small" color={iconColor} />
            : <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: iconColor, fontSize: 10, fontWeight: "600" }}>{progress}%</Text>}
        </View>
      </Pressable>
      {expanded ? (
        <View style={{ width: "100%", paddingHorizontal: 10, paddingBottom: 10, gap: 6 }}>
          <Text style={{ fontSize: 11, color: failed ? colors.statusDanger : colors.foregroundMuted }}>
            {failed ? tr(locale, "role.error") : tr(locale, doc.fileLabel?.source === "manual" ? "role.manual" :
              doc.fileLabel?.source === "ai" ? "role.ai" : "role.auto")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            {[...FILE_ROLES, ...(doc.fileLabel ? [null] : [])].map(id => (
              <Pressable key={id ?? "auto"} accessibilityRole="button" disabled={savingRole}
                onPress={() => void assign(id)} style={{
                  borderRadius: 6, borderWidth: 1, borderColor: role === id ? colors.accent : colors.border,
                  paddingVertical: 8, paddingHorizontal: 8,
                }}>
                <Text style={{ fontSize: 12, color: role === id ? colors.accent : colors.foreground }}>
                  {id ? roleName(id, locale) : tr(locale, "role.clear")}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}
