import { docRole } from "../shared/doc-organize";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  DOC_EXTENSIONS,
  type DocExt,
  type FileLabel,
  isHtmlExt,
  isImageExt,
  isSlideExt,
} from "../shared/types";

type PaseoApi = PluginHandlerContext["paseo"];

const ROOT_TTL_MS = 30_000;
const rootCache = new Map<string, { directory: string; at: number }>();

const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
  ".paseo-doc-editor",
  ".next",
  ".nuxt",
  ".cache",
  "__MACOSX",
]);

const EXT_SET = new Set<string>(DOC_EXTENSIONS);

export async function workspaceRoot(paseo: PaseoApi, workspaceId: string): Promise<string> {
  const cached = rootCache.get(workspaceId);
  if (cached && Date.now() - cached.at < ROOT_TTL_MS) return cached.directory;
  const handle = paseo.workspaces.ref(workspaceId);
  await handle.refresh();
  const directory = handle.directory;
  if (!directory) throw new Error(`Workspace ${workspaceId} has no directory on this host`);
  rootCache.set(workspaceId, { directory, at: Date.now() });
  return directory;
}

export interface WorkspaceEntry {
  id: string;
  directory: string;
  project: string;
  name: string;
}

export async function listWorkspaces(paseo: PaseoApi): Promise<WorkspaceEntry[]> {
  const out: WorkspaceEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const result = await paseo.workspaces.list({
      sort: [{ key: "activity_at", direction: "desc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const ws of result.entries) {
      if (ws.archivingAt || ws.background) continue;
      const directory = ws.workspaceDirectory ?? ws.projectRootPath;
      if (!directory || seen.has(directory)) continue;
      seen.add(directory);
      rootCache.set(ws.id, { directory, at: Date.now() });
      out.push({
        id: ws.id,
        directory,
        project: ws.projectDisplayName,
        name: ws.name,
      });
    }
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!result.pageInfo.hasMore || !cursor) break;
  }
  return out;
}

export function normalizeRelPath(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const normalized = path.posix.normalize(cleaned);
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Invalid relative document path: ${relPath}`);
  }
  return normalized;
}

export function getDocExt(filePath: string): DocExt | null {
  const raw = path.extname(filePath).toLowerCase().replace(/^\./, "");
  return EXT_SET.has(raw) ? (raw as DocExt) : null;
}

export async function resolveDocPath(root: string, relPath: string): Promise<{ absPath: string; relPath: string; ext: DocExt }> {
  const cleanRel = normalizeRelPath(relPath);
  const ext = getDocExt(cleanRel);
  if (!ext) {
    throw new Error(`Unsupported document extension: ${cleanRel}`);
  }
  const realRoot = await realpath(root);
  const candidate = path.resolve(realRoot, cleanRel);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    throw new Error(`Path escapes workspace: ${relPath}`);
  }
  const realCandidate = await realpath(candidate);
  if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep)) {
    throw new Error(`Symlink escapes workspace: ${relPath}`);
  }
  return { absPath: realCandidate, relPath: cleanRel, ext };
}

export function makeFileVersion(size: number, mtimeMs: number): string {
  return `${Math.round(mtimeMs)}:${size}`;
}

export interface ScannedDoc {
  relPath: string;
  absPath: string;
  name: string;
  folder: string;
  ext: DocExt;
  size: number;
  mtimeMs: number;
  version: string;
}

export interface ScanDocsOptions {
  maxFiles?: number;
  maxImages?: number;
  labels?: ReadonlyMap<string, FileLabel>;
}

export async function scanWorkspaceDocs(
  root: string,
  maxOrOpts: number | ScanDocsOptions = 360,
): Promise<ScannedDoc[]> {
  const maxFiles = typeof maxOrOpts === "number" ? maxOrOpts : (maxOrOpts.maxFiles ?? 360);
  const maxImages = typeof maxOrOpts === "number" ? 120 : (maxOrOpts.maxImages ?? 120);
  const labels = typeof maxOrOpts === "number" ? undefined : maxOrOpts.labels;
  const results: ScannedDoc[] = [];
  const realRoot = await realpath(root).catch(() => root);
  // Scan generously before sorting by mtimeMs so newly modified Word/PPT/HTML/image files are never dropped,
  // while capping image entries separately so large image/frame folders never crowd out documents.
  const maxScan = Math.max(maxFiles * 10, 4000);
  const maxImageScan = Math.max(maxImages * 12, 1800);
  let scannedImages = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 10 || results.length >= maxScan) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxScan) return;
      if (entry.name.startsWith("~$") || entry.name.startsWith(".~lock")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        // Skip symlinks pointing outside workspace
        try {
          const lst = await lstat(full);
          if (!lst.isSymbolicLink()) continue;
          const target = await realpath(full);
          if (!target.startsWith(realRoot + path.sep)) continue;
          const st = await stat(target);
          if (!st.isFile()) continue;
        } catch {
          continue;
        }
      }
      const ext = getDocExt(entry.name);
      if (!ext) continue;
      if (isImageExt(ext)) {
        if (scannedImages >= maxImageScan) continue;
        scannedImages += 1;
      }
      try {
        const st = await stat(full);
        const relPath = path.relative(realRoot, full).split(path.sep).join("/");
        const folder = path.posix.dirname(relPath);
        results.push({
          relPath,
          absPath: full,
          name: entry.name,
          folder: folder === "." ? "" : folder,
          ext,
          size: st.size,
          mtimeMs: st.mtimeMs,
          version: makeFileVersion(st.size, st.mtimeMs),
        });
      } catch {
        // Ignore unreadable file
      }
    }
  }

  await walk(realRoot, 0);

  // A marked manuscript may fall outside the walk budget in a project with many previews.
  if (labels?.size) {
    const seen = new Set(results.map(d => d.relPath));
    for (const [relPath, label] of labels) {
      if (seen.has(relPath) || label.role === "process" || !getDocExt(relPath)) continue;
      try {
        const { absPath, ext } = await resolveDocPath(realRoot, relPath);
        if (absPath !== path.resolve(realRoot, relPath)) continue;
        const st = await stat(absPath);
        if (!st.isFile()) continue;
        const folder = path.posix.dirname(relPath);
        results.push({ relPath, absPath, name: path.basename(absPath), folder: folder === "." ? "" : folder,
          ext, size: st.size, mtimeMs: st.mtimeMs, version: makeFileVersion(st.size, st.mtimeMs) });
      } catch { /* Stale marks do not resurrect missing files. */ }
    }
  }

  // Category-balanced retention: sort each format bucket by mtimeMs desc so thousands of images
  // never push out Word, PPT, or HTML files from the workspace list.
  const wordDocs: ScannedDoc[] = [];
  const pptDocs: ScannedDoc[] = [];
  const htmlDocs: ScannedDoc[] = [];
  const imageDocs: ScannedDoc[] = [];
  for (const item of results) {
    if (isSlideExt(item.ext)) pptDocs.push(item);
    else if (isHtmlExt(item.ext)) htmlDocs.push(item);
    else if (isImageExt(item.ext)) imageDocs.push(item);
    else wordDocs.push(item);
  }

  const priority = (d: ScannedDoc) => {
    const role = labels?.get(d.relPath)?.role ?? docRole(d);
    return role === "target" ? 3 : role === "demo" ? 2 : role === "reference" ? 1 : role === "process" ? -1 : 0;
  };
  const byPriority = (a: ScannedDoc, b: ScannedDoc) => priority(b) - priority(a) || b.mtimeMs - a.mtimeMs;
  wordDocs.sort(byPriority);
  pptDocs.sort(byPriority);
  htmlDocs.sort(byPriority);
  imageDocs.sort(byPriority);

  const balanced = [
    ...wordDocs.slice(0, 150),
    ...pptDocs.slice(0, 100),
    ...htmlDocs.slice(0, 100),
    ...imageDocs.slice(0, maxImages),
  ];
  balanced.sort(byPriority);
  return balanced.slice(0, maxFiles).sort((a, b) => b.mtimeMs - a.mtimeMs);
}
