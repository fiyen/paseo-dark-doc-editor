import path from "node:path";
import JSZip from "jszip";
import type { DocBlock, NativeComment, PageBox } from "../shared/types";
import {
  type BlockPatch,
  type ParsedDocx,
  decodeXml,
  encodeXml,
  findTopLevelElements,
  getAttr,
  innerBounds,
} from "./ooxml";

interface PptxParagraphSpan {
  id: string;
  partPath: string;
  start: number;
  end: number;
  xml: string;
  kind: "heading" | "paragraph" | "table_cell" | "slide_note";
  slideNumber: number;
  level?: number;
  shapeIndex?: number;
  tableIndex?: number;
  rowIndex?: number;
  colIndex?: number;
  styleName?: string;
}

function normalizeZipTarget(basePartDir: string, target: string): string {
  const clean = target.trim().replace(/\\/g, "/");
  if (clean.startsWith("/")) return clean.replace(/^\/+/, "");
  return path.posix.normalize(path.posix.join(basePartDir, clean));
}

function parseRelsXml(relsXml: string | null, basePartDir: string): Array<{ id: string; type: string; target: string }> {
  if (!relsXml) return [];
  const out: Array<{ id: string; type: string; target: string }> = [];
  const re = /<Relationship\b[^>]*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(relsXml)) !== null) {
    const tag = m[0];
    const id = getAttr(tag, "Id");
    const type = getAttr(tag, "Type");
    const target = getAttr(tag, "Target");
    if (!id || !target) continue;
    out.push({ id, type, target: normalizeZipTarget(basePartDir, target) });
  }
  return out;
}

async function resolveOrderedSlidePaths(zip: JSZip): Promise<string[]> {
  const presXml = (await zip.file("ppt/presentation.xml")?.async("string")) ?? null;
  const presRelsXml = (await zip.file("ppt/_rels/presentation.xml.rels")?.async("string")) ?? null;
  const ordered: string[] = [];

  if (presXml && presRelsXml) {
    const rels = parseRelsXml(presRelsXml, "ppt");
    const byId = new Map(rels.map((r) => [r.id, r.target]));
    const sldIdRe = /<p:sldId\b[^>]*\/?>/g;
    let m: RegExpExecArray | null;
    while ((m = sldIdRe.exec(presXml)) !== null) {
      const rId = getAttr(m[0], "r:id");
      const target = rId ? byId.get(rId) : undefined;
      if (target && zip.file(target)) {
        ordered.push(target);
      }
    }
  }

  if (ordered.length > 0) return ordered;

  // Fallback: numeric sort of ppt/slides/slideN.xml
  return Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number.parseInt(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? "0", 10);
      const nb = Number.parseInt(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? "0", 10);
      return na - nb;
    });
}

/** Extract visible text from a DrawingML <a:p> paragraph element. */
export function extractDrawingParagraphText(pXml: string): string {
  let out = "";
  const tokenRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<m:t\b[^>]*>([\s\S]*?)<\/m:t>|<a:tab\b[^>]*\/>|<a:br\b[^>]*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) out += decodeXml(m[1]);
    else if (m[2] !== undefined) out += decodeXml(m[2]);
    else if (m[0].startsWith("<a:tab")) out += "\t";
    else out += "\n";
  }
  return out;
}

function detectShapeKind(spXml: string): { kind: "heading" | "paragraph"; level?: number; styleName?: string } {
  const phMatch = /<p:ph\b[^>]*\/?>/.exec(spXml);
  if (!phMatch) return { kind: "paragraph" };
  const phType = getAttr(phMatch[0], "type").toLowerCase();
  if (phType === "title" || phType === "ctrtitle") {
    return { kind: "heading", level: 1, styleName: phType };
  }
  if (phType === "subtitle") {
    return { kind: "heading", level: 2, styleName: phType };
  }
  return { kind: "paragraph", ...(phType ? { styleName: phType } : {}) };
}

