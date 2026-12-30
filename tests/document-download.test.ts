import { mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { readDocumentChunk } from "../server/document-download";
import { editDocumentBlocks } from "../server/service";
import { parseDocxBuffer } from "../server/ooxml";

describe("mobile original document download", () => {
  let root: string;
  const file = "docs/技术路线（讨论稿） #1.docx";
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "dde-download-"));
    await mkdir(path.join(root, "docs"));
  });

  it("transfers the latest saved DOCX over RPC with its Chinese name", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", "<w:document><w:body><w:p><w:r><w:t>Initial</w:t></w:r></w:p></w:body></w:document>");
    const source = path.join(root, file);
    await writeFile(source, await zip.generateAsync({ type: "nodebuffer" }));
    const initial = await readDocumentChunk(root, file, 0);
    await editDocumentBlocks({
      root, relPath: file, autoBackup: true, source: "canvas",
      patches: [{ blockId: "p:0", newText: "用户刚刚保存的标题" }],
    });
    const result = await readDocumentChunk(root, file, 0);
    expect(result.name).toBe(path.basename(file));
    expect(result.mimeType).toContain("wordprocessingml.document");
    expect(result.revision).not.toBe(initial.revision);
    expect(result).not.toHaveProperty("downloadPath");
    const bytes = Buffer.from(result.data, "base64");
    expect(bytes.equals(await readFile(source))).toBe(true);
    expect((await parseDocxBuffer(bytes)).blocks[0]?.text).toBe("用户刚刚保存的标题");
  });

  it("reads bounded chunks and rejects a different revision between reads", async () => {
    const data = Buffer.alloc(1024 * 1024 + 1, "示例");
    const source = path.join(root, "deck.pptx");
    await writeFile(source, data);
    const first = await readDocumentChunk(root, "deck.pptx", 0);
    const chunks = [Buffer.from(first.data, "base64")];
    const next = chunks[0].length;
    expect(first.data.length).toBeLessThanOrEqual(512 * 1024);
    for (let pos = next; pos < first.size;) {
      const part = await readDocumentChunk(root, "deck.pptx", pos, first.revision);
      expect(part.offset).toBe(pos);
      const bytes = Buffer.from(part.data, "base64");
      chunks.push(bytes);
      pos += bytes.length;
    }
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
    await expect(readDocumentChunk(root, "deck.pptx", next)).rejects.toThrow();
    await writeFile(source, Buffer.alloc(data.length, 7));
    await expect(readDocumentChunk(root, "deck.pptx", next, first.revision)).rejects.toThrow(/changed/);
  });

  it("preserves image, HTML and legacy Office bytes without any web endpoint", async () => {
    for (const name of ["图.svg", "report.html", "sample.png", "test.wps", "talk.dps"]) {
      await writeFile(path.join(root, name), "abc123");
      const result = await readDocumentChunk(root, name, 0);
      expect(Buffer.from(result.data, "base64").toString()).toBe("abc123");
      expect(result.name).toBe(name);
      if (name.endsWith(".png")) expect(result.mimeType).toBe("image/png");
    }
  });

  it("limits reads to visible workspace documents and valid ranges", async () => {
    for (const name of [".private.docx", "visible.txt", "slide.pptx", "~$office.docx"]) {
      await writeFile(path.join(root, name), "text");
    }
    await symlink("slide.pptx", path.join(root, "alias.pptx"));
    for (const input of [".private.docx", "~$office.docx", "alias.pptx", "visible.txt", "../another.docx", "/some/file.docx", "docs"]) {
      await expect(readDocumentChunk(root, input, 0)).rejects.toThrow();
    }
    for (const offset of [4, -1, 1.5, Infinity]) {
      await expect(readDocumentChunk(root, "slide.pptx", offset)).rejects.toThrow(/range/);
    }
  });
});
