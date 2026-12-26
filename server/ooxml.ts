import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { type DocBlock, type DocExt, type NativeComment, type TrackedChange, type UserEditRecord, isHtmlExt } from "../shared/types";
import { parseHtmlBuffer, patchHtmlBuffer } from "./html";
import { inspectPptxBadges, parsePptxBuffer, patchPptxBuffer } from "./pptx";

export interface ParsedDocx {
  reviewTextByBlock?: Map<string, string>;
  blocks: DocBlock[];
  nativeComments: NativeComment[];
  trackedChanges: TrackedChange[];
}

export interface OoxmlBadgeSummary {
  nativeComments: Array<{ id: string; text: string; resolved: boolean }>;
  trackedChangesCount: number;
}

interface ParagraphSpan {
  id: string;
  start: number;
  end: number;
  xml: string;
  kind: "heading" | "paragraph" | "table_cell";
  level?: number;
  tableIndex?: number;
  rowIndex?: number;
  colIndex?: number;
}

const XML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

export function decodeXml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (match) => {
    if (match in XML_ENTITY_MAP) return XML_ENTITY_MAP[match]!;
    if (match.startsWith("&#x") || match.startsWith("&#X")) {
      const code = Number.parseInt(match.slice(3, -1), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (match.startsWith("&#")) {
      const code = Number.parseInt(match.slice(2, -1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

export function encodeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function getAttr(tag: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  return decodeXml(m?.[1] ?? m?.[2] ?? "");
}

/** Find balanced direct children with a given tag name inside an XML slice. */
export function findTopLevelElements(
  xml: string,
  baseStart: number,
  baseEnd: number,
  tagNames: readonly string[],
): Array<{ tag: string; start: number; end: number }> {
  const results: Array<{ tag: string; start: number; end: number }> = [];
  const wanted = new Set(tagNames);
  let pos = baseStart;

  while (pos < baseEnd) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0 || lt >= baseEnd) break;

    if (xml.startsWith("<!--", lt)) {
      const endComment = xml.indexOf("-->", lt + 4);
      pos = endComment < 0 ? baseEnd : endComment + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const endPi = xml.indexOf("?>", lt + 2);
      pos = endPi < 0 ? baseEnd : endPi + 2;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const endCd = xml.indexOf("]]>", lt + 9);
      pos = endCd < 0 ? baseEnd : endCd + 3;
      continue;
    }

    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0 || gt >= baseEnd) break;

    if (xml[lt + 1] === "/") {
      pos = gt + 1;
      continue;
    }

    const header = xml.slice(lt + 1, gt);
    const selfClosing = header.endsWith("/");
    const nameMatch = /^([^\s/>]+)/.exec(header);
    const tag = nameMatch?.[1] ?? "";

    if (!wanted.has(tag)) {
      pos = gt + 1;
      continue;
    }

    if (selfClosing) {
      results.push({ tag, start: lt, end: gt + 1 });
      pos = gt + 1;
      continue;
    }

    // Walk forward until matching close tag at depth 0
    let depth = 1;
    let scan = gt + 1;
    const openPrefix = `<${tag}`;
    const closeToken = `</${tag}`;

    while (scan < baseEnd && depth > 0) {
      const nextLt = xml.indexOf("<", scan);
      if (nextLt < 0 || nextLt >= baseEnd) {
        scan = baseEnd;
        break;
      }
      if (xml.startsWith("<!--", nextLt)) {
        const ec = xml.indexOf("-->", nextLt + 4);
        scan = ec < 0 ? baseEnd : ec + 3;
        continue;
      }
      const nextGt = xml.indexOf(">", nextLt + 1);
      if (nextGt < 0 || nextGt >= baseEnd) {
        scan = baseEnd;
        break;
      }
      if (xml.startsWith(closeToken, nextLt)) {
        const after = xml[nextLt + closeToken.length];
        if (after === ">" || after === " " || after === "\t" || after === "\n" || after === "\r") {
          depth -= 1;
          scan = nextGt + 1;
          if (depth === 0) {
            results.push({ tag, start: lt, end: nextGt + 1 });
            pos = nextGt + 1;
            break;
          }
          continue;
        }
      } else if (xml.startsWith(openPrefix, nextLt)) {
        const after = xml[nextLt + openPrefix.length];
        if (after === ">" || after === " " || after === "/" || after === "\t" || after === "\n" || after === "\r") {
          const isSelf = xml[nextGt - 1] === "/";
          if (!isSelf) depth += 1;
        }
      }
      scan = nextGt + 1;
    }

    if (depth > 0) {
      pos = gt + 1;
    }
  }

  return results;
}

export function innerBounds(xml: string, start: number, end: number): [number, number] {
  const openGt = xml.indexOf(">", start);
  const closeLt = xml.lastIndexOf("<", end - 1);
  if (openGt < 0 || closeLt <= openGt) return [end, end];
  return [openGt + 1, closeLt];
}

function collectParagraphSpans(documentXml: string): ParagraphSpan[] {
  const bodyMatch = /<w:body\b[^>]*>/.exec(documentXml);
  const bodyClose = documentXml.lastIndexOf("</w:body>");
  if (!bodyMatch || bodyClose < 0) return [];

  const bodyStart = bodyMatch.index + bodyMatch[0].length;
  const bodyEnd = bodyClose;
  const topNodes = findTopLevelElements(documentXml, bodyStart, bodyEnd, ["w:p", "w:tbl"]);

  const spans: ParagraphSpan[] = [];
  let pIndex = 0;
  let tIndex = 0;

  for (const node of topNodes) {
    if (node.tag === "w:p") {
      const xml = documentXml.slice(node.start, node.end);
      const { kind, level } = detectParagraphKind(xml);
      spans.push({
        id: `p:${pIndex}`,
        start: node.start,
        end: node.end,
        xml,
        kind,
        ...(level !== undefined ? { level } : {}),
      });
      pIndex += 1;
    } else if (node.tag === "w:tbl") {
      const [tblInnerStart, tblInnerEnd] = innerBounds(documentXml, node.start, node.end);
      const rows = findTopLevelElements(documentXml, tblInnerStart, tblInnerEnd, ["w:tr"]);
      rows.forEach((row, rIdx) => {
        const [trInnerStart, trInnerEnd] = innerBounds(documentXml, row.start, row.end);
        const cells = findTopLevelElements(documentXml, trInnerStart, trInnerEnd, ["w:tc"]);
        cells.forEach((cell, cIdx) => {
          const [tcInnerStart, tcInnerEnd] = innerBounds(documentXml, cell.start, cell.end);
          const cellParagraphs = findTopLevelElements(documentXml, tcInnerStart, tcInnerEnd, ["w:p"]);
          cellParagraphs.forEach((cp, cpIdx) => {
            const xml = documentXml.slice(cp.start, cp.end);
            spans.push({
              id: `t:${tIndex}:r${rIdx}:c${cIdx}:p${cpIdx}`,
              start: cp.start,
              end: cp.end,
              xml,
              kind: "table_cell",
              tableIndex: tIndex,
              rowIndex: rIdx,
              colIndex: cIdx,
            });
          });
        });
      });
      tIndex += 1;
    }
  }

  return spans;
}

function detectParagraphKind(pXml: string): { kind: "heading" | "paragraph"; level?: number; styleName?: string } {
  const pPrMatch = /<w:pPr\b[\s\S]*?<\/w:pPr>/.exec(pXml);
  if (!pPrMatch) return { kind: "paragraph" };
  const pPr = pPrMatch[0];
  const styleMatch = /<w:pStyle\b[^>]*\bw:val\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(pPr);
  const styleName = styleMatch?.[1] ?? styleMatch?.[2];
  const outlineMatch = /<w:outlineLvl\b[^>]*\bw:val\s*=\s*(?:"(\d+)"|'(\d+)')/.exec(pPr);
  if (outlineMatch) {
    const lvl = Number.parseInt(outlineMatch[1] ?? outlineMatch[2] ?? "0", 10) + 1;
    if (lvl >= 1 && lvl <= 6) return { kind: "heading", level: lvl, styleName };
  }
  if (styleName) {
    const headingNum = /^(?:Heading|标题|Title)\s*(\d)?$/i.exec(styleName.trim());
    if (headingNum) {
      const lvl = headingNum[1] ? Math.min(6, Math.max(1, Number.parseInt(headingNum[1], 10))) : 1;
      return { kind: "heading", level: lvl, styleName };
    }
  }
  return { kind: "paragraph", styleName };
}

/** Extract visible text from a paragraph XML (excluding <w:del> deleted text, preserving math tokens lightly). */
export function extractParagraphText(pXml: string): string {
  // Strip deleted revisions before collecting visible text
  const withoutDel = pXml.replace(/<w:del\b[\s\S]*?<\/w:del>/g, "");
  let out = "";
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<m:t\b[^>]*>([\s\S]*?)<\/m:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(withoutDel)) !== null) {
    if (m[1] !== undefined) out += decodeXml(m[1]);
    else if (m[2] !== undefined) out += decodeXml(m[2]);
    else if (m[0].startsWith("<w:tab")) out += "\t";
    else out += "\n";
  }
  return out;
}

function extractTrackedChangesInParagraph(pXml: string, blockId: string): TrackedChange[] {
  const changes: TrackedChange[] = [];
  const insRe = /<w:ins\b([^>]*)>([\s\S]*?)<\/w:ins>/g;
  let m: RegExpExecArray | null;
  while ((m = insRe.exec(pXml)) !== null) {
    const attrs = m[1] ?? "";
    const inner = m[2] ?? "";
    const text = extractParagraphText(inner).trim();
    if (!text) continue;
    changes.push({
      id: getAttr(attrs, "w:id") || randomUUID(),
      kind: "insert",
      author: getAttr(attrs, "w:author"),
      date: getAttr(attrs, "w:date"),
      text,
      blockId,
    });
  }
  const delRe = /<w:del\b([^>]*)>([\s\S]*?)<\/w:del>/g;
  while ((m = delRe.exec(pXml)) !== null) {
    const attrs = m[1] ?? "";
    const inner = m[2] ?? "";
    let text = "";
    const dtRe = /<w:delText\b[^>]*>([\s\S]*?)<\/w:delText>/g;
    let dm: RegExpExecArray | null;
    while ((dm = dtRe.exec(inner)) !== null) {
      text += decodeXml(dm[1] ?? "");
    }
    if (!text.trim()) continue;
    changes.push({
      id: getAttr(attrs, "w:id") || randomUUID(),
      kind: "delete",
      author: getAttr(attrs, "w:author"),
      date: getAttr(attrs, "w:date"),
      text: text.trim(),
      blockId,
    });
  }
  return changes;
}

function extractCommentAnchors(
  documentXml: string,
  spans: readonly ParagraphSpan[],
): Map<string, { quotedText: string; blockId: string | null }> {
  const map = new Map<string, { quotedText: string; blockId: string | null }>();
  const startRe = /<w:commentRangeStart\b[^>]*>/g;
  let m: RegExpExecArray | null;

  while ((m = startRe.exec(documentXml)) !== null) {
    const id = getAttr(m[0], "w:id");
    if (!id) continue;
    const startIdx = m.index + m[0].length;
    const endRe = new RegExp(`<w:commentRangeEnd\\b[^>]*\\bw:id\\s*=\\s*(?:"${id}"|'${id}')[^>]*\\/?>`);
    const rest = documentXml.slice(startIdx);
    const endMatch = endRe.exec(rest);
    const slice = endMatch ? rest.slice(0, endMatch.index) : rest.slice(0, 2000);
    const quotedText = extractParagraphText(slice).trim();
    const span = spans.find((s) => m!.index >= s.start && m!.index <= s.end);
    map.set(id, { quotedText, blockId: span?.id ?? null });
  }

  return map;
}

function parseCommentsXml(
  commentsXml: string | null,
  commentsExtXml: string | null,
  anchors: Map<string, { quotedText: string; blockId: string | null }>,
): NativeComment[] {
  if (!commentsXml) return [];

  const doneByParaId = new Set<string>();
  if (commentsExtXml) {
    const extRe = /<w15:commentEx\b[^>]*>/g;
    let em: RegExpExecArray | null;
    while ((em = extRe.exec(commentsExtXml)) !== null) {
      const paraId = getAttr(em[0], "w15:paraId");
      const done = getAttr(em[0], "w15:done");
      if (paraId && done === "1") doneByParaId.add(paraId);
    }
  }

  const results: NativeComment[] = [];
  const commentRe = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g;
  let cm: RegExpExecArray | null;
  while ((cm = commentRe.exec(commentsXml)) !== null) {
    const attrs = cm[1] ?? "";
    const inner = cm[2] ?? "";
    const id = getAttr(attrs, "w:id");
    const author = getAttr(attrs, "w:author");
    const date = getAttr(attrs, "w:date");

    // Extract text from all paragraphs inside comment
    const pMatches = inner.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [inner];
    const text = pMatches.map((p) => extractParagraphText(p)).join("\n").trim();

    // Check paraId in extended comments
    let resolved = false;
    const paraIdRe = /w14:paraId\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let pm: RegExpExecArray | null;
    while ((pm = paraIdRe.exec(inner)) !== null) {
      const pid = pm[1] ?? pm[2];
      if (pid && doneByParaId.has(pid)) resolved = true;
    }

    const anchor = anchors.get(id);
    results.push({
      id,
      author,
      date,
      text,
      quotedText: anchor?.quotedText ?? "",
      blockId: anchor?.blockId ?? null,
      resolved,
    });
  }

  return results;
}

export async function parseDocxBuffer(buffer: Buffer): Promise<ParsedDocx> {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file("word/document.xml");
  if (!docFile) {
    throw new Error("Invalid DOCX: missing word/document.xml");
  }
  const documentXml = await docFile.async("string");
  const commentsXml = (await zip.file("word/comments.xml")?.async("string")) ?? null;
  const commentsExtXml = (await zip.file("word/commentsExtended.xml")?.async("string")) ?? null;

  const spans = collectParagraphSpans(documentXml);
  const blocks: DocBlock[] = [];
  const trackedChanges: TrackedChange[] = [];
  const reviewTextByBlock = new Map<string, string>();

  for (const span of spans) {
    const text = extractParagraphText(span.xml);
    // In markup view ONLYOFFICE exposes deleted and inserted runs in XML order.
    // The separate tracked-change list is grouped by kind, so cannot reconstruct that order.
    if (/<w:delText\b/.test(span.xml)) {
      const review = extractParagraphText(span.xml
        .replace(/<\/?w:del\b[^>]*>/g, "")
        .replace(/<(\/?)w:delText\b/g, "<$1w:t"));
      if (review !== text) reviewTextByBlock.set(span.id, review);
    }
    const hasMath = /<m:oMath\b|<m:oMathPara\b/.test(span.xml);
    const hasImage = /<w:drawing\b|<w:pict\b|<v:imagedata\b/.test(span.xml);
    const { styleName } = detectParagraphKind(span.xml);

    blocks.push({
      id: span.id,
      kind: span.kind,
      ...(span.level !== undefined ? { level: span.level } : {}),
      ...(span.tableIndex !== undefined ? { tableIndex: span.tableIndex } : {}),
      ...(span.rowIndex !== undefined ? { rowIndex: span.rowIndex } : {}),
      ...(span.colIndex !== undefined ? { colIndex: span.colIndex } : {}),
      text,
      hasMath,
      hasImage,
      ...(styleName ? { styleName } : {}),
    });

    const tc = extractTrackedChangesInParagraph(span.xml, span.id);
    trackedChanges.push(...tc);
  }

  const anchors = extractCommentAnchors(documentXml, spans);
  const nativeComments = parseCommentsXml(commentsXml, commentsExtXml, anchors);

  return { blocks, nativeComments, trackedChanges, ...(reviewTextByBlock.size ? { reviewTextByBlock } : {}) };
}

function buildTextRunsXml(newText: string, rPrXml: string): string {
  const lines = newText.split(/\r?\n/);
  const parts: string[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) parts.push("<w:br/>");
    const needPreserve = line.startsWith(" ") || line.endsWith(" ") || line.includes("  ");
    const spaceAttr = needPreserve ? ' xml:space="preserve"' : "";
    parts.push(`<w:t${spaceAttr}>${encodeXml(line)}</w:t>`);
  });
  return `<w:r>${rPrXml}${parts.join("")}</w:r>`;
}

