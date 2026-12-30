import { describe, expect, it } from "vitest";
import {
  asRegion, distinctSelections, groupSelections, objectSelection,
  pickObject, selectionKey, type MobileSelection,
} from "../shared/mobile-selection";
import {
  annotationParts, annotationSchema, MAX_REGIONS, projectAnnotationOnPage,
  regionsSchema, resolveAnnotationPage, type PageBox,
} from "../shared/types";
import { buildTargetedAskPrompt, buildTargetedEditPrompt } from "../shared/prompts";
import { tr } from "../shared/i18n";

const photo: PageBox = {
  x: 0.2, y: 0.2, w: 0.2, h: 0.1, text: "", blockId: null,
  elementId: "sld:256/sp:28", elementKind: "picture", timingStep: 1,
};
const second: PageBox = { ...photo, x: 0.56, elementId: "sld:257/sp:29", timingStep: 2 };
const firstPick = objectSelection(1, photo, "A");
const nextPick = objectSelection(2, second, "B");
function note(picks: MobileSelection[]) {
  return annotationSchema.parse({
    id: "note", number: 1, status: "open", page: 1, x: 0.2, y: 0.2,
    blockId: null, body: "compare", quote: "", createdAt: 1,
    regions: groupSelections(picks)?.regions,
  });
}