function collectSlideSpans(
  slideXml: string,
  partPath: string,
  slideNumber: number,
): PptxParagraphSpan[] {
  const spTreeMatch = /<p:spTree\b[^>]*>/.exec(slideXml);
  const spTreeClose = slideXml.lastIndexOf("</p:spTree>");
  if (!spTreeMatch || spTreeClose < 0) return [];

  const spans: PptxParagraphSpan[] = [];
  let shapeIdx = 0;
  let tableIdx = 0;

  const walkContainer = (start: number, end: number) => {
    const children = findTopLevelElements(slideXml, start, end, ["p:sp", "p:grpSp", "p:graphicFrame"]);
    for (const node of children) {
      if (node.tag === "p:grpSp") {
        const [gStart, gEnd] = innerBounds(slideXml, node.start, node.end);
        walkContainer(gStart, gEnd);
        continue;
      }

      if (node.tag === "p:sp") {
        const spXml = slideXml.slice(node.start, node.end);
        const [spInnerStart, spInnerEnd] = innerBounds(slideXml, node.start, node.end);
        const txBodies = findTopLevelElements(slideXml, spInnerStart, spInnerEnd, ["p:txBody"]);
        if (txBodies.length === 0) continue;

        const curShapeIdx = shapeIdx;
        shapeIdx += 1;
        const { kind, level, styleName } = detectShapeKind(spXml);

        const [tbStart, tbEnd] = innerBounds(slideXml, txBodies[0]!.start, txBodies[0]!.end);
        const paraNodes = findTopLevelElements(slideXml, tbStart, tbEnd, ["a:p"]);
        paraNodes.forEach((pn, pIdx) => {
          const xml = slideXml.slice(pn.start, pn.end);
          const text = extractDrawingParagraphText(xml);
          const hasMath = /<a14:m\b|<m:oMath\b|<m:oMathPara\b/.test(xml);
          if (!text.trim() && !hasMath) return;
          spans.push({
            id: `s:${slideNumber}:sh:${curShapeIdx}:p:${pIdx}`,
            partPath,
            start: pn.start,
            end: pn.end,
            xml,
            kind,
            slideNumber,
            shapeIndex: curShapeIdx,
            ...(level !== undefined ? { level } : {}),
            ...(styleName ? { styleName } : {}),
          });
        });
        continue;
      }

      if (node.tag === "p:graphicFrame") {
        // Locate embedded <a:tbl> inside <a:graphic><a:graphicData>
        const tblRelIdx = slideXml.indexOf("<a:tbl", node.start);
        if (tblRelIdx < 0 || tblRelIdx >= node.end) continue;
        const tbls = findTopLevelElements(slideXml, tblRelIdx, node.end, ["a:tbl"]);
        if (tbls.length === 0) continue;

        const curTableIdx = tableIdx;
        tableIdx += 1;
        const [tblStart, tblEnd] = innerBounds(slideXml, tbls[0]!.start, tbls[0]!.end);
        const rows = findTopLevelElements(slideXml, tblStart, tblEnd, ["a:tr"]);
        rows.forEach((row, rIdx) => {
          const [trStart, trEnd] = innerBounds(slideXml, row.start, row.end);
          const cells = findTopLevelElements(slideXml, trStart, trEnd, ["a:tc"]);
          cells.forEach((cell, cIdx) => {
            const [tcStart, tcEnd] = innerBounds(slideXml, cell.start, cell.end);
            const txBodies = findTopLevelElements(slideXml, tcStart, tcEnd, ["a:txBody"]);
            if (txBodies.length === 0) return;
            const [tbStart, tbEnd] = innerBounds(slideXml, txBodies[0]!.start, txBodies[0]!.end);
            const paraNodes = findTopLevelElements(slideXml, tbStart, tbEnd, ["a:p"]);
            paraNodes.forEach((pn, pIdx) => {
              const xml = slideXml.slice(pn.start, pn.end);
              spans.push({
                id: `s:${slideNumber}:t:${curTableIdx}:r${rIdx}:c${cIdx}:p${pIdx}`,
                partPath,
                start: pn.start,
                end: pn.end,
                xml,
                kind: "table_cell",
                slideNumber,
                tableIndex: curTableIdx,
                rowIndex: rIdx,
                colIndex: cIdx,
              });
            });
          });
        });
      }
    }
  };

  walkContainer(spTreeMatch.index + spTreeMatch[0].length, spTreeClose);
  return spans;
}

function collectNotesSpans(
  notesXml: string,
  partPath: string,
  slideNumber: number,
): PptxParagraphSpan[] {
  const spTreeMatch = /<p:spTree\b[^>]*>/.exec(notesXml);
  const spTreeClose = notesXml.lastIndexOf("</p:spTree>");
  if (!spTreeMatch || spTreeClose < 0) return [];

  const spans: PptxParagraphSpan[] = [];
  const shapes = findTopLevelElements(notesXml, spTreeMatch.index + spTreeMatch[0].length, spTreeClose, ["p:sp"]);

  for (const sp of shapes) {
    const spXml = notesXml.slice(sp.start, sp.end);
    const phMatch = /<p:ph\b[^>]*\/?>/.exec(spXml);
    const phType = phMatch ? getAttr(phMatch[0], "type").toLowerCase() : "";
    // Skip slide thumbnail & slide-number placeholders; keep speaker notes body
    if (phType && phType !== "body") continue;

    const [spInnerStart, spInnerEnd] = innerBounds(notesXml, sp.start, sp.end);
    const txBodies = findTopLevelElements(notesXml, spInnerStart, spInnerEnd, ["p:txBody"]);
    if (txBodies.length === 0) continue;

    const [tbStart, tbEnd] = innerBounds(notesXml, txBodies[0]!.start, txBodies[0]!.end);
    const paraNodes = findTopLevelElements(notesXml, tbStart, tbEnd, ["a:p"]);
    paraNodes.forEach((pn, pIdx) => {
      const xml = notesXml.slice(pn.start, pn.end);
      const text = extractDrawingParagraphText(xml);
      if (!text.trim()) return;
      spans.push({
        id: `s:${slideNumber}:note:p:${pIdx}`,
        partPath,
        start: pn.start,
        end: pn.end,
        xml,
        kind: "slide_note",
        slideNumber,
        styleName: "notes",
      });
    });
  }

  return spans;
}

function parseCommentAuthorsXml(xml: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!xml) return map;
  const re = /<p:cmAuthor\b[^>]*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const id = getAttr(m[0], "id");
    const name = getAttr(m[0], "name");
    if (id) map.set(id, name);
  }
  return map;
}

