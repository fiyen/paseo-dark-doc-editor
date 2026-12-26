import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { type DocBlock, type PageBox, type RenderedPage, isHtmlExt, isImageExt } from "../shared/types";
import { readImageDimensions } from "./image-meta";
import { decodeXml } from "./ooxml";
import { extractPptxSlideElements } from "./pptx";

const execFileAsync = promisify(execFile);

const RENDER_CACHE_SCHEMA = "v2-native-el";
const CACHE_BASE = path.join(os.homedir(), ".cache", "dark-doc-editor");
const inflight = new Map<string, Promise<RenderedCacheResult>>();

export interface RenderedPageMeta {
  page: number;
  width: number;
  height: number;
  pngPath: string;
  boxes: PageBox[];
}

export interface RenderedCacheResult {
  pages: RenderedPageMeta[];
  pdfPath: string;
}

async function findBinary(candidates: readonly string[]): Promise<string | null> {
  for (const bin of candidates) {
    if (bin.includes("/")) {
      try {
        await access(bin);
        return bin;
      } catch {
        continue;
      }
    } else {
      try {
        const { stdout } = await execFileAsync("which", [bin], { timeout: 3000 });
        const found = stdout.trim();
        if (found) return found;
      } catch {
        continue;
      }
    }
  }
  return null;
}

let cachedLibreOfficeInfo: { available: boolean; path: string | null; version: string | null } | null = null;
let cachedChromePath: string | null | undefined;

export async function detectChrome(): Promise<string | null> {
  if (cachedChromePath !== undefined) return cachedChromePath;
  cachedChromePath = await findBinary([
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ]);
  return cachedChromePath;
}

export async function detectLibreOffice(): Promise<{ available: boolean; path: string | null; version: string | null }> {
  if (cachedLibreOfficeInfo?.available) return cachedLibreOfficeInfo;
  const bin = await findBinary(["/usr/local/bin/soffice", "/usr/bin/soffice", "soffice", "libreoffice"]);
  if (!bin) return { available: false, path: null, version: null };
  try {
    const { stdout } = await execFileAsync(bin, ["--version"], { timeout: 5000 });
    cachedLibreOfficeInfo = { available: true, path: bin, version: stdout.trim().split("\n")[0] ?? null };
    return cachedLibreOfficeInfo;
  } catch {
    cachedLibreOfficeInfo = { available: true, path: bin, version: null };
    return cachedLibreOfficeInfo;
  }
}

function normalizeMatchText(s: string): string {
  return s.replace(/\s+/g, "").toLowerCase();
}

function matchBlockForLine(lineText: string, blocks: readonly DocBlock[], pageNumber?: number): string | null {
  const normLine = normalizeMatchText(lineText);
  if (normLine.length < 2) return null;

  // For slide presentations (.pptx), prefer matching only blocks belonging to the current slide
  // (excluding speaker notes which are not rendered on the slide page).
  const hasSlides = blocks.some((b) => b.slideNumber !== undefined);
  const candidates =
    hasSlides && pageNumber !== undefined
      ? blocks.filter((b) => b.slideNumber === pageNumber && b.kind !== "slide_note")
      : blocks;

  let bestId: string | null = null;
  let bestScore = 0;

  for (const block of candidates) {
    const normBlock = normalizeMatchText(block.text);
    if (!normBlock) continue;
    if (normBlock === normLine) return block.id;
    if (normBlock.includes(normLine)) {
      const score = normLine.length / Math.max(normBlock.length, 1) + 0.5;
      if (score > bestScore) {
        bestScore = score;
        bestId = block.id;
      }
    } else if (normLine.includes(normBlock) && normBlock.length >= 4) {
      const score = normBlock.length / Math.max(normLine.length, 1) + 0.3;
      if (score > bestScore) {
        bestScore = score;
        bestId = block.id;
      }
    }
  }

  return bestScore >= 0.35 ? bestId : null;
}

