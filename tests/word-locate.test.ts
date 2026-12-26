import { describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { parseDocxBuffer } from "../server/ooxml";
import { onlyOfficeLocateScript } from "../server/onlyoffice-locate";
import { extractSearchSnippets, matchTextToBlock, wordLocateTarget } from "../shared/block-locate";
import { docBlockSchema, type DocBlock } from "../shared/types";

const block = (id: string, text: string): DocBlock => ({
  id, text, kind: "paragraph", hasMath: false, hasImage: false,
});

// Execute the embedded plugin command in its own scope as ONLYOFFICE does.
function editor(lines: string[]) {
  const selected: number[] = [];
  const records: Array<{ requestId: string; found: boolean; method: string }> = [];
  const paragraphs = lines.map((line, i) => ({
    GetText: () => line + "\r\n",
    Select: () => { selected.push(i); return true; },
  }));
  const api = { GetDocument: () => ({ GetAllParagraphs: () => paragraphs }) };
  const executeMethod = vi.fn((_name: string, _args: unknown[], reply: (found: boolean) => void) => reply(false));
  const plugin = {
    executeMethod,
    callCommand(fn: () => string, close: boolean, recalc: boolean, reply: (status: string) => void) {
      expect(close).toBe(false);
      expect(recalc).toBe(false);
      const run = new Function("Api", "Asc", "return (" + fn.toString() + ")()");
      reply(run(api, asc));
    },
  };
  const asc = { plugin, scope: {} };
  const locate = new Function("window", "emitToHost",
    "var syncTimer, pendingFromClick, lastEmittedSel;" + onlyOfficeLocateScript + "\nreturn locateText;"
  )({ Asc: asc }, (msg: typeof records[number]) => records.push(msg));
  const run = (paragraph: ReturnType<typeof wordLocateTarget>, requestId = "q1") =>
    locate({ paragraph, blockId: "t:0:r0:c0:p0", requestId, snippets: paragraph.snippets });
  return { run, locate, selected, records, executeMethod, plugin };
}

describe("Word note navigation", () => {
  it("matches a marked-up table paragraph even when every original search prefix crosses a deletion", async () => {
    const file = new JSZip();
    file.file("word/document.xml", `<w:document><w:body><w:tbl><w:tr><w:tc><w:p>
      <w:r><w:t>Project </w:t></w:r>
      <w:del w:id="4"><w:r><w:delText>previous scope</w:delText></w:r></w:del>
      <w:ins w:id="6"><w:r><w:t>new scope</w:t></w:r></w:ins>
      <w:r><w:t> for the </w:t></w:r>
      <w:del w:id="9"><w:r><w:delText>first &amp; </w:delText></w:r></w:del>
      <w:r><w:t>second stage of construction</w:t></w:r>
    </w:p></w:tc></w:tr></w:tbl></w:body></w:document>`);
    const doc = await parseDocxBuffer(await file.generateAsync({ type: "nodebuffer" }));
    const original = doc.blocks[0]!;
    expect(original.id).toBe("t:0:r0:c0:p0");
    expect(original.text).toBe("Project new scope for the second stage of construction");
    expect(original.reviewText).toBeUndefined();
    const visible = "Project previous scopenew scope for the first & second stage of construction";
    expect(extractSearchSnippets(original.text).some(s => visible.includes(s))).toBe(false);
    const target = docBlockSchema.parse({ ...original, reviewText: doc.reviewTextByBlock?.get(original.id) });
    expect(target.reviewText).toBe(visible);
    expect(matchTextToBlock([target], { paragraphText: visible })).toMatchObject({ confidence: "exact" });
    for (const line of [original.text, visible]) {
      const e = editor(["Unrelated header", "", line, "Next paragraph"]);
      const query = wordLocateTarget([target], target.id, visible);
      e.run(query);
      e.run(query, "q2");
      expect(e.selected).toEqual([2, 2]);
      expect(e.records[1]).toMatchObject({ requestId: "q2", method: "paragraph", found: true });
      expect(e.executeMethod).not.toHaveBeenCalled();
    }
  });

  it("uses adjacent non-empty paragraphs to distinguish identical cells and refuses unresolved ties", () => {
    const blocks = [block("a", "North"), block("b", "Status"), block("c", "Due")];
    const e = editor(["South", "Status", "Due", "North", "", "Status", "", "Due"]);
    e.run(wordLocateTarget(blocks, "b"));
    expect(e.selected).toEqual([5]);
    e.run(wordLocateTarget([blocks[1]!], "b"));
    expect(e.records[1]).toMatchObject({ method: "ambiguous", found: false });
    expect(e.selected).toEqual([5]);
    expect(e.executeMethod).not.toHaveBeenCalled();
  });

  it("keeps legacy search compatible and discards replies from superseded requests", () => {
    const e = editor([]);
    const replies: Array<(found: boolean) => void> = [];
    e.executeMethod.mockImplementation((_name, _args, done) => { replies.push(done); });
    e.locate({ requestId: "first", snippets: ["old", "other"] });
    e.locate({ requestId: "second", snippets: ["new"] });
    replies[0]!(false);
    replies[1]!(true);
    expect(e.executeMethod).toHaveBeenCalledTimes(2);
    expect(e.records).toHaveLength(1);
    expect(e.records[0]).toMatchObject({ requestId: "second", found: true, method: "search" });
  });
});
