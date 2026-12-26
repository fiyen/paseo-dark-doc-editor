import { tr, type UiLocale } from "./i18n";
import type { DocBlock, PageBox, RenderedPage } from "./types";

export interface BlockLocationInfo {
  page: number;
  boxes: PageBox[];
  centerX: number;
  centerY: number;
  rect: { x: number; y: number; w: number; h: number };
}

export interface BlockMatchResult {
  block: DocBlock;
  confidence: "exact" | "substring" | "fuzzy";
}

export function normalizeForLocate(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF\u00A0\s]+/g, "")
    .replace(/[“”"'‘’`]/g, "")
    .replace(/[（(]/g, "(")
    .replace(/[）)]/g, ")")
    .replace(/[，,]/g, ",")
    .replace(/[。．.]/g, ".")
    .replace(/[：:]/g, ":")
    .replace(/[；;]/g, ";")
    .toLowerCase();
}

export function formatBlockKindLabel(
  block: Pick<DocBlock, "kind" | "level" | "slideNumber" | "tableIndex" | "rowIndex" | "colIndex">,
  locale: UiLocale | string = "zh-CN",
): string {
  const prefix =
    block.slideNumber !== undefined ? tr(locale, "block.slidePrefix", { slide: block.slideNumber }) : "";
  if (block.kind === "slide_note") {
    return `${prefix}${tr(locale, "block.slideNote")}`;
  }
  if (block.kind === "heading") {
    return `${prefix}${tr(locale, "block.heading", { level: block.level ?? 1 })}`;
  }
  if (block.kind === "table_cell") {
    return `${prefix}${tr(locale, "block.tableCell", {
      table: (block.tableIndex ?? 0) + 1,
      row: (block.rowIndex ?? 0) + 1,
      col: (block.colIndex ?? 0) + 1,
    })}`;
  }
  return `${prefix}${tr(locale, "block.paragraph")}`;
}

export function formatBlockShortTag(
  block: Pick<DocBlock, "kind" | "level" | "slideNumber" | "tableIndex" | "rowIndex" | "colIndex">,
  locale: UiLocale | string = "zh-CN",
): string {
  const sPrefix = block.slideNumber !== undefined ? `S${block.slideNumber}·` : "";
  if (block.kind === "slide_note") return `${sPrefix}${tr(locale, "block.slideNoteShort")}`;
  if (block.kind === "heading") return `${sPrefix}H${block.level ?? 1}`;
  if (block.kind === "table_cell") {
    return `${sPrefix}${tr(locale, "block.tableCellShort", {
      table: (block.tableIndex ?? 0) + 1,
      row: (block.rowIndex ?? 0) + 1,
      col: (block.colIndex ?? 0) + 1,
    })}`;
  }
  return `${sPrefix}${tr(locale, "block.paragraphShort")}`;
}

export function blockLocationFromBoxes(page: number, boxes: PageBox[]): BlockLocationInfo {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const b of boxes) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  const x = Math.max(0, Math.min(1, minX));
  const y = Math.max(0, Math.min(1, minY));
  const w = Math.max(0.01, Math.min(1 - x, maxX - minX));
  const h = Math.max(0.008, Math.min(1 - y, maxY - minY));
  return {
    page, boxes,
    centerX: Math.max(0.02, Math.min(0.98, x + w / 2)),
    centerY: Math.max(0.02, Math.min(0.98, y + h / 2)),
    rect: { x, y, w, h },
  };
}

export function buildBlockPageIndex(pages: readonly RenderedPage[]): Map<string, BlockLocationInfo> {
  const byBlock = new Map<string, { page: number; boxes: PageBox[] }>();

  for (const page of pages) {
    for (const box of page.boxes) {
      if (!box.blockId) continue;
      const existing = byBlock.get(box.blockId);
      if (!existing) {
        byBlock.set(box.blockId, { page: page.page, boxes: [box] });
      } else if (existing.page === page.page) {
        existing.boxes.push(box);
      }
    }
  }

  const out = new Map<string, BlockLocationInfo>();
  for (const [blockId, entry] of byBlock) {
    out.set(blockId, blockLocationFromBoxes(entry.page, entry.boxes));
  }

  return out;
}

export function findNearestHeading(blocks: readonly DocBlock[], blockId: string): string | null {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx <= 0) return null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const b = blocks[i]!;
    if (b.kind === "heading" && b.text.trim()) {
      return b.text.trim();
    }
  }
  return null;
}

export function findNeighborContext(
  blocks: readonly DocBlock[],
  blockId: string,
): { prevText: string | null; nextText: string | null } {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx < 0) return { prevText: null, nextText: null };

  let prevText: string | null = null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const t = blocks[i]!.text.trim();
    if (t) {
      prevText = t;
      break;
    }
  }

  let nextText: string | null = null;
  for (let i = idx + 1; i < blocks.length; i += 1) {
    const t = blocks[i]!.text.trim();
    if (t) {
      nextText = t;
      break;
    }
  }

  return { prevText, nextText };
}

