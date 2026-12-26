import { mkdtemp, readFile, stat, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listWorkspaceAgents, sendMessageToAgent } from "../client/agents";
import { captureReview, restoreReview } from "../server/review-snapshot";
import { makeFileVersion } from "../server/workspace";
import { prepareAgentFeedback, prepareTargetedBlockDispatch } from "../server/service";
import { addAnnotation, updateAnnotation, readDocState, confirmDelivery, docKey } from "../server/store";
import { matchRegionToNativeElements, noteDelivery, type PageBox } from "../shared/types";
import { buildTargetedEditPrompt } from "../shared/prompts";

async function sample() {
  const root = await mkdtemp(join(tmpdir(), "dde-review-"));
  const relPath = "card.html";
  const abs = join(root, relPath);
  await writeFile(abs, "<p>Original</p>");
  const version = async () => {
    const st = await stat(abs);
    return makeFileVersion(st.size, st.mtimeMs);
  };
  return { root, relPath, abs, version };
}
describe("Review workflow", () => {
  it("never chooses a different workspace or replays an uncertain send", async () => {
    let calls = 0;
    const api = { agents: {
      list: async () => ({ entries: [{agent: { workspaceId:"other", id:"external", updatedAt:"0" }}] }),
      ref: () => ({ send: async () => { calls++; throw new Error("timeout"); } }),
    }};
    expect(await listWorkspaceAgents(api as never,"here","external")).toEqual([]);
    await expect(sendMessageToAgent(api as never,"local","sample")).rejects.toThrow("timeout");
    expect(calls).toBe(1);
  });

  it("keeps failed sends pending, reuses their number and excludes confirmed sends", async () => {
    const { root, relPath } = await sample();
    const request = { root, relPath, blockId:null, instruction:"Improve this", targetAgentId:"reviewer" };
    const first = await prepareTargetedBlockDispatch(request);
    const second = await prepareTargetedBlockDispatch(request);
    expect(second.annotation?.id).toEqual(first.annotation?.id);
    const batch = await prepareAgentFeedback({root,relPath});
    expect(batch.counts.annotations).toBe(1);
    expect((await readDocState(root,relPath)).annotations[0]?.status).toBe("open");
    await confirmDelivery(root,relPath,batch.delivery);
    expect((await prepareAgentFeedback({root,relPath})).counts.annotations).toBe(0);
    await updateAnnotation(root,relPath,first.annotation!.id,{body:"A new request"});
    expect((await prepareAgentFeedback({root,relPath})).counts.annotations).toBe(1);
  });

  it("does not acknowledge changes made in flight or reopen a resolved note", async () => {
    const {root,relPath} = await sample();
    const note = await addAnnotation(root,relPath,{page:1,x:0,y:0,blockId:null,quote:"",body:"One"},10);
    await updateAnnotation(root,relPath,note.id,{body:"Two"},20);
    await confirmDelivery(root,relPath,noteDelivery(note));
    expect((await readDocState(root,relPath)).annotations[0]?.status).toEqual("open");
    const prepared = await prepareAgentFeedback({root,relPath});
    await updateAnnotation(root,relPath,note.id,{status:"resolved"});
    await confirmDelivery(root,relPath,prepared.delivery);
    expect((await readDocState(root,relPath)).annotations[0]?.status).toEqual("resolved");
  });

  it("keeps both pictures ahead of decorative shapes and identifies element-relative coordinates", () => {
    const shape: PageBox = { x:0.2,y:0.2,w:0.6,h:0.6,blockId:null,text:"",elementId:"sld:1/sp:2",elementKind:"shape" };
    const boxes: PageBox[] = [shape,...Array.from({length:10},(_,i) => ({...shape, w:.02,h:.01,elementId:"small"+i})),
      {...shape,x:.25,w:.18,h:.2,elementKind:"picture",elementId:"photo1"},
      {...shape,x:.52,w:.18,h:.2,elementKind:"picture",elementId:"photo2"}];
    const match = matchRegionToNativeElements(boxes, shape);
    expect(match.anchorTargets?.slice(0,2)).toEqual(["photo1","photo2"]);
    const prompt = buildTargetedEditPrompt({relPath:"sample.pptx",blockId:null,paragraphText:"",instruction:"edit",coordSpace:match.coordSpace,...match.normRect});
    expect(prompt).not.toContain("100%×100%");
    expect(prompt).toContain("完整元素");
  });

  it("keeps independent regions through immediate and batch feedback", async () => {
    const {root,relPath} = await sample();
    const regions = [1,2].map(page => ({page,x:.1,y:.2,w:.12,h:.15,ids:["id"+page]}));
    const result = await prepareTargetedBlockDispatch({root,relPath,blockId:null,instruction:"Compare",regions});
    expect(result.prompt).toContain("id2");
    expect((await readDocState(root,relPath)).annotations[0]?.regions).toEqual(regions);
    expect((await prepareAgentFeedback({root,relPath})).prompt).toContain("id2");
  });

  it("checks version and path, then preserves the replaced file before restoring", async () => {
    const {root,relPath,abs,version} = await sample();
    const original = await version();
    const {snapshotId} = await captureReview(root,relPath,original);
    const other = "another.html";
    await writeFile(join(root,other), "<p>Other</p>");
    await writeFile(abs, "<p>Changed with new text</p>");
    await expect(restoreReview(root,other,original,snapshotId!)).rejects.toThrow("unavailable");
    await expect(restoreReview(root,relPath,original,snapshotId!)).rejects.toThrow("changed");
    await restoreReview(root,relPath,await version(),snapshotId!);
    expect(await readFile(abs,"utf8")).toBe("<p>Original</p>");
    const dir = join(root,".paseo-doc-editor","backups",docKey(relPath));
    expect(await readFile(join(dir,(await readdir(dir))[0]!),"utf8")).toBe("<p>Changed with new text</p>");
  });
});
