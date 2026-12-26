import { execFile } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import { access, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import type { DocFontStatus, FontSyncStatus, SyncedFontFile } from "../shared/types";

const execFileAsync = promisify(execFile);

const ALLOWED_FONT_EXTS = new Set([".ttf", ".otf", ".ttc", ".woff", ".woff2"]);
const CONTAINER_NAME = process.env.ONLYOFFICE_CONTAINER_NAME || "paseo-onlyoffice-docs";
const AUTO_SYNC_HELPER = "/usr/local/bin/paseo-sync-onlyoffice-fonts";

// Prefix with "00-" so user-uploaded original Windows/WPS fonts sort before fallback fonts
export function getSyncedFontsDir(): string {
  return path.join(os.homedir(), ".local", "share", "fonts", "00-dark-doc-editor-synced");
}

function normalizeFontKey(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

export async function extractDocxFontNames(absPath: string): Promise<string[]> {
  const bytes = await readFile(absPath);
  const zip = await JSZip.loadAsync(bytes);
  const fonts = new Set<string>();

  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.startsWith("word/") || !name.endsWith(".xml")) continue;
    const xml = await entry.async("string");
    const tagRe = /<w:rFonts\b([^>]*)\/?>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tagRe.exec(xml)) !== null) {
      const attrs = tm[1] ?? "";
      for (const attr of ["w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"]) {
        const re = new RegExp(`${attr}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`);
        const m = re.exec(attrs);
        const val = (m?.[1] ?? m?.[2] ?? "").trim();
        if (val) fonts.add(val);
      }
    }
  }

  return [...fonts].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export async function extractPptxFontNames(absPath: string): Promise<string[]> {
  const bytes = await readFile(absPath);
  const zip = await JSZip.loadAsync(bytes);
  const fonts = new Set<string>();

  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.startsWith("ppt/") || !name.endsWith(".xml")) continue;
    const xml = await entry.async("string");
    const fontRe = /<a:(?:latin|ea|cs|font)\b[^>]*\btypeface\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
    let m: RegExpExecArray | null;
    while ((m = fontRe.exec(xml)) !== null) {
      const val = (m[1] ?? m[2] ?? "").trim();
      if (val && !val.startsWith("+")) {
        fonts.add(val);
      }
    }
  }

  return [...fonts].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

let cachedOoFonts: { url: string; at: number; names: Set<string>; normNames: Set<string> } | null = null;
let syncInflight: Promise<FontSyncResult> | null = null;

export interface FontSyncResult {
  ok: boolean;
  hostCacheRefreshed: boolean;
  onlyofficeSynced: boolean;
  needsSudo: boolean;
  command: string;
  message: string;
}

export function clearFontIndexCache(): void {
  cachedOoFonts = null;
}

export async function fetchOnlyofficeIndexedFonts(
  onlyofficeUrl: string,
): Promise<{ names: Set<string>; normNames: Set<string> }> {
  const base = onlyofficeUrl.trim().replace(/\/+$/, "");
  if (!base) return { names: new Set(), normNames: new Set() };
  if (cachedOoFonts && cachedOoFonts.url === base && Date.now() - cachedOoFonts.at < 15_000) {
    return { names: cachedOoFonts.names, normNames: cachedOoFonts.normNames };
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`${base}/sdkjs/common/AllFonts.js`, { signal: ctrl.signal as never });
    clearTimeout(timer);
    if (!res.ok) return { names: new Set(), normNames: new Set() };
    const text = await res.text();
    const names = new Set<string>();
    const normNames = new Set<string>();
    const re = /"name"\s*:\s*"([^"]+)"|"wsFontName"\s*:\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const val = (m[1] ?? m[2] ?? "").trim();
      if (val) {
        names.add(val);
        normNames.add(normalizeFontKey(val));
      }
    }
    if (names.size < 5) {
      const broad = /"([^"\\]{2,64})"/g;
      while ((m = broad.exec(text)) !== null) {
        const val = (m[1] ?? "").trim();
        if (val && !val.includes("/") && !val.includes(".")) {
          names.add(val);
          normNames.add(normalizeFontKey(val));
        }
      }
    }
    cachedOoFonts = { url: base, at: Date.now(), names, normNames };
    return { names, normNames };
  } catch {
    return { names: new Set(), normNames: new Set() };
  }
}

