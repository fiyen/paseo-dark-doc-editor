import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { LocalBridgeServer } from "../server/bridge";
import { editDocumentBlocks, getDocumentVersionInfo, reviewOfficeConflict } from "../server/service";
import { parseDocxBuffer, patchDocxBuffer } from "../server/ooxml";
import { DEFAULT_SETTINGS } from "../shared/settings";
import { makeFileVersion } from "../server/workspace";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "office-sync-"));
  const relPath = "test.docx", absPath = path.join(root, relPath);
  const zip = new JSZip();
  zip.file("word/document.xml", '<w:document><w:body><w:p><w:r><w:t>before</w:t></w:r></w:p><w:p><w:r><w:t>other</w:t></w:r></w:p></w:body></w:document>');
  const base = await zip.generateAsync({ type: "nodebuffer" });
  await writeFile(absPath, base);
  const st = await stat(absPath);
  const version = makeFileVersion(st.size, st.mtimeMs);
  let payload = base;
  let command: (id:string) => void = () => {};
  let code = 0;
  const upstream = createServer(async(req,res) => {
    if (req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      command(JSON.parse(Buffer.concat(chunks).toString()).userdata);
      res.end(JSON.stringify({ error: code }));
    } else res.end(payload);
  });
  await new Promise<void>(r => upstream.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + (upstream.address() as {port:number}).port;
  const bridge = new LocalBridgeServer(async()=>({...DEFAULT_SETTINGS, onlyofficeUrl:url}));
  await bridge.ensureStarted();
  const session = bridge.createOnlyOfficeSession({
    absPath, relPath, workspaceRoot:root, ext:"docx", version, darkTheme:false, darkPaper:false,
  });
  const key = session.sessionKey;
  const token = session.editorPath.split("/").pop();
  const endpoint = bridge.getLocalOrigin() + "/__dde__/oo/";
  await (await fetch(endpoint + "file/" + token)).arrayBuffer();
  return {
    root, relPath, absPath, bridge, base, key,
    setCode(n:number) { code = n; },
    commandId() { return new Promise<string>(resolve=>{ command=resolve; }); },
    save() { return bridge.forceSave(absPath, key); },
    async patch() {
      return editDocumentBlocks({root, relPath, source:"agent", autoBackup:true,
        patches:[{blockId:"p:0",newText:"agent"}]});
    },
    disk() { return readFile(absPath); },
    async texts() { return (await parseDocxBuffer(await readFile(absPath))).blocks.map(b=>b.text); },
    info() { return getDocumentVersionInfo(root, relPath, bridge); },
    ack(ver:string) { return bridge.acknowledgeOfficePatch(absPath,key,ver); },
    async callback(data:Buffer, status = 6, userdata?:string) {
      payload = data;
      const result = await fetch(endpoint+"callback/"+token, {
        method:"POST",body:JSON.stringify({status,url,userdata}),
      });
      expect(result.status).toBe(200);
      await result.json();
    },
    async close() {
      await bridge.close();
      await new Promise<void>(r=>upstream.close(()=>r()));
    },
  };
}
async function change(bytes:Buffer, blockId:string, newText:string) {
  return (await patchDocxBuffer(bytes,[{blockId,newText}])).buffer;
}

describe("editor save and live Agent edits", () => {
  it("confirms the exact patch and saves repeated human edits in the same paragraph", async () => {
    const f = await fixture();
    try {
      const {version} = await f.patch();
      expect(await f.ack("not-the-issued-version")).toBe(false);
      expect(await f.ack(version)).toBe(true);
      await f.callback(await change(await f.disk(),"p:0","manual"));
      await f.callback(await change(await f.disk(),"p:0","manual again"));
      expect(await f.texts()).toEqual(["manual again","other"]);
      expect((await f.info()).lastStaleConflict).toBeNull();
    } finally { await f.close(); }
  });
  it("ignores an echoed patch, then saves a new edit and protects against an old close", async () => {
    const f = await fixture();
    try {
      await f.patch();
      await f.callback(await f.disk());
      expect((await f.info()).lastStaleConflict).toBeNull();
      await f.callback(f.base,2);
      expect(await f.texts()).toEqual(["agent","other"]);
      await f.callback(await change(await f.disk(),"p:0","follow up"));
      expect(await f.texts()).toEqual(["follow up","other"]);
    } finally { await f.close(); }
  });
  it("combines independent paragraph edits without allowing the old closing save to undo the merge", async () => {
    const f = await fixture();
    try {
      await f.patch();
      const edited = await change(f.base, "p:1", "manual");
      const id = f.commandId();
      const receipt = f.save();
      await f.callback(edited,6,await id);
      expect(await receipt).toMatchObject({ok:true,reload:true});
      expect((await f.info()).lastStaleConflict).toBeNull();
      await f.callback(edited,2);
      expect(await f.texts()).toEqual(["agent","manual"]);
    } finally { await f.close(); }
  });
  it("does not treat command acceptance or another request's callback as confirmation", async () => {
    const f = await fixture();
    try {
      const id = f.commandId();
      let settled = false;
      const receipt = f.save().then(r=>{settled=true;return r;});
      const request = await id;
      expect(request).toBeTruthy();
      await f.callback(f.base,6,"unrelated");
      expect(settled).toBe(false);
      await f.callback(await change(f.base,"p:1","manual"),6,request);
      expect((await receipt).ok).toBe(true);
      expect(await f.texts()).toEqual(["before","manual"]);
    } finally { await f.close(); }
  });
  it("retains both sides of an overlapping edit and never confirms it on 'no changes'", async () => {
    const f = await fixture();
    try {
      await f.patch();
      const id = f.commandId();
      const receipt = f.save();
      const user = await change(f.base,"p:0","unsaved");
      await f.callback(user,6,await id);
      const result = await receipt;
      expect(result.ok).toBe(false);
      expect(await readFile(path.join(f.root,result.snapshotPath!))).toEqual(user);
      const at = (await f.info()).lastStaleConflict!.at;
      const preview = await reviewOfficeConflict(f.root, f.relPath, at);
      expect(preview.rows).toEqual([{ blockId: "p:0", disk: "agent", editor: "unsaved", safe: true }]);
      await expect(reviewOfficeConflict(f.root, f.relPath, at - 1)).rejects.toThrow("Conflict changed");
      expect(await f.texts()).toEqual(["agent","other"]);
      f.setCode(4);
      expect((await f.save()).ok).toBe(false);
    } finally { await f.close(); }
  });
});
