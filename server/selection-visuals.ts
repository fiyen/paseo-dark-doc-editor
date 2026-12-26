import { createRequire } from "node:module";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { OverlayOptions } from "sharp";
import { isImageExt, isHtmlExt, isSlideExt, MAX_REGIONS, type Region, type VisualBundle } from "../shared/types";
import { cachedSelectionPages } from "./renderer";
import { makeFileVersion } from "./workspace";

// Resolve native modules from the plugin directory, including in the bundled Paseo host.
let root = process.cwd();
export function setVisualRoot(dir: string) { root = dir; }
export function visualRequire() { return createRequire(path.join(root, "package.json")); }
type Processor = typeof import("sharp");
type Item = VisualBundle["items"][number];
type Target = { area: Region; index: number; note?: number };

export async function checkVisualVersion(file: string, version: string) {
  const st = await stat(file);
  if (makeFileVersion(st.size, st.mtimeMs) !== version) {
    throw new Error("文件已更新，请重新框选 / Document changed. Select again.");
  }
}

export function pixelRect(area: Region, width: number, height: number) {
  const left = Math.min(width - 1, Math.floor(area.x * width + 1e-7));
  const top = Math.min(height - 1, Math.floor(area.y * height + 1e-7));
  return {
    width, height, left, top,
    right: Math.max(left + 1, Math.min(width, Math.ceil((area.x + area.w) * width - 1e-7))),
    bottom: Math.max(top + 1, Math.min(height, Math.ceil((area.y + area.h) * height - 1e-7))),
  };
}

// A thin border in the context margin leaves the content inside the crop untouched.
function outline(x: number, y: number, w: number, h: number, sw: number, sh: number): Buffer {
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+sw+'" height="'+sh+'">' +
    '<rect x="'+(x-1)+'" y="'+(y-1)+'" width="'+(w+2)+'" height="'+(h+2)+
    '" fill="none" stroke="#e24927" stroke-width="2"/></svg>');
}

type Tile = { buffer: Buffer; w: number; h: number; item: Item };

async function crop(sharp: Processor, file: string, item: Item, size: number): Promise<Tile> {
  const { left, top, right, bottom, width, height } = item;
  const margin = Math.min(96, Math.max(10, Math.round(Math.max(right-left, bottom-top)*0.085)));
  const x = Math.max(0,left-margin), y = Math.max(0,top-margin);
  const w = Math.min(width,right+margin)-x, h = Math.min(height,bottom+margin)-y;
  const scale = Math.min(1, size / Math.max(w,h));
  const sw = Math.max(1,Math.round(w*scale)), sh = Math.max(1,Math.round(h*scale));
  const border = outline((left-x)*sw/w,(top-y)*sh/h,(right-left)*sw/w,(bottom-top)*sh/h,sw,sh);
  const buffer = await sharp(file, { limitInputPixels: 100_000_000 })
    .autoOrient().extract({ left:x, top:y, width:w, height:h })
    .resize(sw,sh,{fit:"fill"}).flatten({background:"#fff"})
    .composite([{input:border}]).png().toBuffer();
  return { buffer, w:sw, h:sh, item };
}

async function pack(sharp: Processor, tiles: Tile[], output: VisualBundle) {
  if (!tiles.length) return;
  const index = output.images.length+1;
  const single = tiles.length === 1;
  const overlays: OverlayOptions[] = [];
  const cw = Math.max(...tiles.map(t => t.w)) + 12, ch = Math.max(...tiles.map(t => t.h)) + 12;
  for (const [i,t] of tiles.entries()) overlays.push({
    input:t.buffer, left:(i%2)*cw+Math.floor((cw-t.w)/2), top:Math.floor(i/2)*ch+Math.floor((ch-t.h)/2),
  });
  const page = single ? sharp(tiles[0]!.buffer) :
    sharp({create:{width:cw*2,height:Math.ceil(tiles.length/2)*ch,channels:3,background:"#dde2e8"}}).composite(overlays);
  let data = single ? tiles[0]!.buffer : await page.clone().png().toBuffer();
  let mimeType = "image/png";
  const limit = 390_000;
  if (data.length > 150_000) {
    mimeType = "image/jpeg";
    data = await page.clone().jpeg({quality:90,chromaSubsampling:"4:4:4"}).toBuffer();
    if (data.length > limit) data = await sharp(data).resize({width:960,height:960,fit:"inside",withoutEnlargement:true}).jpeg({quality:76}).toBuffer();
  }
  if (data.length > limit) { output.incomplete = true; return; }
  output.images.push({ data:data.toString("base64"), mimeType });
  tiles.forEach((tile,i) => {
    tile.item.image = index;
    if (!single) tile.item.tile = i+1;
  });
}