function parseSlideCommentsXml(
  xml: string,
  slideNumber: number,
  authors: ReadonlyMap<string, string>,
  fallbackBlock: DocBlock | null,
): NativeComment[] {
  const out: NativeComment[] = [];
  const cmRe = /<p:cm\b([^>]*)>([\s\S]*?)<\/p:cm>/g;
  let m: RegExpExecArray | null;
  let autoIdx = 1;
  while ((m = cmRe.exec(xml)) !== null) {
    const attrs = m[1] ?? "";
    const inner = m[2] ?? "";
    const authorId = getAttr(attrs, "authorId");
    const date = getAttr(attrs, "dt");
    const idx = getAttr(attrs, "idx") || String(autoIdx++);
    const textMatch = /<p:text\b[^>]*>([\s\S]*?)<\/p:text>/.exec(inner);
    const text = decodeXml(textMatch?.[1] ?? "").trim();
    if (!text) continue;
    out.push({
      id: `s${slideNumber}-c${idx}`,
      author: authors.get(authorId) ?? "",
      date,
      text,
      quotedText: fallbackBlock?.text ?? "",
      blockId: fallbackBlock?.id ?? null,
      resolved: false,
    });
  }
  return out;
}

function buildDrawingRunsXml(newText: string, rPrXml: string): string {
  const lines = newText.split(/\r?\n/);
  const parts: string[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) parts.push(rPrXml ? `<a:br>${rPrXml}</a:br>` : "<a:br/>");
    if (line.length > 0 || lines.length === 1) {
      parts.push(`<a:r>${rPrXml}<a:t>${encodeXml(line)}</a:t></a:r>`);
    }
  });
  return parts.join("");
}

/**
 * Losslessly rewrite a single DrawingML <a:p> paragraph while preserving <a:pPr> (alignment,
 * bullets, line spacing), the first run's <a:rPr> (font, size, color, bold/italic),
 * <a:endParaRPr>, and any embedded math/field nodes.
 */
