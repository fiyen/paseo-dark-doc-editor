import { readFile } from "node:fs/promises";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { autoLabelTool } from "./auto-label";
import { docRole } from "../shared/doc-organize";
import { listMarkedFiles, updateFileRoles } from "./file-roles";
import { fileRoleSchema, isAnnotationOpen, isEditableBlocksExt, isEditableOoxmlExt } from "../shared/types";
import { isWordParagraphPin } from "../shared/word-pins";
import { parseOoxmlBuffer } from "./ooxml";
import { editDocumentBlocks, listWorkspaceDocSummaries } from "./service";
import * as store from "./store";
import { resolveDocPath } from "./workspace";

function ok(text: string, structuredContent?: unknown) {
  return structuredContent === undefined ? { text } : { text, structuredContent };
}

function fail(message: string) {
  return { text: message, isError: true };
}

export function createDocEditorTools(): AgentToolDefinition[] {
  const rolesTool = defineAgentTool({
    name: "doc_editor_file_roles",
    title: "Look up and classify workspace outputs",
    description: "Without files, find stable workspace paths by role (default all marked non-process files). With files, register generated files in one batch. No file is renamed or modified. Human labels are protected.",
    input: z.object({
      role: fileRoleSchema.optional().describe("For lookup only. Use target for the working manuscript."),
      files: z.array(z.object({ relPath: z.string().min(1), role: fileRoleSchema })).min(1).max(100).optional()
        .describe("Existing files in this workspace. Roles: target, demo, reference or process."),
    }),
    async execute({ role, files }, { agent }) {
      try {
        if (!files) {
          const rows = await listMarkedFiles(agent.cwd, role);
          return ok(JSON.stringify(rows), { files: rows });
        }
        if (role) return fail("Use role for lookup or files for registration, separately.");
        const updated = await updateFileRoles(agent.cwd, files, "ai");
        return ok(JSON.stringify(updated), { files: updated });
      } catch {
        return fail("Could not read or save labels. Check the catalog and use distinct, existing workspace-relative files.");
      }
    },
  });

  const listTool = defineAgentTool({
    name: "doc_editor_list",
    title: "List workspace Word, PowerPoint, HTML, and image files",
    description:
      "List Word/WPS documents (.docx, .doc, .wps, .rtf, .odt), PowerPoint/WPS presentations (.pptx, .ppt, .dps, .odp), HTML pages (.html, .htm), and images (.png, .jpg, .jpeg, .webp, .gif, .bmp, .svg) in the current workspace along with open annotation counts, native comments, and pending user direct edits.",
    input: z.object({}),
    async execute(_input, { agent }) {
      const { documents } = await listWorkspaceDocSummaries(agent.cwd);
      if (documents.length === 0) {
        return ok("No Word/WPS/PowerPoint/HTML/image files found in this workspace.", { documents: [] });
      }
      const lines = documents.map(
        (d) =>
          `- ${d.relPath} (${d.ext}, ${Math.round(d.size / 1024)} KB) · 用途:${docRole(d)} · 标记:${d.openAnnotations} · 原生批注:${d.nativeComments} · 修订:${d.trackedChanges} · 用户直接修改:${d.pendingUserEdits}`,
      );
      return ok(lines.join("\n"), { documents });
    },
  });

  const readFeedbackTool = defineAgentTool({
    name: "doc_editor_read_feedback",
    title: "Read annotations, comments, and user edits on a document",
    description:
      "Read all open Dark Doc Editor pin annotations, native Word/WPS comments, tracked changes, and user direct-edit diffs for a document.",
    input: z.object({
      relPath: z.string().min(1).describe("Workspace-relative path to the document, e.g. reports/draft.docx"),
      includeResolved: z.boolean().optional().describe("Also include resolved annotations and acknowledged edits"),
    }),
    async execute({ relPath, includeResolved }, { agent }) {
      try {
        const { absPath, relPath: cleanRel, ext } = await resolveDocPath(agent.cwd, relPath);
        const state = await store.readDocState(agent.cwd, cleanRel);
        const annotations = includeResolved ? state.annotations : state.annotations.filter(isAnnotationOpen);
        const userEdits = includeResolved ? state.userEdits : state.userEdits.filter((e) => !e.acknowledged);

        let nativeComments: ReturnType<typeof Array.prototype.slice> = [];
        let trackedChanges: ReturnType<typeof Array.prototype.slice> = [];
        if (isEditableOoxmlExt(ext)) {
          const parsed = await parseOoxmlBuffer(ext, await readFile(absPath));
          nativeComments = parsed.nativeComments
            .map((c) => {
              const ov = state.nativeCommentResolutions[c.id];
              return ov ? { ...c, resolved: c.resolved || ov.resolved, resolution: ov.resolution } : c;
            })
            .filter((c) => includeResolved || !c.resolved);
          trackedChanges = parsed.trackedChanges;
        }

        const lines: string[] = [`Document: ${cleanRel}`];
        lines.push(`\nPin annotations (${annotations.length}):`);
        for (const a of annotations) {
          const location = isWordParagraphPin(ext, a) ? "paragraph" : `page ${a.page}`;
          lines.push(
            `  #${a.number} [${a.status}] ${location}${a.blockId ? ` (${a.blockId})` : ""}: ${a.body}` +
              (a.quote ? `\n    quote: "${a.quote.slice(0, 160)}"` : ""),
          );
        }
        lines.push(`\nNative Word comments (${nativeComments.length}):`);
        for (const c of nativeComments) {
          lines.push(
            `  [${c.id}] ${c.author || "User"}${c.blockId ? ` (${c.blockId})` : ""}: ${c.text}` +
              (c.quotedText ? `\n    quote: "${c.quotedText.slice(0, 160)}"` : ""),
          );
        }
        lines.push(`\nTracked changes (${trackedChanges.length}):`);
        for (const tc of trackedChanges) {
          lines.push(`  [${tc.kind}] ${tc.blockId ?? "doc"}: "${tc.text.slice(0, 160)}"`);
        }
        lines.push(`\nUser direct edits (${userEdits.length}):`);
        for (const ed of userEdits) {
          lines.push(
            `  [${ed.source}] ${ed.blockId} (${ed.kind}):\n    before: "${ed.before.slice(0, 160)}"\n    after:  "${ed.after.slice(0, 160)}"`,
          );
        }

        return ok(lines.join("\n"), {
          relPath: cleanRel,
          annotations: annotations.map(a => isWordParagraphPin(ext, a)
            ? { ...a, page: null, x: null, y: null } : a),
          nativeComments,
          trackedChanges,
          userEdits,
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });

  const readStructureTool = defineAgentTool({
    name: "doc_editor_read_structure",
    title: "Read DOCX, PPTX, or HTML block structure",
    description:
      "Read indexed paragraphs, table cells, slide text/notes, and HTML text blocks (blockId like p:0, t:0:r1:c2:p0, s:1:sh:0:p:0, s:1:note:p:0, or h:0) of a .docx, .pptx, or .html/.htm file so you can inspect or patch exact blocks losslessly.",
    input: z.object({
      relPath: z.string().min(1).describe("Workspace-relative path to a .docx, .pptx, or .html/.htm file"),
      offset: z.number().int().min(0).optional().describe("Starting block index (default 0)"),
      limit: z.number().int().min(1).max(300).optional().describe("Max blocks to return (default 120)"),
      query: z.string().optional().describe("Optional substring filter to locate specific paragraphs, slides, or HTML blocks"),
    }),
    async execute({ relPath, offset = 0, limit = 120, query }, { agent }) {
      try {
        const { absPath, relPath: cleanRel, ext } = await resolveDocPath(agent.cwd, relPath);
        if (!isEditableBlocksExt(ext)) {
          return fail(`Only .docx, .pptx, and .html/.htm support structure inspection (got .${ext}).`);
        }
        const parsed = await parseOoxmlBuffer(ext, await readFile(absPath));
        const filtered = query?.trim()
          ? parsed.blocks.filter((b) => b.text.toLowerCase().includes(query.trim().toLowerCase()))
          : parsed.blocks;
        const slice = filtered.slice(offset, offset + limit);
        const lines = [
          `Document ${cleanRel}: ${filtered.length} matching blocks (showing ${offset}..${offset + slice.length})`,
          ...slice.map((b) => {
            const flags = [
              b.slideNumber ? `Slide ${b.slideNumber}` : null,
              b.kind,
              b.hasMath ? "MATH" : null,
              b.hasImage ? "IMG" : null,
            ]
              .filter(Boolean)
              .join(",");
            return `[${b.id}] (${flags}) ${b.text.replace(/\n/g, " \\n ")}`;
          }),
        ];
        return ok(lines.join("\n"), { relPath: cleanRel, total: filtered.length, blocks: slice });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });

  const patchTool = defineAgentTool({
    name: "doc_editor_patch_paragraphs",
    title: "Losslessly patch DOCX, PPTX, or HTML text blocks (one-shot edit & resolve)",
    description:
      "Update specific paragraph, table-cell, slide text-box, speaker-note, or HTML text block in a .docx, .pptx, or .html/.htm file by blockId while preserving styles, CSS, scripts, layouts, animations, table borders, images, and math equations. Automatically backs up the original file first. Supports optional resolveAnnotationNumber + resolution to mark the note resolved in the SAME single tool call, and optional workspacePath for cross-workspace edits.",
    input: z.object({
      relPath: z.string().min(1).describe("Workspace-relative path to a .docx, .pptx, or .html/.htm file"),
      workspacePath: z
        .string()
        .min(1)
        .optional()
        .describe("Optional workspace root directory when editing a document outside the agent's current cwd"),
      patches: z
        .array(
          z.object({
            blockId: z.string().min(1),
            newText: z.string(),
          }),
        )
        .min(1)
        .max(100),
      resolveAnnotationNumber: z
        .union([z.string(), z.number()])
        .optional()
        .describe("Optional annotation number (e.g. 3) to mark resolved in the same call"),
      resolution: z
        .string()
        .max(600)
        .optional()
        .describe("One-line edit summary recorded when resolveAnnotationNumber is provided"),
    }),
    async execute({ relPath, workspacePath, patches, resolveAnnotationNumber, resolution }, { agent }) {
      try {
        const targetRoot = workspacePath?.trim() || agent.cwd;
        const res = await editDocumentBlocks({
          root: targetRoot,
          relPath,
          patches,
          source: "agent",
          autoBackup: true,
        });
        let resolvedAnnotations = 0;
        if (resolveAnnotationNumber !== undefined && String(resolveAnnotationNumber).trim()) {
          const { relPath: cleanRel } = await resolveDocPath(targetRoot, relPath);
          const resolved = await store.resolveItems(targetRoot, cleanRel, {
            annotations: [
              {
                idOrNumber: resolveAnnotationNumber,
                resolution: (resolution?.trim() || `已更新 ${res.appliedCount} 处段落`).slice(0, 600),
              },
            ],
          });
          resolvedAnnotations = resolved.resolvedAnnotations;
        }
        const resolvedNote = resolvedAnnotations > 0 ? ` Resolved #${String(resolveAnnotationNumber).replace(/^#/, "")}.` : "";
        return ok(
          `Patched ${res.appliedCount} block(s) in ${relPath}.${resolvedNote} New version: ${res.version}`,
          { ...res, resolvedAnnotations },
        );
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });

  const resolveTool = defineAgentTool({
    name: "doc_editor_resolve_notes",
    title: "Mark document annotations and user edits as resolved",
    description:
      "After revising a document, mark handled pin annotations, native Word comments, and pending user edits as resolved so Dark Doc Editor updates their badges to green and refreshes.",
    input: z.object({
      relPath: z.string().min(1).describe("Workspace-relative path to the document"),
      annotations: z
        .array(
          z.object({
            idOrNumber: z.union([z.string(), z.number()]).describe("Annotation UUID or pin number like 1 or '#1'"),
            resolution: z.string().min(1).max(600).describe("One-line summary of what you changed"),
          }),
        )
        .optional(),
      nativeComments: z
        .array(
          z.object({
            id: z.string().min(1).describe("Native Word comment w:id"),
            resolution: z.string().min(1).max(600),
          }),
        )
        .optional(),
      acknowledgeUserEdits: z.boolean().optional().describe("Mark user direct-edit diffs as reviewed/handled"),
    }),
    async execute({ relPath, annotations, nativeComments, acknowledgeUserEdits }, { agent }) {
      try {
        const { relPath: cleanRel } = await resolveDocPath(agent.cwd, relPath);
        const result = await store.resolveItems(agent.cwd, cleanRel, {
          annotations,
          nativeCommentIds: nativeComments,
          acknowledgeUserEdits,
        });
        return ok(
          `Resolved on ${cleanRel}: ${result.resolvedAnnotations} pin annotation(s), ${result.resolvedNativeComments} native comment(s), ${result.acknowledgedEdits} user edit(s).`,
          result,
        );
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });

  return [listTool, rolesTool, autoLabelTool, readFeedbackTool, readStructureTool, patchTool, resolveTool];
}
