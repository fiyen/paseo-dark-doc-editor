import { isChineseLocale } from "../shared/i18n";
import { liveCaptureSchema, type ChatMediaPayload, type PreparedNoteFile, type VisualBundle } from "../shared/types";

export function liveCapture(value: unknown) {
  const result = liveCaptureSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

// One cache per open panel. Never persist editor pixels into note JSON or chat drafts.
export class SelectionImages {
  private frames = new Map<string, string>();
  private waiting = new Set<() => void>();

  clear() {
    this.frames.clear();
    for (const wake of this.waiting) wake();
  }

  receive(raw: unknown) {
    const m = raw as { id?: unknown; data?: unknown };
    if (!m || typeof m.id !== "string" || !m.id || m.id.length > 100 || typeof m.data !== "string") return;
    if (m.data.length > 600_000 || (m.data && (!m.data.startsWith("/9j/") || !/^[a-zA-Z0-9+/]+=*$/.test(m.data)))) return;
    this.frames.set(m.id, m.data);
    while (this.frames.size > 32) this.frames.delete(this.frames.keys().next().value!);
    for (const wake of this.waiting) wake();
  }

  async outgoing(
    prompt: string, visuals: VisualBundle | undefined, locale: string, manual?: ChatMediaPayload,
    noteFiles?: readonly PreparedNoteFile[],
  ) {
    const result = await this.withSelections(prompt, visuals, locale, manual);
    if (!noteFiles?.length) return result;

    // Region crops and any manually added images already occupy the first indices.
    const images = [...(result.media?.images ?? [])];
    const attachments = [...(result.media?.attachments ?? [])];
    const zh = isChineseLocale(locale);
    const lines = noteFiles.map(({ note, payload, fileName, mimeType, size, id }) => {
      const ref = payload.type === "image"
        ? (zh ? "附图 " : "Image ") + images.push({ data: payload.data, mimeType })
        : (zh ? "文件 " : "File ") + attachments.push({
            type: "uploaded_file", id, fileName, mimeType, size, path: payload.path,
          });
      return (zh ? "标记 #" : "Note #") + note + " · " + ref + " · " + fileName;
    });
    return {
      ...result,
      prompt: result.prompt + "\n\n" + lines.join("\n"),
      media: { ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}) },
    };
  }

  private async withSelections(prompt: string, visuals: VisualBundle | undefined, locale: string, manual?: ChatMediaPayload) {
    if (!visuals) return { prompt, media: manual, incomplete:false };
    const ids = visuals.items.map(item=>item.live).filter((id): id is string => !!id);
    const ready = () => ids.every(id=>this.frames.has(id));
    if (!ready()) await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); this.waiting.delete(check); resolve(); };
      const check = () => { if (ready()) finish(); };
      const timer = setTimeout(finish, 900);
      this.waiting.add(check);
    });

    const zh = isChineseLocale(locale);
    const images = [...visuals.images];
    const lines = [zh ? "定位依据 · 文件版本 " + visuals.version : "Source version " + visuals.version];
    let incomplete = visuals.incomplete;
    for (const a of visuals.items) {
      let index = a.image;
      if (a.live) {
        const data = this.frames.get(a.live);
        if (data && images.length < 24 && images.reduce((n,i)=>n+i.data.length,0)+data.length <= 3_500_000)
          index = images.push({data,mimeType:"image/jpeg"});
      }
      if (!index) incomplete = true;
      const title = (a.note ? (zh ? "标记 #" : "Note #") + a.note + " · " : "") +
        (zh ? "选区 " : "Region ") + a.index;
      const page = a.live && !a.slide ? (zh ? "HTML 视口" : "HTML viewport") : (zh ? "第 " + a.page + " 页" : "Page " + a.page);
      const ref = index ? (zh ? "附图 " : "Image ") + index +
        (a.tile ? " · " + (zh ? ["左上","右上","左下","右下"] : ["top left","top right","bottom left","bottom right"])[a.tile-1] : "")
        : (zh ? "仅坐标" : "coordinates only");
      lines.push(title + " · " + ref + " · " + page + " " + a.width + "×" + a.height +
        " px · (" + a.left + "," + a.top + ") → (" + a.right + "," + a.bottom + ")");
    }
    if (visuals.overview) lines.push((zh ? "位置总览见附图 " : "Overview in image ") + visuals.overview);
    if (visuals.items.some(a => a.live && a.slide)) lines.push(zh
      ? "坐标以幻灯片左上角为原点。实时预览只截取选区，不含工具栏和缩略图。"
      : "Coordinates start at the slide’s top left. Live previews contain only the selection, excluding toolbars and thumbnails.");
    else if (images.length) lines.push(zh
      ? "坐标从原页面左上角起算，右、下边界不含。以原始选框为准，红框外仅供定位，附件是预览。"
      : "Coordinates use the original top-left origin, excluding right and bottom edges. Attachments are previews. Content outside red outlines is for orientation only.");
    if (incomplete) lines.push(zh ? "部分区域没有可用截图，请以原始位置和当前文件核对。" : "Some previews are unavailable. Verify against the current source.");
    const media = images.length ? { ...manual, images:[...images, ...(manual?.images ?? [])] } : manual;
    return { prompt: prompt + "\n\n" + lines.join("\n"), media, incomplete };
  }
}