function parseBboxXml(xml: string, blocks: readonly DocBlock[]): Array<{ width: number; height: number; boxes: PageBox[] }> {
  const pages: Array<{ width: number; height: number; boxes: PageBox[] }> = [];
  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/g;
  let pm: RegExpExecArray | null;
  let pageIdx = 0;

  while ((pm = pageRe.exec(xml)) !== null) {
    pageIdx += 1;
    const attrs = pm[1] ?? "";
    const inner = pm[2] ?? "";
    const widthMatch = /width="([\d.]+)"/.exec(attrs);
    const heightMatch = /height="([\d.]+)"/.exec(attrs);
    const pw = Number.parseFloat(widthMatch?.[1] ?? "595") || 595;
    const ph = Number.parseFloat(heightMatch?.[1] ?? "842") || 842;

    const boxes: PageBox[] = [];
    const lineRe = /<line\b([^>]*)>([\s\S]*?)<\/line>/g;
    let lm: RegExpExecArray | null;
    while ((lm = lineRe.exec(inner)) !== null) {
      const lAttrs = lm[1] ?? "";
      const lInner = lm[2] ?? "";
      const xMin = Number.parseFloat(/xMin="([\d.]+)"/.exec(lAttrs)?.[1] ?? "0");
      const yMin = Number.parseFloat(/yMin="([\d.]+)"/.exec(lAttrs)?.[1] ?? "0");
      const xMax = Number.parseFloat(/xMax="([\d.]+)"/.exec(lAttrs)?.[1] ?? "0");
      const yMax = Number.parseFloat(/yMax="([\d.]+)"/.exec(lAttrs)?.[1] ?? "0");

      const words: string[] = [];
      const wordRe = /<word\b[^>]*>([\s\S]*?)<\/word>/g;
      let wm: RegExpExecArray | null;
      while ((wm = wordRe.exec(lInner)) !== null) {
        words.push(decodeXml(wm[1] ?? ""));
      }
      const text = words.join(" ").trim();
      if (!text) continue;

      const x = Math.max(0, Math.min(1, xMin / pw));
      const y = Math.max(0, Math.min(1, yMin / ph));
      const w = Math.max(0.01, Math.min(1 - x, (xMax - xMin) / pw));
      const h = Math.max(0.008, Math.min(1 - y, (yMax - yMin) / ph));

      boxes.push({
        x,
        y,
        w,
        h,
        text,
        blockId: matchBlockForLine(text, blocks, pageIdx),
      });
    }

    pages.push({ width: pw, height: ph, boxes });
  }

  return pages;
}

/** Read only a previously rendered revision. Selection sends never start a document conversion. */
export async function cachedSelectionPages(absPath: string, version: string, dpi: number): Promise<RenderedPageMeta[]> {
  const dir = path.join(CACHE_BASE, renderKey(absPath, version, dpi));
  const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8")) as RenderedCacheResult;
  return meta.pages.filter(p => path.dirname(path.resolve(p.pngPath)) === dir && p.pngPath.endsWith(".png"));
}

function renderKey(absPath: string, version: string, dpi: number): string {
  return createHash("sha1")
    .update(`${RENDER_CACHE_SCHEMA}|${absPath}|${version}|${dpi}`)
    .digest("hex").slice(0, 20);
}