async function fetchHostFontFamilies(): Promise<Set<string>> {
  const normSet = new Set<string>();
  try {
    const { stdout } = await execFileAsync("fc-list", [":", "family"], {
      timeout: 5000,
      maxBuffer: 10 * 1024 * 1024,
    });
    for (const line of stdout.split("\n")) {
      for (const part of line.split(",")) {
        const clean = part.trim();
        if (clean) normSet.add(normalizeFontKey(clean));
      }
    }
  } catch {
    // ignore
  }
  return normSet;
}

async function canRunPasswordlessHelper(): Promise<boolean> {
  try {
    await access(AUTO_SYNC_HELPER);
    const { stdout } = await execFileAsync("sudo", ["-n", "-l", AUTO_SYNC_HELPER], { timeout: 3000 });
    return stdout.includes(AUTO_SYNC_HELPER);
  } catch {
    return false;
  }
}

async function canRunDockerExec(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["ps", "--format", "{{.Names}}"], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function canAutoSyncOnlyoffice(): Promise<boolean> {
  const [helperOk, dockerOk] = await Promise.all([canRunPasswordlessHelper(), canRunDockerExec()]);
  return helperOk || dockerOk;
}

async function listSyncedFiles(): Promise<SyncedFontFile[]> {
  const dir = getSyncedFontsDir();
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const out: SyncedFontFile[] = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!ALLOWED_FONT_EXTS.has(ext)) continue;
      const st = await stat(path.join(dir, e.name)).catch(() => null);
      if (st) out.push({ name: e.name, size: st.size });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  } catch {
    return [];
  }
}

export async function inspectFontSyncStatus(input: {
  absPath?: string;
  ext?: string;
  onlyofficeUrl: string;
  pluginRootDir: string;
}): Promise<FontSyncStatus> {
  const [ooFonts, hostFonts, syncedFiles, canAuto, docFontNames] = await Promise.all([
    fetchOnlyofficeIndexedFonts(input.onlyofficeUrl),
    fetchHostFontFamilies(),
    listSyncedFiles(),
    canAutoSyncOnlyoffice(),
    input.absPath && input.ext === "docx"
      ? extractDocxFontNames(input.absPath).catch(() => [] as string[])
      : input.absPath && input.ext === "pptx"
        ? extractPptxFontNames(input.absPath).catch(() => [] as string[])
        : Promise.resolve([] as string[]),
  ]);

  const docFonts: DocFontStatus[] = docFontNames.map((name) => {
    const key = normalizeFontKey(name);
    const inOnlyoffice = ooFonts.names.has(name) || ooFonts.normNames.has(key);
    const inHost = hostFonts.has(key);
    return { name, inOnlyoffice, inHost };
  });

  const missingInOnlyoffice = docFonts.filter((f) => !f.inOnlyoffice).map((f) => f.name);

  return {
    docFonts,
    missingInOnlyoffice,
    onlyofficeTotalFonts: ooFonts.names.size,
    syncedCustomDir: getSyncedFontsDir(),
    syncedFiles,
    syncScriptPath: path.join(input.pluginRootDir, "scripts", "enable-auto-font-sync.sh"),
    canAutoExecDocker: canAuto,
  };
}

export async function saveUploadedFontFile(fileName: string, base64: string): Promise<{ savedPath: string; size: number }> {
  const baseName = path.basename(fileName).replace(/[^\w.\-\u4e00-\u9fa5 ()[\]]+/g, "_");
  const ext = path.extname(baseName).toLowerCase();
  if (!ALLOWED_FONT_EXTS.has(ext)) {
    throw new Error(`不支持的字体格式: ${ext || "未知"}（支持 .ttf / .otf / .ttc / .woff / .woff2）`);
  }
  const buf = Buffer.from(base64, "base64");
  if (buf.length === 0) throw new Error("字体文件内容为空");
  if (buf.length > 40 * 1024 * 1024) throw new Error("单个字体文件不能超过 40 MB");

  const dir = getSyncedFontsDir();
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, baseName);
  await writeFile(target, buf);
  return { savedPath: target, size: buf.length };
}

