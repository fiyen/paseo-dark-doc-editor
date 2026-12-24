import type { DocBlock } from "../shared/types";
import { type BlockPatch, type ParsedDocx, decodeXml, encodeXml } from "./ooxml";

interface HtmlBlockSpan {
  id: string;
  tag: string;
  kind: "heading" | "paragraph" | "table_cell";
  level?: number;
  innerStart: number;
  innerEnd: number;
  text: string;
  hasImage: boolean;
  hasMath: boolean;
}

const SKIP_SUBTREE_RE = /<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;

const BLOCK_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "li",
  "blockquote",
  "figcaption",
  "dt",
  "dd",
  "th",
  "td",
  "title",
]);

const NESTED_BLOCK_RE = /<(?:div|section|article|main|aside|header|footer|nav|table|thead|tbody|tr|ul|ol|dl|blockquote|figure|h[1-6]|p|li|th|td|pre|form)\b/i;

function maskSkippedRegions(html: string): string {
  return html.replace(SKIP_SUBTREE_RE, (match) => " ".repeat(match.length));
}

function stripTagsToText(fragment: string): string {
  const withBreaks = fragment
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeXml(withBreaks)
    .replace(/&nbsp;/gi, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function encodeHtmlText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => encodeXml(line))
    .join("<br/>");
}

function collectHtmlBlockSpans(html: string): HtmlBlockSpan[] {
  const masked = maskSkippedRegions(html);
  const spans: HtmlBlockSpan[] = [];

  // Match simple, non-self-closing block elements while tracking exact character offsets in original HTML.
  const openTagRe = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  const tagStack: Array<{ tag: string; openEnd: number; attrs: string }> = [];
  const tokenRe = /<\/?([a-z][a-z0-9]*)\b([^>]*)>/gi;
  const voidTags = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
  ]);

  // First pass: collect candidate elements with exact [innerStart, innerEnd]
  const rawCandidates: Array<{
    tag: string;
    innerStart: number;
    innerEnd: number;
    depth: number;
  }> = [];

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(masked)) !== null) {
    const full = m[0];
    const tag = (m[1] ?? "").toLowerCase();
    const isClose = full.startsWith("</");
    const isSelfClose = full.endsWith("/>") || voidTags.has(tag);

    if (!isClose) {
      if (!isSelfClose) {
        tagStack.push({ tag, openEnd: m.index + full.length, attrs: m[2] ?? "" });
      }
      continue;
    }

    // Pop matching open tag
    let matchIdx = -1;
    for (let i = tagStack.length - 1; i >= 0; i -= 1) {
      if (tagStack[i]!.tag === tag) {
        matchIdx = i;
        break;
      }
    }
    if (matchIdx < 0) continue;
    const entry = tagStack[matchIdx]!;
    tagStack.splice(matchIdx);

    const innerStart = entry.openEnd;
    const innerEnd = m.index;
    if (innerEnd <= innerStart) continue;

    const isBlock = BLOCK_TAGS.has(tag);
    const isLeafDiv = (tag === "div" || tag === "span" || tag === "label") && !NESTED_BLOCK_RE.test(masked.slice(innerStart, innerEnd));
    if (!isBlock && !isLeafDiv) continue;

    rawCandidates.push({
      tag,
      innerStart,
      innerEnd,
      depth: tagStack.length,
    });
  }

  // Sort by document order (innerStart asc); drop outer containers that wrap already-captured leaf blocks
  rawCandidates.sort((a, b) => a.innerStart - b.innerStart || b.innerEnd - a.innerEnd);

  // Filter: keep standard block elements unless they strictly wrap other standard block elements;
  // for div/span/label only keep if they don't overlap any chosen block element.
  const blockCandidates = rawCandidates.filter((c) => BLOCK_TAGS.has(c.tag));
  const accepted: typeof rawCandidates = [];

  const overlapsAccepted = (start: number, end: number) =>
    accepted.some((a) => start < a.innerEnd && end > a.innerStart);

  for (const c of blockCandidates) {
    const innerMasked = masked.slice(c.innerStart, c.innerEnd);
    // If this block contains another block tag with text, skip outer wrapper so we edit leaf blocks cleanly
    const wrapsChildBlock = blockCandidates.some(
      (other) => other !== c && other.innerStart >= c.innerStart && other.innerEnd <= c.innerEnd && stripTagsToText(masked.slice(other.innerStart, other.innerEnd)).length > 0,
    );
    if (wrapsChildBlock) continue;
    const text = stripTagsToText(innerMasked);
    if (!text) continue;
    accepted.push(c);
  }

  // Add leaf div/span/label text blocks (common in HTML slides/cards/dashboards) that don't overlap block tags
  for (const c of rawCandidates) {
    if (BLOCK_TAGS.has(c.tag)) continue;
    if (overlapsAccepted(c.innerStart, c.innerEnd)) continue;
    const innerMasked = masked.slice(c.innerStart, c.innerEnd);
    const text = stripTagsToText(innerMasked);
    if (text.length < 2) continue;
    // Skip if another non-block leaf inside this element already holds the text
    const wrapsLeaf = rawCandidates.some(
      (other) =>
        other !== c &&
        !BLOCK_TAGS.has(other.tag) &&
        other.innerStart >= c.innerStart &&
        other.innerEnd <= c.innerEnd &&
        stripTagsToText(masked.slice(other.innerStart, other.innerEnd)).length >= 2,
    );
    if (wrapsLeaf) continue;
    accepted.push(c);
  }

  accepted.sort((a, b) => a.innerStart - b.innerStart);

  let idx = 0;
  for (const item of accepted) {
    const rawInner = html.slice(item.innerStart, item.innerEnd);
    const maskedInner = masked.slice(item.innerStart, item.innerEnd);
    const text = stripTagsToText(maskedInner);
    if (!text) continue;

    let kind: HtmlBlockSpan["kind"] = "paragraph";
    let level: number | undefined;
    if (/^h([1-6])$/.test(item.tag)) {
      kind = "heading";
      level = Number.parseInt(item.tag.slice(1), 10);
    } else if (item.tag === "title") {
      kind = "heading";
      level = 1;
    } else if (item.tag === "th" || item.tag === "td") {
      kind = "table_cell";
    }

    spans.push({
      id: `h:${idx}`,
      tag: item.tag,
      kind,
      ...(level !== undefined ? { level } : {}),
      innerStart: item.innerStart,
      innerEnd: item.innerEnd,
      text,
      hasImage: /<img\b|<svg\b/i.test(rawInner),
      hasMath: /class\s*=\s*["'][^"']*(?:katex|mathjax|mjx)/i.test(rawInner) || /<math\b/i.test(rawInner),
    });
    idx += 1;
  }

  void openTagRe;
  return spans;
}

