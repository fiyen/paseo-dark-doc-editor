import { tr, type UiLocale } from "./i18n";
import { FILE_ROLES, type FileRole, type DocSummary, isHtmlExt, isImageExt, isSlideExt } from "./types";

export type DocCategoryFilter = "all" | "word" | "ppt" | "html" | "image";
export type DocFormatKind = "word" | "ppt" | "html" | "image";

const TEMP_OR_ARCHIVE_RE =
  /(?:^|\/)(?:过程文件|备份|历史版本|旧版|归档|草稿|临时|backup|backups|bak|archive|archives|old|tmp|temp|drafts?)(?:\/|$)|(?:_bak|\.bak|备份|副本|废稿|旧版|_old|-old|初版备份|测试稿|\(1\)|\(2\)|（1）|（2）)/i;

type RoleDoc = Pick<DocSummary, "relPath" | "name" | "folder" | "fileLabel">;
export const ROLE_FILTERS = ["working", ...FILE_ROLES, "unmarked", "all"] as const;
export type RoleFilter = typeof ROLE_FILTERS[number];

const ARCHIVE_DIR = /(?:^|\/)(?:(?:历史)?归档|过程文件|备份|历史版本|archives?|backups?)[_ -]\d[^/]*(?:\/|$)/i;
const REFERENCE_DIR = /(?:^|\/)(?:甲方原始材料|原始材料|参考资料|参考素材|references?)(?:\/|$)/i;
const DEMO_DIR = /(?:^|\/)(?:演示文稿|演示|demos?)(?:\/|$)/i;
const PROCESS_PATH = /(?:^|\/)(?:过程数据|中间结果|临时文件|预览图?|校样|previews?|renders?|thumbnails?|screenshots?|scratch|intermediate|checkpoints?)(?:\/|$)/i;
const PREVIEW_NAME = /预览|审阅效果|排版检查|清稿效果|效果图检查|截图|缩略图|(?:^|[-_. ])(?:preview|screenshot|thumbnail|thumb|render|contact[-_ ]?sheet)(?:[-_. 0-9]|$)/i;