/**
 * Losslessly rewrite the text of a single <w:p> element while preserving <w:pPr>,
 * first run's <w:rPr>, comment range markers, bookmarks, and non-text elements (images, math).
 */
function rewriteParagraphXml(pXml: string, newText: string): string {
  const openMatch = /^<w:p\b[^>]*>/.exec(pXml);
  const closeIdx = pXml.lastIndexOf("</w:p>");
  if (!openMatch || closeIdx < 0) return pXml;

  const openTag = openMatch[0];
  const inner = pXml.slice(openTag.length, closeIdx);

  // Extract <w:pPr> if present
  const pPrMatch = /<w:pPr\b[\s\S]*?<\/w:pPr>/.exec(inner);
  const pPrXml = pPrMatch ? pPrMatch[0] : "";

  // Extract first text run's <w:rPr> to preserve exact font/size/color/weight
  let firstRPr = "";
  const runRe = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;
  let rm: RegExpExecArray | null;
  while ((rm = runRe.exec(inner)) !== null) {
    const runBody = rm[1] ?? "";
    if (/<w:t\b/.test(runBody)) {
      const rPr = /<w:rPr\b[\s\S]*?<\/w:rPr>/.exec(runBody);
      if (rPr) firstRPr = rPr[0];
      break;
    }
  }

  // Keep structural non-text elements (bookmarks, comment ranges, drawings, math)
  const keptPrefix: string[] = [];
  const keptSuffix: string[] = [];

  // Preserve commentRangeStart / bookmarkStart before text
  const startMarkers = inner.match(/<w:(?:commentRangeStart|bookmarkStart)\b[^>]*\/>/g) ?? [];
  keptPrefix.push(...startMarkers);

  // Preserve commentRangeEnd / bookmarkEnd / commentReference runs after text
  const endMarkers = inner.match(/<w:(?:commentRangeEnd|bookmarkEnd)\b[^>]*\/>/g) ?? [];
  keptSuffix.push(...endMarkers);

  // Preserve runs that carry drawings, pictures, commentReference, footnoteReference, or math
  const preservedRuns: string[] = [];
  const specialRunRe = /<w:r\b[^>]*>[\s\S]*?<\/w:r>/g;
  let sm: RegExpExecArray | null;
  while ((sm = specialRunRe.exec(inner)) !== null) {
    const run = sm[0];
    if (/<w:(?:drawing|pict|commentReference|footnoteReference|endnoteReference|object)\b/.test(run)) {
      preservedRuns.push(run);
    }
  }

  // Preserve standalone OMML blocks if any
  const mathBlocks = inner.match(/<m:oMathPara\b[\s\S]*?<\/m:oMathPara>|<m:oMath\b[\s\S]*?<\/m:oMath>/g) ?? [];

  const textRun = newText.length > 0 ? buildTextRunsXml(newText, firstRPr) : "";

  return [
    openTag,
    pPrXml,
    ...keptPrefix,
    textRun,
    ...mathBlocks,
    ...preservedRuns,
    ...keptSuffix,
    "</w:p>",
  ].join("");
}