function rewriteDrawingParagraphXml(pXml: string, newText: string): string {
  const openMatch = /^<a:p\b[^>]*>/.exec(pXml);
  const closeIdx = pXml.lastIndexOf("</a:p>");
  if (!openMatch || closeIdx < 0) return pXml;

  const openTag = openMatch[0];
  const inner = pXml.slice(openTag.length, closeIdx);

  const pPrMatch = /<a:pPr\b[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/.exec(inner);
  const pPrXml = pPrMatch ? pPrMatch[0] : "";

  const endParaRPrMatch = /<a:endParaRPr\b[\s\S]*?<\/a:endParaRPr>|<a:endParaRPr\b[^>]*\/>/.exec(inner);
  const endParaRPrXml = endParaRPrMatch ? endParaRPrMatch[0] : "";

  // Preserve exact typography from the first text run's <a:rPr>
  let firstRPr = "";
  const runRe = /<a:r\b[^>]*>([\s\S]*?)<\/a:r>/g;
  let rm: RegExpExecArray | null;
  while ((rm = runRe.exec(inner)) !== null) {
    const runBody = rm[1] ?? "";
    if (/<a:t\b/.test(runBody)) {
      const rPr = /<a:rPr\b[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/.exec(runBody);
      if (rPr) firstRPr = rPr[0];
      break;
    }
  }

  // Preserve standalone DrawingML math blocks if any exist in the paragraph
  const mathBlocks =
    inner.match(/<a14:m\b[\s\S]*?<\/a14:m>|<m:oMathPara\b[\s\S]*?<\/m:oMathPara>|<m:oMath\b[\s\S]*?<\/m:oMath>/g) ??
    [];

  const textRuns = newText.length > 0 ? buildDrawingRunsXml(newText, firstRPr) : "";

  return [openTag, pPrXml, textRuns, ...mathBlocks, endParaRPrXml, "</a:p>"].join("");
}

async function collectAllPptxParts(zip: JSZip): Promise<{
  spans: PptxParagraphSpan[];
  partXmlMap: Map<string, string>;
  nativeComments: NativeComment[];
}> {
  const slidePaths = await resolveOrderedSlidePaths(zip);
  if (slidePaths.length === 0) {
    throw new Error("Invalid PPTX: no slides found under ppt/slides/");
  }

  const authorsXml = (await zip.file("ppt/commentAuthors.xml")?.async("string")) ?? null;
  const authors = parseCommentAuthorsXml(authorsXml);

  const spans: PptxParagraphSpan[] = [];
  const partXmlMap = new Map<string, string>();
  const nativeComments: NativeComment[] = [];

  for (let idx = 0; idx < slidePaths.length; idx++) {
    const slideNumber = idx + 1;
    const slidePath = slidePaths[idx]!;
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    const slideXml = await slideFile.async("string");
    partXmlMap.set(slidePath, slideXml);

    const slideSpans = collectSlideSpans(slideXml, slidePath, slideNumber);
    spans.push(...slideSpans);

    const firstSlideBlock: DocBlock | null =
      slideSpans.length > 0
        ? {
            id: slideSpans[0]!.id,
            kind: slideSpans[0]!.kind,
            slideNumber,
            text: extractDrawingParagraphText(slideSpans[0]!.xml),
            hasMath: false,
            hasImage: false,
          }
        : null;

    // Inspect slide relationships for speaker notes and native comments
    const slideDir = path.posix.dirname(slidePath);
    const slideBase = path.posix.basename(slidePath);
    const relsPath = path.posix.join(slideDir, "_rels", `${slideBase}.rels`);
    const relsXml = (await zip.file(relsPath)?.async("string")) ?? null;
    const rels = parseRelsXml(relsXml, slideDir);

    for (const rel of rels) {
      if (rel.type.endsWith("/notesSlide") || /notesSlides\/notesSlide\d+\.xml$/i.test(rel.target)) {
        const notesFile = zip.file(rel.target);
        if (notesFile) {
          const notesXml = await notesFile.async("string");
          partXmlMap.set(rel.target, notesXml);
          spans.push(...collectNotesSpans(notesXml, rel.target, slideNumber));
        }
      } else if (rel.type.endsWith("/comments") || /comments\/comment\d+\.xml$/i.test(rel.target)) {
        const cmFile = zip.file(rel.target);
        if (cmFile) {
          const cmXml = await cmFile.async("string");
          nativeComments.push(...parseSlideCommentsXml(cmXml, slideNumber, authors, firstSlideBlock));
        }
      }
    }
  }

  return { spans, partXmlMap, nativeComments };
}

/**
 * Fast lightweight PPTX badge inspection for directory listings & version polls:
 * only reads the ZIP central directory + comment XML parts, skipping all slide/notes/media XMLs.
 */
export async function inspectPptxBadges(
  buffer: Buffer,
): Promise<{ nativeComments: Array<{ id: string; text: string; resolved: boolean }>; trackedChangesCount: number }> {
  const zip = await JSZip.loadAsync(buffer);
  const commentPaths = Object.keys(zip.files).filter((name) => /^ppt\/comments\/comment\d+\.xml$/i.test(name));
  if (commentPaths.length === 0) {
    return { nativeComments: [], trackedChangesCount: 0 };
  }
  const authorsXml = (await zip.file("ppt/commentAuthors.xml")?.async("string")) ?? null;
  const authors = parseCommentAuthorsXml(authorsXml);
  const nativeComments: Array<{ id: string; text: string; resolved: boolean }> = [];
  for (const cmPath of commentPaths) {
    const slideNum = Number.parseInt(/comment(\d+)\.xml$/i.exec(cmPath)?.[1] ?? "1", 10) || 1;
    const cmXml = await zip.file(cmPath)?.async("string");
    if (!cmXml) continue;
    for (const c of parseSlideCommentsXml(cmXml, slideNum, authors, null)) {
      nativeComments.push({ id: c.id, text: c.text, resolved: c.resolved });
    }
  }
  return { nativeComments, trackedChangesCount: 0 };
}

export async function parsePptxBuffer(buffer: Buffer): Promise<ParsedDocx> {
  const zip = await JSZip.loadAsync(buffer);
  const { spans, nativeComments } = await collectAllPptxParts(zip);

  const blocks: DocBlock[] = spans.map((span) => ({
    id: span.id,
    kind: span.kind,
    slideNumber: span.slideNumber,
    ...(span.level !== undefined ? { level: span.level } : {}),
    ...(span.shapeIndex !== undefined ? { shapeIndex: span.shapeIndex } : {}),
    ...(span.tableIndex !== undefined ? { tableIndex: span.tableIndex } : {}),
    ...(span.rowIndex !== undefined ? { rowIndex: span.rowIndex } : {}),
    ...(span.colIndex !== undefined ? { colIndex: span.colIndex } : {}),
    text: extractDrawingParagraphText(span.xml),
    hasMath: /<a14:m\b|<m:oMath\b|<m:oMathPara\b/.test(span.xml),
    hasImage: /<a:blip\b|<p:pic\b/.test(span.xml),
    ...(span.styleName ? { styleName: span.styleName } : {}),
  }));

  return { blocks, nativeComments, trackedChanges: [] };
}

export async function patchPptxBuffer(
  buffer: Buffer,
  patches: readonly BlockPatch[],
): Promise<{ buffer: Buffer; applied: Array<{ blockId: string; before: string; after: string }> }> {
  if (patches.length === 0) {
    return { buffer, applied: [] };
  }
  const zip = await JSZip.loadAsync(buffer);
  const { spans, partXmlMap } = await collectAllPptxParts(zip);
  const byId = new Map(spans.map((s) => [s.id, s]));

  // Group replacements by XML part path so multi-slide patches apply cleanly
  const byPart = new Map<string, Array<{ span: PptxParagraphSpan; newText: string; before: string }>>();
  for (const patch of patches) {
    const span = byId.get(patch.blockId);
    if (!span) {
      throw new Error(`Slide block not found: ${patch.blockId}`);
    }
    const before = extractDrawingParagraphText(span.xml);
    const list = byPart.get(span.partPath) ?? [];
    list.push({ span, newText: patch.newText, before });
    byPart.set(span.partPath, list);
  }

  const applied: Array<{ blockId: string; before: string; after: string }> = [];

  for (const [partPath, reps] of byPart) {
    const origXml = partXmlMap.get(partPath);
    if (!origXml) continue;
    reps.sort((a, b) => b.span.start - a.span.start);
    let updatedXml = origXml;
    const partApplied: Array<{ blockId: string; before: string; after: string }> = [];
    for (const rep of reps) {
      const nextP = rewriteDrawingParagraphXml(rep.span.xml, rep.newText);
      updatedXml = updatedXml.slice(0, rep.span.start) + nextP + updatedXml.slice(rep.span.end);
      partApplied.push({ blockId: rep.span.id, before: rep.before, after: rep.newText });
    }
    partApplied.reverse();
    applied.push(...partApplied);
    zip.file(partPath, updatedXml);
  }

  const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { buffer: out, applied };
}

interface SlideTimingInfo {
  timingStep: number;
  timingEffect?: "entrance" | "emphasis" | "exit" | "path";
}

interface GroupTransform {
  offX: number;
  offY: number;
  extCx: number;
  extCy: number;
  chOffX: number;
  chOffY: number;
  chExtCx: number;
  chExtCy: number;
}

interface XfrmRect {
  offX: number;
  offY: number;
  extCx: number;
  extCy: number;
  chOffX?: number;
  chOffY?: number;
  chExtCx?: number;
  chExtCy?: number;
}

interface PlaceholderMap {
  byIdx: Map<string, XfrmRect>;
  byType: Map<string, XfrmRect>;
}

function parseXfrmRect(xml: string): XfrmRect | null {
  const xfrmMatch = /<(?:a|p):xfrm\b[^>]*>([\s\S]*?)<\/(?:a|p):xfrm>/.exec(xml);
  if (!xfrmMatch) return null;
  const body = xfrmMatch[1] ?? "";
  const offM = /<a:off\b[^>]*\/?>/.exec(body);
  const extM = /<a:ext\b[^>]*\/?>/.exec(body);
  if (!offM || !extM) return null;
  const offX = Number(getAttr(offM[0], "x"));
  const offY = Number(getAttr(offM[0], "y"));
  const extCx = Number(getAttr(extM[0], "cx"));
  const extCy = Number(getAttr(extM[0], "cy"));
  if (!Number.isFinite(offX) || !Number.isFinite(offY) || !Number.isFinite(extCx) || !Number.isFinite(extCy) || extCx <= 0 || extCy <= 0) {
    return null;
  }
  const chOffM = /<a:chOff\b[^>]*\/?>/.exec(body);
  const chExtM = /<a:chExt\b[^>]*\/?>/.exec(body);
  if (chOffM && chExtM) {
    const chOffX = Number(getAttr(chOffM[0], "x"));
    const chOffY = Number(getAttr(chOffM[0], "y"));
    const chExtCx = Number(getAttr(chExtM[0], "cx"));
    const chExtCy = Number(getAttr(chExtM[0], "cy"));
    if (Number.isFinite(chOffX) && Number.isFinite(chOffY) && Number.isFinite(chExtCx) && Number.isFinite(chExtCy) && chExtCx > 0 && chExtCy > 0) {
      return { offX, offY, extCx, extCy, chOffX, chOffY, chExtCx, chExtCy };
    }
  }
  return { offX, offY, extCx, extCy };
}

function parsePlaceholderXfrms(xml: string | null): PlaceholderMap {
  const byIdx = new Map<string, XfrmRect>();
  const byType = new Map<string, XfrmRect>();
  if (!xml) return { byIdx, byType };
  const spTreeMatch = /<p:spTree\b[^>]*>/.exec(xml);
  const spTreeClose = xml.lastIndexOf("</p:spTree>");
  if (!spTreeMatch || spTreeClose < 0) return { byIdx, byType };

  const shapes = findTopLevelElements(xml, spTreeMatch.index + spTreeMatch[0].length, spTreeClose, ["p:sp"]);
  for (const sp of shapes) {
    const spXml = xml.slice(sp.start, sp.end);
    const phMatch = /<p:ph\b[^>]*\/?>/.exec(spXml);
    if (!phMatch) continue;
    const [spInStart, spInEnd] = innerBounds(xml, sp.start, sp.end);
    const spPrs = findTopLevelElements(xml, spInStart, spInEnd, ["p:spPr"]);
    const xf = spPrs.length > 0 ? parseXfrmRect(xml.slice(spPrs[0]!.start, spPrs[0]!.end)) : null;
    if (!xf) continue;
    const phType = getAttr(phMatch[0], "type").toLowerCase();
    const phIdx = getAttr(phMatch[0], "idx").trim();
    if (phIdx && !byIdx.has(phIdx)) byIdx.set(phIdx, xf);
    const normType = phType || "body";
    if (!byType.has(normType)) byType.set(normType, xf);
  }
  return { byIdx, byType };
}

function resolveInheritedPlaceholderXfrm(
  spXml: string,
  layoutPh: PlaceholderMap | null,
  masterPh: PlaceholderMap | null,
): XfrmRect | null {
  const phMatch = /<p:ph\b[^>]*\/?>/.exec(spXml);
  if (!phMatch) return null;
  const phType = getAttr(phMatch[0], "type").toLowerCase();
  const phIdx = getAttr(phMatch[0], "idx").trim();
  const lookup = (map: PlaceholderMap | null, mapToMaster: boolean): XfrmRect | null => {
    if (!map) return null;
    if (phIdx && map.byIdx.has(phIdx)) return map.byIdx.get(phIdx)!;
    if (phType && map.byType.has(phType)) return map.byType.get(phType)!;
    if (mapToMaster) {
      const mType =
        phType === "ctrtitle" ? "title" : phType === "subtitle" || !phType ? "body" : phType;
      if (map.byType.has(mType)) return map.byType.get(mType)!;
    } else if (!phType && map.byType.has("body")) {
      return map.byType.get("body")!;
    }
    return null;
  };
  return lookup(layoutPh, false) ?? lookup(masterPh, true);
}

function mapEmuRectToSlide(
  offX: number,
  offY: number,
  extCx: number,
  extCy: number,
  groupStack: readonly GroupTransform[],
  slideCx: number,
  slideCy: number,
): { x: number; y: number; w: number; h: number } | null {
  let x = offX;
  let y = offY;
  let w = extCx;
  let h = extCy;
  for (let i = groupStack.length - 1; i >= 0; i--) {
    const g = groupStack[i]!;
    const sx = g.extCx / g.chExtCx;
    const sy = g.extCy / g.chExtCy;
    x = g.offX + (x - g.chOffX) * sx;
    y = g.offY + (y - g.chOffY) * sy;
    w = w * sx;
    h = h * sy;
  }
  const nx1 = Math.max(0, Math.min(1, x / slideCx));
  const ny1 = Math.max(0, Math.min(1, y / slideCy));
  const nx2 = Math.max(0, Math.min(1, (x + w) / slideCx));
  const ny2 = Math.max(0, Math.min(1, (y + h) / slideCy));
  const nw = nx2 - nx1;
  const nh = ny2 - ny1;
  if (nw < 0.008 || nh < 0.008) return null;
  return { x: nx1, y: ny1, w: nw, h: nh };
}

function mapPresetClass(raw: string): SlideTimingInfo["timingEffect"] {
  const low = raw.toLowerCase();
  if (low === "entr") return "entrance";
  if (low === "emph") return "emphasis";
  if (low === "exit") return "exit";
  if (low === "path") return "path";
  return undefined;
}

/**
 * Parse standard OOXML `<p:timing>` click sequences and map each target `<p:spTgt spid="..."/>`
 * to its 1-based animation click step and effect class (`entrance` / `emphasis` / `exit` / `path`).
 */
export function parseSlideTimingMap(slideXml: string): Map<string, SlideTimingInfo> {
  const map = new Map<string, SlideTimingInfo>();
  const timingMatch = /<p:timing\b[^>]*>([\s\S]*?)<\/p:timing>/.exec(slideXml);
  if (!timingMatch) return map;
  const body = timingMatch[1] ?? "";
  const tokenRe = /<p:cTn\b[^>]*>|<\/p:cTn>|<p:spTgt\b[^>]*\/?>/g;
  const effectStack: Array<SlideTimingInfo["timingEffect"]> = [];
  let clickStep = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(body)) !== null) {
    const tok = m[0];
    if (tok === "</p:cTn>") {
      effectStack.pop();
      continue;
    }
    if (tok.startsWith("<p:cTn")) {
      const nodeType = getAttr(tok, "nodeType");
      if (nodeType === "clickEffect") clickStep += 1;
      const ownEff = mapPresetClass(getAttr(tok, "presetClass"));
      const inherited = ownEff ?? effectStack[effectStack.length - 1];
      if (!tok.endsWith("/>")) {
        effectStack.push(inherited);
      }
      continue;
    }
    if (tok.startsWith("<p:spTgt")) {
      const spid = getAttr(tok, "spid").trim();
      if (!spid || map.has(spid)) continue;
      const eff = effectStack[effectStack.length - 1];
      map.set(spid, {
        timingStep: Math.max(1, clickStep),
        ...(eff ? { timingEffect: eff } : {}),
      });
    }
  }
  return map;
}

