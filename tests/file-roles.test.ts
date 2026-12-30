import { mkdir, mkdtemp, readFile, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultDocPath, docRole, groupDocsByRecency, matchesRole, roleName, ROLE_FILTERS } from "../shared/doc-organize";
import { docSummarySchema, type DocSummary } from "../shared/types";
import { listMarkedFiles, readFileRoles, updateFileRoles } from "../server/file-roles";
import { scanWorkspaceDocs } from "../server/workspace";
import { listWorkspaceDocSummaries } from "../server/service";
import { createDocEditorTools } from "../server/tools";
import { setFileRoleRpc } from "../shared/rpc";

const mockDoc = (relPath: string): DocSummary => ({
  name: path.basename(relPath), folder: path.dirname(relPath), relPath, ext: "png",
  version: "1", size: 10, mtimeMs: 1, openAnnotations: 0, nativeComments: 0,
  pendingUserEdits: 0, trackedChanges: 0,
});

describe("persistent workspace file roles", () => {
  let root: string;
  const target = "docs/审阅效果.png";
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "dde-roles-"));
    await mkdir(path.join(root, "docs"));
    await writeFile(path.join(root, target), "original");
    await writeFile(path.join(root, "other.html"), "<p>data</p>");
  });

  it("keeps inferred clutter out of working files, retaining pending items, search and manual overrides", () => {
    for (const p of ["images/审阅效果_2026.png", "images/清稿预览.png", "docs/历史归档_20261229/page.html",
                     "images/归档_20261229/a.png", "outputs/step/draft.docx", "experiments/check/a.html"]) {
      const doc = mockDoc(p);
      expect(matchesRole(doc, "working")).toBe(false);
      expect(matchesRole(doc, "working", true)).toBe(true);
      expect(matchesRole(doc, "process")).toBe(true);
      expect(matchesRole({ ...doc, openAnnotations: 1 }, "working")).toBe(true);
      expect(matchesRole({ ...doc, fileLabel: { source: "manual", role: "target" } }, "working")).toBe(true);
    }
    expect(docRole(mockDoc("images/图.jpg"))).toBe("unmarked");
    expect(docRole(mockDoc("docs/参考资料/图.png"))).toBe("reference");
    for (const locale of ["zh-CN","zh-TW","en","ja","ko"]) {
      for (const role of ROLE_FILTERS) expect(roleName(role, locale)).not.toMatch(/^role\./);
    }
  });

  it("shows labels in the full and compact lists, reuses paths and never touches the source", async () => {
    const before = await listWorkspaceDocSummaries(root);
    await updateFileRoles(root, [{ relPath: target, role: "target" }], "manual");
    const updated = await listWorkspaceDocSummaries(root);
    expect(updated.version).not.toBe(before.version);
    const docs = updated.documents.map(d => docSummarySchema.parse(d));
    expect(defaultDocPath(docs)).toBe(target);
    expect(groupDocsByRecency(docs, new Set())[0].items[0].relPath).toBe(target);
    expect((await listWorkspaceDocSummaries(root, { fastMode: true })).documents).toEqual(docs);
    await writeFile(path.join(root, target), "new contents");
    const tool = createDocEditorTools().find(t => t.name === "doc_editor_file_roles")!;
    const run = (args: object) => tool.execute(args, { agent: { cwd: root } } as never);
    const result = await run({ files: [{ relPath: target, role: "process" }, { relPath: "other.html", role: "demo" }] });
    expect(result.text).toContain('"protected":true');
    expect((await run({ role: "target" })).text).toContain(target);
    expect((await run({})).text).toContain("demo");
    expect(await readdir(path.join(root, "docs"))).toEqual(["审阅效果.png"]);
    expect(await readFile(path.join(root, target), "utf8")).toBe("new contents");
    expect((await readFileRoles(root)).get(target)).toEqual({ source: "manual", role: "target" });
    await updateFileRoles(root, [{ relPath: target, role: null }], "manual");
    expect((await readFileRoles(root)).has(target)).toBe(false);
    expect((await listMarkedFiles(root)).length).toBe(1);
  });

  it("serializes role writes, validates the entire batch, and refuses links and hidden paths", async () => {
    await Promise.all([
      updateFileRoles(root, [{ relPath: target, role: "target" }], "manual"),
      updateFileRoles(root, [{ relPath: "other.html", role: "demo" }], "ai"),
      updateFileRoles(root, [{ relPath: target, role: "process" }], "ai"),
    ]);
    await symlink(path.join(root,"other.html"), path.join(root,"link.html"));
    for (const relPath of ["link.html", "../file.docx", "/file.html", ".hidden", "docs", "missing.png"]) {
      await expect(updateFileRoles(root, [{ relPath: "other.html", role: "process" },{ relPath, role: "target" }], "ai")).rejects.toThrow();
    }
    expect((await readFileRoles(root)).get(target)?.role).toBe("target");
    expect((await readFileRoles(root)).get("other.html")?.role).toBe("demo");
    expect(setFileRoleRpc.input.safeParse({ workspaceId: "w", relPath: target, role: "unknown" }).success).toBe(false);
  });

  it("still lists files when a damaged catalog cannot safely accept writes", async () => {
    await mkdir(path.join(root, ".paseo-doc-editor"));
    const catalog = path.join(root, ".paseo-doc-editor", "file-roles.json");
    await writeFile(catalog, "incomplete");
    expect((await listWorkspaceDocSummaries(root)).documents.length).toBe(2);
    await expect(updateFileRoles(root, [{ relPath: target, role: "target" }], "ai")).rejects.toThrow();
    expect(await readFile(catalog, "utf8")).toBe("incomplete");
  });

  it("retains an old marked image ahead of newer previews when scan slots are limited", async () => {
    await utimes(path.join(root, target), 1000, 1000);
    await writeFile(path.join(root, "recent.png"),"data");
    await writeFile(path.join(root, "检查预览.png"),"data");
    await updateFileRoles(root, [{ relPath: target, role: "target" }], "manual");
    const labels = await readFileRoles(root);
    const docs = await scanWorkspaceDocs(root,{ maxImages: 1, maxFiles: 1, labels });
    expect(docs[0].relPath).toBe(target);
  });
});