function bigramOverlap(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return 0;
  const setA = new Set<string>();
  for (let i = 0; i < a.length - 1; i += 1) setA.add(a.slice(i, i + 2));
  let hit = 0;
  const seenB = new Set<string>();
  for (let i = 0; i < b.length - 1; i += 1) {
    const g = b.slice(i, i + 2);
    if (seenB.has(g)) continue;
    seenB.add(g);
    if (setA.has(g)) hit += 1;
  }
  const denom = Math.min(setA.size, seenB.size);
  return denom > 0 ? hit / denom : 0;
}

export function matchTextToBlock(
  blocks: readonly DocBlock[],
  input: {
    selectedText?: string;
    paragraphText?: string;
    prevText?: string;
    nextText?: string;
  },
): BlockMatchResult | null {
  const normPara = normalizeForLocate(input.paragraphText ?? "");
  const normSel = normalizeForLocate(input.selectedText ?? "");
  const normPrev = normalizeForLocate(input.prevText ?? "");
  const normNext = normalizeForLocate(input.nextText ?? "");

  const primary = normPara.length >= 2 ? normPara : normSel;
  if (primary.length < 2) return null;

  const nonEmptyBlocks = blocks.map((block, index) => ({
    block,
    index,
    norm: normalizeForLocate(block.text),
    review: block.reviewText ? normalizeForLocate(block.reviewText) : "",
  }));

  const neighborBonus = (idx: number): number => {
    let bonus = 0;
    if (normPrev.length >= 2) {
      for (let i = idx - 1; i >= Math.max(0, idx - 4); i -= 1) {
        const t = nonEmptyBlocks[i]?.norm ?? "";
        if (!t) continue;
        if (t === normPrev || t.includes(normPrev) || normPrev.includes(t)) {
          bonus += 0.25;
        }
        break;
      }
    }
    if (normNext.length >= 2) {
      for (let i = idx + 1; i < Math.min(nonEmptyBlocks.length, idx + 5); i += 1) {
        const t = nonEmptyBlocks[i]?.norm ?? "";
        if (!t) continue;
        if (t === normNext || t.includes(normNext) || normNext.includes(t)) {
          bonus += 0.25;
        }
        break;
      }
    }
    return bonus;
  };

  let best: { block: DocBlock; score: number; confidence: "exact" | "substring" | "fuzzy" } | null = null;

  for (const item of nonEmptyBlocks) {
    if (!item.norm && !item.review) continue;
    let score = 0;
    let confidence: "exact" | "substring" | "fuzzy" = "fuzzy";

    if (normPara.length >= 2 && (item.norm === normPara || item.review === normPara)) {
      score = 2.0;
      confidence = "exact";
    } else if (normSel.length >= 2 && (item.norm === normSel || item.review === normSel)) {
      score = 1.9;
      confidence = "exact";
    } else if (normPara.length >= 4 && item.norm.includes(normPara)) {
      score = 1.3 + normPara.length / Math.max(item.norm.length, 1) * 0.4;
      confidence = "substring";
    } else if (normPara.length >= 4 && normPara.includes(item.norm) && item.norm.length >= 4) {
      score = 1.15 + item.norm.length / Math.max(normPara.length, 1) * 0.4;
      confidence = "substring";
    } else if (normSel.length >= 3 && item.norm.includes(normSel)) {
      score = 1.1 + normSel.length / Math.max(item.norm.length, 1) * 0.35;
      confidence = "substring";
    } else if (normSel.length >= 4 && normSel.includes(item.norm) && item.norm.length >= 4) {
      score = 1.0 + item.norm.length / Math.max(normSel.length, 1) * 0.3;
      confidence = "substring";
    } else {
      const ov = Math.max(
        normPara.length >= 4 ? bigramOverlap(normPara, item.norm) : 0,
        normSel.length >= 4 ? bigramOverlap(normSel, item.norm) : 0,
      );
      if (ov >= 0.45) {
        score = ov;
        confidence = "fuzzy";
      }
    }

    if (score > 0) {
      score += neighborBonus(item.index);
      if (!best || score > best.score) {
        best = { block: item.block, score, confidence };
      }
    }
  }

  return best ? { block: best.block, confidence: best.confidence } : null;
}

/** Match live paragraphs by content. Word may add empty cells and header
 * paragraphs so its paragraph indices are not our OOXML block indices. */
export function wordLocateTarget(blocks: readonly DocBlock[], blockId: string | null, quote = "") {
  const index = blocks.findIndex(b => b.id === blockId);
  const forms = (block?: DocBlock) => [...new Set(
    [block?.text, block?.reviewText].map(s => s?.trim() ?? "").filter(Boolean),
  )];
  const neighbor = (step: number) => {
    if (index >= 0) {
      for (let i = index + step; i >= 0 && i < blocks.length; i += step) {
        const texts = forms(blocks[i]);
        if (texts.length) return texts;
      }
    }
    return [];
  };
  const texts = forms(blocks[index]);
  const quoted = quote.trim();
  if (!texts.length && quoted) texts.push(quoted);
  const snippets = [...new Set([...texts, quoted].flatMap(extractSearchSnippets))];
  return { texts, prev: neighbor(-1), next: neighbor(1), quote: quoted, snippets };
}

