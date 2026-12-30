import { mkdtemp, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { SelectionImages } from "../client/visual-delivery";
import { sendMessageToAgent } from "../client/agents";
import { prepareAgentFeedback } from "../server/service";
import { addAnnotation, confirmDelivery, docKey, readDocState, updateAnnotation } from "../server/store";
import { prepareNoteFiles } from "../server/note-files";
import { annotationSchema, type NoteUpload } from "../shared/types";

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "dde-note-files-"));
  const relPath = "example.html";
  await writeFile(join(root, relPath), "<p>Example</p>");
  const dir = join(root, ".paseo-doc-editor", "docs", docKey(relPath));
  return { root, relPath, dir };
}

const pin = { page: 1, x: .5, y: .5, blockId: "p:1", quote: "Example", body: "Revise" };
const image: NoteUpload = {
  fileName: "image.png", mimeType: "image/png",
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==",
};
const file = { fileName: "参考.txt", mimeType: "text/plain", base64: Buffer.from("sample file").toString("base64") };

describe("Attachments on review notes", () => {
  it("persists references, keeps files when editing and sends only requested pending notes", async () => {
    const {root, relPath, dir} = await workspace();
    const note = await addAnnotation(root, relPath, {...pin, uploads: [image, file]});
    const other = await addAnnotation(root, relPath, {...pin, uploads: [image]});
    expect((await readdir(join(dir, "attachments"))).length).toBe(2);
    await updateAnnotation(root, relPath, note.id, {body: "Edited"});
    const saved = await readFile(join(dir, "state.json"), "utf8");
    expect(saved).not.toContain(image.base64);
    expect(saved).not.toContain(root);
    const loaded = annotationSchema.parse((await readDocState(root, relPath)).annotations[0]);
    expect(loaded.attachments?.map(a=>a.fileName)).toEqual(["image.png", "参考.txt"]);
    const batch = await prepareAgentFeedback({root, relPath, annotationIds: [note.id]});
    expect(batch.noteFiles?.map(a=>a.note)).toEqual([1,1]);
    expect(batch.prompt).toContain("Edited");
    const out = await new SelectionImages().outgoing(batch.prompt, undefined, "zh-CN", undefined, batch.noteFiles);
    expect(out.prompt).toContain("标记 #1 · 附图 1 · image.png");
    expect(out.prompt).toContain("标记 #1 · 文件 1 · 参考.txt");
    expect(out.media?.images).toEqual([{data:image.base64, mimeType:image.mimeType}]);
    expect(out.media?.attachments?.[0]?.type).toBe("uploaded_file");
    expect(await readFile(out.media!.attachments![0]!.path, "utf8")).toEqual("sample file");
    const send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    const api = {agents:{ref:()=>({send})}} as never;
    await expect(sendMessageToAgent(api, "demo", out.prompt, out.media)).rejects.toThrow("offline");
    expect((await prepareAgentFeedback({root,relPath})).noteFiles).toHaveLength(3);
    await sendMessageToAgent(api, "demo", out.prompt, out.media);
    expect(send.mock.calls[1]![1]).toMatchObject(out.media!);
    await confirmDelivery(root, relPath, batch.delivery);
    expect((await prepareAgentFeedback({root,relPath})).noteFiles?.map(f=>f.note)).toEqual([other.number]);
    await updateAnnotation(root, relPath, other.id, {status:"resolved"});
    expect((await prepareAgentFeedback({root,relPath})).noteFiles).toBeUndefined();
  });

  it("numbers reference images after region captures and manual images, including repeated names", async () => {
    const {root, relPath} = await workspace();
    await addAnnotation(root,relPath,{...pin, uploads:[image]});
    await addAnnotation(root,relPath,{...pin, uploads:[image]});
    const batch = await prepareAgentFeedback({root,relPath});
    const img = (data:string)=>({data,mimeType:"image/png"});
    const out = await new SelectionImages().outgoing(batch.prompt,
      {images:[img("crop")], items:[], version:"1", incomplete:false}, "en",
      {images:[img("manual")]}, batch.noteFiles);
    expect(out.media?.images?.map(i=>i.data)).toEqual(["crop","manual",image.base64,image.base64]);
    expect(out.prompt).toContain("Note #1 · Image 3 · image.png");
    expect(out.prompt).toContain("Note #2 · Image 4 · image.png");
  });

  it("fails visibly on invalid, missing or replaced files without consuming any note", async () => {
    const {root,relPath,dir} = await workspace();
    await expect(addAnnotation(root,relPath,{...pin,uploads:[{...file,base64:"!"}]})).rejects.toThrow();
    expect((await readDocState(root,relPath)).annotations).toHaveLength(0);
    const note = await addAnnotation(root,relPath,{...pin,uploads:[file]});
    const ref = note.attachments![0]!;
    const folder = join(dir,"attachments");
    const path = join(folder,(await readdir(folder))[0]!);
    await rename(path, path+".saved");
    await expect(prepareAgentFeedback({root,relPath})).rejects.toThrow(/#1.*参考.txt/);
    await writeFile(path,Buffer.alloc(ref.size));
    await expect(prepareAgentFeedback({root,relPath,locale:"en"})).rejects.toThrow(/missing or changed/);
    expect((await readDocState(root,relPath)).annotations[0]?.status).toBe("open");
    expect((await prepareAgentFeedback({root,relPath,annotationIds:[]})).noteFiles).toBeUndefined();
    await expect(prepareNoteFiles(root,docKey(relPath),[
      {...note,attachments:[{...ref,id:"../../invalid"}]},
    ])).rejects.toThrow();
  });
});