export interface BlockPatch {
  blockId: string;
  newText: string;
}

export async function patchDocxBuffer(
  buffer: Buffer,
  patches: readonly BlockPatch[],
): Promise<{ buffer: Buffer; applied: Array<{ blockId: string; before: string; after: string }> }> {
  if (patches.length === 0) {
    return { buffer, applied: [] };
  }
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file("word/document.xml");
  if (!docFile) {
    throw new Error("Invalid DOCX: missing word/document.xml");
  }
  const documentXml = await docFile.async("string");
  const spans = collectParagraphSpans(documentXml);
  const byId = new Map(spans.map((s) => [s.id, s]));

  const replacements: Array<{ span: ParagraphSpan; newText: string; before: string }> = [];
  for (const patch of patches) {
    const span = byId.get(patch.blockId);
    if (!span) {
      throw new Error(`Paragraph block not found: ${patch.blockId}`);
    }
    const before = extractParagraphText(span.xml);
    replacements.push({ span, newText: patch.newText, before });
  }

  // Apply replacements from end to start so character offsets remain valid
  replacements.sort((a, b) => b.span.start - a.span.start);
  let updatedXml = documentXml;
  const applied: Array<{ blockId: string; before: string; after: string }> = [];

  for (const rep of replacements) {
    const nextP = rewriteParagraphXml(rep.span.xml, rep.newText);
    updatedXml = updatedXml.slice(0, rep.span.start) + nextP + updatedXml.slice(rep.span.end);
    applied.push({ blockId: rep.span.id, before: rep.before, after: rep.newText });
  }

  applied.reverse();
  zip.file("word/document.xml", updatedXml);
  const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { buffer: out, applied };
}