export async function runFontSync(pluginRootDir: string): Promise<FontSyncResult> {
  if (syncInflight) return syncInflight;
  syncInflight = doRunFontSync(pluginRootDir).finally(() => {
    syncInflight = null;
  });
  return syncInflight;
}

async function doRunFontSync(pluginRootDir: string): Promise<FontSyncResult> {
  const enableScriptPath = path.join(pluginRootDir, "scripts", "enable-auto-font-sync.sh");
  const enableCmd = `sudo bash "${enableScriptPath}"`;

  // 1. Prefer passwordless helper installed by enable-auto-font-sync.sh (zero sudo prompts forever!)
  if (await canRunPasswordlessHelper()) {
    try {
      await execFileAsync("sudo", ["-n", AUTO_SYNC_HELPER], { timeout: 150_000 });
      clearFontIndexCache();
      return {
        ok: true,
        hostCacheRefreshed: true,
        onlyofficeSynced: true,
        needsSudo: false,
        command: enableCmd,
        message: "已自动同步全部字体到宿主机和 ONLYOFFICE（免密自动模式）！",
      };
    } catch (err) {
      return {
        ok: false,
        hostCacheRefreshed: false,
        onlyofficeSynced: false,
        needsSudo: true,
        command: enableCmd,
        message: `自动同步脚本执行失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // 2. Refresh host fc-cache unconditionally
  let hostCacheRefreshed = false;
  try {
    await execFileAsync("fc-cache", ["-f", path.join(os.homedir(), ".local", "share", "fonts")], {
      timeout: 30_000,
    });
    hostCacheRefreshed = true;
  } catch {
    hostCacheRefreshed = false;
  }

  // 3. Fallback: direct docker exec if user is already in docker group
  if (await canRunDockerExec()) {
    try {
      await execFileAsync("docker", ["exec", CONTAINER_NAME, "/usr/bin/documentserver-generate-allfonts.sh"], {
        timeout: 120_000,
      });
      await execFileAsync("docker", ["exec", CONTAINER_NAME, "supervisorctl", "restart", "ds:docservice", "ds:converter"], {
        timeout: 30_000,
      }).catch(() => {});
      clearFontIndexCache();
      return {
        ok: true,
        hostCacheRefreshed,
        onlyofficeSynced: true,
        needsSudo: false,
        command: enableCmd,
        message: "宿主机与 ONLYOFFICE 字体索引均已自动同步完成！",
      };
    } catch (err) {
      return {
        ok: false,
        hostCacheRefreshed,
        onlyofficeSynced: false,
        needsSudo: true,
        command: enableCmd,
        message: `自动触发 ONLYOFFICE 同步失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // 4. Not yet authorized: return the one-time setup command so user never needs sudo again
  return {
    ok: false,
    hostCacheRefreshed,
    onlyofficeSynced: false,
    needsSudo: true,
    command: enableCmd,
    message:
      "尚未开启免密自动同步。在终端执行一次下方命令后，以后上传或新增字体将全自动同步到 ONLYOFFICE，再也不用输 sudo：",
  };
}

/**
 * Watch ~/.local/share/fonts for new/updated font files and automatically sync ONLYOFFICE in the background
 * whenever passwordless auto-sync is enabled.
 */
export function startFontDirectoryWatcher(pluginRootDir: string): () => void {
  const fontsRoot = path.join(os.homedir(), ".local", "share", "fonts");
  let watcher: FSWatcher | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const scheduleSync = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void (async () => {
        if (!(await canAutoSyncOnlyoffice())) return;
        console.log("[dark-doc-editor] Font directory change detected; auto-syncing ONLYOFFICE fonts...");
        const res = await runFontSync(pluginRootDir);
        console.log(`[dark-doc-editor] Auto font sync finished: ok=${res.ok}`);
      })().catch(() => {});
    }, 4000);
  };

  try {
    watcher = watch(fontsRoot, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const ext = path.extname(filename).toLowerCase();
      if (ALLOWED_FONT_EXTS.has(ext)) {
        scheduleSync();
      }
    });
    watcher.on("error", () => {});
  } catch {
    // Non-fatal if directory doesn't exist yet
  }

  return () => {
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}
