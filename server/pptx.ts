import path from "node:path";
import JSZip from "jszip";
import type { DocBlock, NativeComment } from "../shared/types";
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