/**
 * Extract native OOXML visual element boxes (shapes, text boxes, pictures, tables, charts, grouped shapes)
 * with permanent `sld:<slideId>/sp:<shapeId>` identity, normalized slide geometry, linked `blockId`,
 * and `<p:timing>` animation click step.
 */
export async function extractPptxSlideElements(buffer: Buffer): Promise<Map<number, PageBox[]>> {
  const zip = await JSZip.loadAsync(buffer);
  const presXml = (await zip.file("ppt/presentation.xml")?.async("string")) ?? null;
  const presRelsXml = (await zip.file("ppt/_rels/presentation.xml.rels")?.async("string")) ?? null;

  // Slide size in EMU (default standard widescreen 16:9 if omitted)
  let slideCx = 12_192_000;
  let slideCy = 6_858_000;
  if (presXml) {
    const szMatch = /<p:sldSz\b[^>]*\/?>/.exec(presXml);
    if (szMatch) {
      const cx = Number(getAttr(szMatch[0], "cx"));
      const cy = Number(getAttr(szMatch[0], "cy"));
      if (Number.isFinite(cx) && cx > 0 && Number.isFinite(cy) && cy > 0) {
        slideCx = cx;
        slideCy = cy;
      }
    }
  }

  const orderedSlides: Array<{ slidePath: string; slideId: string }> = [];
  if (presXml && presRelsXml) {
    const rels = parseRelsXml(presRelsXml, "ppt");
    const byId = new Map(rels.map((r) => [r.id, r.target]));
    const sldIdRe = /<p:sldId\b[^>]*\/?>/g;
    let m: RegExpExecArray | null;
    while ((m = sldIdRe.exec(presXml)) !== null) {
      const rId = getAttr(m[0], "r:id");
      const sldId = getAttr(m[0], "id") || String(orderedSlides.length + 1);
      const target = rId ? byId.get(rId) : undefined;
      if (target && zip.file(target)) {
        orderedSlides.push({ slidePath: target, slideId: sldId });
      }
    }
  }
  if (orderedSlides.length === 0) {
    const fallbackPaths = await resolveOrderedSlidePaths(zip);
    fallbackPaths.forEach((p, idx) => orderedSlides.push({ slidePath: p, slideId: String(idx + 1) }));
  }

  const result = new Map<number, PageBox[]>();
  const layoutPhCache = new Map<string, PlaceholderMap>();
  const layoutMasterPathCache = new Map<string, string | null>();
  const masterPhCache = new Map<string, PlaceholderMap>();

  const loadLayoutAndMasterPlaceholders = async (
    slidePath: string,
  ): Promise<{ layoutPh: PlaceholderMap | null; masterPh: PlaceholderMap | null }> => {
    const sDir = path.posix.dirname(slidePath);
    const sBase = path.posix.basename(slidePath);
    const sRelsXml = (await zip.file(path.posix.join(sDir, "_rels", `${sBase}.rels`))?.async("string")) ?? null;
    const sRels = parseRelsXml(sRelsXml, sDir);
    const layoutRel = sRels.find(
      (r) => r.type.endsWith("/slideLayout") || /slideLayouts\/slideLayout\d+\.xml$/i.test(r.target),
    );
    if (!layoutRel) return { layoutPh: null, masterPh: null };

    const layoutPath = layoutRel.target;
    let layoutPh = layoutPhCache.get(layoutPath) ?? null;
    if (!layoutPh) {
      const lXml = (await zip.file(layoutPath)?.async("string")) ?? null;
      layoutPh = parsePlaceholderXfrms(lXml);
      layoutPhCache.set(layoutPath, layoutPh);
    }

    let masterPath = layoutMasterPathCache.get(layoutPath);
    if (masterPath === undefined) {
      const lDir = path.posix.dirname(layoutPath);
      const lBase = path.posix.basename(layoutPath);
      const lRelsXml = (await zip.file(path.posix.join(lDir, "_rels", `${lBase}.rels`))?.async("string")) ?? null;
      const lRels = parseRelsXml(lRelsXml, lDir);
      const mRel = lRels.find(
        (r) => r.type.endsWith("/slideMaster") || /slideMasters\/slideMaster\d+\.xml$/i.test(r.target),
      );
      masterPath = mRel?.target ?? null;
      layoutMasterPathCache.set(layoutPath, masterPath);
    }

    let masterPh: PlaceholderMap | null = null;
    if (masterPath) {
      masterPh = masterPhCache.get(masterPath) ?? null;
      if (!masterPh) {
        const mXml = (await zip.file(masterPath)?.async("string")) ?? null;
        masterPh = parsePlaceholderXfrms(mXml);
        masterPhCache.set(masterPath, masterPh);
      }
    }

    return { layoutPh, masterPh };
  };

  for (let idx = 0; idx < orderedSlides.length; idx++) {
    const slideNumber = idx + 1;
    const { slidePath, slideId } = orderedSlides[idx]!;
    const slideXml = await zip.file(slidePath)?.async("string");
    if (!slideXml) continue;

    const spTreeMatch = /<p:spTree\b[^>]*>/.exec(slideXml);
    const spTreeClose = slideXml.lastIndexOf("</p:spTree>");
    if (!spTreeMatch || spTreeClose < 0) continue;

    const { layoutPh, masterPh } = await loadLayoutAndMasterPlaceholders(slidePath);
    const timingMap = parseSlideTimingMap(slideXml);
    const boxes: PageBox[] = [];
    let shapeIdx = 0;
    let tableIdx = 0;

    const walk = (start: number, end: number, groupStack: GroupTransform[]) => {
      const children = findTopLevelElements(slideXml, start, end, ["p:sp", "p:pic", "p:grpSp", "p:graphicFrame"]);
      for (const node of children) {
        if (node.tag === "p:grpSp") {
          const [gStart, gEnd] = innerBounds(slideXml, node.start, node.end);
          const grpPrs = findTopLevelElements(slideXml, gStart, gEnd, ["p:grpSpPr"]);
          let pushed = false;
          if (grpPrs.length > 0) {
            const grpPrXml = slideXml.slice(grpPrs[0]!.start, grpPrs[0]!.end);
            const xf = parseXfrmRect(grpPrXml);
            if (xf && xf.chOffX !== undefined && xf.chOffY !== undefined && xf.chExtCx && xf.chExtCy) {
              groupStack.push({
                offX: xf.offX,
                offY: xf.offY,
                extCx: xf.extCx,
                extCy: xf.extCy,
                chOffX: xf.chOffX,
                chOffY: xf.chOffY,
                chExtCx: xf.chExtCx,
                chExtCy: xf.chExtCy,
              });
              pushed = true;
            }
          }
          walk(gStart, gEnd, groupStack);
          if (pushed) groupStack.pop();
          continue;
        }

        const nodeXml = slideXml.slice(node.start, node.end);
        const cNvPrM = /<p:cNvPr\b[^>]*\/?>/.exec(nodeXml);
        const spid = cNvPrM ? getAttr(cNvPrM[0], "id").trim() : "";
        const spName = cNvPrM ? decodeXml(getAttr(cNvPrM[0], "name")).trim() : "";

        if (node.tag === "p:sp") {
          const [spInnerStart, spInnerEnd] = innerBounds(slideXml, node.start, node.end);
          const txBodies = findTopLevelElements(slideXml, spInnerStart, spInnerEnd, ["p:txBody"]);
          let primaryBlockId: string | null = null;
          const textParts: string[] = [];
          if (txBodies.length > 0) {
            const curShapeIdx = shapeIdx;
            shapeIdx += 1;
            const [tbStart, tbEnd] = innerBounds(slideXml, txBodies[0]!.start, txBodies[0]!.end);
            const paraNodes = findTopLevelElements(slideXml, tbStart, tbEnd, ["a:p"]);
            paraNodes.forEach((pn, pIdx) => {
              const pXml = slideXml.slice(pn.start, pn.end);
              const txt = extractDrawingParagraphText(pXml).trim();
              const hasMath = /<a14:m\b|<m:oMath\b|<m:oMathPara\b/.test(pXml);
              if (!txt && !hasMath) return;
              if (!primaryBlockId) primaryBlockId = `s:${slideNumber}:sh:${curShapeIdx}:p:${pIdx}`;
              if (txt) textParts.push(txt);
            });
          }
          const spPrs = findTopLevelElements(slideXml, spInnerStart, spInnerEnd, ["p:spPr"]);
          const localXf = spPrs.length > 0 ? parseXfrmRect(slideXml.slice(spPrs[0]!.start, spPrs[0]!.end)) : null;
          const xf = localXf ?? resolveInheritedPlaceholderXfrm(nodeXml, layoutPh, masterPh);
          if (!xf || !spid) continue;
          const norm = mapEmuRectToSlide(xf.offX, xf.offY, xf.extCx, xf.extCy, groupStack, slideCx, slideCy);
          if (!norm) continue;
          const timing = timingMap.get(spid);
          boxes.push({
            ...norm,
            text: textParts.join(" ").slice(0, 260),
            blockId: primaryBlockId,
            elementId: `sld:${slideId}/sp:${spid}`,
            ...(spName ? { elementName: spName.slice(0, 160) } : {}),
            elementKind: "shape",
            ...(timing ? { timingStep: timing.timingStep, ...(timing.timingEffect ? { timingEffect: timing.timingEffect } : {}) } : {}),
          });
          continue;
        }

        if (node.tag === "p:pic") {
          const [picStart, picEnd] = innerBounds(slideXml, node.start, node.end);
          const spPrs = findTopLevelElements(slideXml, picStart, picEnd, ["p:spPr"]);
          const xf = spPrs.length > 0 ? parseXfrmRect(slideXml.slice(spPrs[0]!.start, spPrs[0]!.end)) : null;
          if (!xf || !spid) continue;
          const norm = mapEmuRectToSlide(xf.offX, xf.offY, xf.extCx, xf.extCy, groupStack, slideCx, slideCy);
          if (!norm) continue;
          const timing = timingMap.get(spid);
          boxes.push({
            ...norm,
            text: spName.slice(0, 200),
            blockId: null,
            elementId: `sld:${slideId}/sp:${spid}`,
            ...(spName ? { elementName: spName.slice(0, 160) } : {}),
            elementKind: "picture",
            ...(timing ? { timingStep: timing.timingStep, ...(timing.timingEffect ? { timingEffect: timing.timingEffect } : {}) } : {}),
          });
          continue;
        }

        if (node.tag === "p:graphicFrame") {
          const tblRelIdx = slideXml.indexOf("<a:tbl", node.start);
          const hasTbl = tblRelIdx >= 0 && tblRelIdx < node.end;
          let primaryBlockId: string | null = null;
          const textParts: string[] = [];
          if (hasTbl) {
            const tbls = findTopLevelElements(slideXml, tblRelIdx, node.end, ["a:tbl"]);
            if (tbls.length > 0) {
              const curTableIdx = tableIdx;
              tableIdx += 1;
              const [tblStart, tblEnd] = innerBounds(slideXml, tbls[0]!.start, tbls[0]!.end);
              const rows = findTopLevelElements(slideXml, tblStart, tblEnd, ["a:tr"]);
              rows.forEach((row, rIdx) => {
                const [trStart, trEnd] = innerBounds(slideXml, row.start, row.end);
                const cells = findTopLevelElements(slideXml, trStart, trEnd, ["a:tc"]);
                cells.forEach((cell, cIdx) => {
                  const [tcStart, tcEnd] = innerBounds(slideXml, cell.start, cell.end);
                  const txBodies = findTopLevelElements(slideXml, tcStart, tcEnd, ["a:txBody"]);
                  if (txBodies.length === 0) return;
                  const [tbStart, tbEnd] = innerBounds(slideXml, txBodies[0]!.start, txBodies[0]!.end);
                  const paraNodes = findTopLevelElements(slideXml, tbStart, tbEnd, ["a:p"]);
                  paraNodes.forEach((pn, pIdx) => {
                    if (!primaryBlockId) primaryBlockId = `s:${slideNumber}:t:${curTableIdx}:r${rIdx}:c${cIdx}:p${pIdx}`;
                    const txt = extractDrawingParagraphText(slideXml.slice(pn.start, pn.end)).trim();
                    if (txt && textParts.length < 12) textParts.push(txt);
                  });
                });
              });
            }
          }
          const xf = parseXfrmRect(nodeXml);
          if (!xf || !spid) continue;
          const norm = mapEmuRectToSlide(xf.offX, xf.offY, xf.extCx, xf.extCy, groupStack, slideCx, slideCy);
          if (!norm) continue;
          const isChart = /\/chart\b|<c:chart\b/i.test(nodeXml);
          const timing = timingMap.get(spid);
          boxes.push({
            ...norm,
            text: (textParts.join(" ") || spName).slice(0, 260),
            blockId: primaryBlockId,
            elementId: `sld:${slideId}/sp:${spid}`,
            ...(spName ? { elementName: spName.slice(0, 160) } : {}),
            elementKind: hasTbl ? "table" : isChart ? "chart" : "shape",
            ...(timing ? { timingStep: timing.timingStep, ...(timing.timingEffect ? { timingEffect: timing.timingEffect } : {}) } : {}),
          });
        }
      }
    };

    walk(spTreeMatch.index + spTreeMatch[0].length, spTreeClose, []);
    result.set(slideNumber, boxes);
  }

  return result;
}