export function extractSearchSnippets(text: string): string[] {
  const cleaned = text.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  // Split by sentence/clause delimiters to avoid cross-run or field breaks
  const parts = cleaned
    .split(/[。！？；;\n]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4);

  const candidates: string[] = [];
  const pushUnique = (s: string) => {
    const trimmed = s.trim();
    if (trimmed.length >= 2 && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  // Prefer the first substantive clause (skip leading list numbering like "1. " or "（1）")
  for (const part of parts) {
    const stripped = part.replace(/^(?:[\d一二三四五六七八九十]+[.、)\s）]+|（[\d一二三四五六七八九十]+）\s*)/, "").trim();
    const usable = stripped.length >= 4 ? stripped : part;
    if (usable.length <= 42) {
      pushUnique(usable);
    } else {
      pushUnique(usable.slice(0, 36));
      pushUnique(usable.slice(0, 18));
    }
    if (candidates.length >= 3) break;
  }

  if (candidates.length === 0) {
    pushUnique(cleaned.slice(0, 36));
    if (cleaned.length > 16) pushUnique(cleaned.slice(0, 14));
  }

  return candidates.slice(0, 4);
}

export function filterLocateBlocks(blocks: readonly DocBlock[], query: string): DocBlock[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  let currentHeading = "";
  const out: DocBlock[] = [];

  for (const b of blocks) {
    if (b.kind === "heading" && b.text.trim()) {
      currentHeading = b.text.trim().toLowerCase();
    }
    if (b.text.trim().length === 0 && !b.hasMath && !b.hasImage) continue;
    if (tokens.length === 0) {
      out.push(b);
      continue;
    }
    const haystack = [
      b.id,
      formatBlockShortTag(b),
      formatBlockKindLabel(b),
      b.text,
      currentHeading,
    ]
      .join(" ")
      .toLowerCase();
    if (tokens.every((tok) => haystack.includes(tok))) {
      out.push(b);
    }
  }

  return out;
}

export interface PageBoxHit {
  box: PageBox;
  blockId: string | null;
  boxes: PageBox[];
}

/**
 * Accurate rectangle-based hit test for normalized PageBox coordinates (0..1).
 * Prioritizes direct hits inside a box (with finger-friendly padding) before
 * falling back to nearest box edge distance, so wide lines and table columns
 * are selected accurately instead of losing to short neighboring boxes.
 */
export function hitTestPageBoxes(
  boxes: readonly PageBox[],
  nx: number,
  ny: number,
  opts?: { padX?: number; padY?: number; maxEdgeDist?: number },
): PageBoxHit | null {
  if (boxes.length === 0) return null;
  const padX = opts?.padX ?? 0.014;
  const padY = opts?.padY ?? 0.008;
  const maxEdgeDist = opts?.maxEdgeDist ?? 0.045;

  let directBest: PageBox | null = null;
  let directScore = Infinity;

  let nearBest: PageBox | null = null;
  let nearScore = Infinity;

  for (const b of boxes) {
    const x0 = b.x;
    const x1 = b.x + b.w;
    const y0 = b.y;
    const y1 = b.y + b.h;

    if (nx >= x0 - padX && nx <= x1 + padX && ny >= y0 - padY && ny <= y1 + padY) {
      const dyCenter = Math.abs(ny - (y0 + y1) / 2);
      const dxEdge = nx < x0 ? x0 - nx : nx > x1 ? nx - x1 : 0;
      const score = dyCenter + dxEdge * 0.5;
      if (score < directScore) {
        directScore = score;
        directBest = b;
      }
      continue;
    }

    const dx = nx < x0 ? x0 - nx : nx > x1 ? nx - x1 : 0;
    const dy = ny < y0 ? y0 - ny : ny > y1 ? ny - y1 : 0;
    const edgeScore = Math.hypot(dx * 0.7, dy);
    if (edgeScore <= maxEdgeDist && edgeScore < nearScore) {
      nearScore = edgeScore;
      nearBest = b;
    }
  }

  const chosen = directBest ?? nearBest;
  if (!chosen) return null;

  const groupBoxes = chosen.blockId
    ? boxes.filter((b) => b.blockId === chosen.blockId)
    : [chosen];

  return {
    box: chosen,
    blockId: chosen.blockId,
    boxes: groupBoxes.length > 0 ? groupBoxes : [chosen],
  };
}

/**
 * Returns the next distinct blockId appearing after `afterBlockId` on a page
 * (sorted top-to-bottom), used by mobile "+下段" multi-paragraph expansion.
 */
export function findNextPageBlockId(boxes: readonly PageBox[], afterBlockId: string): string | null {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const sorted = [...boxes].sort((a, b) => (Math.abs(a.y - b.y) > 0.008 ? a.y - b.y : a.x - b.x));
  for (const b of sorted) {
    if (!b.blockId || seen.has(b.blockId)) continue;
    seen.add(b.blockId);
    ordered.push(b.blockId);
  }
  const idx = ordered.indexOf(afterBlockId);
  if (idx < 0 || idx + 1 >= ordered.length) return null;
  return ordered[idx + 1] ?? null;
}
