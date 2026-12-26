import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { defineTranslations } from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import {
  FULL_NESTED_TRANSLATION_RESOURCES,
  isChineseLocale,
  MESSAGES,
  normalizeUiLocale,
  PASEO_TRANSLATION_RESOURCES,
  resolveUiLocale,
  SUPPORTED_LOCALES,
  toOnlyOfficeLang,
  tr,
} from "../shared/i18n";
import { enMessages } from "../shared/locales/en";
import { buildMobilePageFrameHtml } from "../shared/mobile-reader-html";
import {
  buildAgentFeedbackPrompt,
  buildTargetedAskPrompt,
  buildTargetedEditPrompt,
} from "../shared/prompts";
import { DEFAULT_SETTINGS, shouldSyncSettingsDraft } from "../shared/settings";
import {
  buildBlockPageIndex,
  extractSearchSnippets,
  filterLocateBlocks,
  findNearestHeading,
  findNextPageBlockId,
  formatBlockKindLabel,
  hitTestPageBoxes,
  matchTextToBlock,
} from "../shared/block-locate";
import {
  formatDocTypeBadge,
  formatExactDateTime,
  formatFileSize,
  formatModifiedDateTime,
  formatRelativeTime,
  groupDocsByFolder,
  groupDocsByRecency,
  isTempOrBackupDoc,
  matchesDocCategory,
  matchesDocQuery,
} from "../shared/doc-organize";
import { computeAndroidKeyboardInset } from "../shared/keyboard-inset";
import { orderBridgeCandidates, probeFastestBridgeOrigin } from "../shared/bridge-probe";
import {
  type DocBlock,
  type DocSummary,
  type RenderedPage,
  getConvertTargetExt,
  getImageMimeType,
  getOnlyOfficeDocumentType,
  isAiNativeComment,
  isEditableBlocksExt,
  isEditableOoxmlExt,
  isHtmlExt,
  isImageExt,
  isOfficeExt,
  isSlideExt,
  isVisualMediaExt,
  sanitizeUploadFileName,
  stripAiCommentPrefix,
} from "../shared/types";
import { sendMessageToAgent } from "../client/agents";
import { computeNonEmptyTransition } from "../shared/ime-input";
import { LocalBridgeServer, signJwtHs256 } from "../server/bridge";
import { extractPptxFontNames } from "../server/fonts";
import { parseImageDimensionsFromBuffer, readImageDimensions } from "../server/image-meta";
import {
  computeBlockDiffs,
  inspectOoxmlBadges,
  parseDocxBuffer,
  parseOoxmlBuffer,
  patchDocxBuffer,
  patchOoxmlBuffer,
} from "../server/ooxml";
import { renderDocumentPages } from "../server/renderer";
import {
  clearOoxmlBadgeCache,
  editDocumentBlocks,
  listWorkspaceDocSummaries,
  getDocumentVersionInfo,
  prepareAgentFeedback,
  prepareTargetedBlockDispatch,
} from "../server/service";
import * as store from "../server/store";

async function createRichTestDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/comments.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="Reviewer" w:date="2026-12-22T10:00:00Z">
    <w:p><w:r><w:t>请把这一段改得更简洁平实</w:t></w:r></w:p>
  </w:comment>
