import { describe, expect, it } from "vitest";
import { buildAgentFeedbackPrompt } from "../shared/prompts";
import { previewAnnotations } from "../shared/word-pins";
import type { Annotation, DocBlock, RenderedPage } from "../shared/types";

const block: DocBlock = {
  id: "t:1:r2:c0:p1", kind: "table_cell", hasMath: false, hasImage: false,
  text: "本次评估关注桥面质量，检验结果如下。",
  reviewText: "本次评估关注路段安全桥面质量，检验结果如下。",
};
const note: Annotation = {
  id: "abc", number: 3, status: "open", page: 1, x: 0.5, y: 0.5,
  blockId: block.id, quote: block.reviewText!, body: "请补充依据", createdAt: 123,
};
const page = (page: number, ...lines: string[]): RenderedPage => ({
  page, width: 920, height: 1290, imageUrl: "",
  boxes: lines.map((text, i) => ({
    text, blockId: i === 0 ? block.id : null, x: 0.2, w: 0.64, y: 0.23 + 0.03 * i, h: 0.02,
  })),
});
const example = {
  ext: "docx" as const, annotations: [note], blocks: [block],
  pages: [
    page(1, "路段安全桥面质量"), page(2, "制表日期"),
    page(3, "主要内容", "本次评估关注路段安全", "桥面 质量,检验", "结果如下。"),
    page(19, "如下。"), page(28, "本次评估关注路段安全", "桥面质量，结论另附。"),
  ],
};

describe("Word preview pins", () => {
  it("checks complete review text across rows, ignores misleading line IDs and leaves the original untouched", () => {
    const [pin] = previewAnnotations(example);
    expect(pin).toMatchObject({ page: 3, quote: block.text, id: note.id, body: note.body });
    expect(pin!.paragraphLocation!.boxes).toEqual(example.pages[2]!.boxes.slice(1));
    expect(pin!.x).toBeGreaterThan(0.88);
    expect(pin!.y).toBeCloseTo(0.27);
    expect(note).toMatchObject({ page: 1, x: 0.5, y: 0.5, quote: block.reviewText });
  });

  it("follows a clean render after repagination and anchors a partial selection to its first line", () => {
    const pages = [page(4, "本次评估关注桥面质量，", "检验结果如下。")];
    expect(previewAnnotations({ ...example, pages })[0]?.page).toBe(4);
    const [pin] = previewAnnotations({ ...example, pages, annotations: [{ ...note, quote: "检验结果" }] });
    expect(pin!.y).toBeCloseTo(0.27);
    expect(pin!.quote).toBe("检验结果");
  });

  it("uses the selected line's own page when a verified paragraph crosses a page break", () => {
    const pages = [page(2, "本次评估关注桥面质量，"), page(3, "检验结果如下。")];
    const [pin] = previewAnnotations({ ...example, pages, annotations: [{ ...note, quote: "检验结果" }] });
    expect(pin?.page).toBe(3);
    expect(pin?.paragraphLocation?.boxes).toEqual(pages[1]!.boxes);
  });

  it("keeps missing, stale or non-unique paragraphs in the list without painting a fallback pin", () => {
    for (const input of [
      { pages: [] }, { pages: [page(1, "本次评估关注路段安全")] },
      { pages: [...example.pages, page(5, block.reviewText!)] },
      { blocks: [{ ...block, text: "新段落", reviewText: undefined }], pages: [page(1,"新段落")] },
      { blocks: [] },
    ]) {
      expect(previewAnnotations({ ...example, ...input })[0]).toMatchObject({ id: note.id, paragraphLocation: null });
    }
  });

  it("preserves manual point pins, boxes, groups and slide anchors", () => {
    const annotations = [
      { ...note, coordSpace: "viewport" as const }, { ...note, x: 0.48 }, { ...note, page: 2 }, { ...note, blockId: null },
      { ...note, w: 0.2, h: 0.1 }, { ...note, regions: [{ page: 1, x: 0.5, y: 0.5, w: 0.1, h: 0.2 }] },
    ];
    expect(previewAnnotations({ ...example, annotations: [note, ...annotations] }).slice(1)).toEqual(annotations);
    expect(previewAnnotations({ ...example, ext: "pptx" })).toEqual([note]);
  });

  it("never advertises a placeholder page to the agent", () => {
    for (const locale of ["en", "zh-CN"]) {
      const feedback = (a: Annotation) => buildAgentFeedbackPrompt({
        locale, relPath: "report.docx", annotations: [a], nativeComments: [], userEdits: [], trackedChanges: [],
      });
      expect(feedback(note)).toContain(block.id);
      expect(feedback(note)).not.toMatch(/Page 1|第 1 页/);
      expect(feedback({ ...note, x: 0.23 })).toMatch(/Page 1|第 1 页/);
    }
  });
});

it("realigns only old mobile text dispatches whose size matches the cited paragraph", () => {
  const p = page(2, "one", "two");
  p.boxes[1]!.blockId = block.id;
  const old = { ...note, page: 2, x: 0.45, y: 0.25, w: 0.64, h: 0.05, quote: "onetwo", targetAgentId: "agent" };
  const manual = { ...old, coordSpace: "viewport" as const };
  const wrong = { ...old, quote: "unrelated" };
  const short = { ...old, h: 0.02 };
  const repaired = previewAnnotations({ ...example, pages: [p], annotations: [old, manual, wrong, short] });
  expect(repaired[0]).toMatchObject({ x: 0.2, y: 0.23, page: 2 });
  expect(repaired.slice(1)).toEqual([manual, wrong, short]);
  expect(old.x).toBe(0.45);
});
