import { blockLocationFromBoxes, normalizeForLocate, type BlockLocationInfo } from "./block-locate";
import { isWordExt, type Annotation, type DocumentDetail, type PageBox, type RenderedPage } from "./types";

// An ONLYOFFICE paragraph has no coordinates in the independently paginated PDF.
// The legacy storage format requires a page and point even for these text anchors.
type PinAnchor = Partial<Pick<Annotation, "blockId" | "page" | "x" | "y" | "w" | "h" | "regions" | "anchorSelector" | "coordSpace">>;

export function isWordParagraphPin(ext: string, note: PinAnchor): boolean {
  return isWordExt(ext) && !!note.blockId && note.page === 1 && note.x === 0.5 && note.y === 0.5 &&
    note.w == null && note.h == null && !note.regions?.length && !note.anchorSelector && !note.coordSpace;
}

export type PreviewAnnotation = Annotation & {
  // Undefined for ordinary pins. Null keeps an unverified note editable but off the page.
  paragraphLocation?: BlockLocationInfo | null;
};

interface Line {
  start: number;
  page: number;
  box: PageBox;
}

// A line's inferred blockId is unreliable for tracked changes, short lines and
// repeated table cells. Verify the entire paragraph against actual rendered lines.
function indexLines(pages: RenderedPage[]) {
  const lines: Line[] = [];
  const boundaries = new Map<number, number>();
  let text = "";
  for (const page of pages) {
    for (const box of page.boxes) {
      const part = normalizeForLocate(box.text);
      if (!part) continue;
      boundaries.set(text.length, lines.length);
      lines.push({ start: text.length, page: page.page, box });
      text += part;
    }
  }
  boundaries.set(text.length, lines.length);

  return (forms: Set<string>, quote: string): BlockLocationInfo | null => {
    let match: BlockLocationInfo | null = null;
    for (const form of forms) {
      if (!form) continue;
      for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
        const from = boundaries.get(at);
        const to = boundaries.get(at + form.length);
        if (from == null || to == null) continue;
        // A repeated full paragraph is unsafe, even if only one copy has the expected id.
        if (match) return null;
        const offset = form.indexOf(quote);
        const first = at + Math.max(0, offset);
        const last = offset >= 0 && quote ? first + quote.length : at + form.length;
        const boxes: PageBox[] = [];
        let page = 0;
        for (let i = from; i < to; i++) {
          const line = lines[i]!;
          if (line.start >= last) break;
          if ((lines[i + 1]?.start ?? text.length) <= first) continue;
          if (page && line.page !== page) break;
          page = line.page;
          boxes.push(line.box);
        }
        if (boxes.length) match = blockLocationFromBoxes(page, boxes);
      }
    }
    return match;
  };
}

type PreviewDoc = Pick<DocumentDetail, "ext" | "pages" | "blocks" | "annotations">;

export function previewAnnotations(doc: PreviewDoc | null | undefined): PreviewAnnotation[] {
  if (!doc) return [];
  if (!isWordExt(doc.ext)) return doc.annotations;
  const find = doc.annotations.some(a => isWordParagraphPin(doc.ext, a)) ? indexLines(doc.pages) : null;
  const blocks = new Map(doc.blocks.map(b => [b.id, b]));
  return doc.annotations.map(note => {
    if (!isWordParagraphPin(doc.ext, note)) {
      // Legacy mobile paragraph dispatch used tap x/y with a full paragraph's w/h.
      // Repair only verified text anchors; never move an explicit point or visual crop.
      if (!note.blockId || !note.w || !note.h || note.regions?.length || note.coordSpace ||
          note.anchorSelector || !note.targetAgentId) return note;
      const rows = doc.pages.find(p => p.page === note.page)?.boxes.filter(b => b.blockId === note.blockId);
      if (!rows?.length) return note;
      const r = blockLocationFromBoxes(note.page, rows).rect;
      const text = normalizeForLocate(rows.map(b => b.text).join(""));
      const quote = normalizeForLocate(note.quote);
      if (!text || !quote || !(text.includes(quote) || quote.includes(text)) ||
          Math.abs(r.w - note.w) > 0.002 || Math.abs(r.h - note.h) > 0.002 ||
          note.x < r.x - 0.01 || note.x > r.x + r.w + 0.01 ||
          note.y < r.y - 0.01 || note.y > r.y + r.h + 0.01) return note;
      return { ...note, ...r };
    }
    const block = blocks.get(note.blockId!);
    const quoted = normalizeForLocate(note.quote);
    const current = normalizeForLocate(block?.text ?? "");
    const markup = normalizeForLocate(block?.reviewText ?? "");
    if (!block || !quoted || (!current.includes(quoted) && !markup.includes(quoted))) {
      return { ...note, paragraphLocation: null };
    }
    const quote = quoted === markup && current ? block.text : note.quote;
    const loc = find!(new Set([markup, current]), quoted);
    if (!loc) return { ...note, quote, paragraphLocation: null };
    const first = loc.boxes[0]!;
    // Align the number to the first line in the page margin, clear of the text.
    const x = loc.rect.x + loc.rect.w > 0.91 && loc.rect.x > 0.09 ? 0.055 : 0.945;
    return { ...note, quote, paragraphLocation: loc, page: loc.page, x, y: first.y + first.h / 2 };
  });
}
