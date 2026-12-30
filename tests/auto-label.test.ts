import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { AutoLabelRun, autoLabelPrompt, labelCandidates, type AutoLabelApi } from "../client/auto-label";
import { sendMessageToAgent, type AgentOption } from "../client/agents";
import { autoLabelTool, labelingProgress, startLabeling } from "../server/auto-label";
import { readFileRoles, updateFileRoles } from "../server/file-roles";
import { scanWorkspaceDocs } from "../server/workspace";
import { listWorkspaceDocSummaries } from "../server/service";

const agent = { id: "here", workspaceId: "ws", title: "讨论", isCurrentWorkspace: true } as AgentOption;

async function setup(names: string[]) {
  const root = await mkdtemp(path.join(os.tmpdir(), "dde-label-"));
  await Promise.all(names.map(name => writeFile(path.join(root, name), "sample")));
  const docs = await scanWorkspaceDocs(root);
  const job = await startLabeling(root, "ws", agent.id, docs);
  async function run(labels?: object, overrides: object = {}) {
    const input = autoLabelTool.input.parse({ batchId: job.batchId, labels });
    return autoLabelTool.execute(input, { agent: { ...agent, cwd: root, ...overrides } } as never);
  }
  return { root, job, run };
}

describe("agent file classification", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("labels 129 files through one session, safely advancing the page and persisting all labels", async () => {
    const paths = Array.from({ length: 129 }, (_, i) => "sample-" + i + (i < 115 ? ".png" : i < 126 ? ".html" : ".docx"));
    const { root, job, run } = await setup(paths);
    expect(job.total).toBe(129);
    expect(autoLabelPrompt(job, "zh-CN")).not.toContain("sample-");
    let result = JSON.parse((await run()).text!);
    const sizes = [];
    for (let i = 0; i < 3; i++) {
      const groups = { process: [] as number[], demo: [] as number[], target: [] as number[] };
      sizes.push(result.next.length);
      for (const item of result.next) {
        const key = item.path.endsWith(".png") ? "process" : item.path.endsWith(".html") ? "demo" : "target";
        groups[key].push(item.id);
      }
      result = JSON.parse((await run(groups)).text!);
    }
    expect(sizes).toEqual([60,60,9]);
    expect(result).toMatchObject({ done: true, marked:129, skipped:0, next:[] });
    expect(labelingProgress("ws", job.batchId)).toMatchObject({ marked:129 });
    expect(labelCandidates((await listWorkspaceDocSummaries(root, { fastMode:true })).documents)).toHaveLength(0);
    expect(await readFile(path.join(root,paths[0]), "utf8")).toBe("sample");
  });

  it("protects manual, concurrent and stale files, respects the filter and counts uncertain results", async () => {
    const { root, job, run } = await setup(["a.html", "b.png", "c.png", "d.png", "e.png", "预览.png"]);
    const { next } = JSON.parse((await run()).text!);
    expect(next.length).toBe(5);
    await updateFileRoles(root, [{ relPath: next[0].path, role:"target" }],"manual");
    await updateFileRoles(root, [{ relPath: next[1].path, role:"reference" }],"ai");
    await writeFile(path.join(root,next[2].path),"changed file");
    const result = JSON.parse((await run({process:[1,2,3,4], skip:[5]})).text!);
    expect(result).toMatchObject({ done:true, marked:1, skipped:4 });
    const labels = await readFileRoles(root);
    expect(labels.get(next[0].path)).toEqual({ role:"target", source:"manual" });
    expect(labels.get(next[1].path)?.role).toBe("reference");
    expect(labels.get(next[2].path)).toBeUndefined();
    expect(labels.get(next[3].path)?.role).toBe("process");
    expect(labels.get(next[4].path)).toBeUndefined();
    const docs = (await listWorkspaceDocSummaries(root)).documents;
    const selected = labelCandidates(docs.filter(d => d.relPath === next[4].path));
    expect((await startLabeling(root, "ws", agent.id, selected)).total).toBe(1);
    expect(labelingProgress("elsewhere", job.batchId)).toBeNull();
  });

  it("rejects wrong recipients, malformed pages and expired batches without partial writes", async () => {
    const { root, run } = await setup(["a.html","b.png"]);
    for (const overrides of [{ id:"wrong" },{ workspaceId:"wrong" },{ cwd:path.dirname(root) }]) {
      expect((await run(undefined, overrides)).isError).toBe(true);
    }
    for (const labels of [{process:[1]}, {demo:[1],skip:[1]}, {process:[1,3]}]) {
      expect((await run(labels)).isError).toBe(true);
    }
    expect((await readFileRoles(root)).size).toBe(0);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now()+61*60*1000);
    expect((await run()).isError).toBe(true);
  });

  it("queues once to the chosen session and refreshes only after a confirmed result", async () => {
    vi.useFakeTimers();
    const job = { batchId: "test", marked: 0, total: 1, skipped: 0 };
    const send = vi.fn();
    const ref = vi.fn(() => ({send}));
    const api: AutoLabelApi = {
      startLabeling: vi.fn(async () => job),
      labelingProgress: vi.fn(async () => ({...job, marked:1})),
      sendToAgent: (text,id) => sendMessageToAgent({agents:{ref}} as never,id,text),
    };
    const client = new AutoLabelRun();
    const changed = vi.fn();
    const start = () => client.start(api,agent,[{relPath:"draft.html",version:"v"}],"zh-CN",changed);
    await Promise.all([start(),start()]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(ref).toHaveBeenCalledWith("here");
    expect(send).toHaveBeenCalledWith(expect.stringContaining("doc_editor_auto_label"),{activeTurnBehavior:"queue"});
    expect(client.state.busy).toBe(true);
    expect(changed.mock.calls.at(-1)?.[1]).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(client.state.busy).toBe(false);
    expect(changed.mock.calls.at(-1)?.[1]).toBe(true);
    expect(client.state.message).toContain("已标注 1");
  });

  it("never sends an empty batch or retries an unconfirmed send", async () => {
    const job = { batchId:"test", marked:0, total:1, skipped:0 };
    const send = vi.fn(async () => { throw new Error("no confirmation"); });
    const api = { startLabeling:vi.fn(async () => job), sendToAgent:send, labelingProgress:vi.fn() };
    const run = new AutoLabelRun();
    const files = [{relPath:"x",version:"v"}];
    await run.start(api,agent,[],"zh-CN",vi.fn());
    await run.start(api,undefined,files,"zh-CN",vi.fn());
    expect(api.startLabeling).not.toHaveBeenCalled();
    await run.start(api,agent,files,"zh-CN",vi.fn());
    expect(send).toHaveBeenCalledTimes(1);
    expect(run.state).toMatchObject({ busy:false, error:true });
    expect(api.labelingProgress).not.toHaveBeenCalled();
  });
});