/**
 * Fast lightweight OOXML badge inspection for directory listing & version polls:
 * extracts comment summaries and tracked-change counts without building full paragraph/slide trees.
 */
export async function inspectOoxmlBadges(ext: DocExt, buffer: Buffer): Promise<OoxmlBadgeSummary> {
  if (ext === "pptx") {
    return inspectPptxBadges(buffer);
  }
  const zip = await JSZip.loadAsync(buffer);
  const commentsFile = zip.file("word/comments.xml");
  let nativeComments: Array<{ id: string; text: string; resolved: boolean }> = [];
  if (commentsFile) {
    const commentsXml = await commentsFile.async("string");
    const commentsExtXml = (await zip.file("word/commentsExtended.xml")?.async("string")) ?? null;
    nativeComments = parseCommentsXml(commentsXml, commentsExtXml, new Map()).map((c) => ({
      id: c.id,
      text: c.text,
      resolved: c.resolved,
    }));
  }

  let trackedChangesCount = 0;
  const docFile = zip.file("word/document.xml");
  if (docFile) {
    const documentXml = await docFile.async("string");
    const tcRe = /<w:(?:ins|del)\b[^>]*>([\s\S]*?)<\/w:(?:ins|del)>/g;
    let m: RegExpExecArray | null;
    while ((m = tcRe.exec(documentXml)) !== null) {
      if (/<w:(?:t|delText)\b/.test(m[1] ?? "")) {
        trackedChangesCount += 1;
      }
    }
  }

  return { nativeComments, trackedChangesCount };
}