export function docRole(doc: RoleDoc): FileRole | "unmarked" {
  if (doc.fileLabel) return doc.fileLabel.role;
  if (TEMP_OR_ARCHIVE_RE.test(doc.relPath) || TEMP_OR_ARCHIVE_RE.test(doc.name) ||
      ARCHIVE_DIR.test(doc.relPath) || PROCESS_PATH.test(doc.relPath) || PREVIEW_NAME.test(doc.name)) return "process";
  if (REFERENCE_DIR.test(doc.relPath)) return "reference";
  if (/^(?:outputs|experiments)\//i.test(doc.relPath)) return "process";
  if (DEMO_DIR.test(doc.relPath)) return "demo";
  return "unmarked";
}

export function isTempOrBackupDoc(doc: RoleDoc): boolean {
  return docRole(doc) === "process";
}

export function matchesRole(doc: DocSummary, filter: RoleFilter, includeProcess = false) {
  if (filter === "all") return true;
  if (filter === "working") return includeProcess || docPendingCount(doc) > 0 || !isTempOrBackupDoc(doc);
  return docRole(doc) === filter;
}

export function roleName(filter: RoleFilter, locale: UiLocale | string) {
  return tr(locale, ("role." + filter) as `role.${RoleFilter}`);
}

export function defaultDocPath(docs: readonly DocSummary[]) {
  return (docs.find(d => docRole(d) === "target") ?? docs.find(d => matchesRole(d, "working")) ?? docs[0])?.relPath;
}

export function getDocFormatKind(ext: string): DocFormatKind {
  if (isSlideExt(ext)) return "ppt";
  if (isHtmlExt(ext)) return "html";
  if (isImageExt(ext)) return "image";
  return "word";
}

export function matchesDocCategory(doc: Pick<DocSummary, "ext">, category: DocCategoryFilter): boolean {
  if (category === "all") return true;
  return getDocFormatKind(doc.ext) === category;
}

export function formatDocTypeBadge(ext: string): { label: string; isSlide: boolean; kind: DocFormatKind } {
  const kind = getDocFormatKind(ext);
  return {
    label: ext.toUpperCase(),
    isSlide: kind === "ppt",
    kind,
  };
}

export function formatAttachmentSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : formatFileSize(bytes);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function formatExactDateTime(mtimeMs: number): string {
  const d = new Date(mtimeMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatModifiedDateTime(
  mtimeMs: number,
  now: number = Date.now(),
  locale: UiLocale | string = "zh-CN",
): string {
  const d = new Date(mtimeMs);
  const today = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  ) {
    return tr(locale, "time.today", { hm });
  }
  const yesterday = new Date(now - 86_400_000);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return tr(locale, "time.yesterday", { hm });
  }
  if (d.getFullYear() === today.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function docPendingCount(doc: Pick<DocSummary, "openAnnotations" | "nativeComments" | "pendingUserEdits">): number {
  // Direct self-edits in ONLYOFFICE/Canvas are passive history unless explicitly opted-in,
  // so only explicit review annotations and @ai comments count as pending Agent tasks.
  return doc.openAnnotations + doc.nativeComments;
}

export function matchesDocQuery(doc: Pick<DocSummary, "relPath" | "name" | "folder">, query: string): boolean {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${doc.name} ${doc.relPath}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function formatRelativeTime(
  mtimeMs: number,
  now: number = Date.now(),
  locale: UiLocale | string = "zh-CN",
): string {
  const diffSec = Math.max(0, Math.round((now - mtimeMs) / 1000));
  if (diffSec < 60) return tr(locale, "time.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return tr(locale, "time.minutesAgo", { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  const d = new Date(mtimeMs);
  const today = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  ) {
    return diffHr < 6
      ? tr(locale, "time.hoursAgo", { count: diffHr })
      : tr(locale, "time.today", { hm });
  }
  const yesterday = new Date(now - 86_400_000);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return tr(locale, "time.yesterday", { hm });
  }
  if (d.getFullYear() === today.getFullYear()) {
    return tr(locale, "time.monthDay", { month: d.getMonth() + 1, day: d.getDate() });
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface DocGroup {
  id: string;
  label: string;
  items: DocSummary[];
}

export function groupDocsByRecency(
  docs: readonly DocSummary[],
  pinnedSet: ReadonlySet<string>,
  now: number = Date.now(),
  locale: UiLocale | string = "zh-CN",
): DocGroup[] {
  const pinned: DocSummary[] = [];
  const targets: DocSummary[] = [];
  const activeFeedback: DocSummary[] = [];
  const todayList: DocSummary[] = [];
  const weekList: DocSummary[] = [];
  const olderList: DocSummary[] = [];

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const weekAgo = now - 7 * 86_400_000;

  for (const doc of docs) {
    if (pinnedSet.has(doc.relPath)) {
      pinned.push(doc);
    } else if (docRole(doc) === "target") {
      targets.push(doc);
    } else if (docPendingCount(doc) > 0) {
      activeFeedback.push(doc);
    } else if (doc.mtimeMs >= todayStart.getTime()) {
      todayList.push(doc);
    } else if (doc.mtimeMs >= weekAgo) {
      weekList.push(doc);
    } else {
      olderList.push(doc);
    }
  }

  const groups: DocGroup[] = [];
  if (pinned.length > 0)
    groups.push({ id: "pinned", label: tr(locale, "group.pinned", { count: pinned.length }), items: pinned });
  if (targets.length > 0)
    groups.push({ id: "targets", label: roleName("target", locale) + " (" + targets.length + ")", items: targets });
  if (activeFeedback.length > 0)
    groups.push({
      id: "feedback",
      label: tr(locale, "group.feedback", { count: activeFeedback.length }),
      items: activeFeedback,
    });
  if (todayList.length > 0)
    groups.push({ id: "today", label: tr(locale, "group.today", { count: todayList.length }), items: todayList });
  if (weekList.length > 0)
    groups.push({ id: "week", label: tr(locale, "group.week", { count: weekList.length }), items: weekList });
  if (olderList.length > 0)
    groups.push({ id: "older", label: tr(locale, "group.older", { count: olderList.length }), items: olderList });
  return groups;
}

export interface FolderGroup {
  folder: string;
  label: string;
  isTempFolder: boolean;
  items: DocSummary[];
}

export function groupDocsByFolder(
  docs: readonly DocSummary[],
  locale: UiLocale | string = "zh-CN",
): FolderGroup[] {
  const map = new Map<string, DocSummary[]>();
  for (const doc of docs) {
    const key = doc.folder || "";
    const list = map.get(key) ?? [];
    list.push(doc);
    map.set(key, list);
  }

  const groups: FolderGroup[] = [];
  for (const [folder, items] of map.entries()) {
    const sorted = [...items].sort((a, b) => b.mtimeMs - a.mtimeMs);
    groups.push({
      folder,
      label: folder || tr(locale, "group.rootFolder"),
      isTempFolder: items.every(isTempOrBackupDoc),
      items: sorted,
    });
  }

  // Non-temp folders first, ordered by most recently modified document in each folder
  groups.sort((a, b) => {
    if (a.isTempFolder !== b.isTempFolder) return a.isTempFolder ? 1 : -1;
    const am = a.items[0]?.mtimeMs ?? 0;
    const bm = b.items[0]?.mtimeMs ?? 0;
    return bm - am;
  });

  return groups;
}