</w:comments>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:rPr><w:b/></w:rPr><w:t>一、研究背景与目标</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="both"/></w:pPr>
      <w:commentRangeStart w:id="1"/>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr><w:t>本文提出一种用于交通系统分析的新方法。</w:t></w:r>
      <w:commentRangeEnd w:id="1"/>
      <w:r><w:commentReference w:id="1"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>目标函数定义为：</w:t></w:r>
      <m:oMath><m:r><m:t>min Z = c^T x</m:t></m:r></m:oMath>
    </w:p>
    <w:p>
      <w:r><w:t>模型假设</w:t></w:r>
      <w:del w:id="10" w:author="Reviewer" w:date="2026-12-22T10:01:00Z"><w:r><w:delText>旧条件</w:delText></w:r></w:del>
      <w:ins w:id="11" w:author="Reviewer" w:date="2026-12-22T10:01:00Z"><w:r><w:t>新约束条件</w:t></w:r></w:ins>
    </w:p>
    <w:tbl>
      <w:tblPr><w:tblBorders><w:top w:val="single" w:sz="12"/></w:tblBorders></w:tblPr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>准确率</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>96.5%</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("Dark Doc Editor core engine", () => {
  it("parses paragraphs, tables, OMML math, native comments, and tracked changes", async () => {
    const buf = await createRichTestDocx();
    const parsed = await parseDocxBuffer(buf);

    expect(parsed.blocks.length).toBe(8);
    expect(parsed.blocks[0]).toMatchObject({ id: "p:0", kind: "heading", level: 1, text: "一、研究背景与目标" });
    expect(parsed.blocks[2]).toMatchObject({ id: "p:2", hasMath: true });
    expect(parsed.blocks[3]!.text).toContain("新约束条件");
    expect(parsed.blocks[3]!.text).not.toContain("旧条件");
    expect(parsed.blocks[7]).toMatchObject({ id: "t:0:r1:c1:p0", kind: "table_cell", text: "96.5%" });

    expect(parsed.nativeComments).toHaveLength(1);
    expect(parsed.nativeComments[0]).toMatchObject({
      id: "1",
      author: "Reviewer",
      text: "请把这一段改得更简洁平实",
      quotedText: "本文提出一种用于交通系统分析的新方法。",
      blockId: "p:1",
    });

    expect(parsed.trackedChanges).toHaveLength(2);
    expect(parsed.trackedChanges.map((c) => c.kind).sort()).toEqual(["delete", "insert"]);
  });

  it("losslessly patches paragraph and table cell while preserving styles, borders, math, and comment markers", async () => {
    const buf = await createRichTestDocx();
    const before = await parseDocxBuffer(buf);

    const { buffer: patched, applied } = await patchDocxBuffer(buf, [
      { blockId: "p:1", newText: "本文提出一种交通系统评价方法。" },
      { blockId: "p:2", newText: "目标函数如下：" },
      { blockId: "t:0:r1:c1:p0", newText: "98.2%" },
    ]);
    expect(applied).toHaveLength(3);

    const after = await parseDocxBuffer(patched);
    expect(after.blocks[1]!.text).toBe("本文提出一种交通系统评价方法。");
    expect(after.blocks[2]!.hasMath).toBe(true);
    expect(after.blocks[2]!.text).toContain("min Z = c^T x");
    expect(after.blocks[7]!.text).toBe("98.2%");
    expect(after.nativeComments).toHaveLength(1);
    expect(after.nativeComments[0]!.quotedText).toBe("本文提出一种交通系统评价方法。");

    // Verify font & table border XML survived intact
    const zip = await JSZip.loadAsync(patched);
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml).toContain('w:eastAsia="宋体"');
    expect(xml).toContain('<w:top w:val="single" w:sz="12"/>');

    const diffs = computeBlockDiffs(before.blocks, after.blocks, "canvas");
    expect(diffs).toHaveLength(3);
  });

  it("runs full annotation + direct edit + feedback prompt + agent resolve + LibreOffice page render pipeline", async () => {
    const tmpWorkspace = await mkdtemp(path.join(os.tmpdir(), "dde-test-"));
    const docPath = path.join(tmpWorkspace, "draft.docx");
    await writeFile(docPath, await createRichTestDocx());

    // 1. User adds pin annotation
    const ann = await store.addAnnotation(tmpWorkspace, "draft.docx", {
      page: 1,
      x: 0.35,
      y: 0.25,
      blockId: "p:1",
      quote: "本文提出一种用于交通系统分析的新方法。",
      body: "请补充说明数据来源。",
    });
    expect(ann.number).toBe(1);

    // 2. User directly edits table cell in Canvas mode
    const editRes = await editDocumentBlocks({
      root: tmpWorkspace,
      relPath: "draft.docx",
      patches: [{ blockId: "t:0:r1:c1:p0", newText: "97.8%" }],
      source: "canvas",
      autoBackup: true,
    });
    expect(editRes.edits).toHaveLength(1);
    expect(editRes.edits[0]).toMatchObject({ before: "96.5%", after: "97.8%" });

    // 3. Prepare combined prompt for Agent (explicitly test selective nativeCommentIds & tracked changes)
    const feedback = await prepareAgentFeedback({
      root: tmpWorkspace,
      relPath: "draft.docx",
      nativeCommentIds: ["1"],
      includeTrackedChanges: true,
      extraInstruction: "保持学术论文平实风格",

    });
    expect(feedback.counts).toEqual({
      annotations: 1,
      nativeComments: 1,
      trackedChanges: 2,
      userEdits: 1,
    });
    // Also verify excluding native comments works cleanly
    const cleanFeedback = await prepareAgentFeedback({
      root: tmpWorkspace,
      relPath: "draft.docx",
      nativeCommentIds: [],
      includeNativeComments: false,
      includeTrackedChanges: false,
    });
    expect(cleanFeedback.counts.nativeComments).toBe(0);
    expect(cleanFeedback.counts.trackedChanges).toBe(0);
    expect(feedback.prompt).toContain("请补充说明数据来源");
    expect(feedback.prompt).toContain("96.5%");
    expect(feedback.prompt).toContain("97.8%");
    expect(feedback.prompt).toContain("doc_editor_resolve_notes");

    // 4. Agent resolves items
    const resolved = await store.resolveItems(tmpWorkspace, "draft.docx", {
      annotations: [{ idOrNumber: 1, resolution: "已补充数据来源说明" }],
      nativeCommentIds: [{ id: "1", resolution: "已精简表述" }],
      acknowledgeUserEdits: true,
    });
    expect(resolved).toEqual({
      resolvedAnnotations: 1,
      resolvedNativeComments: 1,
      acknowledgedEdits: 1,
    });

    // 5. Real LibreOffice + pdftoppm + pdftotext rendering
    const parsed = await parseDocxBuffer(await readFile(docPath));
    const st = await stat(docPath);
    const rendered = await renderDocumentPages(docPath, `${st.mtimeMs}:${st.size}`, 110, parsed.blocks);
    expect(rendered.pages.length).toBeGreaterThanOrEqual(1);
    const page1Stat = await stat(rendered.pages[0]!.pngPath);
    expect(page1Stat.size).toBeGreaterThan(1000);
    expect(rendered.pages[0]!.boxes.length).toBeGreaterThan(0);

    // 6. LocalBridgeServer endpoints + JWT signing
    const bridge = new LocalBridgeServer(async () => ({
      ...DEFAULT_SETTINGS,
      onlyofficeJwtSecret: "test-secret",
    }));
    try {
      await bridge.ensureStarted();
      const pageUrl = bridge.registerPageImage(rendered.pages[0]!.pngPath);
      const imgRes = await fetch(pageUrl);
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get("content-type")).toBe("image/png");

      const sess = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWorkspace,
        relPath: "draft.docx",
        absPath: docPath,
        ext: "docx",
        version: `${st.mtimeMs}:${st.size}`,
        darkTheme: true,
        darkPaper: false,
      });
      const editorRes = await fetch(sess.editorUrl);
      expect(editorRes.status).toBe(200);
      const html = await editorRes.text();
      expect(html).toContain("DocsAPI.DocEditor");
      expect(html).toContain("theme-contrast-dark");

      const jwt = signJwtHs256({ hello: "world" }, "test-secret");
      expect(jwt.split(".")).toHaveLength(3);
    } finally {
      await bridge.close();
    }
  }, 45_000);

  it("organizes documents by temp/backup detection, multi-word search, recency, and folder tree", () => {
    const now = Date.now();
    const mk = (relPath: string, mtimeOffsetMs: number, openAnnotations = 0): DocSummary => {
      const parts = relPath.split("/");
      const name = parts.pop()!;
      return {
        relPath,
        name,
        folder: parts.join("/"),
        ext: "docx",
        size: 12000,
        mtimeMs: now - mtimeOffsetMs,
        version: "1:12000",
        openAnnotations,
        nativeComments: 0,
        trackedChanges: 0,
        pendingUserEdits: 0,
      };
    };

    const docs = [
      mk("docs/proposal_final.docx", 60_000),
      mk("docs/过程文件/proposal_v1_backup.docx", 120_000),
      mk("reports/quarter1/summary_a.docx", 3_600_000, 3),
      mk("archive/old_draft.docx", 20 * 86_400_000),
    ];

    expect(isTempOrBackupDoc(docs[0]!)).toBe(false);
    expect(isTempOrBackupDoc(docs[1]!)).toBe(true);
    expect(isTempOrBackupDoc(docs[3]!)).toBe(true);
    expect(matchesDocQuery(docs[2]!, "quarter1 summary_a")).toBe(true);
    expect(matchesDocQuery(docs[2]!, "quarter1 summary_b")).toBe(false);

    const recency = groupDocsByRecency(docs, new Set(["docs/proposal_final.docx"]), now);
    expect(recency[0]!.id).toBe("pinned");
    expect(recency[1]!.id).toBe("feedback");

    const folders = groupDocsByFolder(docs);
    expect(folders[folders.length - 1]!.isTempFolder).toBe(true);
  });

  it("locates blocks accurately (including duplicate disambiguation, snippets, page index) and dispatches targeted session edits", async () => {
    const sampleBlocks: DocBlock[] = [
      { id: "p:0", kind: "heading", level: 1, text: "1 研究背景", hasMath: false, hasImage: false },
      { id: "p:1", kind: "paragraph", text: "本段为通用说明，用于测试重复段落消歧。", hasMath: false, hasImage: false },
      { id: "p:2", kind: "paragraph", text: "上文紧接第一章的独特内容。", hasMath: false, hasImage: false },
      { id: "p:3", kind: "heading", level: 2, text: "4.2 关键性能指标", hasMath: false, hasImage: false },
      { id: "p:4", kind: "paragraph", text: "本段为通用说明，用于测试重复段落消歧。", hasMath: false, hasImage: false },
      { id: "p:5", kind: "paragraph", text: "系统端到端响应延迟控制在200ms以内，基准测试误差降至1.25%。", hasMath: false, hasImage: false },
    ];

    // Disambiguate duplicate paragraph using nextText
    const disambig = matchTextToBlock(sampleBlocks, {
      paragraphText: "本段为通用说明，用于测试重复段落消歧。",
      nextText: "系统端到端响应延迟控制在200ms以内",
    });
    expect(disambig?.block.id).toBe("p:4");
    expect(disambig?.confidence).toBe("exact");

    // Nearest heading lookup & multi-word search across section heading + body
    expect(findNearestHeading(sampleBlocks, "p:5")).toBe("4.2 关键性能指标");
    const filtered = filterLocateBlocks(sampleBlocks, "性能指标 1.25%");
    expect(filtered.map((b) => b.id)).toEqual(["p:5"]);

    // Search snippets for ONLYOFFICE SearchNext
    const snippets = extractSearchSnippets("1. 本方案采用分布式缓存机制，将系统端到端响应延迟控制在200ms以内。其余说明略。");
    expect(snippets.length).toBeGreaterThanOrEqual(1);
    expect(snippets[0]).toContain("本方案采用分布式缓存机制");

    // Block page index aggregates multi-line boxes for the same blockId
    const fakePages: RenderedPage[] = [
      {
        page: 3,
        width: 595,
        height: 842,
        imageUrl: "",
        boxes: [
          { x: 0.1, y: 0.2, w: 0.8, h: 0.03, text: "系统端到端响应延迟", blockId: "p:5" },
          { x: 0.1, y: 0.24, w: 0.6, h: 0.03, text: "降至1.25%", blockId: "p:5" },
        ],
      },
    ];
    const pageMap = buildBlockPageIndex(fakePages);
    expect(pageMap.get("p:5")?.page).toBe(3);
    expect(pageMap.get("p:5")?.rect.h).toBeCloseTo(0.07, 4);

    // Hit-test selects wide lines accurately even when tapping near left edge, groups all boxes of block, and ignores far margins
    const hitBoxes = [
      { x: 0.1, y: 0.2, w: 0.8, h: 0.03, text: "第一段长文本左侧", blockId: "p:5" },
      { x: 0.1, y: 0.24, w: 0.6, h: 0.03, text: "第一段第二行", blockId: "p:5" },
      { x: 0.1, y: 0.30, w: 0.18, h: 0.03, text: "左列标签", blockId: "t:0:r0:c0:p0" },
      { x: 0.30, y: 0.30, w: 0.60, h: 0.03, text: "右列正文内容", blockId: "t:0:r0:c1:p0" },
    ];
    const hitLeft = hitTestPageBoxes(hitBoxes, 0.14, 0.215);
    expect(hitLeft?.blockId).toBe("p:5");
    expect(hitLeft?.boxes).toHaveLength(2);
    const hitRightCell = hitTestPageBoxes(hitBoxes, 0.65, 0.315);
    expect(hitRightCell?.blockId).toBe("t:0:r0:c1:p0");
    expect(hitTestPageBoxes(hitBoxes, 0.5, 0.92)).toBeNull();
    expect(findNextPageBlockId(hitBoxes, "p:5")).toBe("t:0:r0:c0:p0");
    expect(findNextPageBlockId(hitBoxes, "t:0:r0:c0:p0")).toBe("t:0:r0:c1:p0");

    // End-to-end targeted dispatch on a real docx + ONLYOFFICE embedded plugin endpoints
    const tmpWorkspace = await mkdtemp(path.join(os.tmpdir(), "dde-locate-test-"));
    const docPath = path.join(tmpWorkspace, "target.docx");
    await writeFile(docPath, await createRichTestDocx());

    const dispatch = await prepareTargetedBlockDispatch({
      root: tmpWorkspace,
      relPath: "target.docx",
      blockId: null,
      selectedText: "交通系统分析",
      paragraphText: "本文提出一种用于交通系统分析的新方法。",
      page: 1,
      instruction: "把这段改得更平实具体，写明适用道路场景。",
      targetAgentId: "agent_12345678",
      targetAgentTitle: "文档润色会话",
      recordAnnotation: true,
    });

    expect(dispatch.resolvedBlockId).toBe("p:1");
    expect(dispatch.annotation?.status).toBe("open");
    expect(dispatch.annotation?.targetAgentId).toBe("agent_12345678");
    expect(dispatch.annotation?.targetAgentTitle).toBe("文档润色会话");
    expect(dispatch.prompt).toContain("[DarkDoc快改]");
    expect(dispatch.prompt).toContain("`p:1`");
    expect(dispatch.prompt).toContain("交通系统分析");
    expect(dispatch.prompt).toContain("把这段改得更平实具体");
    expect(dispatch.prompt).toContain(`resolveAnnotationNumber: ${dispatch.annotation!.number}`);
    expect(dispatch.prompt).toContain("doc_editor_patch_paragraphs");

    // Ask/chat intent: generates [DarkDoc提问], forbids editing .docx, and never records an annotation
    const askDispatch = await prepareTargetedBlockDispatch({
      root: tmpWorkspace,
      relPath: "target.docx",
      blockId: "p:1",
      selectedText: "交通系统分析",
      paragraphText: "本文提出一种用于交通系统分析的新方法。",
      page: 1,
      instruction: "这是什么，给我解释一下。",
      targetAgentId: "agent_12345678",
      targetAgentTitle: "文档润色会话",
      recordAnnotation: true,
      intent: "ask",
    });
    expect(askDispatch.resolvedBlockId).toBe("p:1");
    expect(askDispatch.annotation).toBeNull();
    expect(askDispatch.prompt).toContain("[DarkDoc提问]");
    expect(askDispatch.prompt).not.toContain("[DarkDoc快改]");
    expect(askDispatch.prompt).toContain("不要修改");
    expect(askDispatch.prompt).toContain("不要调用");
    expect(askDispatch.prompt).toContain("交通系统分析");
    expect(askDispatch.prompt).toContain("这是什么，给我解释一下。");

    // Verify agent edit records lastAgentPatch for ONLYOFFICE in-place partial updates
    const editRes = await editDocumentBlocks({
      root: tmpWorkspace,
      relPath: "target.docx",
      patches: [{ blockId: "p:1", newText: "本文提出一种面向城市路网评估的交通分析新方法。" }],
      source: "agent",
      autoBackup: false,
    });
    expect(editRes.appliedCount).toBe(1);
    const verAfterEdit = await getDocumentVersionInfo(tmpWorkspace, "target.docx");
    expect(verAfterEdit.lastAgentPatch?.version).toBe(editRes.version);
    expect(verAfterEdit.lastAgentPatch?.patches[0]?.blockId).toBe("p:1");
    expect(verAfterEdit.lastAgentPatch?.patches[0]?.inPlaceSafe).toBe(true);
    expect(verAfterEdit.lastAgentPatch?.patches[0]?.after).toContain("城市路网评估");

    // Verify ONLYOFFICE bridge exposes embedded system plugin assets including in-place patching
    const bridge = new LocalBridgeServer(async () => DEFAULT_SETTINGS);
    try {
      await bridge.ensureStarted();
      const sess = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWorkspace,
        relPath: "target.docx",
        absPath: docPath,
        ext: "docx",
        version: "1:100",
        darkTheme: true,
        darkPaper: false,
      });
      const editorHtml = await (await fetch(sess.editorUrl)).text();
      expect(editorHtml).toContain("pluginsData");
      expect(editorHtml).toContain("asc.{D4E2A910-7B3F-4E88-9C51-DA8C0DE71222}");
      expect(editorHtml).toContain("patch-result");
      expect(editorHtml).toContain('"name":"Reviewer"');

      const token = sess.editorPath.split("/").pop()!;
      const origin = bridge.getLocalOrigin();
      const cfgRes = await fetch(`${origin}/__dde__/oo-plugin/${token}/config.json`);
      expect(cfgRes.status).toBe(200);
      const cfg = (await cfgRes.json()) as {
        guid: string;
        variations: Array<{ isSystem: boolean; events: string[] }>;
      };
      expect(cfg.guid).toBe("asc.{D4E2A910-7B3F-4E88-9C51-DA8C0DE71222}");
      expect(cfg.variations[0]!.isSystem).toBe(true);
      expect(cfg.variations[0]!.events).toContain("onClick");
      expect(cfg.variations[0]!.events).toContain("onExternalMouseUp");

      const codeRes = await fetch(`${origin}/__dde__/oo-plugin/${token}/code.js`);
      expect(codeRes.status).toBe(200);
      const code = await codeRes.text();
      expect(code).toContain("AddContextMenuItem");
      expect(code).toContain("SearchNext");
      expect(code).toContain("GetCurrentParagraph");
      expect(code).toContain("selection-sync");
      expect(code).toContain("onExternalMouseUp");
      expect(code).toContain("apply-patches");

      const compactHtml = await (await fetch(`${sess.editorUrl}?compact=1`)).text();
      expect(compactHtml).toContain('"type":"desktop"');
      expect(compactHtml).toContain('"compactToolbar":true');
      expect(compactHtml).toContain('"hideRulers":true');

      const mobileHtml = await (await fetch(`${sess.editorUrl}?type=mobile`)).text();
      expect(mobileHtml).toContain('"type":"mobile"');
      expect(mobileHtml).toContain('"mode":"view"');
      expect(mobileHtml).toContain("ReactNativeWebView");
      expect(mobileHtml).toContain("/__dde__/oo/events/");

      const cmdRes = await fetch(`${origin}/__dde__/oo/cmd/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "capture-selection" }),
      });
      expect(cmdRes.status).toBe(200);
      const cmdJson = (await cmdRes.json()) as { ok?: boolean; delivered?: number };
      expect(cmdJson.ok).toBe(true);
      expect(cmdJson.delivered).toBe(0);
    } finally {
      await bridge.close();
    }
  });

  it("distinguishes @ai native comments from normal client review notes", () => {
    expect(isAiNativeComment("@ai 把这段改得更精炼")).toBe(true);
    expect(isAiNativeComment("@AI: 去掉英文缩写")).toBe(true);
    expect(isAiNativeComment("  @ai：核对1.25%基准数据")).toBe(true);
    expect(isAiNativeComment("＠ai改成平实表达")).toBe(true);
    expect(isAiNativeComment("@ai")).toBe(true);

    expect(isAiNativeComment("请审阅人确认此处项目交付节点")).toBe(false);
    expect(isAiNativeComment("联系 @alice 或参考 @airbnb 案例")).toBe(false);
    expect(isAiNativeComment("@air 指标待核")).toBe(false);

    expect(stripAiCommentPrefix("@ai 把这段改短")).toBe("把这段改短");
    expect(stripAiCommentPrefix("＠AI：精简两句")).toBe("精简两句");
    expect(stripAiCommentPrefix("普通批注不变")).toBe("普通批注不变");
  });

  it("keeps Android mobile client free of raw RNCWebView/external browser ONLYOFFICE and lifts inputs above keyboard", async () => {
    const nativeEditorSrc = await readFile(path.join(process.cwd(), "client/native-editor.tsx"), "utf8");
    expect(nativeEditorSrc).not.toContain("requireNativeComponent");
    expect(nativeEditorSrc).not.toContain("native-onlyoffice");
    expect(nativeEditorSrc).not.toContain('typeof HtmlFrame === "function"');
    expect(nativeEditorSrc).toContain("isRenderableComponent(HtmlFrame)");
    expect(nativeEditorSrc).toContain("keyboardInset");

    // Edge-to-edge adjustNothing (Android 15+, RN 0.86): root height unchanged -> lift by full keyboardHeight
    expect(
      computeAndroidKeyboardInset({
        keyboardHeight: 336,
        keyboardScreenY: 579,
        screenHeight: 915,
        restLayoutHeight: 840,
        currentLayoutHeight: 840,
        bottomInset: 24,
      }),
    ).toBe(336);

    // Classic adjustResize: OS already shrunk root layout by keyboardHeight -> 0 extra padding
    expect(
      computeAndroidKeyboardInset({
        keyboardHeight: 336,
        keyboardScreenY: 579,
        screenHeight: 915,
        restLayoutHeight: 840,
        currentLayoutHeight: 504,
        bottomInset: 0,
      }),
    ).toBe(0);

    // Edge-to-edge where endCoordinates.height excludes 24dp gesture bar while root overlaps it
    expect(
      computeAndroidKeyboardInset({
        keyboardHeight: 312,
        keyboardScreenY: 579,
        screenHeight: 915,
        restLayoutHeight: 840,
        currentLayoutHeight: 840,
        bottomInset: 24,
      }),
    ).toBe(336);

    // Closed keyboard -> 0 inset
    expect(
      computeAndroidKeyboardInset({
        keyboardHeight: 0,
        keyboardScreenY: 915,
        screenHeight: 915,
        restLayoutHeight: 840,
        currentLayoutHeight: 840,
        bottomInset: 24,
      }),
    ).toBe(0);
  });

  it("supports opt-in userEditIds filtering and clearing unacknowledged manual edit history", async () => {
    const tmpWorkspace = await mkdtemp(path.join(os.tmpdir(), "dde-edits-optin-"));
    const docPath = path.join(tmpWorkspace, "optin.docx");
    await writeFile(docPath, await createRichTestDocx());

    const editRes = await editDocumentBlocks({
      root: tmpWorkspace,
      relPath: "optin.docx",
      patches: [{ blockId: "p:1", newText: "用户自行直接修改的新句子。" }],
      source: "canvas",
      autoBackup: false,
    });
    expect(editRes.edits).toHaveLength(1);
    const editId = editRes.edits[0]!.id;

    // Default UI call passes userEditIds: [] / includeUserEdits: false so self-edits don't hijack Agent sends
    const withoutEdits = await prepareAgentFeedback({
      root: tmpWorkspace,
      relPath: "optin.docx",
      nativeCommentIds: [],
      userEditIds: [],
      includeNativeComments: false,
      includeUserEdits: false,

    });
    expect(withoutEdits.counts.userEdits).toBe(0);

    // Explicit opt-in includes only chosen edit IDs
    const withEdits = await prepareAgentFeedback({
      root: tmpWorkspace,
      relPath: "optin.docx",
      nativeCommentIds: [],
      userEditIds: [editId],
      includeNativeComments: false,
      includeUserEdits: true,

    });
    expect(withEdits.counts.userEdits).toBe(1);

    // Clearing by ID or includeAll removes unacknowledged history cleanly
    await store.clearAcknowledgedEdits(tmpWorkspace, "optin.docx", { ids: [editId] });
    const afterDel = await store.readDocState(tmpWorkspace, "optin.docx");
    expect(afterDel.userEdits).toHaveLength(0);
  });

  it("blocks delayed stale ONLYOFFICE status=2 callbacks from clobbering newer disk edits and quarantines unsaved comments", async () => {
    const tmpWorkspace = await mkdtemp(path.join(os.tmpdir(), "dde-stale-oo-"));
    const docPath = path.join(tmpWorkspace, "target.docx");
    const v1Buf = await createRichTestDocx();
    await writeFile(docPath, v1Buf);
    const st1 = await stat(docPath);
    const v1 = `${st1.size}:${Math.round(st1.mtimeMs)}`;

    // Build a stale payload that has old v1 text PLUS a brand-new user Word comment
    const staleZip = await JSZip.loadAsync(v1Buf);
    const oldCommentsXml = await staleZip.file("word/comments.xml")!.async("string");
    staleZip.file(
      "word/comments.xml",
      oldCommentsXml.replace(
        "</w:comments>",
        `<w:comment w:id="99" w:author="Reviewer" w:date="2026-12-23T02:47:00Z"><w:p><w:r><w:t>这一句表述不够准确，建议补充数据依据</w:t></w:r></w:p></w:comment></w:comments>`,
      ),
    );
    const stalePayloadBuf = await staleZip.generateAsync({ type: "nodebuffer" });

    // Build an Agent-updated v2 document on disk
    const { buffer: v2Buf } = await patchDocxBuffer(v1Buf, [
      { blockId: "p:1", newText: "Agent 刚写盘的最新修改内容，绝不能被旧 ONLYOFFICE 延迟回写顶掉。" },
    ]);
    // Build a valid Session 2 forcesave payload based on v2
    const { buffer: v3Buf } = await patchDocxBuffer(v2Buf, [
      { blockId: "p:1", newText: "用户在最新会话中保存的正式修改。" },
    ]);

    let servedPayload: Buffer = stalePayloadBuf;
    const mockDlServer = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(servedPayload);
    });
    await new Promise<void>((resolve) => mockDlServer.listen(0, "127.0.0.1", () => resolve()));
    const dlPort = (mockDlServer.address() as { port: number }).port;
    const mockDlUrl = `http://127.0.0.1:${dlPort}/download.docx`;

    const bridge = new LocalBridgeServer(async () => ({ ...DEFAULT_SETTINGS, autoBackup: false }));
    try {
      await bridge.ensureStarted();
      const origin = bridge.getLocalOrigin();

      // 1. Open Session 1 on v1 and let ONLYOFFICE fetch the file
      const sess1 = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWorkspace,
        relPath: "target.docx",
        absPath: docPath,
        ext: "docx",
        version: v1,
        darkTheme: false,
        darkPaper: false,
      });
      const token1 = sess1.editorPath.split("/").pop()!;
      const f1 = await fetch(`${origin}/__dde__/oo/file/${token1}`);
      expect(f1.status).toBe(200);

      // 2. Agent modifies target.docx directly on disk -> v2
      await new Promise<void>((r) => setTimeout(r, 20));
      await writeFile(docPath, v2Buf);
      const st2 = await stat(docPath);
      const v2 = `${st2.size}:${Math.round(st2.mtimeMs)}`;

      // 3. Frontend reloads ONLYOFFICE -> creates Session 2 on v2 (superseding Session 1)
      const sess2 = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWorkspace,
        relPath: "target.docx",
        absPath: docPath,
        ext: "docx",
        version: v2,
        darkTheme: false,
        darkPaper: false,
      });
      const token2 = sess2.editorPath.split("/").pop()!;
      const f2 = await fetch(`${origin}/__dde__/oo/file/${token2}`);
      expect(f2.status).toBe(200);

      // 4. Delayed status=2 callback arrives for OLD Session 1 (with old text + unsaved user comment)
      servedPayload = stalePayloadBuf;
      const cb1 = await fetch(`${origin}/__dde__/oo/callback/${token1}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: 2, url: mockDlUrl }),
      });
      expect(cb1.status).toBe(200);

      // Disk file MUST still contain Agent's v2 edit (NOT clobbered!)
      const diskAfterStale = await parseDocxBuffer(await readFile(docPath));
      expect(diskAfterStale.blocks.find((b) => b.id === "p:1")?.text).toContain("绝不能被旧 ONLYOFFICE 延迟回写顶掉");

      // Unsaved user comment from stale session MUST be quarantined into conflict snapshot + state notice
      const verAfterStale = await getDocumentVersionInfo(tmpWorkspace, "target.docx", bridge);
      expect(verAfterStale.lastStaleConflict).toBeTruthy();
      expect(verAfterStale.lastStaleConflict!.droppedComments).toContain("这一句表述不够准确，建议补充数据依据");
      const snapStat = await stat(path.join(tmpWorkspace, verAfterStale.lastStaleConflict!.snapshotPath));
      expect(snapStat.size).toBe(stalePayloadBuf.length);

      // 5. Valid forcesave (status=6) on CURRENT Session 2 MUST succeed and tag lastOnlyOfficeSessionKey
      servedPayload = v3Buf;
      await new Promise<void>((r) => setTimeout(r, 20));
      const cb2 = await fetch(`${origin}/__dde__/oo/callback/${token2}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: 6, url: mockDlUrl }),
      });
      expect(cb2.status).toBe(200);

      const diskAfterFresh = await parseDocxBuffer(await readFile(docPath));
      expect(diskAfterFresh.blocks.find((b) => b.id === "p:1")?.text).toBe("用户在最新会话中保存的正式修改。");
      const verAfterFresh = await getDocumentVersionInfo(tmpWorkspace, "target.docx", bridge);
      expect(verAfterFresh.lastOnlyOfficeSessionKey).toBe(sess2.sessionKey);
    } finally {
      await bridge.close();
      await new Promise<void>((resolve) => mockDlServer.close(() => resolve()));
    }
  });

  it("races bridge origins first-wins, aborts blackholed LAN probes, and honors preferred host head-start", async () => {
    // 1. Reorder puts preferredOrigin/preferredHost ahead of blackholed candidates
    expect(
      orderBridgeCandidates(
        ["http://127.0.0.1:18791", "http://100.64.0.10:18791/", "http://192.0.2.47:18791"],
        { preferredHost: "100.64.0.10" },
      ),
    ).toEqual(["http://100.64.0.10:18791", "http://127.0.0.1:18791", "http://192.0.2.47:18791"]);

    // 2. Cold race: 127.0.0.1 rejects fast, 100.64.0.10 succeeds in 15ms, 192.0.2.47 blackholes (never responds)
    let blackholeAborted = false;
    const t0 = Date.now();
    const winner = await probeFastestBridgeOrigin({
      candidates: ["http://127.0.0.1:18791", "http://100.64.0.10:18791", "http://192.0.2.47:18791"],
      expectedBridgeId: "bid-fast",
      timeoutMs: 3000,
      fetchFn: (url, init) =>
        new Promise((resolve, reject) => {
          if (url.startsWith("http://127.0.0.1:")) {
            setTimeout(() => reject(new Error("ECONNREFUSED")), 5);
            return;
          }
          if (url.startsWith("http://100.64.0.10:")) {
            setTimeout(
              () => resolve({ ok: true, json: async () => ({ ok: true, bridgeId: "bid-fast" }) }),
              15,
            );
            return;
          }
          // Simulate blackholed LAN IP that hangs until aborted
          init?.signal?.addEventListener("abort", () => {
            blackholeAborted = true;
            reject(new Error("Aborted"));
          });
        }),
    });
    const elapsed = Date.now() - t0;
    expect(winner).toBe("http://100.64.0.10:18791");
    expect(elapsed).toBeLessThan(350);
    expect(blackholeAborted).toBe(true);

    // 3. Warm head-start: preferred host succeeds in 10ms -> blackholed LAN IP is NEVER even probed
    const touchedUrls: string[] = [];
    const warmWinner = await probeFastestBridgeOrigin({
      candidates: ["http://127.0.0.1:18791", "http://100.64.0.10:18791", "http://192.0.2.47:18791"],
      expectedBridgeId: "bid-warm",
      preferredHost: "100.64.0.10",
      headStartMs: 200,
      timeoutMs: 2000,
      fetchFn: (url) => {
        touchedUrls.push(url);
        return new Promise((resolve) => {
          setTimeout(
            () => resolve({ ok: true, json: async () => ({ ok: true, bridgeId: "bid-warm" }) }),
            10,
          );
        });
      },
    });
    expect(warmWinner).toBe("http://100.64.0.10:18791");
    expect(touchedUrls).toEqual(["http://100.64.0.10:18791/__dde__/ping"]);
  });

  it("binds preferred bridge port when free and falls back to ephemeral port on EADDRINUSE", async () => {
    const first = new LocalBridgeServer(async () => DEFAULT_SETTINGS, 0);
    const chosenPort = await first.ensureStarted();
    const second = new LocalBridgeServer(async () => DEFAULT_SETTINGS, chosenPort);
    try {
      const fallbackPort = await second.ensureStarted();
      expect(fallbackPort).toBeGreaterThan(0);
      expect(fallbackPort).not.toBe(chosenPort);
    } finally {
      await second.close();
      await first.close();
    }
  });

  it("sanitizes uploaded attachment filenames and forwards images + uploaded_file attachments to Paseo agent.send", async () => {
    expect(sanitizeUploadFileName("../../review notes screenshot.png")).toBe(".._.._review_notes_screenshot.png");
    expect(sanitizeUploadFileName("   ")).toBe("attachment.bin");

    const calls: Array<{ text: string; opts?: Record<string, unknown> }> = [];
    const mockPaseo = {
      agents: {
        ref: () => ({
          send: async (text: string, opts?: Record<string, unknown>) => {
            calls.push({ text, opts });
            // Simulate older host rejecting activeTurnBehavior: "queue" on first call
            if (opts && opts.activeTurnBehavior === "queue") {
              throw new Error("queue unsupported");
            }
          },
        }),
      },
    };

    const media = {
      images: [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
      attachments: [
        {
          type: "uploaded_file" as const,
          id: "att1",
          fileName: "需求.pdf",
          mimeType: "application/pdf",
          size: 1024,
          path: "/tmp/需求.pdf",
        },
      ],
    };

    await expect(sendMessageToAgent(mockPaseo as never, "agent-1", "请看截图和附件", media)).rejects.toThrow("queue unsupported");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.opts).toEqual({
      activeTurnBehavior: "queue",
      images: media.images,
      attachments: media.attachments,
    });
    // Never issue a second send after a rejected or unconfirmed queue request.
  });

  it("does not overwrite edited settings draft on same-revision re-renders", () => {
    // Initial hydration from loading -> ready syncs once
    expect(shouldSyncSettingsDraft("loading", null, null)).toBe(false);
    expect(shouldSyncSettingsDraft("ready", "rev-1", null)).toBe(true);

    // Subsequent re-renders while typing (e.g. changing Reviewer -> Alice) keep same revision -> MUST NOT overwrite
    expect(shouldSyncSettingsDraft("ready", "rev-1", "rev-1")).toBe(false);

    // Saving bumps revision -> syncs cleanly
    expect(shouldSyncSettingsDraft("ready", "rev-2", "rev-1")).toBe(true);

    // Error / invalid states never clobber user draft
    expect(shouldSyncSettingsDraft("error", "rev-2", "rev-1")).toBe(false);
    expect(shouldSyncSettingsDraft("invalid", "rev-2", "rev-1")).toBe(false);
  });

  it("validates 5-language Paseo translations, placeholder parity, localized prompts, and ONLYOFFICE lang", async () => {
    // 1. Paseo SDK runtime contract validator (canonical BCP-47 tags, nested keys, placeholder parity)
    const appBundle = defineTranslations({ resources: PASEO_TRANSLATION_RESOURCES });
    expect(appBundle.message("app.name")).toBeTruthy();
    expect(appBundle.message("app.panelTitle")).toBeTruthy();
    // Validate ALL ~290 keys across every supported locale through Paseo's real defineTranslations()
    const fullBundle = defineTranslations({ resources: FULL_NESTED_TRANSLATION_RESOURCES });
    expect(fullBundle.resources.en).toBeTruthy();

    // 2. Every key in enMessages exists and is non-empty across all 5 supported locales
    const enKeys = Object.keys(enMessages) as Array<keyof typeof enMessages>;
    expect(enKeys.length).toBeGreaterThan(200);
    for (const loc of SUPPORTED_LOCALES) {
      const dict = MESSAGES[loc];
      expect(Object.keys(dict).length).toBe(enKeys.length);
      for (const key of enKeys) {
        expect(typeof dict[key]).toBe("string");
        expect(dict[key].trim().length).toBeGreaterThan(0);
      }
    }

    // 3. Locale normalization, override resolution, ONLYOFFICE mapping, interpolation
    expect(normalizeUiLocale("en-US")).toBe("en");
    expect(normalizeUiLocale("zh")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeUiLocale("zh-Hant-TW")).toBe("zh-TW");
    expect(normalizeUiLocale("zh-HK")).toBe("zh-TW");
    expect(normalizeUiLocale("ja-JP")).toBe("ja");
    expect(normalizeUiLocale("ko-KR")).toBe("ko");
    expect(normalizeUiLocale("fr-FR")).toBe("en");

    expect(resolveUiLocale("auto", "ja-JP")).toBe("ja");
    expect(resolveUiLocale("ko", "zh-CN")).toBe("ko");
    expect(isChineseLocale("zh-CN")).toBe(true);
    expect(isChineseLocale("zh-TW")).toBe(true);
    expect(isChineseLocale("en")).toBe(false);
    expect(isChineseLocale("ja")).toBe(false);

    expect(toOnlyOfficeLang("en")).toBe("en");
    expect(toOnlyOfficeLang("zh-CN")).toBe("zh");
    expect(toOnlyOfficeLang("zh-TW")).toBe("zh-TW");
    expect(toOnlyOfficeLang("ja")).toBe("ja");
    expect(toOnlyOfficeLang("ko")).toBe("ko");
    expect(tr("en", "app.pillLabelPending", { count: 3 })).toBe("Doc Editor (3)");
    expect(tr("ja", "app.pillLabelPending", { count: 3 })).toContain("3");

    // 4. Localized helpers & mobile reader HTML
    const now = Date.now();
    expect(formatRelativeTime(now - 5_000, now, "en")).toBe("Just now");
    expect(formatRelativeTime(now - 5_000, now, "zh-CN")).toBe("刚刚");
    expect(
      formatBlockKindLabel({ kind: "table_cell", tableIndex: 0, rowIndex: 1, colIndex: 2 }, "en"),
    ).toBe("Table 1 R2C3");
    expect(
      formatBlockKindLabel({ kind: "table_cell", tableIndex: 0, rowIndex: 1, colIndex: 2 }, "ja"),
    ).toContain("1");
    const recency = groupDocsByRecency(
      [
        {
          relPath: "a.docx",
          name: "a.docx",
          folder: "",
          ext: "docx",
          size: 100,
          mtimeMs: now,
          version: "1:100",
          openAnnotations: 0,
          nativeComments: 0,
          trackedChanges: 0,
          pendingUserEdits: 0,
        },
      ],
      new Set<string>(),
      now,
      "en",
    );
    expect(recency[0]?.label).toContain("Today");

    const enMobileHtml = buildMobilePageFrameHtml(
      {
        surface0: "#111315",
        surface1: "#181b1e",
        surface2: "#22262b",
        foreground: "#e5e7eb",
        foregroundMuted: "#9ca3af",
        border: "#2d333b",
        accent: "#2e7d32",
        accentForeground: "#ffffff",
        statusSuccess: "#22c55e",
        statusWarning: "#f59e0b",
        statusDanger: "#ef4444",
      },
      "en",
    );
    expect(enMobileHtml).toContain('<html lang="en">');
    expect(enMobileHtml).toContain(tr("en", "mobile.noPreview"));
    expect(enMobileHtml).not.toContain("点击页面放置标记");

    // 5. Localized agent prompts (English vs Chinese tags)
    const target = {
      relPath: "report.docx",
      absPath: "/tmp/report.docx",
      blockId: "p:0",
      paragraphText: "Original paragraph.",
      instruction: "Make this more concise.",
      annotationNumber: 1,
    };
    const enEdit = buildTargetedEditPrompt({ ...target, locale: "en" });
    expect(enEdit).toContain("[DarkDocFastEdit]");
    expect(enEdit).toContain("doc_editor_patch_paragraphs");
    const zhEdit = buildTargetedEditPrompt({ ...target, locale: "zh-CN" });
    expect(zhEdit).toContain("[DarkDoc快改]");

    const enAsk = buildTargetedAskPrompt({ ...target, locale: "en" });
    expect(enAsk).toContain("[DarkDocAsk]");
    expect(enAsk).toContain("Do NOT modify");
    const zhAsk = buildTargetedAskPrompt({ ...target, locale: "zh-CN" });
    expect(zhAsk).toContain("[DarkDoc提问]");

    const enBatch = buildAgentFeedbackPrompt({
      relPath: "report.docx",
      annotations: [],
      nativeComments: [],
      trackedChanges: [],
      userEdits: [],
      extraInstruction: "Check terminology",
      locale: "en",
    });
    expect(enBatch).toContain("Additional Instructions");
    expect(enBatch).toContain("doc_editor_resolve_notes");

    // 6. ONLYOFFICE bridge HTML honors session locale and ?lang= override
    const tmpWorkspace = await mkdtemp(path.join(os.tmpdir(), "dde-i18n-"));
    const docPath = path.join(tmpWorkspace, "lang.docx");
    await writeFile(docPath, await createRichTestDocx());
    const bridge = new LocalBridgeServer(async () => ({
      ...DEFAULT_SETTINGS,
      uiLanguage: "en",
    }));
    try {
      await bridge.ensureStarted();
      const sess = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWorkspace,
        relPath: "lang.docx",
        absPath: docPath,
        ext: "docx",
        version: "1:100",
        darkTheme: true,
        darkPaper: false,
        locale: "en",
      });
      const enRes = await fetch(sess.editorUrl);
      expect(enRes.status).toBe(200);
      expect(await enRes.text()).toContain('"lang":"en"');

      const jaRes = await fetch(`${sess.editorUrl}?lang=ja`);
      expect(jaRes.status).toBe(200);
      expect(await jaRes.text()).toContain('"lang":"ja"');
    } finally {
      await bridge.close();
    }
  });

  it("keeps Android multiline draft inputs uncontrolled (IME-safe) and transitions non-empty state cleanly", async () => {
    // 1. Pure non-empty transition helper only fires on empty <-> non-empty flips
    expect(computeNonEmptyTransition(false, "")).toBeNull();
    expect(computeNonEmptyTransition(false, "   ")).toBeNull();
    expect(computeNonEmptyTransition(false, "中")).toBe(true);
    expect(computeNonEmptyTransition(true, "中文编辑测试")).toBeNull();
    expect(computeNonEmptyTransition(true, "   ")).toBe(false);

    // 2. Verify native-editor.tsx uses ImeSafeTextInput for all multiline editors and search input, never controlled value=
    const nativeSrc = await readFile(path.resolve("client/native-editor.tsx"), "utf8");
    const imeMatches = nativeSrc.match(/<ImeSafeTextInput\b/g) ?? [];
    expect(imeMatches.length).toBe(8);
    expect(nativeSrc).not.toMatch(/<TextInput[^>]*\bmultiline\b[^>]*\bvalue=/s);

    // 3. Verify ImeSafeTextInput itself never passes controlled value= to HostTextInput
    const imeSrc = await readFile(path.resolve("client/ime-safe-input.tsx"), "utf8");
    expect(imeSrc).toContain("defaultValue={initialValue}");
    expect(imeSrc).not.toMatch(/<HostTextInput[^>]*\bvalue=/s);
  });

  it("parses, losslessly patches, renders, extracts fonts, and serves ONLYOFFICE slide mode for .pptx presentations", async () => {
    // Verify extension classification helpers
    expect(isSlideExt("pptx")).toBe(true);
    expect(isSlideExt("ppt")).toBe(true);
    expect(isSlideExt("dps")).toBe(true);
    expect(isSlideExt("odp")).toBe(true);
    expect(isSlideExt("docx")).toBe(false);
    expect(isEditableOoxmlExt("pptx")).toBe(true);
    expect(isEditableOoxmlExt("ppt")).toBe(false);
    expect(getOnlyOfficeDocumentType("pptx")).toBe("slide");
    expect(getOnlyOfficeDocumentType("docx")).toBe("word");
    expect(getConvertTargetExt("ppt")).toBe("pptx");
    expect(getConvertTargetExt("doc")).toBe("docx");

    // Build a realistic 2-slide PPTX where presentation.xml orders slide2.xml BEFORE slide1.xml
    const zip = new JSZip();
    zip.file(
      "[Content_Types].xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>
  <Override PartName="/ppt/comments/comment1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.comments+xml"/>
  <Override PartName="/ppt/commentAuthors.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml"/>
</Types>`,
    );
    zip.file(
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
    );
    zip.file(
      "ppt/presentation.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rIdSlideFirst"/>
    <p:sldId id="257" r:id="rIdSlideSecond"/>
  </p:sldIdLst>
  <p:sldSz cx="9144000" cy="5143500"/>
</p:presentation>`,
    );
    zip.file(
      "ppt/_rels/presentation.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdSlideFirst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rIdSlideSecond" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
    );
    zip.file(
      "ppt/slides/_rels/slide2.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdN1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
  <Relationship Id="rIdC1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments/comment1.xml"/>
</Relationships>`,
    );
    zip.file(
      "ppt/commentAuthors.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cmAuthor id="0" name="Reviewer"/>
</p:cmAuthorLst>`,
    );
    zip.file(
      "ppt/comments/comment1.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cm authorId="0" dt="2026-12-24T03:00:00.000" idx="1"><p:pos x="100" y="100"/><p:text>@ai tighten the opening title</p:text></p:cm>
</p:cmLst>`,
    );
    zip.file(
      "ppt/notesSlides/notesSlide1.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="zh-CN" sz="1200"/><a:t>开场演讲备注：强调核心架构</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="SlideNum"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`,
    );
    // Slide 1 in presentation order (slide2.xml): title, styled body, grouped shape, animation timing
    zip.file(
      "ppt/slides/slide2.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="8229600" cy="1143000"/></a:xfrm></p:spPr>
      <p:txBody>
        <a:bodyPr/>
        <a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="3600" b="1"><a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="微软雅黑"/></a:rPr><a:t>系统总体架构汇报</a:t></a:r><a:endParaRPr lang="zh-CN"/></a:p>
      </p:txBody>
    </p:sp>
    <p:grpSp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Card 1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="1600200"/><a:ext cx="8229600" cy="1200000"/></a:xfrm></p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:p><a:r><a:rPr sz="2000"/><a:t>支持分组图形中的文本框无损修改</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:grpSp>
  </p:spTree></p:cSld>
  <p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite"/></p:par></p:tnLst></p:timing>
</p:sld>`,
    );
    // Slide 2 in presentation order (slide1.xml): table inside graphicFrame
    zip.file(
      "ppt/slides/slide1.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:graphicFrame>
      <p:nvGraphicFramePr><p:cNvPr id="5" name="Table 1"/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="457200" y="900000"/><a:ext cx="8229600" cy="2000000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
        <a:tbl>
          <a:tblGrid><a:gridCol w="4114800"/><a:gridCol w="4114800"/></a:tblGrid>
          <a:tr h="500000">
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>方案</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>延迟</a:t></a:r></a:p></a:txBody></a:tc>
          </a:tr>
          <a:tr h="500000">
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>双引擎版</a:t></a:r></a:p></a:txBody></a:tc>
            <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1600" b="1"/><a:t>120ms</a:t></a:r></a:p></a:txBody></a:tc>
          </a:tr>
        </a:tbl>
      </a:graphicData></a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`,
    );

    const pptxBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });

    // 1. Parse PPTX and verify slide ordering, grouped shape, speaker notes, table, and native comments
    const parsed = await parseOoxmlBuffer("pptx", pptxBuf);
    expect(parsed.blocks.find((b) => b.id === "s:1:sh:0:p:0")).toMatchObject({
      kind: "heading",
      level: 1,
      slideNumber: 1,
      text: "系统总体架构汇报",
    });
    expect(parsed.blocks.find((b) => b.id === "s:1:sh:1:p:0")).toMatchObject({
      kind: "paragraph",
      slideNumber: 1,
      text: "支持分组图形中的文本框无损修改",
    });
    expect(parsed.blocks.find((b) => b.id === "s:1:note:p:0")).toMatchObject({
      kind: "slide_note",
      slideNumber: 1,
      text: "开场演讲备注：强调核心架构",
    });
    expect(parsed.blocks.find((b) => b.id === "s:2:t:0:r1:c1:p0")).toMatchObject({
      kind: "table_cell",
      slideNumber: 2,
      text: "120ms",
    });
    expect(parsed.nativeComments).toHaveLength(1);
    expect(parsed.nativeComments[0]).toMatchObject({
      id: "s1-c1",
      author: "Reviewer",
      text: "@ai tighten the opening title",
      blockId: "s:1:sh:0:p:0",
    });
    expect(isAiNativeComment(parsed.nativeComments[0]!.text)).toBe(true);

    // Verify localized slide block labels
    expect(formatBlockKindLabel(parsed.blocks.find((b) => b.id === "s:1:note:p:0")!, "en")).toBe("Slide 1 · Speaker Note");
    expect(formatBlockKindLabel(parsed.blocks.find((b) => b.id === "s:1:note:p:0")!, "zh-CN")).toBe("第 1 页 · 演讲者备注");

    // 2. Lossless multi-slide patch preserving typography, alignment, and <p:timing> animations
    const { buffer: patchedBuf, applied } = await patchOoxmlBuffer("pptx", pptxBuf, [
      { blockId: "s:1:sh:0:p:0", newText: "新一代系统架构总览" },
      { blockId: "s:1:sh:1:p:0", newText: "分组文本框已无损更新" },
      { blockId: "s:1:note:p:0", newText: "开场备注已更新" },
      { blockId: "s:2:t:0:r1:c1:p0", newText: "45ms" },
    ]);
    expect(applied).toHaveLength(4);

    const reparsed = await parseOoxmlBuffer("pptx", patchedBuf);
    expect(reparsed.blocks.find((b) => b.id === "s:1:sh:0:p:0")?.text).toBe("新一代系统架构总览");
    expect(reparsed.blocks.find((b) => b.id === "s:1:sh:1:p:0")?.text).toBe("分组文本框已无损更新");
    expect(reparsed.blocks.find((b) => b.id === "s:1:note:p:0")?.text).toBe("开场备注已更新");
    expect(reparsed.blocks.find((b) => b.id === "s:2:t:0:r1:c1:p0")?.text).toBe("45ms");

    const patchedZip = await JSZip.loadAsync(patchedBuf);
    const s1Xml = await patchedZip.file("ppt/slides/slide2.xml")!.async("string");
    expect(s1Xml).toContain('<a:pPr algn="ctr"/>');
    expect(s1Xml).toContain('sz="3600"');
    expect(s1Xml).toContain('val="1F4E79"');
    expect(s1Xml).toContain('typeface="微软雅黑"');
    expect(s1Xml).toContain("<p:timing>");

    // 3. End-to-end workspace editDocumentBlocks + font extraction + LibreOffice render + ONLYOFFICE slide mode
    const tmpWorkspace = await mkdtemp(path.join(os.tmpdir(), "dde-pptx-"));
    const pptxPath = path.join(tmpWorkspace, "deck.pptx");
    await writeFile(pptxPath, patchedBuf);

    const fonts = await extractPptxFontNames(pptxPath);
    expect(fonts).toContain("微软雅黑");
    expect(fonts).not.toContain("+mj-lt");

    const editRes = await editDocumentBlocks({
      root: tmpWorkspace,
      relPath: "deck.pptx",
      patches: [{ blockId: "s:2:t:0:r1:c1:p0", newText: "38ms" }],
      source: "canvas",
      autoBackup: true,
    });
    expect(editRes.appliedCount).toBe(1);
    expect(editRes.edits[0]).toMatchObject({ before: "45ms", after: "38ms" });

    const st = await stat(pptxPath);
    const afterBlocks = (await parseOoxmlBuffer("pptx", await readFile(pptxPath))).blocks;
    const rendered = await renderDocumentPages(pptxPath, `${st.mtimeMs}:${st.size}`, 110, afterBlocks);
    expect(rendered.pages.length).toBe(2);
    expect((await stat(rendered.pages[0]!.pngPath)).size).toBeGreaterThan(1000);

    const bridge = new LocalBridgeServer(async () => DEFAULT_SETTINGS);
    try {
      await bridge.ensureStarted();
      const sess = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWorkspace,
        relPath: "deck.pptx",
        absPath: pptxPath,
        ext: "pptx",
        version: `${st.mtimeMs}:${st.size}`,
        darkTheme: true,
        darkPaper: false,
        locale: "en",
      });
      const editorHtml = await (await fetch(sess.editorUrl)).text();
      expect(editorHtml).toContain('"documentType":"slide"');
      expect(editorHtml).toContain('"fileType":"pptx"');

      const pluginCfgUrl = sess.editorUrl.replace("/__dde__/oo/editor/", "/__dde__/oo-plugin/") + "/config.json";
      const pluginCfg = (await (await fetch(pluginCfgUrl)).json()) as { variations: Array<{ editors: string[] }> };
      expect(pluginCfg.variations[0]?.editors).toEqual(["word", "slide"]);
    } finally {
      await bridge.close();
    }
  }, 45_000);

  it("formats file sizes, modified timestamps, Word/PPT category filters, and fast-caches mixed workspace listings", async () => {
    // 1. Human-readable file sizes
    expect(formatFileSize(0)).toBe("0 KB");
    expect(formatFileSize(512)).toBe("1 KB");
    expect(formatFileSize(45 * 1024)).toBe("45 KB");
    expect(formatFileSize(2.36 * 1024 * 1024)).toBe("2.4 MB");
    expect(formatFileSize(14.6 * 1024 * 1024)).toBe("15 MB");

    // 2. Concrete modified date/time across today, yesterday, earlier same year, and prior year
    const now = new Date(2026, 11, 24, 15, 30, 0).getTime();
    const todayTs = new Date(2026, 11, 24, 9, 5, 0).getTime();
    const yesterdayTs = new Date(2026, 11, 23, 21, 59, 0).getTime();
    const sameYearTs = new Date(2026, 10, 8, 14, 12, 0).getTime();
    const lastYearTs = new Date(2025, 4, 3, 8, 0, 0).getTime();

    expect(formatModifiedDateTime(todayTs, now, "zh-CN")).toBe("今天 09:05");
    expect(formatModifiedDateTime(todayTs, now, "en")).toBe("Today 09:05");
    expect(formatModifiedDateTime(yesterdayTs, now, "zh-CN")).toBe("昨天 21:59");
    expect(formatModifiedDateTime(sameYearTs, now, "zh-CN")).toBe("11-08 14:12");
    expect(formatModifiedDateTime(lastYearTs, now, "zh-CN")).toBe("2025-05-03");
    expect(formatExactDateTime(sameYearTs)).toBe("2026-11-08 14:12");

    // 3. Category filters and format badges
    expect(matchesDocCategory({ ext: "pptx" }, "all")).toBe(true);
    expect(matchesDocCategory({ ext: "pptx" }, "ppt")).toBe(true);
    expect(matchesDocCategory({ ext: "pptx" }, "word")).toBe(false);
    expect(matchesDocCategory({ ext: "docx" }, "word")).toBe(true);
    expect(matchesDocCategory({ ext: "docx" }, "ppt")).toBe(false);
    expect(formatDocTypeBadge("pptx")).toEqual({ label: "PPTX", isSlide: true, kind: "ppt" });
    expect(formatDocTypeBadge("docx")).toEqual({ label: "DOCX", isSlide: false, kind: "word" });

    // 4. Lightweight OOXML badge inspection & cached workspace summary listing for mixed DOCX + PPTX
    clearOoxmlBadgeCache();
    const tmpWs = await mkdtemp(path.join(os.tmpdir(), "dde-mixed-list-"));
    const docxBuf = await createRichTestDocx();

    const pptZip = new JSZip();
    pptZip.file(
      "ppt/presentation.xml",
      `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
    );
    pptZip.file(
      "ppt/commentAuthors.xml",
      `<p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cmAuthor id="0" name="Reviewer"/></p:cmAuthorLst>`,
    );
    pptZip.file(
      "ppt/comments/comment1.xml",
      `<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm authorId="0" dt="2026-12-24T04:00:00.000" idx="1"><p:text>@ai sharpen slide summary</p:text></p:cm></p:cmLst>`,
    );
    const pptxBuf = await pptZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });

    const docxBadges = await inspectOoxmlBadges("docx", docxBuf);
    expect(docxBadges.trackedChangesCount).toBeGreaterThanOrEqual(0);
    const pptxBadges = await inspectOoxmlBadges("pptx", pptxBuf);
    expect(pptxBadges.nativeComments).toHaveLength(1);
    expect(isAiNativeComment(pptxBadges.nativeComments[0]!.text)).toBe(true);

    await writeFile(path.join(tmpWs, "report.docx"), docxBuf);
    await writeFile(path.join(tmpWs, "roadmap.pptx"), pptxBuf);

    // fastMode skips cold ZIP reads but still returns both DOCX and PPTX immediately
    const fastList = await listWorkspaceDocSummaries(tmpWs, { fastMode: true });
    expect(fastList.documents.map((d) => d.ext).sort()).toEqual(["docx", "pptx"]);

    // Full mode inspects badges and warms the in-memory cache
    const fullList = await listWorkspaceDocSummaries(tmpWs);
    const pptSummary = fullList.documents.find((d) => d.ext === "pptx");
    expect(pptSummary).toBeDefined();
    expect(pptSummary?.nativeComments).toBe(1);

    // Subsequent fastMode call immediately reuses the warmed badge cache
    const cachedFastList = await listWorkspaceDocSummaries(tmpWs, { fastMode: true });
    expect(cachedFastList.documents.find((d) => d.ext === "pptx")?.nativeComments).toBe(1);
  });

  it("supports HTML live preview, lossless HTML block patching, native image dimensions/serving, and balanced scanning", async () => {
    // 1. Extension helpers and 5-way category filters
    expect(isHtmlExt("html")).toBe(true);
    expect(isHtmlExt("htm")).toBe(true);
    expect(isHtmlExt("docx")).toBe(false);
    expect(isImageExt("png")).toBe(true);
    expect(isImageExt("jpg")).toBe(true);
    expect(isImageExt("webp")).toBe(true);
    expect(isImageExt("svg")).toBe(true);
    expect(isImageExt("pptx")).toBe(false);
    expect(isOfficeExt("docx")).toBe(true);
    expect(isOfficeExt("pptx")).toBe(true);
    expect(isOfficeExt("html")).toBe(false);
    expect(isOfficeExt("png")).toBe(false);
    expect(isEditableBlocksExt("html")).toBe(true);
    expect(isEditableBlocksExt("png")).toBe(false);
    expect(getImageMimeType("jpg")).toBe("image/jpeg");
    expect(getImageMimeType("svg")).toBe("image/svg+xml");
    expect(matchesDocCategory({ ext: "html" }, "html")).toBe(true);
    expect(matchesDocCategory({ ext: "png" }, "image")).toBe(true);
    expect(formatDocTypeBadge("html")).toEqual({ label: "HTML", isSlide: false, kind: "html" });
    expect(formatDocTypeBadge("svg")).toEqual({ label: "SVG", isSlide: false, kind: "image" });

    // 2. Binary image dimension readers (PNG IHDR + SVG viewBox)
    const pngHeader = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0);
    pngHeader.writeUInt32BE(1920, 16);
    pngHeader.writeUInt32BE(1080, 20);
    expect(parseImageDimensionsFromBuffer(pngHeader, "png")).toEqual({ width: 1920, height: 1080 });

    const svgText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect width="800" height="450" fill="#1e293b"/></svg>`;
    expect(parseImageDimensionsFromBuffer(Buffer.from(svgText, "utf8"), "svg")).toEqual({ width: 800, height: 450 });

    // 3. Lossless HTML parsing & patching preserving styles, scripts, and inline SVG
    const sampleHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>Roadmap Overview</title>
  <style>.hero { color: #0f172a; }</style>
</head>
<body>
  <h1 class="hero" data-id="t1">Technical Roadmap V1</h1>
  <p class="lead">Baseline architecture summary for review.</p>
  <table><tr><th>Metric</th><td>5.69 mm</td></tr></table>
  <div class="badge">Live Metric Card</div>
  <svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>
  <script>window.__BOOT__ = { keepMe: true };</script>
</body>
</html>`;

    const parsedHtml = await parseOoxmlBuffer("html", Buffer.from(sampleHtml, "utf8"));
    const h1Block = parsedHtml.blocks.find((b) => b.text === "Technical Roadmap V1");
    const tdBlock = parsedHtml.blocks.find((b) => b.text === "5.69 mm");
    expect(h1Block?.kind).toBe("heading");
    expect(h1Block?.level).toBe(1);
    expect(tdBlock?.kind).toBe("table_cell");
    expect(parsedHtml.blocks.some((b) => b.text.includes("__BOOT__"))).toBe(false);

    const { buffer: patchedHtmlBuf, applied } = await patchOoxmlBuffer("html", Buffer.from(sampleHtml, "utf8"), [
      { blockId: h1Block!.id, newText: "Technical Roadmap V2" },
      { blockId: tdBlock!.id, newText: "3.77 mm" },
    ]);
    expect(applied).toHaveLength(2);
    const patchedHtml = patchedHtmlBuf.toString("utf8");
    expect(patchedHtml).toContain('<h1 class="hero" data-id="t1">Technical Roadmap V2</h1>');
    expect(patchedHtml).toContain("<td>3.77 mm</td>");
    expect(patchedHtml).toContain("window.__BOOT__ = { keepMe: true };");
    expect(patchedHtml).toContain('<circle cx="10" cy="10" r="8"/>');

    // 4. End-to-end workspace: HTML live preview bridge + asset serving + image instant render + Chrome HTML render + balanced listing
    const tmpWs = await mkdtemp(path.join(os.tmpdir(), "dde-html-img-"));
    const htmlPath = path.join(tmpWs, "report.html");
    const svgPath = path.join(tmpWs, "diagram.svg");
    const pngPath = path.join(tmpWs, "chart.png");
    await writeFile(htmlPath, patchedHtmlBuf);
    await writeFile(svgPath, svgText, "utf8");
    await writeFile(pngPath, pngHeader);

    // Instant native image render (zero subprocesses)
    const imgRender = await renderDocumentPages(pngPath, "1:24", 120, []);
    expect(imgRender.pages).toHaveLength(1);
    expect(imgRender.pages[0]).toMatchObject({ page: 1, width: 1920, height: 1080, pngPath });
    expect(await readImageDimensions(svgPath, "svg")).toEqual({ width: 800, height: 450 });

    // Chrome/LibreOffice HTML paginated render
    const htmlSt = await stat(htmlPath);
    const htmlRender = await renderDocumentPages(htmlPath, `${htmlSt.mtimeMs}:${htmlSt.size}`, 110, parsedHtml.blocks);
    expect(htmlRender.pages.length).toBeGreaterThanOrEqual(1);
    expect((await stat(htmlRender.pages[0]!.pngPath)).size).toBeGreaterThan(500);

    // Bridge serves Live HTML with selection script + local relative assets
    const bridge = new LocalBridgeServer(async () => DEFAULT_SETTINGS);
    try {
      await bridge.ensureStarted();
      const sess = bridge.createHtmlPreviewSession({
        workspaceRoot: tmpWs,
        relPath: "report.html",
        absPath: htmlPath,
        version: `${htmlSt.mtimeMs}:${htmlSt.size}`,
      });
      const resHtml = await fetch(sess.previewUrl);
      expect(resHtml.status).toBe(200);
      const servedHtml = await resHtml.text();
      expect(servedHtml).toContain("Technical Roadmap V2");
      expect(servedHtml).toContain("data-dde-bridge=");

      const assetUrl = sess.previewUrl.replace(/report\.html$/, "diagram.svg");
      const resAsset = await fetch(assetUrl);
      expect(resAsset.status).toBe(200);
      expect(resAsset.headers.get("content-type")).toContain("image/svg+xml");

      const imgTokenUrl = bridge.registerPageImage(svgPath);
      const resPageSvg = await fetch(imgTokenUrl);
      expect(resPageSvg.status).toBe(200);
      expect(resPageSvg.headers.get("content-type")).toContain("image/svg+xml");
    } finally {
      await bridge.close();
    }

    // 5. Image annotation feedback prompt carries exact normalized coordinates
    const imgPrompt = buildAgentFeedbackPrompt({
      relPath: "figures/chart.png",
      annotations: [
        {
          id: "ann-img-1",
          number: 1,
          status: "open",
          page: 1,
          x: 0.34,
          y: 0.62,
          w: 0.2,
          h: 0.15,
          blockId: null,
          quote: "",
          body: "把这里的箭头对齐",
          createdAt: Date.now(),
        },
      ],
      nativeComments: [],
      trackedChanges: [],
      userEdits: [],
      locale: "zh-CN",
    });
    expect(imgPrompt).toContain("坐标 (34%, 62%)");
    expect(imgPrompt).toContain("框选区域 20%×15%");

    // 6. Workspace listing returns HTML and images together without errors
    const mixed = await listWorkspaceDocSummaries(tmpWs, { fastMode: true });
    expect(mixed.documents.map((d) => d.ext).sort()).toEqual(["html", "png", "svg"]);
  }, 45_000);

  it("separates visual/interactive media (HTML/PPT/images) with zero-interference preview and explicit region box selection", async () => {
    // 1. Visual media classification separates HTML/PPT/images from Word prose docs
    for (const ext of ["pptx", "ppt", "dps", "odp", "html", "htm", "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"]) {
      expect(isVisualMediaExt(ext)).toBe(true);
    }
    for (const ext of ["docx", "doc", "wps", "rtf", "odt"]) {
      expect(isVisualMediaExt(ext)).toBe(false);
    }

    // 2. Region box-selection prompts carry normalized coordinates & DOM selector hints without Word-only fast-patch boilerplate
    const htmlEditZh = buildTargetedEditPrompt({
      relPath: "dashboard/report.html",
      absPath: "/workspace/dashboard/report.html",
      workspaceRoot: "/workspace",
      blockId: null,
      paragraphText: "",
      page: 1,
      x: 0.12,
      y: 0.24,
      w: 0.36,
      h: 0.28,
      selectorHint: "#hero-chart > .legend",
      selectedText: "RMSE Comparison",
      instruction: "把图例字体调大并改成横向排列",
      annotationNumber: 3,
      locale: "zh-CN",
    });
    expect(htmlEditZh).toContain("[DarkDoc框选修改]");
    expect(htmlEditZh).not.toContain("[DarkDoc快改]");
    expect(htmlEditZh).toContain("左上角 (12%, 24%) · 宽高 36%×28%");
    expect(htmlEditZh).toContain("#hero-chart > .legend");
    expect(htmlEditZh).toContain("doc_editor_resolve_notes");

    const imgEditEn = buildTargetedEditPrompt({
      relPath: "figures/arch.png",
      blockId: null,
      paragraphText: "",
      page: 1,
      x: 0.5,
      y: 0.4,
      w: 0.25,
      h: 0.2,
      instruction: "Align the arrow labels in this boxed region",
      locale: "en",
    });
    expect(imgEditEn).toContain("[DarkDocRegionEdit]");
    expect(imgEditEn).toContain("top-left (50%, 40%) · size 25%×20%");
    expect(imgEditEn).toContain("Inspect the image directly");

    const wordEditZh = buildTargetedEditPrompt({
      relPath: "docs/proposal.docx",
      blockId: "p:12",
      paragraphText: "原文段落内容",
      instruction: "精简表述",
      locale: "zh-CN",
    });
    expect(wordEditZh).toContain("[DarkDoc快改]");
    expect(wordEditZh).toContain("doc_editor_patch_paragraphs");

    const htmlAskEn = buildTargetedAskPrompt({
      relPath: "dashboard/report.html",
      blockId: null,
      paragraphText: "",
      page: 1,
      x: 0.1,
      y: 0.2,
      w: 0.3,
      h: 0.2,
      selectorHint: "section.kpi-grid",
      instruction: "What metric is plotted here?",
      locale: "en",
    });
    expect(htmlAskEn).toContain("[DarkDocAsk]");
    expect(htmlAskEn).toContain("top-left (10%, 20%) · size 30%×20%");
    expect(htmlAskEn).toContain("section.kpi-grid");

    // 3. Live HTML bridge uses explicit on-demand inspect-region (ZERO passive mouseup/keyup selection-sync)
    //    and ONLYOFFICE plugin skips auto selection-sync on PowerPoint slides
    const tmpWs = await mkdtemp(path.join(os.tmpdir(), "dde-visual-box-"));
    const htmlPath = path.join(tmpWs, "interactive.html");
    const docPath = path.join(tmpWs, "slides.pptx");
    await writeFile(htmlPath, "<!doctype html><html><body><button id='go'>Click</button></body></html>", "utf8");
    await writeFile(docPath, await createRichTestDocx());

    const bridge = new LocalBridgeServer(async () => DEFAULT_SETTINGS);
    try {
      await bridge.ensureStarted();
      const htmlSess = bridge.createHtmlPreviewSession({
        workspaceRoot: tmpWs,
        relPath: "interactive.html",
        absPath: htmlPath,
        version: "1:1",
      });
      const servedHtml = await (await fetch(htmlSess.previewUrl)).text();
      expect(servedHtml).toContain("inspect-region");
      expect(servedHtml).toContain("region-info");
      expect(servedHtml).not.toContain("selection-sync");

      const ooSess = bridge.createOnlyOfficeSession({
        workspaceRoot: tmpWs,
        relPath: "slides.pptx",
        absPath: docPath,
        ext: "pptx",
        version: "1:1",
        darkTheme: false,
        darkPaper: false,
      });
      const token = ooSess.editorPath.split("/").pop()!;
      const codeJs = await (await fetch(`${bridge.getLocalOrigin()}/__dde__/oo-plugin/${token}/code.js`)).text();
      expect(codeJs).toContain('editorType === "slide"');
    } finally {
      await bridge.close();
    }

    // 4. Mobile reader HTML uses mature adjustable crop-frame (handles + move interior, outside pans natively!)
    //    and focal-point pinch-zoom (never snaps back to center), while NativeDocEditor exposes doc switcher on leftmost Doc tab
    const mobileHtml = buildMobilePageFrameHtml(
      {
        surface0: "#111",
        surface1: "#222",
        surface2: "#333",
        foreground: "#fff",
        foregroundMuted: "#aaa",
        border: "#444",
        accent: "#2563eb",
        accentForeground: "#fff",
        statusSuccess: "#22c55e",
        statusWarning: "#f59e0b",
        statusDanger: "#ef4444",
      },
      "zh-CN",
    );
    expect(mobileHtml).toContain("box-select");
    expect(mobileHtml).toContain("crop-frame");
    expect(mobileHtml).toContain("data-crop-handle");
    expect(mobileHtml).toContain("crop-move-area");
    expect(mobileHtml).toContain("center-crop-box");
    expect(mobileHtml).toContain("placeCropBoxInViewport");
    expect(mobileHtml).toContain("resolve-viewport-box");
    expect(mobileHtml).toContain("viewport-changed");
    expect(mobileHtml).toContain("pan-start");
    expect(mobileHtml).toContain("pan-by");
    expect(mobileHtml).toContain("pan-end");
    expect(mobileHtml).toContain("tap-at");
    expect(mobileHtml).toContain("pinch-start");
    expect(mobileHtml).toContain("pinch-move");
    expect(mobileHtml).toContain("pinch-end");
    expect(mobileHtml).toContain("overscroll-behavior: contain");
    expect(mobileHtml).toContain("findAnchorUnderPoint");
    expect(mobileHtml).toContain("translate3d(");
    expect(mobileHtml).not.toContain("applyLayout(true, true)");
    expect(mobileHtml).toContain("set-box-mode");
    expect(mobileHtml).toContain("visualMode");

    const nativeSrc = await readFile(path.join(process.cwd(), "client/native-editor.tsx"), "utf8");
    expect(nativeSrc).toContain("renderDocSwitcherPill(true)");
    expect(nativeSrc).toContain("stableOnPageFrameMessage");
    expect(nativeSrc).toContain("NativeCropOverlay");
    expect(nativeSrc).toContain("NativeDrawOverlay");
    expect(nativeSrc).toContain("hasCropBox");
    expect(nativeSrc).toContain("onPanEnd");
    expect(nativeSrc).toContain("onQuickTap");
    expect(nativeSrc).toContain("handleSendInlineSelection");
    expect(nativeSrc).toContain('display: tab === "pages" ? "flex" : "none"');

    const cropSrc = await readFile(path.join(process.cwd(), "client/native-crop-overlay.tsx"), "utf8");
    expect(cropSrc).toContain("onResponderTerminationRequest: () => false");
    expect(cropSrc).toContain("onResponderMove:");
    expect(cropSrc).toContain("onResponderEnd:");
    expect(cropSrc).not.toContain("PanResponder.create");
    expect(cropSrc).not.toMatch(/\bfor\s*\(\s*(const|let|var)\s+mode\b/);
    expect(cropSrc).toContain('buildHandle("n")');
    expect(cropSrc).toContain('buildHandle("s")');
    expect(cropSrc).toContain('buildHandle("w")');
    expect(cropSrc).toContain('buildHandle("e")');
    expect(cropSrc).toContain('pointerEvents="box-none"');
    expect(cropSrc).toContain("collapsable={false}");
    expect(cropSrc).toContain("px - start.pageX");
    expect(cropSrc).toContain("HIT_SURFACE_TRANSPARENT");
    expect(cropSrc).toContain("ACTIVE_EDGE_COLOR");
    expect(cropSrc).not.toContain("HIT_FILL_ACTIVE");
    expect(cropSrc).toContain("export function NativeDrawOverlay");
    expect(cropSrc).toContain("LONG_PRESS_MS");
    expect(cropSrc).toContain("rotated90");

    const webSrc = await readFile(path.join(process.cwd(), "client/web.ts"), "utf8");
    expect(webSrc).toContain("function pruneResolvedVisualMarkers(");

    const rendererSrc = await readFile(path.join(process.cwd(), "server/renderer.ts"), "utf8");
    expect(rendererSrc).toContain("--no-pdf-header-footer");

    expect(nativeSrc).toContain("getHtmlSourceRpc");
    expect(nativeSrc).toContain("dark-doc-mobile-live-html-frame");
    expect(nativeSrc).toContain("isLandscapeRotated");
    expect(nativeSrc).toContain('rotate: "90deg"');
    expect(nativeSrc).toContain("landscapeComposeSide");
    expect(nativeSrc).toContain("getWorkspaceSessionRpc");
    expect(nativeSrc).toContain("saveWorkspaceSessionRpc");
  });

  it("20. prepareLiveHtmlForFrame bundles local CSS/woff2/JS/images, strips woff/ttf fallbacks, blocks traversal, and extracts CSP domains", async () => {
    const { prepareLiveHtmlForFrame } = await import("../server/html");
    const ws = await mkdtemp(path.join(os.tmpdir(), "dde-live-html-"));
    try {
      await mkdir(path.join(ws, "vendor", "fonts"), { recursive: true });
      await writeFile(path.join(ws, "vendor", "fonts", "demo.woff2"), Buffer.from("wOF2demo"));
      await writeFile(path.join(ws, "vendor", "fonts", "demo.ttf"), Buffer.from("TTF-heavy-unused"));
      await writeFile(
        path.join(ws, "vendor", "style.css"),
        `@font-face{font-family:Demo;src:url(fonts/demo.woff2) format("woff2"),url(fonts/demo.ttf) format("truetype")}.title{color:#111}`,
      );
      await writeFile(path.join(ws, "vendor", "app.js"), `window.__LIVE_OK__ = "</script>";`);
      await writeFile(
        path.join(ws, "pic.png"),
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2d8AAAAASUVORK5CYII=",
          "base64",
        ),
      );
      const htmlPath = path.join(ws, "deck.html");
      await writeFile(
        htmlPath,
        `<!doctype html><html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
<link rel="stylesheet" href="vendor/style.css">
<script src="../../../etc/passwd"></script>
</head><body>
<h1 class="title">Interactive Slide</h1>
<img src="pic.png" />
<script src="vendor/app.js"></script>
</body></html>`,
      );

      const res = await prepareLiveHtmlForFrame(htmlPath, ws);
      expect(res.html).toContain('data-inlined-href="vendor/style.css"');
      expect(res.html).toContain("data:font/woff2;base64,");
      expect(res.html).not.toContain("demo.ttf");
      expect(res.html).toContain('data-inlined-src="vendor/app.js"');
      expect(res.html).toContain("<\\/script>");
      expect(res.html).toContain("data:image/png;base64,");
      expect(res.html).toContain('src="../../../etc/passwd"');
      expect(res.html).toContain('data-dde-shim="1"');
      expect(res.html).toContain('data-dde-mobile-live="1"');
      expect(res.html).toContain('data-dde-bridge="1"');
      expect(res.html).toContain("selectionchange");
      expect(res.html).toContain("free-selection");
      expect(res.html).toContain("restore-position");
      expect(res.html).toContain("position-change");
      expect(res.html).toContain("set-markers");
      expect(res.html).toContain("__dde-live-markers__");
      expect(res.html).toContain("findStageInfo");
      expect(res.html).toContain("computePageSig");
      expect(res.html).toContain("MutationObserver");
      expect(res.html).toContain("coordSpace");
      expect(res.html).toContain("anchorSelector");
      expect(res.html).toContain("element_box");
      expect(res.resourceDomains).toContain("https://fonts.googleapis.com/");
      expect(res.resourceDomains).toContain("https://fonts.gstatic.com/");

      // Desktop Live HTML preview shares the exact same scale-invariant marker & pagination bridge
      const bridge = new LocalBridgeServer(async () => DEFAULT_SETTINGS);
      try {
        await bridge.ensureStarted();
        const preview = bridge.createHtmlPreviewSession({
          workspaceRoot: ws,
          relPath: "deck.html",
          absPath: htmlPath,
          version: "v1",
        });
        const servedHtml = await (await fetch(preview.previewUrl)).text();
        expect(servedHtml).toContain('data-dde-bridge="1"');
        expect(servedHtml).toContain("findStageInfo");
        expect(servedHtml).toContain("set-markers");
        expect(servedHtml).toContain("pin-tap");
      } finally {
        await bridge.close();
      }

      // Cross-device scale-invariant anchor metadata persists in annotation state
      const { addAnnotation, readDocState } = await import("../server/store");
      const savedAnn = await addAnnotation(ws, "deck.html", {
        page: 1,
        x: 0.25,
        y: 0.3,
        w: 0.4,
        h: 0.2,
        htmlHash: "#s1-b1",
        htmlPageSig: "h:#s1-b1|a:§1",
        coordSpace: "stage",
        anchorSelector: "#canvas",
        anchorText: "Interactive Slide",
        scrollRatio: 0,
        blockId: null,
        quote: "Interactive Slide",
        body: "Keep aligned across desktop and mobile",
      });
      expect(savedAnn.coordSpace).toBe("stage");
      expect(savedAnn.anchorSelector).toBe("#canvas");
      expect(savedAnn.htmlHash).toBe("#s1-b1");
      expect(savedAnn.htmlPageSig).toBe("h:#s1-b1|a:§1");

      const loadedState = await readDocState(ws, "deck.html");
      expect(loadedState.annotations[0]).toMatchObject({
        coordSpace: "stage",
        anchorSelector: "#canvas",
        anchorText: "Interactive Slide",
        htmlHash: "#s1-b1",
        htmlPageSig: "h:#s1-b1|a:§1",
      });

      const webSrc = await readFile(path.join(process.cwd(), "client/web.ts"), "utf8");
      expect(webSrc).toContain("function syncLiveHtmlMarkersToIframe(");
      expect(webSrc).toContain('data.type === "pin-tap"');

      // Execute the real bridge script against a vertically letterboxed #canvas (top=200px, left=40px)
      // to verify stage-normalized width/height subtract cr.left and cr.top and never inflate downward
      const { buildLiveHtmlBridgeScript } = await import("../server/html");
      const rawScript = buildLiveHtmlBridgeScript({ sourceTag: "test-bridge", enableTextSelection: false })
        .replace(/^[\s\S]*?<script[^>]*>/, "")
        .replace(/<\/script>[\s\S]*$/, "");
      const posted: Array<Record<string, unknown>> = [];
      let onMsg: ((ev: { data: unknown }) => void) | null = null;
      const stageRect = { left: 40, top: 200, width: 800, height: 500, right: 840, bottom: 700 };
      const fakeStage = {
        id: "canvas",
        nodeType: 1,
        tagName: "DIV",
        children: [],
        innerText: "Slide body",
        getBoundingClientRect: () => stageRect,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      const fakeDoc = {
        documentElement: { clientWidth: 880, clientHeight: 900, scrollHeight: 900, scrollWidth: 880, scrollTop: 0, scrollLeft: 0 },
        scrollingElement: { clientWidth: 880, clientHeight: 900, scrollHeight: 900, scrollWidth: 880, scrollTop: 0, scrollLeft: 0 },
        body: { appendChild: () => {}, querySelectorAll: () => [] },
        querySelector: (sel: string) => (sel.includes("#canvas") ? fakeStage : null),
        querySelectorAll: () => [],
        createElement: () => ({ id: "", style: {}, setAttribute: () => {}, appendChild: () => {}, addEventListener: () => {} }),
        addEventListener: () => {},
      };
      const fakeWin: Record<string, unknown> = {
        innerWidth: 880,
        innerHeight: 900,
        scrollX: 0,
        scrollY: 0,
        location: { hash: "#1-2" },
        parent: { postMessage: (msg: Record<string, unknown>) => posted.push(msg) },
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", transform: "scale(0.57)" }),
        addEventListener: (type: string, fn: (ev: { data: unknown }) => void) => {
          if (type === "message") onMsg = fn;
        },
        dispatchEvent: () => {},
      };
      const runBridge = new Function("window", "document", "MutationObserver", rawScript);
      runBridge(fakeWin, fakeDoc, class { observe() {} });
      expect(onMsg).toBeTruthy();
      // Select box inside #canvas from (x=440, y=450) to (x=760, y=600) in viewport (880x900)
      // Relative to #canvas (left=40, top=200, w=800, h=500): expected normRect = (0.50, 0.50, 0.40, 0.30)
      onMsg!({
        data: {
          source: "dark-doc-editor-paseo",
          type: "inspect-region",
          requestId: "r1",
          left: 440 / 880,
          top: 450 / 900,
          width: 320 / 880,
          height: 150 / 900,
        },
      });
      const regionReply = posted.find((m) => m.type === "region-info" && m.requestId === "r1");
      expect(regionReply).toBeTruthy();
      expect(regionReply?.coordSpace).toBe("stage");
      expect(regionReply?.anchorSelector).toBe("#canvas");
      const nr = regionReply?.normRect as { x: number; y: number; w: number; h: number };
      expect(nr.x).toBeCloseTo(0.5, 4);
      expect(nr.y).toBeCloseTo(0.5, 4);
      expect(nr.w).toBeCloseTo(0.4, 4);
      expect(nr.h).toBeCloseTo(0.3, 4);
      expect(nr.x + nr.w).toBeLessThanOrEqual(1);
      expect(nr.y + nr.h).toBeLessThanOrEqual(1);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("21. workspace session store persists and restores lastRelPath and per-document reading positions independently per workspace", async () => {
    const { readWorkspaceSession, saveWorkspaceSession } = await import("../server/store");
    const wsA = await mkdtemp(path.join(os.tmpdir(), "dde-ws-a-"));
    const wsB = await mkdtemp(path.join(os.tmpdir(), "dde-ws-b-"));
    try {
      await saveWorkspaceSession(wsA, {
        lastRelPath: "slides/dp.html",
        lastAgentId: "agent-a",
        docPath: "slides/dp.html",
        docPos: { page: 1, scrollRatio: 0.42, htmlHash: "#s2-b3", zoom: 1 },
      });
      await saveWorkspaceSession(wsA, {
        lastRelPath: "docs/report.docx",
        docPath: "docs/report.docx",
        docPos: { page: 14, scrollRatio: 0.68, zoom: 1.4 },
      });
      await saveWorkspaceSession(wsB, {
        lastRelPath: "notes/other.html",
        docPath: "notes/other.html",
        docPos: { scrollTop: 840, scrollRatio: 0.55 },
      });

      const sessA = await readWorkspaceSession(wsA);
      const sessB = await readWorkspaceSession(wsB);

      expect(sessA.lastRelPath).toBe("docs/report.docx");
      expect(sessA.lastAgentId).toBe("agent-a");
      expect(sessA.docs["slides/dp.html"]?.htmlHash).toBe("#s2-b3");
      expect(sessA.docs["docs/report.docx"]?.page).toBe(14);
      expect(sessA.docs["docs/report.docx"]?.scrollRatio).toBeCloseTo(0.68, 2);
      expect(sessB.lastRelPath).toBe("notes/other.html");
      expect(sessB.docs["notes/other.html"]?.scrollTop).toBe(840);
      expect(sessB.docs["docs/report.docx"]).toBeUndefined();
    } finally {
      await rm(wsA, { recursive: true, force: true });
      await rm(wsB, { recursive: true, force: true });
    }
  });

  it("22. HTML live bridge binds directly to inner semantic DOM elements, extracts inline-child text, and gates marker rendering by ancestor-chain effective visibility & text state", async () => {
    const { buildLiveHtmlBridgeScript } = await import("../server/html");
    const rawScript = buildLiveHtmlBridgeScript({ sourceTag: "test-bridge-el", enableTextSelection: false })
      .replace(/^[\s\S]*?<script[^>]*>/, "")
      .replace(/<\/script>[\s\S]*$/, "");

    const posted: Array<Record<string, unknown>> = [];
    let onMsg: ((ev: { data: unknown }) => void) | null = null;
    const styleByEl = new Map<unknown, { display: string; visibility: string; opacity: string; transform?: string }>();
    const createdChildren: Array<{ tag: string; textContent: string; style: { cssText: string } }> = [];

    const stageEl = {
      id: "canvas",
      nodeType: 1,
      tagName: "DIV",
      isConnected: true,
      parentElement: null as unknown,
      children: [] as unknown[],
      innerText: "",
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 40, top: 200, width: 800, height: 500, right: 840, bottom: 700 }),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const parentCard = {
      id: "cardR",
      nodeType: 1,
      tagName: "DIV",
      isConnected: true,
      parentElement: stageEl,
      children: [] as unknown[],
      innerText: "Bellman (1954)：状态即最少必要历史",
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 440, top: 260, width: 380, height: 400, right: 820, bottom: 660 }),
      contains: (other: unknown) => other === quoteEl,
    };
    const boldChild = { nodeType: 1, tagName: "B", children: [] };
    const spanChild = { nodeType: 1, tagName: "SPAN", children: [] };
    const quoteEl = {
      id: "",
      nodeType: 1,
      tagName: "DIV",
      isConnected: true,
      parentElement: parentCard,
      children: [boldChild, spanChild],
      innerText: "Bellman (1954)：状态即最少必要历史",
      getAttribute: (k: string) => (k === "data-e" ? "r12e" : null),
      getBoundingClientRect: () => ({ left: 460, top: 460, width: 340, height: 120, right: 800, bottom: 580 }),
      contains: () => false,
    };
    parentCard.children = [quoteEl];
    stageEl.children = [parentCard];

    styleByEl.set(stageEl, { display: "block", visibility: "visible", opacity: "1", transform: "scale(0.57)" });
    styleByEl.set(parentCard, { display: "block", visibility: "visible", opacity: "1" });
    styleByEl.set(quoteEl, { display: "block", visibility: "visible", opacity: "1" });

    const layerEl = {
      id: "",
      style: { position: "", width: "", height: "", cssText: "" },
      parentNode: {},
      set innerHTML(v: string) {
        if (v === "") createdChildren.length = 0;
      },
      setAttribute: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 880, height: 900, right: 880, bottom: 900 }),
      appendChild: (ch: { tag: string; textContent: string; style: { cssText: string } }) => createdChildren.push(ch),
    };

    const fakeDoc = {
      documentElement: { clientWidth: 880, clientHeight: 900, scrollHeight: 900, scrollWidth: 880, scrollTop: 0, scrollLeft: 0 },
      scrollingElement: { clientWidth: 880, clientHeight: 900, scrollHeight: 900, scrollWidth: 880, scrollTop: 0, scrollLeft: 0 },
      body: { appendChild: () => {}, querySelectorAll: () => [] },
      querySelector: (sel: string) => {
        if (sel.includes("#canvas")) return stageEl;
        if (sel === '[data-e="r12e"]') return quoteEl;
        if (sel === "#cardR") return parentCard;
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel === '[data-e="r12e"]') return [quoteEl];
        if (sel === "#cardR") return [parentCard];
        if (sel.includes("blockquote")) return [parentCard, quoteEl];
        return [];
      },
      createElement: (tag: string) => {
        if (tag === "div" && createdChildren.length === 0 && !layerEl.id) return layerEl;
        return { tag, id: "", textContent: "", title: "", style: { cssText: "" }, setAttribute: () => {}, addEventListener: () => {} };
      },
      addEventListener: () => {},
    };

    const fakeWin: Record<string, unknown> = {
      innerWidth: 880,
      innerHeight: 900,
      scrollX: 0,
      scrollY: 0,
      location: { hash: "#1-2" },
      parent: { postMessage: (msg: Record<string, unknown>) => posted.push(msg) },
      getComputedStyle: (el: unknown) => styleByEl.get(el) ?? { display: "block", visibility: "visible", opacity: "1" },
      addEventListener: (type: string, fn: (ev: { data: unknown }) => void) => {
        if (type === "message") onMsg = fn;
      },
      dispatchEvent: () => {},
    };

    const runBridge = new Function("window", "document", "MutationObserver", rawScript);
    runBridge(fakeWin, fakeDoc, class { observe() {} });
    expect(onMsg).toBeTruthy();

    // 1. Box tightly over [data-e="r12e"] -> binds directly to the element & extracts full inline-child text
    onMsg!({
      data: {
        source: "dark-doc-editor-paseo",
        type: "inspect-region",
        requestId: "el1",
        left: 455 / 880,
        top: 455 / 900,
        width: 350 / 880,
        height: 130 / 900,
      },
    });
    const reply = posted.find((m) => m.type === "region-info" && m.requestId === "el1");
    expect(reply).toBeTruthy();
    expect(reply?.coordSpace).toBe("element");
    expect(reply?.anchorSelector).toBe('[data-e="r12e"]');
    expect(String(reply?.text)).toContain("Bellman (1954)");
    expect(String(reply?.anchorText)).toContain("状态即最少必要历史");

    const marker = {
      id: "m-bellman",
      number: 5,
      status: "open",
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      coordSpace: "element",
      anchorSelector: '[data-e="r12e"]',
      anchorText: "Bellman (1954)：状态即最少必要历史",
      htmlHash: "#1-2",
      body: "Tighten wording",
    };

    // 2. When ancestor #cardR is hidden (opacity: 0), marker MUST NOT render even if quoteEl itself has opacity: 1
    styleByEl.set(parentCard, { display: "block", visibility: "visible", opacity: "0" });
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [marker] } });
    expect(createdChildren).toHaveLength(0);

    // 3. When ancestor is visible but quoteEl itself is visibility: hidden -> marker MUST NOT render
    styleByEl.set(parentCard, { display: "block", visibility: "visible", opacity: "1" });
    styleByEl.set(quoteEl, { display: "block", visibility: "hidden", opacity: "1" });
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [marker] } });
    expect(createdChildren).toHaveLength(0);

    // 4. When both ancestor & quoteEl become effectively visible -> marker renders right on quoteEl
    styleByEl.set(quoteEl, { display: "block", visibility: "visible", opacity: "1" });
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [marker] } });
    expect(createdChildren.length).toBeGreaterThanOrEqual(2);
    expect(createdChildren[0]?.style.cssText).toContain("left:458px");
    expect(createdChildren[0]?.style.cssText).toContain("top:458px");

    // 5. Same DOM node swaps text to a different state -> text verification hides stale marker
    quoteEl.innerText = "完全不同的另一阶段内容";
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [marker] } });
    expect(createdChildren).toHaveLength(0);

    // 6. Shared-header container swaps inner view across 3 states (Tree -> DAG -> 2D Table) while header stays identical:
    // dual-end & multi-segment content check must keep marker strictly on the matching state only!
    const sharedHeader = "搜索树 → 有向无环图 → 二维表格 同一份计算换一种排法 ";
    const state1Body = "越往下层，重复出现的（剩余件数，剩余容量）越多 第 1 步（展开搜索树）：标绿的两个 (2, 4) 面临完全相同的剩余问题。";
    const state2Body = "多条路径汇聚到同一状态节点，节点数大幅缩减、不再翻倍 第 2 步（合并同状态成图）：树坍缩为有向无环图。";
    const state3Body = "剩余件数 剩余容量 j=0 j=1 j=2 第 3 步（对齐成二维表）：每格只看下一行两格。";
    parentCard.innerText = sharedHeader + state1Body;
    quoteEl.innerText = "其他无关子块";
    // Box the whole parentCard on State 1
    onMsg!({
      data: {
        source: "dark-doc-editor-paseo",
        type: "inspect-region",
        requestId: "swap1",
        left: 438 / 880,
        top: 258 / 900,
        width: 384 / 880,
        height: 404 / 900,
      },
    });
    const swapReply = posted.find((m) => m.type === "region-info" && m.requestId === "swap1");
    expect(swapReply?.anchorSelector).toBe("#cardR");
    // Child semantic target [data-e="r12e"] inside #cardR must be retained in anchorTargets (not discarded!)
    expect(swapReply?.anchorTargets).toContain('[data-e="r12e"]');
    const swapMarker = {
      id: "m-swap",
      number: 8,
      status: "open",
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      coordSpace: "element",
      anchorSelector: "#cardR",
      anchorTargets: swapReply?.anchorTargets,
      anchorText: swapReply?.anchorText,
      htmlHash: "#1-2",
      body: "Check tree diagram",
    };
    // Visible on State 1
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [swapMarker] } });
    expect(createdChildren.length).toBeGreaterThanOrEqual(2);
    // Swaps to State 2 (same header, different body!) -> MUST HIDE
    parentCard.innerText = sharedHeader + state2Body;
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [swapMarker] } });
    expect(createdChildren).toHaveLength(0);
    // Swaps to State 3 (same header, table body!) -> MUST HIDE
    parentCard.innerText = sharedHeader + state3Body;
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [swapMarker] } });
    expect(createdChildren).toHaveLength(0);
    // Returns to State 1 -> APPEARS AGAIN!
    parentCard.innerText = sharedHeader + state1Body;
    onMsg!({ data: { source: "dark-doc-editor-paseo", type: "set-markers", markers: [swapMarker] } });
    expect(createdChildren.length).toBeGreaterThanOrEqual(2);
  });

  it("23. PPTX OOXML extractor parses slideId, shape geometry with group transforms & layout/master placeholder inheritance, <p:timing> click steps, slide reordering, and prompt metadata", async () => {
    const { extractPptxSlideElements } = await import("../server/pptx");
    const { matchRegionToNativeElements, projectAnnotationOnPage, resolveAnnotationPage } = await import("../shared/types");
    const { buildTargetedEditPrompt } = await import("../shared/prompts");

    const zip = new JSZip();
    zip.file(
      "ppt/presentation.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
  <p:sldSz cx="10000000" cy="5000000"/>
</p:presentation>`,
    );
    zip.file(
      "ppt/_rels/presentation.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
    );
    zip.file(
      "ppt/slides/_rels/slide1.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdL1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`,
    );
    zip.file(
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdM1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
    );
    zip.file(
      "ppt/slideLayouts/slideLayout1.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="101" name="Layout Title"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="1000000" y="250000"/><a:ext cx="8000000" cy="750000"/></a:xfrm></p:spPr>
    </p:sp>
  </p:spTree></p:cSld>
</p:sldLayout>`,
    );
    zip.file(
      "ppt/slideMasters/slideMaster1.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="201" name="Master Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="1000000" y="1200000"/><a:ext cx="8000000" cy="800000"/></a:xfrm></p:spPr>
    </p:sp>
  </p:spTree></p:cSld>
</p:sldMaster>`,
    );
    zip.file(
      "ppt/slides/slide1.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr/>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>核心架构总览</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="9" name="Subtitle 1"/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr/>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>母版继承副标题</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:grpSp>
      <p:grpSpPr><a:xfrm><a:off x="5000000" y="2500000"/><a:ext cx="4000000" cy="1500000"/><a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="1500000"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Bellman Card"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="1500000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>核心结论卡片</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:grpSp>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="7" name="Architecture Diagram"/><p:nvPr/></p:nvPicPr>
      <p:spPr><a:xfrm><a:off x="500000" y="2250000"/><a:ext cx="4000000" cy="2000000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
  <p:timing>
    <p:tnLst><p:par><p:cTn id="1"><p:childTnLst><p:seq><p:cTn id="2" nodeType="mainSeq"><p:childTnLst>
      <p:par><p:cTn id="3" nodeType="clickEffect" presetClass="entr"><p:childTnLst><p:set><p:cBhvr><p:tgtEl><p:spTgt spid="7"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst></p:cTn></p:par>
      <p:par><p:cTn id="4" nodeType="clickEffect" presetClass="entr"><p:childTnLst><p:set><p:cBhvr><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst></p:cTn></p:par>
    </p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>
  </p:timing>
</p:sld>`,
    );

    const pptxBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const bySlide = await extractPptxSlideElements(pptxBuf);
    const boxes = bySlide.get(1) ?? [];
    expect(boxes).toHaveLength(4);

    // Title inherits <a:xfrm> from slideLayout1.xml
    const titleBox = boxes.find((b) => b.elementId === "sld:256/sp:2");
    expect(titleBox).toMatchObject({ elementName: "Title 1", blockId: "s:1:sh:0:p:0", elementKind: "shape" });
    expect(titleBox!.x).toBeCloseTo(0.1, 4);
    expect(titleBox!.y).toBeCloseTo(0.05, 4);
    expect(titleBox!.w).toBeCloseTo(0.8, 4);
    expect(titleBox!.h).toBeCloseTo(0.15, 4);
    expect(titleBox?.timingStep).toBeUndefined();

    // Subtitle inherits <a:xfrm> from slideMaster1.xml body placeholder
    const subBox = boxes.find((b) => b.elementId === "sld:256/sp:9");
    expect(subBox).toMatchObject({ elementName: "Subtitle 1", blockId: "s:1:sh:1:p:0" });
    expect(subBox!.y).toBeCloseTo(0.24, 4);
    expect(subBox!.h).toBeCloseTo(0.16, 4);

    const cardBox = boxes.find((b) => b.elementId === "sld:256/sp:4");
    expect(cardBox).toMatchObject({
      elementName: "Bellman Card",
      blockId: "s:1:sh:2:p:0",
      timingStep: 2,
      timingEffect: "entrance",
    });
    expect(cardBox!.x).toBeCloseTo(0.5, 4);
    expect(cardBox!.y).toBeCloseTo(0.5, 4);
    expect(cardBox!.w).toBeCloseTo(0.4, 4);
    expect(cardBox!.h).toBeCloseTo(0.3, 4);

    const picBox = boxes.find((b) => b.elementId === "sld:256/sp:7");
    expect(picBox).toMatchObject({
      elementName: "Architecture Diagram",
      elementKind: "picture",
      blockId: null,
      timingStep: 1,
      timingEffect: "entrance",
    });

    // Tight marquee over grouped card -> binds directly as "element" with timingStep=2
    const cardMatch = matchRegionToNativeElements(boxes, { x: 0.51, y: 0.51, w: 0.38, h: 0.28 });
    expect(cardMatch).toMatchObject({
      coordSpace: "element",
      anchorSelector: "sld:256/sp:4",
      timingStep: 2,
      blockId: "s:1:sh:2:p:0",
    });

    // Sub-region marquee inside non-text picture -> binds as "element_box" with relative coords inside picture
    const picMatch = matchRegionToNativeElements(boxes, { x: 0.15, y: 0.55, w: 0.2, h: 0.2 });
    expect(picMatch.coordSpace).toBe("element_box");
    expect(picMatch.anchorSelector).toBe("sld:256/sp:7");
    expect(picMatch.timingStep).toBe(1);
    expect(picMatch.normRect?.x).toBeCloseTo(0.25, 4);
    expect(picMatch.normRect?.y).toBeCloseTo(0.25, 4);
    expect(picMatch.normRect?.w).toBeCloseTo(0.5, 4);
    expect(picMatch.normRect?.h).toBeCloseTo(0.5, 4);

    // Dynamic projection follows the shape after it moves on the slide
    const movedBoxes = boxes.map((b) => (b.elementId === "sld:256/sp:4" ? { ...b, x: 0.12, y: 0.22 } : b));
    const projected = projectAnnotationOnPage(
      { x: 0, y: 0, w: 1, h: 1, coordSpace: "element", anchorSelector: "sld:256/sp:4" },
      movedBoxes,
    );
    expect(projected).not.toBeNull();
    expect(projected!.x).toBeCloseTo(0.12, 4);
    expect(projected!.y).toBeCloseTo(0.22, 4);
    expect(projected!.w).toBeCloseTo(0.4, 4);
    expect(projected!.h).toBeCloseTo(0.3, 4);

    // If the bound shape is deleted from the slide, projection returns null (no full-slide ghost overlay!)
    const withoutCard = boxes.filter((b) => b.elementId !== "sld:256/sp:4");
    expect(
      projectAnnotationOnPage(
        { x: 0, y: 0, w: 1, h: 1, coordSpace: "element", anchorSelector: "sld:256/sp:4" },
        withoutCard,
      ),
    ).toBeNull();

    // Permanent slideId page tracking: inserting a new cover slide shifts sld:256 from page 1 -> page 2!
    const reorderedPages = [
      {
        page: 1,
        boxes: [{ x: 0.1, y: 0.1, w: 0.8, h: 0.2, text: "New Cover", blockId: null, elementId: "sld:999/sp:1" }],
      },
      { page: 2, boxes },
    ];
    expect(resolveAnnotationPage({ page: 1, anchorSelector: "sld:256/sp:4" }, reorderedPages)).toBe(2);
    // If slide 256 itself is deleted, returns null instead of attaching to page 1
    expect(resolveAnnotationPage({ page: 1, anchorSelector: "sld:256/sp:4" }, [reorderedPages[0]!])).toBeNull();

    // Targeted AI prompt carries unique slide element ID + timing step
    const zhPrompt = buildTargetedEditPrompt({
      relPath: "slides/demo.pptx",
      blockId: "s:1:sh:2:p:0",
      page: 1,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      anchorSelector: "sld:256/sp:4",
      timingStep: 2,
      paragraphText: "核心结论卡片",
      instruction: "把结论字号调大",
      locale: "zh-CN",
    });
    expect(zhPrompt).toContain("sld:256/sp:4");
    expect(zhPrompt).toContain("动画第 2 步");
  });

  it("24. scopes agent listing to current workspace, tracks all annotation status transitions in document version, and decouples mobile/desktop auto-refresh from session reloads", async () => {
    const { addAnnotation, updateAnnotation } = await import("../server/store");
    const { getDocumentVersionInfo } = await import("../server/service");

    const ws = await mkdtemp(path.join(os.tmpdir(), "dde-ver-poll-"));
    try {
      const htmlPath = path.join(ws, "deck.html");
      await writeFile(htmlPath, "<html><body><h1>Deck</h1></body></html>", "utf8");
      const v0 = await getDocumentVersionInfo(ws, "deck.html");
      const ann = await addAnnotation(ws, "deck.html", {
        page: 1,
        x: 0.2,
        y: 0.2,
        blockId: null,
        quote: "Deck",
        body: "Fix title",
      });
      const vOpen = await getDocumentVersionInfo(ws, "deck.html");
      expect(vOpen.version).not.toBe(v0.version);

      // open -> sent transition MUST bump version even though openAnnotations count stays 1!
      await updateAnnotation(ws, "deck.html", ann.id, { status: "sent" }, Date.now() + 10);
      const vSent = await getDocumentVersionInfo(ws, "deck.html");
      expect(vSent.version).not.toBe(vOpen.version);

      // sent -> resolved transition MUST bump version!
      await updateAnnotation(ws, "deck.html", ann.id, { status: "resolved", resolution: "Done" }, Date.now() + 20);
      const vResolved = await getDocumentVersionInfo(ws, "deck.html");
      expect(vResolved.version).not.toBe(vSent.version);
      expect(vResolved.openAnnotations).toBe(0);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }

    const agentsSrc = await readFile(path.join(process.cwd(), "client/agents.ts"), "utf8");
    expect(agentsSrc).toContain("filter: { workspaceId, excludeSubagents: true }");
    expect(agentsSrc).not.toContain("limit: 150");

    const nativeSrc = await readFile(path.join(process.cwd(), "client/native-editor.tsx"), "utf8");
    expect(nativeSrc).toContain("getDocumentVersionRpc");
    expect(nativeSrc).toContain("refreshCurrentDoc");
    expect(nativeSrc).toContain("fastPollUntilRef");
    expect(nativeSrc).toContain("refreshCurrentDoc({ forceReloadHtml: true })");

    const webSrc = await readFile(path.join(process.cwd(), "client/web.ts"), "utf8");
    expect(webSrc).toContain("reloadAll(true, { refreshAgentsToo: false })");
    expect(webSrc).toContain("pendingLiveHtmlRestore");
  });

  it("25. sorts unresolved annotations first, bumps version on body edit, avoids IME overlap on mobile sheets, caches unsent drafts, and enables annotation editing", async () => {
    const { sortAnnotationsForDisplay } = await import("../shared/types");
    const { addAnnotation, updateAnnotation } = await import("../server/store");
    const { getDocumentVersionInfo } = await import("../server/service");

    // 1. Unresolved-first sorting: open -> sent -> resolved (resolved newest-first), without mutating input
    const raw = [
      { id: "a7", number: 7, status: "resolved" as const },
      { id: "a8", number: 8, status: "resolved" as const },
      { id: "a9", number: 9, status: "sent" as const },
      { id: "a10", number: 10, status: "open" as const },
      { id: "a11", number: 11, status: "open" as const },
      { id: "a6", number: 6, status: "resolved" as const },
    ];
    const sorted = sortAnnotationsForDisplay(raw);
    expect(sorted.map((a) => a.number)).toEqual([10, 11, 9, 8, 7, 6]);
    expect(raw.map((a) => a.number)).toEqual([7, 8, 9, 10, 11, 6]);

    // 2. Editing an annotation body updates updatedAt and bumps document version for cross-device sync
    const ws = await mkdtemp(path.join(os.tmpdir(), "dde-edit-ann-"));
    try {
      const htmlPath = path.join(ws, "deck.html");
      await writeFile(htmlPath, "<html><body><p>Slide</p></body></html>", "utf8");
      const ann = await addAnnotation(ws, "deck.html", {
        page: 1,
        x: 0.2,
        y: 0.3,
        blockId: null,
        quote: "Slide",
        body: "Initial note",
      });
      const v1 = await getDocumentVersionInfo(ws, "deck.html");
      const updated = await updateAnnotation(
        ws,
        "deck.html",
        ann.id,
        { body: "Edited note with extra details" },
        ann.createdAt + 50,
      );
      expect(updated.body).toBe("Edited note with extra details");
      expect(updated.updatedAt).toBe(ann.createdAt + 50);
      const v2 = await getDocumentVersionInfo(ws, "deck.html");
      expect(v2.version).not.toBe(v1.version);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }

    // 3. Mobile uses keyboard-safe in-panel overlays (not <Modal>) for pin/edit sheets, caches unsent drafts, sorts unresolved first, and allows editing existing notes
    const nativeSrc = await readFile(path.join(process.cwd(), "client/native-editor.tsx"), "utf8");
    expect(nativeSrc).toContain("sortAnnotationsForDisplay(previewNotes)");
    expect(nativeSrc).toContain("previewNotes.find(a => a.id === editingNoteId)");
    expect(nativeSrc).toContain("a.paragraphLocation !== null");
    expect(nativeSrc).toContain("mobilePinDraftCache");
    expect(nativeSrc).toContain("mobileAnnEditDraftCache");
    expect(nativeSrc).toContain("mobileComposeDraftCache");
    expect(nativeSrc).toContain("openEditAnnotation");
    expect(nativeSrc).toContain("handleSaveEditAnnotation");
    expect(nativeSrc).toContain('bottom: Platform.OS === "android" ? keyboardInset : 0');
    expect(nativeSrc).toContain('keyboardShouldPersistTaps="handled"');

    // 4. Desktop also sorts unresolved first and caches popover drafts
    const webSrc = await readFile(path.join(process.cwd(), "client/web.ts"), "utf8");
    expect(webSrc).toContain("sortAnnotationsForDisplay(previewNotes())");
    expect(webSrc).toContain("popoverDraftCache");
  });

  it("26. supports PPT slideshow playback with portrait/landscape rotation, swipe math, prefetching, speaker notes, and live box-select on mobile & desktop", async () => {
    const {
      clampSlidePage,
      classifySlideshowSwipe,
      classifySlideshowTapZone,
      collectSlideSpeakerNotes,
      computePrefetchSlidePages,
      computeSlideFitRect,
    } = await import("../shared/slideshow");

    // 1. Page clamping & prefetch window
    expect(clampSlidePage(0, 10)).toBe(1);
    expect(clampSlidePage(15, 10)).toBe(10);
    expect(clampSlidePage(4, 10)).toBe(4);
    expect(computePrefetchSlidePages(1, 5)).toEqual([1, 2, 3]);
    expect(computePrefetchSlidePages(3, 5)).toEqual([3, 4, 2, 5]);
    expect(computePrefetchSlidePages(5, 5)).toEqual([5, 4]);

    // 2. Aspect-fit layout for both portrait phone (390x844) and rotated landscape (844x390)
    const portraitFit = computeSlideFitRect(390, 844, 1920, 1080);
    expect(portraitFit.width).toBe(390);
    expect(portraitFit.height).toBe(219);
    expect(portraitFit.offsetX).toBe(0);
    expect(portraitFit.offsetY).toBeGreaterThan(250);

    const landscapeFit = computeSlideFitRect(844, 390, 1920, 1080);
    expect(landscapeFit.height).toBe(390);
    expect(landscapeFit.width).toBe(693);
    expect(landscapeFit.offsetY).toBe(0);
    expect(landscapeFit.offsetX).toBeGreaterThan(60);

    // 3. Swipe classification in both normal portrait and 90°-rotated landscape
    expect(classifySlideshowSwipe(-80, 10, false)).toBe("next");
    expect(classifySlideshowSwipe(80, -10, false)).toBe("prev");
    expect(classifySlideshowSwipe(10, -80, false)).toBeNull();
    // In 90° clockwise software landscape, physical dy maps to visual dx
    expect(classifySlideshowSwipe(10, -80, true)).toBe("next");
    expect(classifySlideshowSwipe(-10, 80, true)).toBe("prev");
    expect(classifySlideshowSwipe(-80, 10, true)).toBeNull();

    // 4. Tap zones & speaker notes extraction
    expect(classifySlideshowTapZone(0.1)).toBe("prev");
    expect(classifySlideshowTapZone(0.5)).toBe("toggle-hud");
    expect(classifySlideshowTapZone(0.9)).toBe("next");
    expect(
      collectSlideSpeakerNotes(
        [
          { kind: "heading", slideNumber: 2, text: "Title" },
          { kind: "slide_note", slideNumber: 1, text: "Intro note" },
          { kind: "slide_note", slideNumber: 2, text: "Key takeaway A" },
          { kind: "slide_note", slideNumber: 2, text: "   " },
          { kind: "slide_note", slideNumber: 2, text: "Key takeaway B" },
        ],
        2,
      ),
    ).toEqual(["Key takeaway A", "Key takeaway B"]);

    // 5. Mobile & Desktop both wire up slideshow playback + portrait/landscape orientation switch
    const nativeSrc = await readFile(path.join(process.cwd(), "client/native-editor.tsx"), "utf8");
    expect(nativeSrc).toContain("isSlideshowActive");
    expect(nativeSrc).toContain("classifySlideshowSwipe");
    expect(nativeSrc).toContain("computeSlideFitRect");
    expect(nativeSrc).toContain('t("slide.rotateLandscape")');
    expect(nativeSrc).toContain('t("slide.rotatePortrait")');

    const webSrc = await readFile(path.join(process.cwd(), "client/web.ts"), "utf8");
    expect(webSrc).toContain("function renderSlideshowStage(");
    expect(webSrc).toContain("slideshowRotated");
    expect(webSrc).toContain('t("slide.playBtn")');
  });

  it("27. unifies modeless right-drag, Alt element pick, and one-shot box-select auto-exit across HTML, PPT, and Images on desktop", async () => {
    const { buildLiveHtmlBridgeScript } = await import("../server/html");
    const bridgeScript = buildLiveHtmlBridgeScript({ sourceTag: "dark-doc-editor-oo", enableTextSelection: false });
    expect(bridgeScript).toContain("quick-region-selected");
    expect(bridgeScript).toContain("e.button===2");
    expect(bridgeScript).toContain("pickHoverEl");
    expect(bridgeScript).toContain("suppressCtxUntil");
    expect(bridgeScript).toContain("clearTempSel");

    const webSrc = await readFile(path.join(process.cwd(), "client/web.ts"), "utf8");
    expect(webSrc).toContain('data.type === "quick-region-selected"');
    expect(webSrc).toContain("isRightDrag = isVisual && btn === 2");
    expect(webSrc).toContain("suppressVisualCtxUntil");
    expect(webSrc).toContain("suppressSlideCtxUntil");
    expect(webSrc).toContain("findVisualBoxAt");
    expect(webSrc).toContain("findSlideBoxAt");
    expect(webSrc).toContain('k === "b"');
  });
});
