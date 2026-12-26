import { isWordParagraphPin } from "./word-pins";
import { isChineseLocale } from "./i18n";
import {
  type Annotation,
  type NativeComment,
  type TrackedChange,
  type UserEditRecord,
  isHtmlExt,
  isImageExt,
  isSlideExt,
  isVisualMediaExt,
  stripAiCommentPrefix,
} from "./types";

function extOfPath(relPath: string): string {
  const idx = relPath.lastIndexOf(".");
  return idx >= 0 ? relPath.slice(idx + 1).toLowerCase() : "";
}

// Retain sub-pixel precision even on large originals. UI percentages are display-only.
function percent(n: number): number {
  return Number((n * 100).toFixed(4));
}

function relativePercent(n: number): string {
  const value = percent(n);
  return (Number.isInteger(value) ? value.toFixed(1) : String(value)) + "%";
}

function formatAnnotationCoords(ann: Pick<Annotation, "x" | "y" | "w" | "h">, zh: boolean): string {
  const px = percent(ann.x);
  const py = percent(ann.y);
  if (ann.w && ann.h && ann.w > 0.005 && ann.h > 0.005) {
    const pw = percent(ann.w);
    const ph = percent(ann.h);
    return zh ? `坐标 (${px}%, ${py}%) · 框选区域 ${pw}%×${ph}%` : `pos (${px}%, ${py}%) · region ${pw}%×${ph}%`;
  }
  return zh ? `坐标 (${px}%, ${py}%)` : `pos (${px}%, ${py}%)`;
}