export async function parseHtmlBuffer(buffer: Buffer): Promise<ParsedDocx> {
  const html = buffer.toString("utf8");
  const spans = collectHtmlBlockSpans(html);
  const blocks: DocBlock[] = spans.map((s) => ({
    id: s.id,
    kind: s.kind,
    ...(s.level !== undefined ? { level: s.level } : {}),
    text: s.text,
    hasMath: s.hasMath,
    hasImage: s.hasImage,
    styleName: s.tag,
  }));
  return { blocks, nativeComments: [], trackedChanges: [] };
}

/**
 * Losslessly patch text inside HTML elements by blockId while preserving all attributes,
 * CSS styles, scripts, SVG charts, and surrounding DOM structure.
 */
export async function patchHtmlBuffer(
  buffer: Buffer,
  patches: readonly BlockPatch[],
): Promise<{ buffer: Buffer; applied: Array<{ blockId: string; before: string; after: string }> }> {
  if (patches.length === 0) {
    return { buffer, applied: [] };
  }
  const html = buffer.toString("utf8");
  const spans = collectHtmlBlockSpans(html);
  const byId = new Map(spans.map((s) => [s.id, s]));

  const replacements: Array<{ span: HtmlBlockSpan; newText: string }> = [];
  for (const patch of patches) {
    const span = byId.get(patch.blockId);
    if (!span) {
      throw new Error(`HTML block not found: ${patch.blockId}`);
    }
    replacements.push({ span, newText: patch.newText });
  }

  replacements.sort((a, b) => b.span.innerStart - a.span.innerStart);
  let updated = html;
  const applied: Array<{ blockId: string; before: string; after: string }> = [];

  for (const rep of replacements) {
    const { span, newText } = rep;
    const rawInner = html.slice(span.innerStart, span.innerEnd);
    // Preserve leading/trailing whitespace around inner text for clean source diffs
    const leadWs = /^(\s*)/.exec(rawInner)?.[1] ?? "";
    const trailWs = /(\s*)$/.exec(rawInner)?.[1] ?? "";
    const replacementInner = `${leadWs}${encodeHtmlText(newText)}${trailWs}`;
    updated = updated.slice(0, span.innerStart) + replacementInner + updated.slice(span.innerEnd);
    applied.push({ blockId: span.id, before: span.text, after: newText });
  }

  applied.reverse();
  return { buffer: Buffer.from(updated, "utf8"), applied };
}