/** Unified editable document parser supporting .docx, .pptx, and .html/.htm losslessly. */
export async function parseOoxmlBuffer(ext: DocExt, buffer: Buffer): Promise<ParsedDocx> {
  if (ext === "pptx") return parsePptxBuffer(buffer);
  if (isHtmlExt(ext)) return parseHtmlBuffer(buffer);
  return parseDocxBuffer(buffer);
}

/** Unified lossless patcher supporting .docx, .pptx, and .html/.htm. */
export async function patchOoxmlBuffer(
  ext: DocExt,
  buffer: Buffer,
  patches: readonly BlockPatch[],
): Promise<{ buffer: Buffer; applied: Array<{ blockId: string; before: string; after: string }> }> {
  if (ext === "pptx") return patchPptxBuffer(buffer, patches);
  if (isHtmlExt(ext)) return patchHtmlBuffer(buffer, patches);
  return patchDocxBuffer(buffer, patches);
}

/**
 * Compare two snapshots of DocBlocks and produce concise user edit records.
 */
export function computeBlockDiffs(
  beforeBlocks: readonly DocBlock[],
  afterBlocks: readonly DocBlock[],
  source: "canvas" | "onlyoffice",
  now: number = Date.now(),
): UserEditRecord[] {
  const beforeMap = new Map(beforeBlocks.map((b) => [b.id, b.text]));
  const afterMap = new Map(afterBlocks.map((b) => [b.id, b.text]));
  const diffs: UserEditRecord[] = [];

  for (const [id, afterText] of afterMap) {
    const beforeText = beforeMap.get(id);
    if (beforeText === undefined) {
      if (afterText.trim()) {
        diffs.push({
          id: randomUUID(),
          source,
          blockId: id,
          kind: "added",
          before: "",
          after: afterText,
          at: now,
          sentToAgent: false,
          acknowledged: false,
        });
      }
    } else if (beforeText !== afterText) {
      diffs.push({
        id: randomUUID(),
        source,
        blockId: id,
        kind: "modified",
        before: beforeText,
        after: afterText,
        at: now,
        sentToAgent: false,
        acknowledged: false,
      });
    }
  }

  for (const [id, beforeText] of beforeMap) {
    if (!afterMap.has(id) && beforeText.trim()) {
      diffs.push({
        id: randomUUID(),
        source,
        blockId: id,
        kind: "deleted",
        before: beforeText,
        after: "",
        at: now,
        sentToAgent: false,
        acknowledged: false,
      });
    }
  }

  return diffs;
}