function compact(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export interface FeedbackPromptInput {
  relPath: string;
  annotations: readonly Annotation[];
  nativeComments: readonly NativeComment[];
  trackedChanges: readonly TrackedChange[];
  userEdits: readonly UserEditRecord[];
  extraInstruction?: string;
  locale?: string;
}

export function buildAgentFeedbackPrompt(input: FeedbackPromptInput): string {
  const zh = input.locale ? isChineseLocale(input.locale) : true;
  const ext = extOfPath(input.relPath);
  const isImage = isImageExt(ext);
  const isHtml = isHtmlExt(ext);

  if (!zh) {
    const sections: string[] = [
      `Please revise \`${input.relPath}\` based on the annotations and direct edits I made in Dark Doc Editor:`,
    ];

    if (input.extraInstruction?.trim()) {
      sections.push(`### Additional Instructions\n${input.extraInstruction.trim()}`);
    }

    if (input.annotations.length > 0) {
      const items = input.annotations.map((ann) => {
        const loc = [
          `#${ann.number}`,
          !isImage && !isWordParagraphPin(ext, ann) ? `Page ${ann.page}` : null,
          ann.htmlHash ? `route \`${ann.htmlHash}\`` : null,
          ann.anchorSelector ? `element \`${compact(ann.anchorSelector, 120)}\`` : null,
          typeof ann.timingStep === "number" && ann.timingStep > 0 ? `animation step ${ann.timingStep}` : null,
          ann.blockId ? `blockId \`${ann.blockId}\`` : null,
          isImage || (!ann.blockId && !ann.anchorSelector) ? formatAnnotationCoords(ann, false) : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const lines = [`- **${loc}**`];
        if (ann.regions?.length) lines.push("  - Page regions (left, top, width, height) " + describeRegions(ann.regions, false));
        if (ann.anchorTargets && ann.anchorTargets.length > 1) {
          lines.push(`  - Bound elements: \`${ann.anchorTargets.join("`, `")}\``);
        }
        if (ann.quote.trim()) {
          lines.push(`  - Quoted text: "${compact(ann.quote, 200)}"`);
        }
        lines.push(`  - Requested change: ${ann.body.trim().replace(/\n/g, "\n    ")}`);
        return lines.join("\n");
      });
      sections.push(`### 1. Page Pin / Box Annotations (${input.annotations.length})\n${items.join("\n")}`);
    }

    if (input.nativeComments.length > 0) {
      const items = input.nativeComments.map((c) => {
        const loc = [
          `[Word Comment ${c.id}]`,
          c.author ? `Author: ${c.author}` : null,
          c.blockId ? `blockId \`${c.blockId}\`` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const lines = [`- **${loc}**`];
        if (c.quotedText.trim()) {
          lines.push(`  - Quoted text: "${compact(c.quotedText, 200)}"`);
        }
        lines.push(`  - Comment: ${stripAiCommentPrefix(c.text).replace(/\n/g, "\n    ")}`);
        return lines.join("\n");
      });
      sections.push(`### 2. Native Word / WPS Comments (${input.nativeComments.length})\n${items.join("\n")}`);
    }

    if (input.trackedChanges.length > 0) {
      const items = input.trackedChanges.map((tc) => {
        const verb = tc.kind === "insert" ? "Insert" : "Delete";
        const loc = tc.blockId ? `\`${tc.blockId}\`` : "document";
        return `- [${verb}] ${loc} (${tc.author || "User"}): "${compact(tc.text, 160)}"`;
      });
      sections.push(`### 3. Word / WPS Tracked Changes (${input.trackedChanges.length})\n${items.join("\n")}`);
    }

    if (input.userEdits.length > 0) {
      const items = input.userEdits.map((ed) => {
        const lines = [
          `- **Block \`${ed.blockId}\`** (source: ${ed.source === "onlyoffice" ? "ONLYOFFICE direct edit" : "Canvas direct edit"})`,
        ];
        if (ed.before.trim()) lines.push(`  - Before: "${compact(ed.before, 200)}"`);
        if (ed.after.trim()) lines.push(`  - After: "${compact(ed.after, 200)}"`);
        return lines.join("\n");
      });
      sections.push(
        `### 4. My Direct Edits (use these as the baseline and refine surrounding context, ${input.userEdits.length})\n${items.join("\n")}`,
      );
    }

    const execRule1 = isImage
      ? "1. Inspect the image file directly (using visual/file inspection) and update or regenerate the image (or its generator script) to address every marked region."
      : isHtml
        ? "1. Update the HTML file while keeping layout, CSS, and scripts intact (use `doc_editor_patch_paragraphs` for simple text updates, or edit the HTML/CSS/JS directly when visual/layout changes are needed)."
        : "1. Preserve existing layout, paragraph styles, table borders, images, and OMML math losslessly (use `doc_editor_read_structure` / `doc_editor_patch_paragraphs` or lossless OOXML patching).";

    sections.push(
      [
        "### Execution Requirements",
        execRule1,
        `2. After saving all updates, call \`doc_editor_resolve_notes\` (\`relPath: "${input.relPath}"\`) to mark handled notes, comments, and edits as resolved with a brief summary so the editor refreshes automatically.`,
      ].join("\n"),
    );

    return sections.join("\n\n");
  }

  const sections: string[] = [
    `请根据我在 Dark Doc Editor 中对文件 \`${input.relPath}\` 所做的标记与直接修改，对原文件进行进一步修改完善：`,
  ];

  if (input.extraInstruction?.trim()) {
    sections.push(`### 总体补充要求\n${input.extraInstruction.trim()}`);
  }

  if (input.annotations.length > 0) {
    const items = input.annotations.map((ann) => {
      const loc = [
        `#${ann.number}`,
        !isImage && !isWordParagraphPin(ext, ann) ? `第 ${ann.page} 页` : null,
        ann.htmlHash ? `路由 \`${ann.htmlHash}\`` : null,
        ann.anchorSelector ? `绑定元素 \`${compact(ann.anchorSelector, 120)}\`` : null,
        typeof ann.timingStep === "number" && ann.timingStep > 0 ? `动画第 ${ann.timingStep} 步` : null,
        ann.blockId ? `位置 \`${ann.blockId}\`` : null,
        isImage || (!ann.blockId && !ann.anchorSelector) ? formatAnnotationCoords(ann, true) : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const lines = [`- **${loc}**`];
      if (ann.regions?.length) lines.push("  - 独立选区（页面左、上、宽、高） " + describeRegions(ann.regions, true));
      if (ann.anchorTargets && ann.anchorTargets.length > 1) {
        lines.push(`  - 关联元素组：\`${ann.anchorTargets.join("`, `")}\``);
      }
      if (ann.quote.trim()) {
        lines.push(`  - 对应原文：「${compact(ann.quote, 200)}」`);
      }
      lines.push(`  - 修改意见：${ann.body.trim().replace(/\n/g, "\n    ")}`);
      return lines.join("\n");
    });
    sections.push(`### 一、页面图钉 / 框选标记（${input.annotations.length} 条）\n${items.join("\n")}`);
  }

  if (input.nativeComments.length > 0) {
    const items = input.nativeComments.map((c) => {
      const loc = [
        `[Word批注 ${c.id}]`,
        c.author ? `作者: ${c.author}` : null,
        c.blockId ? `位置 \`${c.blockId}\`` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const lines = [`- **${loc}**`];
      if (c.quotedText.trim()) {
        lines.push(`  - 批注原文：「${compact(c.quotedText, 200)}」`);
      }
      lines.push(`  - 批注内容：${stripAiCommentPrefix(c.text).replace(/\n/g, "\n    ")}`);
      return lines.join("\n");
    });
    sections.push(`### 二、Word / WPS 原生批注（${input.nativeComments.length} 条）\n${items.join("\n")}`);
  }

  if (input.trackedChanges.length > 0) {
    const items = input.trackedChanges.map((tc) => {
      const verb = tc.kind === "insert" ? "新增" : "删除";
      const loc = tc.blockId ? `\`${tc.blockId}\`` : "文档内";
      return `- [${verb}] ${loc}（${tc.author || "用户"}）：「${compact(tc.text, 160)}」`;
    });
    sections.push(`### 三、Word / WPS 修订痕迹（${input.trackedChanges.length} 处）\n${items.join("\n")}`);
  }

  if (input.userEdits.length > 0) {
    const items = input.userEdits.map((ed) => {
      const lines = [`- **位置 \`${ed.blockId}\`**（来源：${ed.source === "onlyoffice" ? "ONLYOFFICE 直接编辑" : "Canvas 直接改字"}）`];
      if (ed.before.trim()) lines.push(`  - 修改前：「${compact(ed.before, 200)}」`);
      if (ed.after.trim()) lines.push(`  - 修改后：「${compact(ed.after, 200)}」`);
      return lines.join("\n");
    });
    sections.push(`### 四、我已直接修改的内容（请以此为基准检查上下文并继续完善，${input.userEdits.length} 处）\n${items.join("\n")}`);
  }

  const execRule1Zh = isImage
    ? "1. 请先查看原图（结合坐标与框选区域定位问题），直接修改/重绘该图片或其生成脚本并覆盖原文件。"
    : isHtml
      ? "1. 修改 HTML 时请保持页面结构、样式与脚本完整（纯文字修改可用 `doc_editor_patch_paragraphs`，涉及布局/样式/图表时可直接编辑 HTML/CSS/JS 源码）。"
      : "1. 修改原文档时请保持原有版式、样式、表格边框与 OMML 数学公式无损（可用 `doc_editor_read_structure` / `doc_editor_patch_paragraphs` 或无损 OOXML 脚本）。";

  sections.push(
    [
      "### 执行要求",
      execRule1Zh,
      `2. 全部改完保存后，请调用 \`doc_editor_resolve_notes\` 工具（参数 \`relPath: "${input.relPath}"\`）把你已处理的标记、批注和用户编辑记录标为已解决，并附一句简短修改说明，编辑器会自动刷新并更新状态。`,
    ].join("\n"),
  );

  return sections.join("\n\n");
}

export interface TargetedEditPromptInput {
  relPath: string;
  absPath?: string;
  workspaceRoot?: string;
  blockId: string | null;
  blockKindLabel?: string | null;
  sectionHeading?: string | null;
  page?: number | null;
  x?: number | null;
  y?: number | null;
  w?: number | null;
  h?: number | null;
  regions?: Annotation["regions"];
  coordSpace?: string | null;
  selectorHint?: string | null;
  anchorSelector?: string | null;
  anchorTargets?: readonly string[] | null;
  anchorText?: string | null;
  htmlHash?: string | null;
  timingStep?: number | null;
  selectedText?: string | null;
  paragraphText: string;
  prevText?: string | null;
  nextText?: string | null;
  instruction: string;
  annotationNumber?: number | null;
  hasTrackedChanges?: boolean;
  locale?: string;
}

export function describeRegions(regions: Annotation["regions"], zh: boolean): string {
  return (regions ?? []).map((r, i) =>
    "#" + (i + 1) + (zh ? " 第 " + r.page + " 页 " : " p." + r.page + " ") +
    [r.x, r.y, r.w, r.h].map(v => percent(v) + "%").join(", ") +
    (r.ids?.length ? " [" + r.ids.join(", ") + "]" : "") +
    (r.blockIds?.length ? " {" + r.blockIds.join(", ") + "}" : "") +
    (r.binding && ["element_box", "stage"].includes(r.binding.coordSpace)
      ? " " + r.binding.coordSpace + " " + [r.binding.x,r.binding.y,r.binding.w,r.binding.h].map(relativePercent).join(", ")
      : "") +
    (r.binding?.htmlHash ? " " + r.binding.htmlHash : "") +
    (r.binding?.htmlPageSig ? " " + r.binding.htmlPageSig : "") +
    (r.binding?.timingStep !== undefined ? (zh ? " 动画步骤 " : " step ") + r.binding.timingStep : "") +
    (r.binding?.scrollRatio !== undefined ? (zh ? " 滚动位置 " : " scroll ") + (100*r.binding.scrollRatio).toFixed(1) + "%" : "") +
    (r.quote ? " “" + compact(r.quote, 160) + "”" : "")
  ).join(" / ");
}

function formatBoxCoordsLine(
  input: Pick<TargetedEditPromptInput, "x" | "y" | "w" | "h" | "coordSpace" | "regions">,
  zh: boolean,
): string | null {
  if (input.regions?.length) {
    const area = input.regions[0]!;
    if (input.regions.length === 1) return (zh ? "原始选框（相对页面） " : "Original page selection ") +
      formatBoxCoordsLine(area, zh);
    return (zh ? "独立选区（相对页面的左、上、宽、高） " : "Separate page regions (left, top, width, height) ") + describeRegions(input.regions, zh);
  }
  if (typeof input.x !== "number" || typeof input.y !== "number") return null;
  if (input.coordSpace === "element") return zh ? "选中完整元素（相对元素本身）" : "Whole selected element (element-relative)";
  const px = percent(input.x);
  const py = percent(input.y);
  if (typeof input.w === "number" && typeof input.h === "number" && input.w > 0.005 && input.h > 0.005) {
    const pw = percent(input.w);
    const ph = percent(input.h);
    return zh
      ? `框选区域${input.coordSpace === "element_box" ? "（相对绑定元素）" : ""}：左上角 (${px}%, ${py}%) · 宽高 ${pw}%×${ph}%`
      : `Box region${input.coordSpace === "element_box" ? " (relative to element)" : ""}: top-left (${px}%, ${py}%) · size ${pw}%×${ph}%`;
  }
  return zh ? `标注坐标：(${px}%, ${py}%)` : `Marked point: (${px}%, ${py}%)`;
}

export function buildTargetedEditPrompt(input: TargetedEditPromptInput): string {
  const zh = input.locale ? isChineseLocale(input.locale) : true;
  const ext = extOfPath(input.relPath);
  const isVisual = isVisualMediaExt(ext);
  const isImage = isImageExt(ext);
  const isHtml = isHtmlExt(ext);
  const isSlide = isSlideExt(ext);
  const hasRegionBox = typeof input.w === "number" && typeof input.h === "number" && input.w > 0.005 && input.h > 0.005;

  if (isVisual || input.regions?.length || (hasRegionBox && !input.blockId)) {
    const fileRef = input.absPath
      ? zh
        ? `\`${input.relPath}\`（绝对路径：\`${input.absPath}\`）`
        : `\`${input.relPath}\` (absolute path: \`${input.absPath}\`)`
      : `\`${input.relPath}\``;
    const coords = formatBoxCoordsLine(input, zh);
    const locParts = [
      !isImage && (input.regions?.length ?? 0) < 2 && input.page ? (zh ? `第 ${input.page} 页` : `Page ${input.page}`) : null,
      input.htmlHash ? (zh ? `路由 \`${input.htmlHash}\`` : `Route \`${input.htmlHash}\``) : null,
      input.blockId ? `blockId: \`${input.blockId}\`` : null,
      typeof input.timingStep === "number" && input.timingStep > 0
        ? zh
          ? `动画第 ${input.timingStep} 步`
          : `Animation step ${input.timingStep}`
        : null,
      coords,
    ].filter(Boolean);
    const targetLines: string[] = [];
    if (locParts.length > 0) {
      targetLines.push(zh ? `- 位置：${locParts.join(" · ")}` : `- Location: ${locParts.join(" · ")}`);
    }
    if (input.anchorSelector?.trim()) {
      const isSlideEl = input.anchorSelector.startsWith("sld:");
      targetLines.push(
        zh
          ? `- 主定位${isSlideEl ? "幻灯片元素" : " DOM 元素"}：\`${compact(input.anchorSelector, 220)}\``
          : `- Bound ${isSlideEl ? "slide element" : "DOM element"}: \`${compact(input.anchorSelector, 220)}\``,
      );
    }
    if (input.anchorTargets && input.anchorTargets.length > 1) {
      targetLines.push(
        zh
          ? `- 框内关联元素组：\`${input.anchorTargets.join("`, `")}\``
          : `- Bound element group: \`${input.anchorTargets.join("`, `")}\``,
      );
    }
    if (input.selectorHint?.trim() && input.selectorHint.trim() !== input.anchorSelector?.trim()) {
      targetLines.push(
        zh
          ? `- 框内元素参考：\`${compact(input.selectorHint, 220)}\``
          : `- Boxed elements: \`${compact(input.selectorHint, 220)}\``,
      );
    }
    const cleanSel = (input.selectedText || input.paragraphText || "").trim();
    if (cleanSel) {
      targetLines.push(
        zh
          ? `- 框内文字参考：\n  > ${cleanSel.slice(0, 600).replace(/\n/g, "\n  > ")}`
          : `- Text inside region:\n  > ${cleanSel.slice(0, 600).replace(/\n/g, "\n  > ")}`,
      );
    }
    const resolveHint = input.annotationNumber
      ? zh
        ? `改完保存后调用 \`doc_editor_resolve_notes\`（\`relPath: "${input.relPath}"\`，标解决 #${input.annotationNumber}）使视图自动刷新。`
        : `After saving, call \`doc_editor_resolve_notes\` (\`relPath: "${input.relPath}"\`, resolve #${input.annotationNumber}) so the preview refreshes.`
      : zh
        ? `改完保存后如有关联标记请调用 \`doc_editor_resolve_notes\` 结单。`
        : `After saving, call \`doc_editor_resolve_notes\` if any annotation is linked.`;

    if (!zh) {
      const how = isImage
        ? "Inspect the image directly focusing on the boxed region above, then update or regenerate the image (or its generator script) and overwrite the file."
        : isHtml
          ? "Inspect the HTML/CSS/JS around the boxed element/text and update the file directly (or use `doc_editor_patch_paragraphs` if strictly pure text)."
          : isSlide
            ? "Inspect the target slide (`doc_editor_read_structure` or slide XML) focusing on the boxed region/text, apply lossless edits, and preserve layout/theme."
            : "Update the boxed region in the file while preserving surrounding formatting.";
      return [
        `[DarkDocRegionEdit] Revise the boxed region in ${fileRef}:`,
        `### Boxed Region\n${targetLines.join("\n")}`,
        `### Requested Change\n${input.instruction.trim()}`,
        `### Execution Notes\n- ${how}\n- ${resolveHint}`,
      ].join("\n\n");
    }

    const howZh = isImage
      ? "请按原图坐标仅修改框内目标，保留框外内容和原图尺寸，保存回原文件。"
      : isHtml
        ? "请定位到框选区域对应的 HTML 元素、样式或脚本直接修改源码（若仅改纯文字也可用 `doc_editor_patch_paragraphs`），保持页面其他交互与样式完好。"
        : isSlide
          ? "请针对该页幻灯片框选区域定位对应文本或版面元素（可调 `doc_editor_read_structure` / `doc_editor_patch_paragraphs` 或无损修改幻灯片 XML），保留原有版式与主题。"
          : "请针对上述框选区域直接修改原文件并保留原有版式。";
    return [
      `[DarkDoc框选修改] 请修改 ${fileRef} 中框选的区域：`,
      `### 框选定位\n${targetLines.join("\n")}`,
      `### 修改要求\n${input.instruction.trim()}`,
      `### 执行说明\n- ${howZh}\n- ${resolveHint}`,
    ].join("\n\n");
  }

  if (!zh) {
    const fileRef = input.absPath
      ? `\`${input.relPath}\` (absolute path: \`${input.absPath}\`)`
      : `\`${input.relPath}\``;

    const locParts = [
      input.page ? `Page ${input.page}` : null,
      input.blockId ? `blockId: \`${input.blockId}\`` : null,
      input.blockKindLabel ? `Type: ${input.blockKindLabel}` : null,
      input.sectionHeading ? `Section: ${compact(input.sectionHeading, 80)}` : null,
    ].filter(Boolean);

    const targetLines: string[] = [];
    if (locParts.length > 0) targetLines.push(`- Location: ${locParts.join(" · ")}`);
    const cleanSel = input.selectedText?.trim() ?? "";
    const cleanPara = input.paragraphText.trim();
    if (cleanSel && cleanSel !== cleanPara) {
      targetLines.push(`- Selected excerpt: "${compact(cleanSel, 400)}"`);
    }
    if (cleanPara) {
      targetLines.push(`- Full paragraph:\n  > ${cleanPara.replace(/\n/g, "\n  > ")}`);
    }
    if (input.prevText?.trim()) {
      targetLines.push(`- Previous block: "${compact(input.prevText, 120)}"`);
    }
    if (input.nextText?.trim()) {
      targetLines.push(`- Next block: "${compact(input.nextText, 120)}"`);
    }

    const patchArgs: string[] = [`relPath: "${input.relPath}"`];
    if (input.workspaceRoot) patchArgs.push(`workspacePath: "${input.workspaceRoot}"`);
    if (input.blockId) {
      patchArgs.push(`patches: [{ blockId: "${input.blockId}", newText: "<updated full paragraph text>" }]`);
    }
    if (input.annotationNumber) {
      patchArgs.push(`resolveAnnotationNumber: ${input.annotationNumber}`);
      patchArgs.push(`resolution: "<one-line edit summary>"`);
    }

    const fastStep = input.blockId
      ? `Call \`doc_editor_patch_paragraphs\` **once** (\`{ ${patchArgs.join(", ")} }\`) to apply the lossless edit and resolve the annotation in a single step.`
      : `Call \`doc_editor_read_structure\` to locate \`blockId\`, then call \`doc_editor_patch_paragraphs\` once to patch and resolve.`;

    const trackedNote = input.hasTrackedChanges
      ? "\n- Note: This block currently contains Word Track Changes; unless explicitly asked to preserve revision markup, replace it directly via `doc_editor_patch_paragraphs`."
      : "";

    return [
      `[DarkDocFastEdit] Quickly revise this paragraph in ${fileRef}:`,
      `### Target Text\n${targetLines.join("\n")}`,
      `### Requested Change\n${input.instruction.trim()}`,
      [
        "### Fast-Path Constraints (minimize tool calls)",
        "- **Skip unnecessary steps**: Full text and location are already provided. Skip memory lookup/retain, file reads, `doc_editor_read_structure`, temp scripts, and PDF/image rendering.",
        `- **One-shot edit**: ${fastStep}${trackedNote}`,
        "- **Concise reply**: Once the tool succeeds, reply with 1–2 sentences showing the revised text. The editor will patch the paragraph in place.",
      ].join("\n"),
    ].join("\n\n");
  }

  const fileRef = input.absPath
    ? `\`${input.relPath}\`（绝对路径：\`${input.absPath}\`）`
    : `\`${input.relPath}\``;

  const locParts = [
    input.page ? `第 ${input.page} 页` : null,
    input.blockId ? `blockId: \`${input.blockId}\`` : null,
    input.blockKindLabel ? `类型：${input.blockKindLabel}` : null,
    input.sectionHeading ? `所属章节：${compact(input.sectionHeading, 80)}` : null,
  ].filter(Boolean);

  const targetLines: string[] = [];
  if (locParts.length > 0) {
    targetLines.push(`- 定位：${locParts.join(" · ")}`);
  }
  const cleanSel = input.selectedText?.trim() ?? "";
  const cleanPara = input.paragraphText.trim();
  if (cleanSel && cleanSel !== cleanPara) {
    targetLines.push(`- 选中片段：「${compact(cleanSel, 400)}」`);
  }
  if (cleanPara) {
    targetLines.push(`- 段落全文：\n  > ${cleanPara.replace(/\n/g, "\n  > ")}`);
  }
  if (input.prevText?.trim()) {
    targetLines.push(`- 上段参考：「${compact(input.prevText, 120)}」`);
  }
  if (input.nextText?.trim()) {
    targetLines.push(`- 下段参考：「${compact(input.nextText, 120)}」`);
  }

  const patchArgs: string[] = [`relPath: "${input.relPath}"`];
  if (input.workspaceRoot) {
    patchArgs.push(`workspacePath: "${input.workspaceRoot}"`);
  }
  if (input.blockId) {
    patchArgs.push(`patches: [{ blockId: "${input.blockId}", newText: "<改后的完整段落文字>" }]`);
  }
  if (input.annotationNumber) {
    patchArgs.push(`resolveAnnotationNumber: ${input.annotationNumber}`);
    patchArgs.push(`resolution: "<一句修改摘要>"`);
  }

  const fastStep = input.blockId
    ? `直接调用 **1 次** \`doc_editor_patch_paragraphs\`（参数：\`{ ${patchArgs.join(", ")} }\`），一步完成无损改段并自动结单（若需跨工作区，参数里的 \`workspacePath\` 已可直接生效）。`
    : `调用 \`doc_editor_read_structure\` 定位对应 \`blockId\` 后，用 1 次 \`doc_editor_patch_paragraphs\`（可同时带 \`resolveAnnotationNumber\` 与 \`resolution\`）一步改完并结单。`;

  const trackedNote = input.hasTrackedChanges
    ? "\n- 注意：该段当前包含 Word 审阅修订痕迹；如修改要求未特别强调新增/保留修订标记，直接用 `doc_editor_patch_paragraphs` 替换为定稿即可。"
    : "";

  return [
    `[DarkDoc快改] 请按下方要求快速修改文档 ${fileRef} 的这一段：`,
    `### 定位原文\n${targetLines.join("\n")}`,
    `### 修改要求\n${input.instruction.trim()}`,
    [
      "### 极速执行约束（请务必减少工具调用，尽快出结果）",
      `- **跳过多余流程**：原文与定位已给全，本轮不要调用记忆检索/写入（list_mental_models/recall/retain）、不要先读文件或调 \`doc_editor_read_structure\`、不要写临时脚本、不要转 PDF 或渲染截图。`,
      `- **单步改完**：${fastStep}${trackedNote}`,
      `- **简洁回复**：工具返回成功后，直接用 1～2 句话给出改后文本即可，编辑器会自动原地局部更新该段并保持阅读位置。`,
    ].join("\n"),
  ].join("\n\n");
}

export function buildTargetedAskPrompt(input: TargetedEditPromptInput): string {
  const zh = input.locale ? isChineseLocale(input.locale) : true;
  const ext = extOfPath(input.relPath);
  const isImage = isImageExt(ext);
  const coords = formatBoxCoordsLine(input, zh);

  if (!zh) {
    const fileRef = input.absPath
      ? `\`${input.relPath}\` (absolute path: \`${input.absPath}\`)`
      : `\`${input.relPath}\``;

    const locParts = [
      !isImage && (input.regions?.length ?? 0) < 2 && input.page ? `Page ${input.page}` : null,
      input.htmlHash ? `Route \`${input.htmlHash}\`` : null,
      input.blockId ? `blockId: \`${input.blockId}\`` : null,
      typeof input.timingStep === "number" && input.timingStep > 0 ? `Animation step ${input.timingStep}` : null,
      coords,
      input.blockKindLabel ? `Type: ${input.blockKindLabel}` : null,
      input.sectionHeading ? `Section: ${compact(input.sectionHeading, 80)}` : null,
    ].filter(Boolean);

    const targetLines: string[] = [];
    if (locParts.length > 0) targetLines.push(`- Location: ${locParts.join(" · ")}`);
    if (input.anchorSelector?.trim()) {
      const isSlideEl = input.anchorSelector.startsWith("sld:");
      targetLines.push(
        `- Bound ${isSlideEl ? "slide element" : "DOM element"}: \`${compact(input.anchorSelector, 220)}\``,
      );
    }
    if (input.anchorTargets && input.anchorTargets.length > 1) {
      targetLines.push(`- Bound element group: \`${input.anchorTargets.join("`, `")}\``);
    }
    if (input.selectorHint?.trim() && input.selectorHint.trim() !== input.anchorSelector?.trim()) {
      targetLines.push(`- Boxed elements: \`${compact(input.selectorHint, 220)}\``);
    }
    const cleanSel = input.selectedText?.trim() ?? "";
    const cleanPara = input.paragraphText.trim();
    if (cleanSel && cleanSel !== cleanPara) {
      targetLines.push(`- Selected excerpt: "${compact(cleanSel, 400)}"`);
    }
    if (cleanPara) {
      targetLines.push(`- Content:\n  > ${cleanPara.replace(/\n/g, "\n  > ")}`);
    }
    if (input.prevText?.trim()) {
      targetLines.push(`- Previous block: "${compact(input.prevText, 120)}"`);
    }
    if (input.nextText?.trim()) {
      targetLines.push(`- Next block: "${compact(input.nextText, 120)}"`);
    }

    return [
      `[DarkDocAsk] I am reviewing ${fileRef}. Please answer my question about the selected region/excerpt below (**read-only Q&A — do NOT modify the file**):`,
      `### Selected Context\n${targetLines.join("\n")}`,
      `### My Question\n${input.instruction.trim()}`,
      [
        "### Reply Constraints",
        "- Read-only discussion mode: **Do NOT modify the file**, and do NOT call `doc_editor_patch_paragraphs` or `doc_editor_resolve_notes`.",
        "- Keep tool calls minimal and answer concisely from context; only do minimal read-only checks if verification is genuinely required.",
      ].join("\n"),
    ].join("\n\n");
  }

  const fileRef = input.absPath
    ? `\`${input.relPath}\`（绝对路径：\`${input.absPath}\`）`
    : `\`${input.relPath}\``;

  const locParts = [
    !isImage && (input.regions?.length ?? 0) < 2 && input.page ? `第 ${input.page} 页` : null,
    input.htmlHash ? `路由 \`${input.htmlHash}\`` : null,
    input.blockId ? `blockId: \`${input.blockId}\`` : null,
    typeof input.timingStep === "number" && input.timingStep > 0 ? `动画第 ${input.timingStep} 步` : null,
    coords,
    input.blockKindLabel ? `类型：${input.blockKindLabel}` : null,
    input.sectionHeading ? `所属章节：${compact(input.sectionHeading, 80)}` : null,
  ].filter(Boolean);

  const targetLines: string[] = [];
  if (locParts.length > 0) {
    targetLines.push(`- 定位：${locParts.join(" · ")}`);
  }
  if (input.anchorSelector?.trim()) {
    const isSlideEl = input.anchorSelector.startsWith("sld:");
    targetLines.push(`- 主定位${isSlideEl ? "幻灯片元素" : " DOM 元素"}：\`${compact(input.anchorSelector, 220)}\``);
  }
  if (input.anchorTargets && input.anchorTargets.length > 1) {
    targetLines.push(`- 框内关联元素组：\`${input.anchorTargets.join("`, `")}\``);
  }
  if (input.selectorHint?.trim() && input.selectorHint.trim() !== input.anchorSelector?.trim()) {
    targetLines.push(`- 框内元素参考：\`${compact(input.selectorHint, 220)}\``);
  }
  const cleanSel = input.selectedText?.trim() ?? "";
  const cleanPara = input.paragraphText.trim();
  if (cleanSel && cleanSel !== cleanPara) {
    targetLines.push(`- 选中片段：「${compact(cleanSel, 400)}」`);
  }
  if (cleanPara) {
    targetLines.push(`- 对应内容：\n  > ${cleanPara.replace(/\n/g, "\n  > ")}`);
  }
  if (input.prevText?.trim()) {
    targetLines.push(`- 上段参考：「${compact(input.prevText, 120)}」`);
  }
  if (input.nextText?.trim()) {
    targetLines.push(`- 下段参考：「${compact(input.nextText, 120)}」`);
  }

  return [
    `[DarkDoc提问] 我正在查看 ${fileRef}，请针对以下选中/框选内容回答我的问题（**纯对话讨论，不要修改原文件**）：`,
    `### 选中上下文\n${targetLines.join("\n")}`,
    `### 我的问题\n${input.instruction.trim()}`,
    [
      "### 回复要求",
      "- 本次为纯提问/解释/核实模式：**严禁修改原文件**，不要调用 `doc_editor_patch_paragraphs` 或 `doc_editor_resolve_notes`。",
      "- 尽量减少多余工具调用，直接结合上下文简明准确地回答；仅当问题确实需要核查文件或数据时才做最小限度只读查询。",
    ].join("\n"),
  ].join("\n\n");
}