export async function buildVisuals(
  file: string, ext: string, version: string, dpi: number, targets: Target[],
): Promise<VisualBundle | undefined> {
  if (!targets.length) return;
  await checkVisualVersion(file, version);
  const output: VisualBundle = { version, items:[], images:[], incomplete:targets.length > MAX_REGIONS };
  const current = targets.slice(0, MAX_REGIONS).filter(({area}) => {
    if (!area.version || area.version === version) return true;
    output.incomplete = true;
    return false;
  });
  const stills = current.filter(t => !t.area.capture);
  const pages = !stills.length || isImageExt(ext) ? [] : await cachedSelectionPages(file,version,dpi).catch(() => []);
  const sheets = stills.length > 4;
  const tiles: Tile[] = [];
  let sharp: Processor | undefined;
  const flush = async () => {
    if (!sharp || !tiles.length) return;
    try { await pack(sharp, tiles, output); }
    catch { output.incomplete = true; }
    tiles.length = 0;
  };
  const dims = new Map<string, {width:number;height:number}>();
  for (const {area, index, note} of current) {
    const base = {page:area.page, index, note};
    if (area.capture && (isHtmlExt(ext) || isSlideExt(ext))) {
      const {id,width,height} = area.capture;
      output.items.push({...base,...pixelRect(area,width,height),live:id, ...(isSlideExt(ext) ? {slide:true} : {})});
      continue;
    }
    const page = pages.find(p => p.page === area.page);
    const source = isImageExt(ext) && area.page === 1 ? file : page?.pngPath;
    if (!source) { output.incomplete = true; continue; }
    try {
      sharp ??= visualRequire()("sharp") as Processor;
      let d = dims.get(source);
      if (!d) {
        const meta = await sharp(source, {limitInputPixels:100_000_000}).metadata();
        d = meta.autoOrient ?? {width:meta.width,height:meta.height};
        dims.set(source,d);
      }
      const item: Item = {...base,...pixelRect(area,d.width,d.height)};
      output.items.push(item);
      tiles.push(await crop(sharp,source,item,sheets ? 640 : 1280));
      if (!sheets || tiles.length === 4) await flush();
    } catch { output.incomplete = true; }
  }
  await flush();
  // A separate overview only helps for distant selections on the same page.
  const items = output.items;
  if (sharp && !output.incomplete && dims.size === 1 && items.length >= 2 && items.length <= 4 && !items.some(i=>i.live)) {
    const {width,height} = items[0]!;
    const dx = Math.max(...items.map(i=>i.right))-Math.min(...items.map(i=>i.left));
    const dy = Math.max(...items.map(i=>i.bottom))-Math.min(...items.map(i=>i.top));
    if (dx/width > 0.55 || dy/height > 0.55) {
      try {
        const scale = Math.min(1,480/Math.max(width,height));
        const w = Math.round(width*scale), h = Math.round(height*scale);
        const data = await sharp([...dims.keys()][0]!).autoOrient().resize(w,h).flatten({background:"#fff"})
          .composite(items.map(i=>({input:outline(i.left*scale,i.top*scale,(i.right-i.left)*scale,(i.bottom-i.top)*scale,w,h)})))
          .jpeg({quality:72}).toBuffer();
        output.overview = output.images.push({data:data.toString("base64"),mimeType:"image/jpeg"});
      } catch { /* A missing overview never invalidates the individual crops. */ }
    }
  }
  await checkVisualVersion(file,version);
  return output;
}