export async function renderDocumentPages(
  absPath: string,
  version: string,
  dpi: number,
  blocks: readonly DocBlock[] | (() => Promise<readonly DocBlock[]>),
): Promise<RenderedCacheResult> {
  const ext = path.extname(absPath).toLowerCase().replace(/^\./, "");
  // Native images: zero-latency direct serving without LibreOffice/Chrome conversion
  if (isImageExt(ext)) {
    const dims = await readImageDimensions(absPath, ext);
    return {
      pages: [
        {
          page: 1,
          width: dims.width,
          height: dims.height,
          pngPath: absPath,
          boxes: [],
        },
      ],
      pdfPath: "",
    };
  }

  const key = renderKey(absPath, version, dpi);
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = doRender(absPath, ext, key, dpi, blocks).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

async function doRender(
  absPath: string,
  ext: string,
  cacheKey: string,
  dpi: number,
  blocks: readonly DocBlock[] | (() => Promise<readonly DocBlock[]>),
): Promise<RenderedCacheResult> {
  const outDir = path.join(CACHE_BASE, cacheKey);
  const metaPath = path.join(outDir, "meta.json");

  // Reuse cache if valid
  try {
    const raw = await readFile(metaPath, "utf8");
    const cached = JSON.parse(raw) as RenderedCacheResult;
    if (cached.pages.length > 0) {
      await stat(cached.pages[0]!.pngPath);
      return cached;
    }
  } catch {
    // Render fresh
  }

  const pdftoppm = await findBinary(["/usr/bin/pdftoppm", "pdftoppm"]);
  if (!pdftoppm) {
    throw new Error("未检测到 pdftoppm (poppler-utils)，无法生成页面预览图。");
  }
  const pdftotext = await findBinary(["/usr/bin/pdftotext", "pdftotext"]);

  await mkdir(outDir, { recursive: true });
  let pdfPath = "";

  // Prefer Headless Chrome for HTML so modern CSS Grid/Flexbox/SVG/Canvas/JS charts render faithfully
  if (isHtmlExt(ext)) {
    const chrome = await detectChrome();
    if (chrome) {
      const targetPdf = path.join(outDir, "page-source.pdf");
      try {
        await execFileAsync(
          chrome,
          [
            "--headless=new",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            // Keep Chrome's sandbox and local file access policy enabled.
            "--no-first-run",
            "--disable-background-networking",
            "--window-size=1400,900",
            "--virtual-time-budget=3000",
            "--no-pdf-header-footer",
            "--print-to-pdf-no-header",
            `--print-to-pdf=${targetPdf}`,
            pathToFileURL(absPath).href,
          ],
          { timeout: 60_000, env: { ...process.env, HOME: os.homedir() } },
        );
        const stPdf = await stat(targetPdf);
        if (stPdf.size > 200) pdfPath = targetPdf;
      } catch {
        // Fall through to LibreOffice if Chrome PDF print fails
      }
    }
  }

  if (!pdfPath) {
    const lo = await detectLibreOffice();
    if (!lo.available || !lo.path) {
      throw new Error(
        isHtmlExt(ext)
          ? "未检测到 Chrome 或 LibreOffice，无法进行 HTML 分页渲染。"
          : "未检测到 LibreOffice (soffice)，无法进行本地分页渲染。请安装 LibreOffice 或启用 ONLYOFFICE 模式。",
      );
    }
    const loProfile = path.join(outDir, "lo-profile");
    await mkdir(loProfile, { recursive: true });

    await execFileAsync(
      lo.path,
      [
        "--headless",
        "--nologo",
        "--nodefault",
        "--nofirststartwizard",
        `-env:UserInstallation=file://${loProfile}`,
        "--convert-to",
        "pdf",
        "--outdir",
        outDir,
        absPath,
      ],
      {
        timeout: 90_000,
        env: { ...process.env, HOME: os.homedir() },
      },
    );

    const files = await readdir(outDir);
    const pdfFile = files.find((f) => f.toLowerCase().endsWith(".pdf"));
    if (!pdfFile) {
      throw new Error("LibreOffice 转换 PDF 失败，未生成输出文件。");
    }
    pdfPath = path.join(outDir, pdfFile);
  }

  const prefix = path.join(outDir, "page");
  await execFileAsync(pdftoppm, ["-png", "-r", String(dpi), pdfPath, prefix], { timeout: 90_000 });

  let parsedPages: Array<{ width: number; height: number; boxes: PageBox[] }> = [];
  if (pdftotext) {
    try {
      const { stdout } = await execFileAsync(pdftotext, ["-bbox-layout", pdfPath, "-"], {
        timeout: 30_000,
        maxBuffer: 25 * 1024 * 1024,
      });
      parsedPages = parseBboxXml(stdout, typeof blocks === "function" ? await blocks() : blocks);
    } catch {
      // Fall back to empty boxes if pdftotext fails
    }
  }

  const outFiles = (await readdir(outDir))
    .filter((f) => /^page-\d+\.png$/.test(f))
    .sort((a, b) => {
      const na = Number.parseInt(/page-(\d+)\.png/.exec(a)?.[1] ?? "0", 10);
      const nb = Number.parseInt(/page-(\d+)\.png/.exec(b)?.[1] ?? "0", 10);
      return na - nb;
    });

  let pptxElementsBySlide: Map<number, PageBox[]> | null = null;
  if (ext === "pptx") {
    try {
      pptxElementsBySlide = await extractPptxSlideElements(await readFile(absPath));
    } catch {
      pptxElementsBySlide = null;
    }
  }

  const pages: RenderedPageMeta[] = outFiles.map((file, idx) => {
    const pageNum = idx + 1;
    const info = parsedPages[idx];
    const pdfBoxes = info?.boxes ?? [];
    const nativeBoxes = pptxElementsBySlide?.get(pageNum) ?? [];
    let mergedBoxes: PageBox[] = pdfBoxes;
    if (nativeBoxes.length > 0) {
      // Enrich PDF text boxes with their enclosing OOXML shape identity & animation timing,
      // and append all native shapes/pictures/tables/charts so non-text visuals are also element-addressable.
      const enriched = pdfBoxes.map((pb) => {
        const cx = pb.x + pb.w / 2;
        const cy = pb.y + pb.h / 2;
        let container: PageBox | null = null;
        let containerArea = Number.POSITIVE_INFINITY;
        for (const nb of nativeBoxes) {
          if (cx >= nb.x - 0.01 && cx <= nb.x + nb.w + 0.01 && cy >= nb.y - 0.01 && cy <= nb.y + nb.h + 0.01) {
            const area = nb.w * nb.h;
            if (area < containerArea) {
              containerArea = area;
              container = nb;
            }
          }
        }
        if (!container) return pb;
        return {
          ...pb,
          blockId: pb.blockId ?? container.blockId,
          elementId: container.elementId,
          ...(container.elementName ? { elementName: container.elementName } : {}),
          ...(container.elementKind ? { elementKind: container.elementKind } : {}),
          ...(container.timingStep !== undefined ? { timingStep: container.timingStep } : {}),
          ...(container.timingEffect ? { timingEffect: container.timingEffect } : {}),
        };
      });
      mergedBoxes = [...enriched, ...nativeBoxes];
    }
    return {
      page: pageNum,
      width: info?.width ?? 595,
      height: info?.height ?? 842,
      pngPath: path.join(outDir, file),
      boxes: mergedBoxes,
    };
  });

  const result: RenderedCacheResult = { pages, pdfPath };
  await writeFile(metaPath, JSON.stringify(result), "utf8");
  return result;
}

export async function convertLegacyDocument(
  absPath: string,
  targetExt: "docx" | "pptx" = "docx",
): Promise<string> {
  const lo = await detectLibreOffice();
  if (!lo.available || !lo.path) {
    throw new Error("未检测到 LibreOffice (soffice)，无法转换旧版文档。");
  }
  const dir = path.dirname(absPath);
  const loProfile = path.join(CACHE_BASE, `conv-${process.pid}-${Date.now()}`);
  await mkdir(loProfile, { recursive: true });
  await execFileAsync(
    lo.path,
    [
      "--headless",
      "--nologo",
      "--nodefault",
      "--nofirststartwizard",
      `-env:UserInstallation=file://${loProfile}`,
      "--convert-to",
      targetExt,
      "--outdir",
      dir,
      absPath,
    ],
    { timeout: 90_000, env: { ...process.env, HOME: os.homedir() } },
  );
  const baseName = path.basename(absPath, path.extname(absPath));
  return path.join(dir, `${baseName}.${targetExt}`);
}

export async function convertLegacyDocToDocx(absPath: string): Promise<string> {
  return convertLegacyDocument(absPath, "docx");
}

export function attachPageUrls(
  pages: readonly RenderedPageMeta[],
  makeUrl: (pngPath: string) => string,
): RenderedPage[] {
  return pages.map((p) => ({
    page: p.page,
    width: p.width,
    height: p.height,
    imageUrl: makeUrl(p.pngPath),
    boxes: p.boxes,
  }));
}
