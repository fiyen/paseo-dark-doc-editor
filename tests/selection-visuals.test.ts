import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { SelectionImages } from "../client/visual-delivery";
import { sendMessageToAgent } from "../client/agents";
import { buildVisuals, pixelRect } from "../server/selection-visuals";
import { prepareAgentFeedback, prepareTargetedBlockDispatch } from "../server/service";
import { readDocState } from "../server/store";
import { makeFileVersion } from "../server/workspace";
import { asRegion, dispatchRegions, groupSelections, type MobileSelection } from "../shared/mobile-selection";
import { visualBundleSchema, type Region } from "../shared/types";

const area: Region = { page: 1, x: .12254, y: .2028, w: .251, h: .226, visual:true };
async function sample() {
  const root = await mkdtemp(join(tmpdir(), "dde-crop-"));
  const relPath = "test.png";
  const path = join(root,relPath);
  const source = await sharp({ create: { width:1000, height:800, channels:3, background:"#32aa56" } }).png().toBuffer();
  await writeFile(path, source);
  const st = await stat(path);
  return { root, relPath, path, source, expectedVersion:makeFileVersion(st.size,st.mtimeMs) };
}
describe("selection images sent to a visual agent", () => {
  it("retains the original marquee when a native shape uses a different coordinate system", () => {
    const pick: MobileSelection = { ...area, saveX:0,saveY:0,saveW:1,saveH:1,coordSpace:"element",
      anchorSelector:"sld:2/sp:17",blockIds:[],boxes:[],quote:"",isRegion:true };
    const r = dispatchRegions(pick,"version")![0]!;
    expect(r.binding).toMatchObject({ x:0,y:0,w:1,h:1,anchorSelector:pick.anchorSelector });
    expect(r).toMatchObject({ version:"version",visual:true });
    expect(pixelRect(r,1000,800)).toMatchObject({ left:122,top:162,right:374,bottom:344 });
    expect(pixelRect({...area,x:.99999,y:1},1000,800)).toMatchObject({ left:999,top:799,right:1000,bottom:800 });
    expect(dispatchRegions({...pick,isRegion:false},"version")).toBeUndefined();
    expect(asRegion({...pick,isRegion:false}).visual).toBe(false);
  });

  it("sends a real bounded image plus accurate coordinates while preserving manual attachments", async () => {
    const file = await sample();
    const result = await prepareTargetedBlockDispatch({...file,blockId:null,regions:[area],intent:"ask",instruction:"What is this?"});
    expect(result.annotation).toBeNull();
    expect(result.prompt).toContain("12.254%");
    const bundle = visualBundleSchema.parse(result.visuals);
    const manual = {images:[{data:"manual",mimeType:"image/png"}]};
    const out = await new SelectionImages().outgoing(result.prompt,bundle,"en",manual);
    expect(out.prompt).toContain("(122,162) → (374,344)");
    expect(out.prompt).toContain(file.expectedVersion);
    expect(out.media!.images![1]).toEqual(manual.images[0]);
    const bytes = Buffer.from(out.media!.images![0]!.data,"base64");
    const img = sharp(bytes);
    const meta = await img.metadata();
    expect(meta.width).toBeGreaterThan(252);
    expect(meta.width).toBeLessThan(350);
    const {data, info} = await img.removeAlpha().raw().toBuffer({resolveWithObject:true});
    const offset = (Math.floor(info.height/2)*info.width + Math.floor(info.width/2))*3;
    expect([...data.subarray(offset,offset+3)]).toEqual([50,170,86]);
    expect(data.includes(Buffer.from([226,73,39]))).toBe(true);
    let sent: unknown;
    const api = {agents:{ref:()=>({send: async (_: string, opts: unknown)=>{sent=opts;}})}};
    await sendMessageToAgent(api as never,"mock",out.prompt,out.media);
    expect(sent).toMatchObject({activeTurnBehavior:"queue",images:out.media!.images});
    expect(await readFile(file.path)).toEqual(file.source);
  });

  it("stores geometry only and regenerates ordered crops for pending notes on send",async()=>{
    const file = await sample();
    const regions = [area,{...area,x:.72,y:.72}].map(r=>({...r,version:file.expectedVersion}));
    const edit = await prepareTargetedBlockDispatch({...file,blockId:null,regions,instruction:"Align"});
    const state = await readDocState(file.root,file.relPath);
    expect(JSON.stringify(state)).not.toContain("iVBOR");
    expect(state.annotations[0]?.regions).toEqual(regions);
    const batch = await prepareAgentFeedback(file);
    expect(batch.visuals?.overview).toBe(3);
    expect(batch.visuals?.images).toEqual(edit.visuals?.images);
    expect(batch.visuals?.items.map(i=>[i.note,i.index,i.image])).toEqual([[1,1,1],[1,2,2]]);
    const out = await new SelectionImages().outgoing(batch.prompt,batch.visuals,"zh-CN");
    expect(out.prompt).toContain("标记 #1 · 选区 2 · 附图 2");
    expect(out.media?.images).toHaveLength(3);
    expect((await prepareAgentFeedback({...file,annotationIds:[]})).visuals).toBeUndefined();
  });

  it("keeps all 24 crops mapped to six contact sheets",async()=>{
    const file = await sample();
    const targets = Array.from({length:24},(_,i)=>({area:{...area,x:i/40},index:i+1}));
    const result = await buildVisuals(file.path,"png",file.expectedVersion,150,targets);
    expect(result?.images).toHaveLength(6);
    expect(result?.items.at(-1)).toMatchObject({image:6,tile:4,index:24});
    expect(result?.incomplete).toBe(false);
  });

  it("blocks a changed source before creating a note and skips preview work for text",async()=>{
    const file = await sample();
    await expect(prepareTargetedBlockDispatch({...file,expectedVersion:"stale",blockId:null,regions:[area],instruction:"fix"}))
      .rejects.toThrow("changed");
    expect((await readDocState(file.root,file.relPath)).annotations).toHaveLength(0);
    const line: MobileSelection = {page:1,x:.1,y:.1,quote:"text",blockIds:["b1"],boxes:[]};
    const group = groupSelections([line,{...line,page:2}])!;
    const text = await prepareTargetedBlockDispatch({...file,blockId:null,regions:group.regions,instruction:"compare",intent:"ask"});
    expect(text.visuals).toBeUndefined();
  });

  it("keeps the location explicit if the page cache is absent and never uses a different version", async () => {
    const file = await sample();
    const missing = await buildVisuals(file.path,"pptx",file.expectedVersion,150,[{area,index:1}]);
    expect(missing).toMatchObject({ incomplete:true, images:[] });
    const stale = await buildVisuals(file.path,"png",file.expectedVersion,150,[{area:{...area,version:"old"},index:1}]);
    expect(stale).toMatchObject({ incomplete:true, images:[] });
    const fallback = await new SelectionImages().outgoing("Verify position",missing,"en");
    expect(fallback.prompt).toContain("Verify against the current source");
    expect(fallback.media).toBeUndefined();
  });

  it("pairs HTML snapshots by selection id, including a missing frame",async()=>{
    const file = await sample();
    const targets = ["first","missing","last"].map((id,i)=>({area:{...area,capture:{id,width:500,height:300}},index:i+1}));
    const visuals = await buildVisuals(file.path,"html",file.expectedVersion,150,targets);
    const cache = new SelectionImages();
    cache.receive({id:"last",data:"/9j/AABB"});
    cache.receive({id:"missing",data:""});
    const pending = cache.outgoing("question",visuals,"en");
    cache.receive({id:"first",data:"/9j/CCDD"});
    const result = await pending;
    expect(result.media?.images?.map(p=>p.data)).toEqual(["/9j/CCDD","/9j/AABB"]);
    expect(result.prompt).toContain("Region 3 · Image 2");
    expect(result.incomplete).toBe(true);
  });
});