describe("mobile review selections", () => {
  it("prefers the actual slide picture over a parent, background and duplicate text layer", () => {
    const rows: PageBox[] = [
      { ...photo, elementId: "bg", elementKind: "shape", x: 0, y: 0, w: 1, h: 1 },
      { ...photo, elementId: "card", elementKind: "shape", x: 0.1, w: 0.85, h: 0.5 },
      { ...photo, w: 0.03 }, photo, second,
      { ...photo, y: 0.32, text: "Caption", elementKind: "shape", elementId: "caption" },
    ];
    expect(pickObject(rows, 0.32, 0.23)).toBe(photo);
    expect(pickObject(rows, 0.95, 0.95)).toBeUndefined();
    expect(pickObject(rows, 0.63, 0.25)).toBe(second);
  });

  it("deduplicates repeated touches but keeps distinct animation steps and independent areas", () => {
    expect(groupSelections([])).toBeNull();
    expect(groupSelections([firstPick, firstPick])).toEqual(firstPick);
    expect(distinctSelections([firstPick, { ...firstPick, x: 0.6 }, nextPick])).toHaveLength(2);
    expect(distinctSelections([firstPick, { ...firstPick, timingStep: 2 }])).toHaveLength(2);
    const grouped = groupSelections([firstPick, nextPick])!;
    expect(grouped.blockIds).toEqual([]);
    expect(grouped.anchorSelector).toBeUndefined();
    expect(grouped.regions?.map(r => [r.page, r.x, r.binding?.x, r.binding?.timingStep]))
      .toEqual([[1, 0.2, 0, 1], [2, 0.56, 0, 2]]);
    expect(groupSelections([nextPick])).toBe(nextPick);
  });

  it("shows a single note on both slides and follows the actual object after a reorder", () => {
    const parts = annotationParts(note([firstPick, nextPick]));
    const pages = [{ page: 1, boxes: [second] }, { page: 2, boxes: [photo] }];
    expect(parts.map(a => resolveAnnotationPage(a, pages))).toEqual([2, 1]);
    expect(parts.map(a => a.id)).toEqual(["note", "note"]);
    expect(projectAnnotationOnPage(parts[0]!, [{ ...photo, x: 0.4 }])).toMatchObject({ x: 0.4, w: 0.2 });
    expect(projectAnnotationOnPage(parts[0]!, [second])).toBeNull();
    const simple = note([firstPick]);
    expect(annotationParts(simple)).toEqual([simple]);
  });

  it("preserves per-route and element-relative coordinates in questions and edits", () => {
    const item: MobileSelection = {
      ...firstPick, boxes: [], coordSpace: "element_box", anchorSelector: "#card",
      saveX: 0.2, saveW: 0.45, htmlHash: "#one", htmlPageSig: "phase-a", scrollRatio: 0.6,
    };
    const another = { ...item, htmlHash: "#two", htmlPageSig: "phase-b", scrollRatio: 0.3 };
    expect(selectionKey(item)).toBe(selectionKey({ ...item, x: 0.6, scrollRatio: 0.1 }));
    expect(selectionKey(item)).not.toBe(selectionKey({ ...item, saveX: 0.1 }));
    const saved = note([item, another]);
    expect(annotationParts(saved).map(a => a.htmlHash)).toEqual(["#one", "#two"]);
    for (const prompt of [buildTargetedAskPrompt, buildTargetedEditPrompt]) {
      const text = prompt({ relPath: "sample.html", blockId: null, instruction: "compare",
        paragraphText: "", regions: saved.regions, locale: "en" });
      for (const expected of ["#one", "#two", "phase-b", "element_box", "45.0%", "60.0%", "step 1"])
        expect(text).toContain(expected);
    }
  });

  it("bounds selected text rows and keeps all paragraph IDs out of single-paragraph fast edit", () => {
    const fragment: MobileSelection = {
      page: 3, x: 0.45, y: 0.4, blockIds: ["b1", "b2"], quote: "one and two",
      boxes: [{ ...photo, x: 0.1 }, { ...photo, x: 0.25, y: 0.4 }],
    };
    const rect = asRegion(fragment);
    expect(rect.x).toBe(0.1);
    expect(rect.w).toBeCloseTo(0.35);
    expect(rect.h).toBeCloseTo(0.3);
    const input = groupSelections([fragment, { ...fragment, page: 5, blockIds: ["b3"] }])!;
    const prompt = buildTargetedEditPrompt({ relPath: "draft.docx", blockId: null, instruction: "revise",
      paragraphText: input.quote, regions: input.regions });
    expect(prompt).not.toContain("[DarkDoc快改]");
    expect(prompt).toContain("b1, b2");
    expect(prompt).toContain("b3");
  });

  it("rejects an oversized batch without dropping an earlier item", () => {
    const items = Array.from({length: MAX_REGIONS}, (_, i) => ({ ...firstPick, page: i+1 }));
    expect(regionsSchema.parse(groupSelections(items)?.regions)).toHaveLength(24);
    expect(groupSelections([...items, { ...firstPick, page: 25 }])).toBeNull();
    expect(regionsSchema.safeParse([...items, nextPick].map(asRegion)).success).toBe(false);
    expect(items).toHaveLength(24);
  });

  it("localizes selection controls in all five supported locales", () => {
    for (const locale of ["zh-CN", "zh-TW", "ja", "ko", "en"] as const) {
      expect(tr(locale, "review.selection", { count: 3 })).toContain("3");
      for (const key of ["review.addArea", "review.visualSend", "review.holdObject", "review.removeArea"] as const)
        expect(tr(locale, key)).not.toBe(key);
    }
  });
});

it("dispatches the union of the highlighted rows, not the mobile tap, even after a page change", () => {
  const boxes = [
    { blockId: "p:23", text: "two-line", x: 0.073, y: 0.216, w: 0.87, h: 0.025 },
    { blockId: "p:23", text: "paragraph", x: 0.073, y: 0.241, w: 0.36, h: 0.025 },
  ];
  const tap: MobileSelection = { page: 2, x: 0.235, y: 0.237, blockIds: ["p:23"], boxes, quote: "two-line paragraph" };
  const target = groupSelections([tap])!;
  expect(target).toMatchObject({ page: 2, x: 0.073, y: 0.216 });
  expect(target.w).toBeCloseTo(0.87);
  expect(target.h).toBeCloseTo(0.05);
  expect(target.x + target.w!).toBeLessThan(1);
  expect(groupSelections([{ ...tap, x: 0.84, y: 0.226 }])).toEqual(target);
  expect(groupSelections([{ ...tap, boxes: [boxes[1]!], isFree: true }])?.y).toBe(0.241);
  expect(groupSelections([{ ...tap, isRegion: true }])?.x).toBe(0.235);
});
