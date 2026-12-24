import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { DocBlock } from "../shared/types";
import { type BlockPatch, type ParsedDocx, decodeXml, encodeXml } from "./ooxml";

interface HtmlBlockSpan {
  id: string;
  tag: string;
  kind: "heading" | "paragraph" | "table_cell";
  level?: number;
  innerStart: number;
  innerEnd: number;
  text: string;
  hasImage: boolean;
  hasMath: boolean;
}

const SKIP_SUBTREE_RE = /<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;

const BLOCK_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "li",
  "blockquote",
  "figcaption",
  "dt",
  "dd",
  "th",
  "td",
  "title",
]);

const NESTED_BLOCK_RE = /<(?:div|section|article|main|aside|header|footer|nav|table|thead|tbody|tr|ul|ol|dl|blockquote|figure|h[1-6]|p|li|th|td|pre|form)\b/i;

function maskSkippedRegions(html: string): string {
  return html.replace(SKIP_SUBTREE_RE, (match) => " ".repeat(match.length));
}

function stripTagsToText(fragment: string): string {
  const withBreaks = fragment
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeXml(withBreaks)
    .replace(/&nbsp;/gi, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function encodeHtmlText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => encodeXml(line))
    .join("<br/>");
}

function collectHtmlBlockSpans(html: string): HtmlBlockSpan[] {
  const masked = maskSkippedRegions(html);
  const spans: HtmlBlockSpan[] = [];

  // Match simple, non-self-closing block elements while tracking exact character offsets in original HTML.
  const openTagRe = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  const tagStack: Array<{ tag: string; openEnd: number; attrs: string }> = [];
  const tokenRe = /<\/?([a-z][a-z0-9]*)\b([^>]*)>/gi;
  const voidTags = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
  ]);

  // First pass: collect candidate elements with exact [innerStart, innerEnd]
  const rawCandidates: Array<{
    tag: string;
    innerStart: number;
    innerEnd: number;
    depth: number;
  }> = [];

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(masked)) !== null) {
    const full = m[0];
    const tag = (m[1] ?? "").toLowerCase();
    const isClose = full.startsWith("</");
    const isSelfClose = full.endsWith("/>") || voidTags.has(tag);

    if (!isClose) {
      if (!isSelfClose) {
        tagStack.push({ tag, openEnd: m.index + full.length, attrs: m[2] ?? "" });
      }
      continue;
    }

    // Pop matching open tag
    let matchIdx = -1;
    for (let i = tagStack.length - 1; i >= 0; i -= 1) {
      if (tagStack[i]!.tag === tag) {
        matchIdx = i;
        break;
      }
    }
    if (matchIdx < 0) continue;
    const entry = tagStack[matchIdx]!;
    tagStack.splice(matchIdx);

    const innerStart = entry.openEnd;
    const innerEnd = m.index;
    if (innerEnd <= innerStart) continue;

    const isBlock = BLOCK_TAGS.has(tag);
    const isLeafDiv = (tag === "div" || tag === "span" || tag === "label") && !NESTED_BLOCK_RE.test(masked.slice(innerStart, innerEnd));
    if (!isBlock && !isLeafDiv) continue;

    rawCandidates.push({
      tag,
      innerStart,
      innerEnd,
      depth: tagStack.length,
    });
  }

  // Sort by document order (innerStart asc); drop outer containers that wrap already-captured leaf blocks
  rawCandidates.sort((a, b) => a.innerStart - b.innerStart || b.innerEnd - a.innerEnd);

  // Filter: keep standard block elements unless they strictly wrap other standard block elements;
  // for div/span/label only keep if they don't overlap any chosen block element.
  const blockCandidates = rawCandidates.filter((c) => BLOCK_TAGS.has(c.tag));
  const accepted: typeof rawCandidates = [];

  const overlapsAccepted = (start: number, end: number) =>
    accepted.some((a) => start < a.innerEnd && end > a.innerStart);

  for (const c of blockCandidates) {
    const innerMasked = masked.slice(c.innerStart, c.innerEnd);
    // If this block contains another block tag with text, skip outer wrapper so we edit leaf blocks cleanly
    const wrapsChildBlock = blockCandidates.some(
      (other) => other !== c && other.innerStart >= c.innerStart && other.innerEnd <= c.innerEnd && stripTagsToText(masked.slice(other.innerStart, other.innerEnd)).length > 0,
    );
    if (wrapsChildBlock) continue;
    const text = stripTagsToText(innerMasked);
    if (!text) continue;
    accepted.push(c);
  }

  // Add leaf div/span/label text blocks (common in HTML slides/cards/dashboards) that don't overlap block tags
  for (const c of rawCandidates) {
    if (BLOCK_TAGS.has(c.tag)) continue;
    if (overlapsAccepted(c.innerStart, c.innerEnd)) continue;
    const innerMasked = masked.slice(c.innerStart, c.innerEnd);
    const text = stripTagsToText(innerMasked);
    if (text.length < 2) continue;
    // Skip if another non-block leaf inside this element already holds the text
    const wrapsLeaf = rawCandidates.some(
      (other) =>
        other !== c &&
        !BLOCK_TAGS.has(other.tag) &&
        other.innerStart >= c.innerStart &&
        other.innerEnd <= c.innerEnd &&
        stripTagsToText(masked.slice(other.innerStart, other.innerEnd)).length >= 2,
    );
    if (wrapsLeaf) continue;
    accepted.push(c);
  }

  accepted.sort((a, b) => a.innerStart - b.innerStart);

  let idx = 0;
  for (const item of accepted) {
    const rawInner = html.slice(item.innerStart, item.innerEnd);
    const maskedInner = masked.slice(item.innerStart, item.innerEnd);
    const text = stripTagsToText(maskedInner);
    if (!text) continue;

    let kind: HtmlBlockSpan["kind"] = "paragraph";
    let level: number | undefined;
    if (/^h([1-6])$/.test(item.tag)) {
      kind = "heading";
      level = Number.parseInt(item.tag.slice(1), 10);
    } else if (item.tag === "title") {
      kind = "heading";
      level = 1;
    } else if (item.tag === "th" || item.tag === "td") {
      kind = "table_cell";
    }

    spans.push({
      id: `h:${idx}`,
      tag: item.tag,
      kind,
      ...(level !== undefined ? { level } : {}),
      innerStart: item.innerStart,
      innerEnd: item.innerEnd,
      text,
      hasImage: /<img\b|<svg\b/i.test(rawInner),
      hasMath: /class\s*=\s*["'][^"']*(?:katex|mathjax|mjx)/i.test(rawInner) || /<math\b/i.test(rawInner),
    });
    idx += 1;
  }

  void openTagRe;
  return spans;
}

export async function parseHtmlBuffer(buffer: Buffer): Promise<ParsedDocx> {
  const html = buffer.toString("utf8");
  const spans = collectHtmlBlockSpans(html);
  const blocks: DocBlock[] = spans.map((s) => ({
    id: s.id,
    kind: s.kind,
    ...(s.level !== undefined ? { level: s.level } : {}),
    text: s.text,
    hasMath: s.hasMath,
    hasImage: s.hasImage,
    styleName: s.tag,
  }));
  return { blocks, nativeComments: [], trackedChanges: [] };
}

/**
 * Losslessly patch text inside HTML elements by blockId while preserving all attributes,
 * CSS styles, scripts, SVG charts, and surrounding DOM structure.
 */
export async function patchHtmlBuffer(
  buffer: Buffer,
  patches: readonly BlockPatch[],
): Promise<{ buffer: Buffer; applied: Array<{ blockId: string; before: string; after: string }> }> {
  if (patches.length === 0) {
    return { buffer, applied: [] };
  }
  const html = buffer.toString("utf8");
  const spans = collectHtmlBlockSpans(html);
  const byId = new Map(spans.map((s) => [s.id, s]));

  const replacements: Array<{ span: HtmlBlockSpan; newText: string }> = [];
  for (const patch of patches) {
    const span = byId.get(patch.blockId);
    if (!span) {
      throw new Error(`HTML block not found: ${patch.blockId}`);
    }
    replacements.push({ span, newText: patch.newText });
  }

  replacements.sort((a, b) => b.span.innerStart - a.span.innerStart);
  let updated = html;
  const applied: Array<{ blockId: string; before: string; after: string }> = [];

  for (const rep of replacements) {
    const { span, newText } = rep;
    const rawInner = html.slice(span.innerStart, span.innerEnd);
    // Preserve leading/trailing whitespace around inner text for clean source diffs
    const leadWs = /^(\s*)/.exec(rawInner)?.[1] ?? "";
    const trailWs = /(\s*)$/.exec(rawInner)?.[1] ?? "";
    const replacementInner = `${leadWs}${encodeHtmlText(newText)}${trailWs}`;
    updated = updated.slice(0, span.innerStart) + replacementInner + updated.slice(span.innerEnd);
    applied.push({ blockId: span.id, before: span.text, after: newText });
  }

  applied.reverse();
  return { buffer: Buffer.from(updated, "utf8"), applied };
}

const LIVE_HTML_MIME_MAP: Record<string, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  css: "text/css",
  js: "application/javascript",
  mjs: "application/javascript",
  json: "application/json",
};

const MAX_LIVE_HTML_TOTAL_BYTES = 3_400_000;
const MAX_SINGLE_ASSET_BYTES = 1_200_000;

function isExternalOrSpecialRef(ref: string): boolean {
  const s = ref.trim();
  return !s || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(s);
}

async function resolveSafeLocalAsset(
  rawRef: string,
  baseDir: string,
  realRoot: string,
): Promise<string | null> {
  if (isExternalOrSpecialRef(rawRef)) return null;
  const clean = rawRef.trim().split(/[?#]/, 1)[0] ?? "";
  if (!clean) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  const candidate = decoded.startsWith("/")
    ? path.resolve(realRoot, decoded.replace(/^\/+/, ""))
    : path.resolve(baseDir, decoded);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    return null;
  }
  try {
    const realTarget = await realpath(candidate);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      return null;
    }
    return realTarget;
  } catch {
    return null;
  }
}

async function replaceAsync(
  input: string,
  re: RegExp,
  replacer: (match: RegExpExecArray) => Promise<string>,
): Promise<string> {
  const matches: RegExpExecArray[] = [];
  const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
  const clone = new RegExp(re.source, flags);
  let m: RegExpExecArray | null;
  while ((m = clone.exec(input)) !== null) {
    matches.push(m);
    if (m[0].length === 0) clone.lastIndex += 1;
  }
  if (matches.length === 0) return input;
  let out = "";
  let cursor = 0;
  for (const hit of matches) {
    out += input.slice(cursor, hit.index);
    out += await replacer(hit);
    cursor = hit.index + hit[0].length;
  }
  out += input.slice(cursor);
  return out;
}

async function inlineCssUrls(
  cssText: string,
  cssDir: string,
  realRoot: string,
  budget: { left: number },
): Promise<string> {
  // Trim redundant .woff / .ttf / .eot fallbacks inside @font-face blocks when a local .woff2 exists
  const pruned = await replaceAsync(cssText, /@font-face\s*\{[^}]*\}/gi, async (ffMatch) => {
    const block = ffMatch[0];
    const woff2Match = /url\(\s*(['"]?)([^'")\s]+\.woff2(?:[?#][^'")\s]*)?)\1\s*\)/i.exec(block);
    if (!woff2Match) return block;
    const resolved = await resolveSafeLocalAsset(woff2Match[2] ?? "", cssDir, realRoot);
    if (!resolved) return block;
    return block.replace(
      /,\s*url\(\s*(['"]?)[^'")\s]+\.(?:woff|ttf|eot)(?:[?#][^'")\s]*)?\1\s*\)(?:\s*format\(\s*['"][^'"]*['"]\s*\))?/gi,
      "",
    );
  });

  return replaceAsync(pruned, /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, async (urlMatch) => {
    const rawRef = (urlMatch[2] ?? "").trim();
    const realTarget = await resolveSafeLocalAsset(rawRef, cssDir, realRoot);
    if (!realTarget) return urlMatch[0];
    const ext = path.extname(realTarget).toLowerCase().replace(/^\./, "");
    const mime = LIVE_HTML_MIME_MAP[ext];
    if (!mime) return urlMatch[0];
    try {
      const bytes = await readFile(realTarget);
      if (bytes.length > MAX_SINGLE_ASSET_BYTES) return urlMatch[0];
      const b64 = bytes.toString("base64");
      if (b64.length + 32 > budget.left) return urlMatch[0];
      budget.left -= b64.length + 32;
      return `url("data:${mime};base64,${b64}")`;
    } catch {
      return urlMatch[0];
    }
  });
}

function parseAttrValue(attrs: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const m = re.exec(attrs);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? "").trim();
}

function extractSafeHttpsOrigins(content: string): string[] {
  const seen = new Set<string>();
  const re = /https:\/\/([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?::\d{2,5})?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const hostPort = (m[1] ?? "").toLowerCase();
    if (!hostPort || hostPort.length > 120) continue;
    const hostOnly = hostPort.split(":", 1)[0] ?? "";
    if (hostOnly === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(hostOnly)) continue;
    seen.add(`https://${hostPort}/`);
    if (seen.size >= 24) break;
  }
  if (seen.has("https://fonts.googleapis.com/") && seen.size < 24) {
    seen.add("https://fonts.gstatic.com/");
  }
  return [...seen];
}

export function buildLiveHtmlStorageShim(): string {
  return `<script data-dde-shim="1">(function(){try{void window.localStorage;}catch(e){var m={};var s={getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null;},setItem:function(k,v){m[String(k)]=String(v);},removeItem:function(k){delete m[String(k)];},clear:function(){m={};},key:function(i){return Object.keys(m)[i]||null;},get length(){return Object.keys(m).length;}};try{Object.defineProperty(window,"localStorage",{value:s});}catch(_){}try{Object.defineProperty(window,"sessionStorage",{value:s});}catch(_){}}function wrapHist(fnName){try{var orig=history[fnName];if(typeof orig!=="function")return;history[fnName]=function(st,ti,url){var h="";if(typeof url==="string"){var idx=url.indexOf("#");if(idx>=0)h=url.slice(idx);}if(h){window.__ddeLastHash=h;try{window.dispatchEvent(new CustomEvent("dde-hash-update",{detail:h}));}catch(_){}}try{return orig.apply(this,arguments);}catch(err){if(h){try{window.location.hash=h;}catch(_){}}}};}catch(_){}}wrapHist("replaceState");wrapHist("pushState");})();</script>`;
}

/**
 * Unified zero-interference live HTML bridge shared by BOTH Mobile (`<HtmlFrame>`) and Desktop (`<iframe>`).
 * - Stage-normalized coordinates (`coordSpace: "stage"`) for scaled presentations/canvases (scale-invariant across Desktop / Mobile Portrait / Mobile Landscape!).
 * - DOM element anchoring (`coordSpace: "element"` / `"element_box"`) for responsive/scrollable HTML reports.
 * - Strict per-slide / per-beat / per-tab isolation via `htmlHash` + `htmlPageSig` + hidden-element filtering + MutationObserver.
 */
export function buildLiveHtmlBridgeScript(opts?: {
  sourceTag?: string;
  sessionToken?: string;
  enableTextSelection?: boolean;
}): string {
  const sourceTag = JSON.stringify(opts?.sourceTag ?? "dark-doc-editor-mobile-html");
  const sessionToken = opts?.sessionToken ? JSON.stringify(opts.sessionToken) : "null";
  const enableSel = opts?.enableTextSelection !== false ? "true" : "false";
  return `\n<script data-dde-mobile-live="1" data-dde-bridge="1">(function(){
var SRC=${sourceTag},TOK=${sessionToken},EN_SEL=${enableSel};
function send(p){try{if(window.parent&&window.parent!==window){var msg=Object.assign({source:SRC},p);if(TOK)msg.sessionToken=TOK;window.parent.postMessage(msg,"*");}}catch(e){}}
var momRaf=0,selTimer=0,posTimer=0,mutTimer=0,lastSelText="",lastPosKey="",savedMarkers=[],markerLayer=null,initialHashSeen="";
function stopMom(){if(momRaf){cancelAnimationFrame(momRaf);momRaf=0;}}
function normTxt(s){return String(s||"").replace(/\\s+/g," ").trim();}
function compactTxt(s){return String(s||"").replace(/\\s+/g,"").toLowerCase();}
function clamp01(v){return Math.max(0,Math.min(1,v));}
function isVisibleEl(el){if(!el||!el.getBoundingClientRect)return false;var cs=window.getComputedStyle?window.getComputedStyle(el):null;if(cs&&(cs.display==="none"||cs.visibility==="hidden"||parseFloat(cs.opacity)<0.05))return false;var r=el.getBoundingClientRect();return r.width>=2&&r.height>=2;}
function getScroller(){var se=document.scrollingElement||document.documentElement;if(se&&(se.scrollHeight>se.clientHeight+12||se.scrollWidth>se.clientWidth+12))return se;return null;}
function readHash(){var h=String(window.location.hash||window.__ddeLastHash||"").trim();return h&&h!=="#"?h:"";}
function escId(id){return id.replace(/([^a-zA-Z0-9_-])/g,"\\\\$1");}
function buildCssPath(el){try{if(!el||el.nodeType!==1)return "";var parts=[],cur=el;for(var depth=0;depth<8&&cur&&cur.nodeType===1&&cur!==document.documentElement;depth++){if(cur.id){var idSel="#"+escId(cur.id);try{if(document.querySelectorAll(idSel).length===1){parts.unshift(idSel);return parts.join(" > ");}}catch(_){}}var tag=cur.tagName.toLowerCase();if(tag==="body"){parts.unshift("body");break;}var idx=1,sib=cur.previousElementSibling;while(sib){if(sib.tagName===cur.tagName)idx++;sib=sib.previousElementSibling;}parts.unshift(tag+":nth-of-type("+idx+")");cur=cur.parentElement;}return parts.join(" > ").slice(0,380);}catch(e){return "";}}
function findStageInfo(){try{var pref=document.querySelector("#canvas,#slide-canvas,.reveal .slides,.slides,[data-slide-stage]");if(pref&&isVisibleEl(pref)){var pr=pref.getBoundingClientRect();if(pr.width>=160&&pr.height>=120)return {el:pref,selector:pref.id?"#"+escId(pref.id):buildCssPath(pref),rect:pr};}var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var se=document.scrollingElement||document.documentElement;var isLongScroll=se&&(se.scrollHeight>vh*1.35);var cands=document.querySelectorAll("body > *, body > * > *");var best=null,bestArea=0;for(var i=0;i<cands.length;i++){var el=cands[i];if(!el||el.id==="__dde-live-markers__"||!isVisibleEl(el))continue;var cs=window.getComputedStyle?window.getComputedStyle(el):null;var tf=cs?(cs.transform||""):"";if(!tf||tf==="none")continue;var mm=/^matrix\\(([^)]+)\\)/.exec(tf);if(mm){var nums=mm[1].split(",").map(Number);if(Math.abs((nums[0]||1)-1)<0.02&&Math.abs((nums[3]||1)-1)<0.02)continue;}var r=el.getBoundingClientRect();if(r.width<160||r.height<120)continue;if(isLongScroll&&r.height<vh*0.45)continue;var area=r.width*r.height;if(area>bestArea&&area<=vw*vh*1.18){bestArea=area;best={el:el,selector:el.id?"#"+escId(el.id):buildCssPath(el),rect:r};}}return best;}catch(e){return null;}}
function computePageSig(){try{var parts=[];var h=readHash();if(h)parts.push("h:"+h);var st=findStageInfo();var root=(st&&st.el)||document.body||document.documentElement;if(!root)return parts.join("|");var act=root.querySelectorAll("[aria-current='page'],[aria-current='step'],[aria-selected='true'],.cur,.current,.active[data-s],.active[data-slide],.slide.active,section.present");for(var i=0;i<act.length&&parts.length<5;i++){var el=act[i];if(!el||(el.closest&&el.closest("#__dde-live-markers__"))||!isVisibleEl(el))continue;var t=normTxt(el.innerText||el.textContent).slice(0,32);if(t)parts.push("a:"+t);}if(st&&st.el){var sub=st.el.querySelector("#sub,.hd-title .sec,[id*='beat'],[class*='counter'],footer");if(sub&&isVisibleEl(sub)){var subt=normTxt(sub.innerText||sub.textContent).slice(0,48);if(subt)parts.push("s:"+subt);}}return parts.join("|").slice(0,220);}catch(e){return "";}}
function collectVisibleStageCompactText(stageEl){try{var root=stageEl||document.body;if(!root)return "";var out=[],nodes=root.querySelectorAll("h1,h2,h3,h4,p,li,td,th,.sec,#sub,.card,span,div");for(var i=0;i<nodes.length&&out.length<60;i++){var el=nodes[i];if(!el||(el.closest&&el.closest("#__dde-live-markers__")))continue;if(el.children&&el.children.length>3)continue;if(!isVisibleEl(el))continue;var t=normTxt(el.innerText||el.textContent);if(t.length>=4)out.push(t.slice(0,120));}return compactTxt(out.join(" "));}catch(e){return "";}}
function extractLegacyProbe(quote){var lines=String(quote||"").split(/\\r?\\n/).map(function(s){return s.replace(/\\s*\\[[^\\]]+\\]$/,"").trim();}).filter(function(s){return s.length>=6&&!(s.charAt(0)==="["&&s.charAt(s.length-1)==="]");});if(lines.length===0)return "";lines.sort(function(a,b){return b.length-a.length;});return compactTxt(lines[0]).slice(0,16);}
function resolveAnchorEl(sel,anchorText){var want=compactTxt(anchorText).slice(0,24);if(sel){try{var el=document.querySelector(sel);if(el&&isVisibleEl(el)){if(!want||compactTxt(el.innerText||el.textContent).indexOf(want.slice(0,12))!==-1)return el;}}catch(_){}}if(want.length>=6){var nodes=document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,th,tr,details,article,section,.card,div,svg,canvas");for(var i=0;i<nodes.length;i++){var n=nodes[i];if(!n||(n.closest&&n.closest("#__dde-live-markers__"))||!isVisibleEl(n))continue;if(n.children&&n.children.length>12)continue;var nt=compactTxt(n.innerText||n.textContent);if(nt.indexOf(want.slice(0,16))!==-1)return n;}}if(sel){try{var fb=document.querySelector(sel);if(fb&&isVisibleEl(fb))return fb;}catch(_){}}return null;}
function ensureMarkerLayer(){if(markerLayer&&markerLayer.parentNode)return markerLayer;var el=document.createElement("div");el.id="__dde-live-markers__";el.setAttribute("data-no-trail","1");el.style.cssText="pointer-events:none;z-index:2147483640;left:0;top:0;overflow:visible;";(document.body||document.documentElement).appendChild(el);markerLayer=el;return el;}
function renderLiveMarkers(){try{if(!savedMarkers||savedMarkers.length===0){if(markerLayer)markerLayer.innerHTML="";return;}var layer=ensureMarkerLayer();layer.innerHTML="";var curH=readHash();if(!initialHashSeen&&curH)initialHashSeen=curH;var curSig=computePageSig();var stageInfo=findStageInfo();var sc=getScroller();var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var maxS=sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0;var isScrollable=maxS>12&&!stageInfo;if(isScrollable&&sc){layer.style.position="absolute";layer.style.width="100%";layer.style.height=Math.max(vh,sc.scrollHeight)+"px";}else{layer.style.position="fixed";layer.style.width="100%";layer.style.height="100%";}var lr=layer.getBoundingClientRect();var sxOff=isScrollable?(window.scrollX||sc.scrollLeft||0):0;var syOff=isScrollable?(window.scrollY||sc.scrollTop||0):0;var stageTextCache=null;for(var i=0;i<savedMarkers.length;i++){var m=savedMarkers[i];if(!m)continue;if(m.htmlHash&&curH&&m.htmlHash!==curH)continue;if(m.htmlHash&&!curH){if(m.htmlPageSig&&curSig){if(m.htmlPageSig!==curSig)continue;}else if(stageInfo){continue;}}if(!m.htmlHash&&m.htmlPageSig&&curSig&&m.htmlPageSig!==curSig)continue;if(!m.htmlHash&&!m.htmlPageSig&&(curH||stageInfo)){var probe=extractLegacyProbe(m.quote);if(probe.length>=8){if(stageTextCache===null)stageTextCache=collectVisibleStageCompactText(stageInfo&&stageInfo.el);if(stageTextCache&&stageTextCache.indexOf(probe)===-1)continue;}else if(curH&&initialHashSeen&&curH!==initialHashSeen){continue;}}var isSent=m.status==="sent";var isRes=m.status==="resolved";var stroke=isRes?"#22c55e":isSent?"#2563eb":"#f59e0b";var tint=isRes?"rgba(34,197,94,0.08)":isSent?"rgba(37,99,235,0.10)":"rgba(245,158,11,0.11)";var bx=0,by=0,bw=0,bh=0,hasBox=false,placed=false;var mx=clamp01(Number(m.x)||0),my=clamp01(Number(m.y)||0),mw=Number(m.w)||0,mh=Number(m.h)||0;if(m.coordSpace==="stage"){var stEl=(m.anchorSelector&&document.querySelector(m.anchorSelector))||(stageInfo&&stageInfo.el);if(stEl&&isVisibleEl(stEl)){var cr=stEl.getBoundingClientRect();var cmw=clamp01(Math.min(mw,1-mx)),cmh=clamp01(Math.min(mh,1-my));bx=cr.left+mx*cr.width-lr.left;by=cr.top+my*cr.height-lr.top;bw=cmw*cr.width;bh=cmh*cr.height;hasBox=cmw>0.005&&cmh>0.005;placed=true;}}else if(m.coordSpace==="element"||m.coordSpace==="element_box"){var aEl=resolveAnchorEl(m.anchorSelector,m.anchorText);if(!aEl)continue;var ar=aEl.getBoundingClientRect();if(m.coordSpace==="element_box"&&mw>0.005&&mh>0.005){var emw=clamp01(Math.min(mw,1-mx)),emh=clamp01(Math.min(mh,1-my));bx=ar.left+mx*ar.width-lr.left;by=ar.top+my*ar.height-lr.top;bw=emw*ar.width;bh=emh*ar.height;}else{bx=ar.left-lr.left-2;by=ar.top-lr.top-2;bw=ar.width+4;bh=ar.height+4;}hasBox=bw>=8&&bh>=8;placed=true;}if(!placed){var layerDocL=lr.left+sxOff,layerDocT=lr.top+syOff;bx=mx*vw-layerDocL;by=isScrollable?Math.round((typeof m.scrollRatio==="number"?m.scrollRatio*maxS:0)+my*vh-layerDocT):my*vh-lr.top;bw=mw*vw;bh=mh*vh;hasBox=mw>0.005&&mh>0.005;}if(hasBox){var box=document.createElement("div");box.style.cssText="position:absolute;pointer-events:none;box-sizing:border-box;border:2px dashed "+stroke+";background:"+tint+";border-radius:4px;box-shadow:0 0 0 1px rgba(15,23,42,0.32);left:"+Math.round(bx)+"px;top:"+Math.round(by)+"px;width:"+Math.max(12,Math.round(bw))+"px;height:"+Math.max(12,Math.round(bh))+"px;";layer.appendChild(box);}var btn=document.createElement("button");btn.type="button";btn.setAttribute("data-no-trail","1");btn.textContent="#"+String(m.number||i+1);btn.title=String(m.body||"");var minBtnX=Math.round(4-lr.left),minBtnY=Math.round(14-(lr.top+syOff));btn.style.cssText="position:absolute;pointer-events:auto;cursor:pointer;border:1.5px solid #ffffff;background:"+stroke+";color:#ffffff;font:700 11px/1 -apple-system,BlinkMacSystemFont,sans-serif;height:22px;min-width:24px;padding:0 6px;border-radius:11px;box-shadow:0 2px 6px rgba(0,0,0,0.36);left:"+Math.max(minBtnX,Math.round(bx))+"px;top:"+Math.max(minBtnY,Math.round(by))+"px;transform:translate(-6px,-12px);margin:0;";(function(mid){var stop=function(ev){ev.stopPropagation();};btn.addEventListener("pointerdown",stop,true);btn.addEventListener("touchstart",stop,{capture:true,passive:true});btn.addEventListener("click",function(ev){ev.stopPropagation();ev.preventDefault();send({type:"pin-tap",id:mid});});})(m.id);layer.appendChild(btn);}}catch(e){}}
function emitPos(force){try{var sc=getScroller();var st=sc?Math.max(0,Math.round(sc.scrollTop)):0;var maxS=sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0;var sr=maxS>0?clamp01(st/maxS):0;var h=readHash();var key=Math.round(sr*1000)+":"+st+":"+h;if(!force&&key===lastPosKey)return;lastPosKey=key;send({type:"position-change",scrollRatio:sr,scrollTop:st,hash:h});}catch(e){}}
function schedulePos(ms){if(posTimer)clearTimeout(posTimer);posTimer=setTimeout(function(){emitPos(false);},ms);}
window.addEventListener("scroll",function(){schedulePos(280);},{passive:true});
window.addEventListener("hashchange",function(){schedulePos(100);renderLiveMarkers();});
window.addEventListener("dde-hash-update",function(){schedulePos(100);renderLiveMarkers();});
window.addEventListener("resize",function(){renderLiveMarkers();});
try{var mo=new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var t=muts[i].target;if(t&&t.nodeType===1&&(t.id==="__dde-live-markers__"||(t.closest&&t.closest("#__dde-live-markers__"))))continue;if(mutTimer)clearTimeout(mutTimer);mutTimer=setTimeout(function(){renderLiveMarkers();},160);return;}});if(document.body)mo.observe(document.body,{attributes:true,attributeFilter:["class","style","aria-current","aria-selected","hidden"],subtree:true,childList:false});}catch(_){}
function applyRestore(d){try{if(typeof d.hash==="string"&&d.hash.length>1){var targetH=d.hash.charAt(0)==="#"?d.hash:"#"+d.hash;window.__ddeLastHash=targetH;if(window.location.hash!==targetH){try{window.location.hash=targetH;}catch(e){}}try{window.dispatchEvent(new Event("hashchange"));}catch(e){}}var doScroll=function(){if(d.anchorSelector||d.anchorText){var aEl=resolveAnchorEl(d.anchorSelector,d.anchorText);if(aEl&&typeof aEl.scrollIntoView==="function"){try{aEl.scrollIntoView({behavior:"smooth",block:"center"});}catch(_){}return;}}var sc=getScroller();if(!sc)return;var maxS=Math.max(0,sc.scrollHeight-sc.clientHeight);if(maxS<=0)return;if(typeof d.scrollRatio==="number"&&isFinite(d.scrollRatio)&&d.scrollRatio>0.002){sc.scrollTop=Math.round(clamp01(d.scrollRatio)*maxS);}else if(typeof d.scrollTop==="number"&&isFinite(d.scrollTop)&&d.scrollTop>0){sc.scrollTop=Math.min(maxS,Math.round(d.scrollTop));}};doScroll();setTimeout(doScroll,200);setTimeout(doScroll,600);setTimeout(renderLiveMarkers,220);setTimeout(renderLiveMarkers,700);}catch(e){}}
function computeAnchorForBox(rx1,ry1,rx2,ry2,bestEl){var stInfo=findStageInfo();if(stInfo&&stInfo.rect.width>=160&&stInfo.rect.height>=120){var cr=stInfo.rect;var ix=Math.min(cr.right,rx2)-Math.max(cr.left,rx1);var iy=Math.min(cr.bottom,ry2)-Math.max(cr.top,ry1);if(ix>4&&iy>4){var nx=clamp01((rx1-cr.left)/cr.width);var ny=clamp01((ry1-cr.top)/cr.height);var nx2=clamp01((Math.min(cr.right,rx2)-cr.left)/cr.width);var ny2=clamp01((Math.min(cr.bottom,ry2)-cr.top)/cr.height);var nw=clamp01(nx2-nx);var nh=clamp01(ny2-ny);if(nw>=0.01&&nh>=0.01){return {coordSpace:"stage",anchorSelector:stInfo.selector,anchorText:"",normRect:{x:nx,y:ny,w:nw,h:nh}};}}}if(bestEl&&isVisibleEl(bestEl)){var ar=bestEl.getBoundingClientRect();var tag=bestEl.tagName?bestEl.tagName.toLowerCase():"";var sel=buildCssPath(bestEl);var txt=normTxt(bestEl.innerText||bestEl.textContent).slice(0,80);if(sel){if(tag==="canvas"||tag==="svg"||tag==="img"||tag==="table"||ar.height>260){var ex=clamp01((rx1-ar.left)/Math.max(1,ar.width));var ey=clamp01((ry1-ar.top)/Math.max(1,ar.height));var ex2=clamp01((Math.min(ar.right,rx2)-ar.left)/Math.max(1,ar.width));var ey2=clamp01((Math.min(ar.bottom,ry2)-ar.top)/Math.max(1,ar.height));var ew=clamp01(ex2-ex);var eh=clamp01(ey2-ey);return {coordSpace:"element_box",anchorSelector:sel,anchorText:txt,normRect:{x:ex,y:ey,w:Math.max(0.02,ew),h:Math.max(0.02,eh)}};}return {coordSpace:"element",anchorSelector:sel,anchorText:txt,normRect:null};}}return {coordSpace:"viewport",anchorSelector:"",anchorText:"",normRect:null};}
function emitSel(){if(!EN_SEL)return;try{var sel=window.getSelection?window.getSelection():null;if(!sel||sel.isCollapsed||sel.rangeCount===0){if(lastSelText){lastSelText="";send({type:"clear-selection"});}return;}var txt=normTxt(sel.toString());if(txt.length<2){if(lastSelText){lastSelText="";send({type:"clear-selection"});}return;}if(txt===lastSelText)return;lastSelText=txt;var anchorEl=sel.anchorNode?(sel.anchorNode.nodeType===1?sel.anchorNode:sel.anchorNode.parentElement):null;var blk=anchorEl&&anchorEl.closest?anchorEl.closest("h1,h2,h3,h4,h5,h6,p,li,td,th,blockquote,details,summary,article,section,div"):anchorEl;var tag=blk&&blk.tagName?blk.tagName.toLowerCase():"";var cls=blk&&typeof blk.className==="string"?blk.className.trim().split(/\\s+/).filter(Boolean).slice(0,2).join("."):"";var selHint=tag?(tag+(blk.id?"#"+blk.id:"")+(cls?"."+cls:"")):"";var para=blk?normTxt(blk.innerText||blk.textContent).slice(0,500):txt.slice(0,500);var vw0=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh0=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var rr=sel.getRangeAt(0).getBoundingClientRect();var sx=clamp01(rr.left/vw0),sy=clamp01(rr.top/vh0),sw=Math.max(0.04,Math.min(1-sx,rr.width/vw0)),sh=Math.max(0.02,Math.min(1-sy,rr.height/vh0));var anc=computeAnchorForBox(rr.left,rr.top,rr.right,rr.bottom,blk);var sc=getScroller();var maxS=sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0;var sr=maxS>0?clamp01(sc.scrollTop/maxS):0;send({type:"free-selection",selectedText:txt.slice(0,600),paragraphText:para,selectorHint:selHint,x:anc.normRect?anc.normRect.x:sx,y:anc.normRect?anc.normRect.y:sy,w:anc.normRect?anc.normRect.w:sw,h:anc.normRect?anc.normRect.h:sh,coordSpace:anc.coordSpace,anchorSelector:anc.anchorSelector,anchorText:anc.anchorText,htmlHash:readHash(),htmlPageSig:computePageSig(),scrollRatio:sr});}catch(e){}}
if(EN_SEL){document.addEventListener("selectionchange",function(){if(selTimer)clearTimeout(selTimer);selTimer=setTimeout(emitSel,120);});}
window.addEventListener("message",function(ev){var d=ev.data;if(!d||d.source!=="dark-doc-editor-paseo")return;if(d.type==="set-markers"){savedMarkers=Array.isArray(d.markers)?d.markers:[];renderLiveMarkers();return;}if(d.type==="clear-selection"){lastSelText="";try{window.getSelection().removeAllRanges();}catch(e){}return;}if(d.type==="trigger-resize"){try{window.dispatchEvent(new Event("resize"));}catch(e){}renderLiveMarkers();return;}if(d.type==="restore-position"){applyRestore(d);return;}if(d.type==="pan-start"){stopMom();return;}if(d.type==="pan-by"){stopMom();var sc=getScroller();if(sc){sc.scrollLeft+=Number(d.dx)||0;sc.scrollTop+=Number(d.dy)||0;}return;}if(d.type==="pan-end"){stopMom();var sc2=getScroller();if(!sc2)return;var vx=Number(d.vx)||0,vy=Number(d.vy)||0;if(Math.hypot(vx,vy)<1.2)return;(function step(){vx*=0.92;vy*=0.92;if(Math.hypot(vx,vy)<0.45){momRaf=0;return;}var pl=sc2.scrollLeft,pt=sc2.scrollTop;sc2.scrollLeft+=vx;sc2.scrollTop+=vy;if(sc2.scrollLeft===pl&&sc2.scrollTop===pt){momRaf=0;return;}momRaf=requestAnimationFrame(step);})();return;}if(d.type==="inspect-region"){try{var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var rx1=Number(d.left||0)*vw,ry1=Number(d.top||0)*vh,rx2=rx1+Number(d.width||0)*vw,ry2=ry1+Number(d.height||0)*vh;var boxArea=Math.max(1,(rx2-rx1)*(ry2-ry1));var nodes=document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,th,tr,figcaption,button,a,label,canvas,svg,img,details,section,article,div,span");var texts=[],sels=[],seenT={},seenS={},bestAnchor=null,bestScore=0;for(var i=0;i<nodes.length;i++){var el=nodes[i];if(!el||!el.getBoundingClientRect)continue;if(el.closest&&el.closest("#__dde-live-markers__"))continue;var tag=el.tagName?el.tagName.toLowerCase():"";if(tag==="script"||tag==="style"||tag==="noscript")continue;if(!isVisibleEl(el))continue;var r=el.getBoundingClientRect();var ix=Math.min(r.right,rx2)-Math.max(r.left,rx1);var iy=Math.min(r.bottom,ry2)-Math.max(r.top,ry1);if(ix<=2||iy<=2)continue;var inter=ix*iy;var areaRatio=inter/Math.max(1,Math.min(r.width*r.height,boxArea));if(areaRatio<0.15)continue;var iou=inter/Math.max(1,r.width*r.height+boxArea-inter);var anchorBonus=/^(p|h[1-6]|li|tr|details|article|section|canvas|svg|img|table)$/.test(tag)?1.25:1;if(iou*anchorBonus>bestScore&&r.width<vw*0.98){bestScore=iou*anchorBonus;bestAnchor=el;}if(sels.length<6&&(el.id||el.className||tag==="svg"||tag==="canvas"||tag==="img"||/^h[1-6]$/.test(tag))){var cls=typeof el.className==="string"?el.className.trim().split(/\\s+/).filter(Boolean).slice(0,2).join("."):"";var desc=tag+(el.id?"#"+el.id:"")+(cls?"."+cls:"");if(desc&&!seenS[desc]){seenS[desc]=1;sels.push(desc);}}if(el.children.length===0||/^(h[1-6]|p|li|td|th|figcaption|button|a|label)$/.test(tag)){var t=normTxt(el.innerText||el.textContent);if(t&&!seenT[t]&&texts.join(" ").length<600){seenT[t]=1;texts.push(t.slice(0,220));}}}var anc=computeAnchorForBox(rx1,ry1,rx2,ry2,bestAnchor);var sc3=getScroller();var maxS3=sc3?Math.max(0,sc3.scrollHeight-sc3.clientHeight):0;var sr3=maxS3>0?clamp01(sc3.scrollTop/maxS3):0;send({type:"region-info",requestId:d.requestId||"",text:texts.join("\\n").slice(0,600),selectorHint:sels.join(", ").slice(0,300),coordSpace:anc.coordSpace,anchorSelector:anc.anchorSelector,anchorText:anc.anchorText,normRect:anc.normRect,htmlHash:readHash(),htmlPageSig:computePageSig(),scrollRatio:sr3});}catch(e){send({type:"region-info",requestId:d.requestId||"",text:"",selectorHint:"",coordSpace:"viewport",anchorSelector:"",anchorText:"",normRect:null,htmlHash:readHash(),htmlPageSig:computePageSig(),scrollRatio:0});}}});window.addEventListener("load",function(){send({type:"ready"});setTimeout(renderLiveMarkers,180);setTimeout(renderLiveMarkers,900);});send({type:"ready"});})();</script>\n`;
}

function buildMobileLiveHtmlBridgeScript(): string {
  return buildLiveHtmlBridgeScript({ sourceTag: "dark-doc-editor-mobile-html", enableTextSelection: true });
}

/**
 * Bundle a workspace HTML file with its local relative CSS/fonts/scripts/images into a
 * self-contained HTML string ready to run live and interactively inside Paseo's `<HtmlFrame>`.
 */
export async function prepareLiveHtmlForFrame(
  absPath: string,
  workspaceRoot: string,
): Promise<{ html: string; resourceDomains: string[]; connectDomains: string[] }> {
  const realRoot = await realpath(workspaceRoot);
  const realHtml = await realpath(absPath);
  if (realHtml !== realRoot && !realHtml.startsWith(realRoot + path.sep)) {
    throw new Error("HTML file is outside workspace root.");
  }
  const htmlDir = path.dirname(realHtml);
  let html = await readFile(realHtml, "utf8");
  const budget = { left: Math.max(0, MAX_LIVE_HTML_TOTAL_BYTES - html.length) };

  // 1. Inline relative local <link rel="stylesheet" href="..."> (including relative fonts/images in CSS)
  html = await replaceAsync(html, /<link\b[^>]*>/gi, async (m) => {
    const tag = m[0];
    const rel = (parseAttrValue(tag, "rel") ?? "").toLowerCase();
    if (!rel.split(/\s+/).includes("stylesheet")) return tag;
    const href = parseAttrValue(tag, "href");
    if (!href) return tag;
    const realCss = await resolveSafeLocalAsset(href, htmlDir, realRoot);
    if (!realCss) return tag;
    try {
      const cssRaw = await readFile(realCss, "utf8");
      if (cssRaw.length > budget.left) return tag;
      budget.left -= cssRaw.length;
      const inlinedCss = await inlineCssUrls(cssRaw, path.dirname(realCss), realRoot, budget);
      const safeCss = inlinedCss.replace(/<\/style/gi, "<\\/style");
      return `<style data-inlined-href="${encodeXml(href)}">${safeCss}</style>`;
    } catch {
      return tag;
    }
  });

  // 2. Inline relative url(...) inside existing <style>...</style> blocks
  html = await replaceAsync(html, /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, async (m) => {
    const open = m[1] ?? "<style>";
    const body = m[2] ?? "";
    const close = m[3] ?? "</style>";
    if (!/url\(/i.test(body)) return m[0];
    const inlined = await inlineCssUrls(body, htmlDir, realRoot, budget);
    return `${open}${inlined}${close}`;
  });

  // 3. Inline relative local <script src="..."></script>
  html = await replaceAsync(html, /<script\b([^>]*)>\s*<\/script\s*>/gi, async (m) => {
    const attrs = m[1] ?? "";
    const src = parseAttrValue(attrs, "src");
    if (!src) return m[0];
    const realJs = await resolveSafeLocalAsset(src, htmlDir, realRoot);
    if (!realJs) return m[0];
    try {
      const jsRaw = await readFile(realJs, "utf8");
      if (jsRaw.length > budget.left) return m[0];
      budget.left -= jsRaw.length;
      const scriptType = parseAttrValue(attrs, "type");
      const typeAttr = scriptType ? ` type="${encodeXml(scriptType)}"` : "";
      const safeJs = jsRaw.replace(/<\/script/gi, "<\\/script");
      return `<script${typeAttr} data-inlined-src="${encodeXml(src)}">${safeJs}</script>`;
    } catch {
      return m[0];
    }
  });

  // 4. Inline relative local <img ... src="...">
  html = await replaceAsync(html, /<img\b[^>]*>/gi, async (m) => {
    const tag = m[0];
    const src = parseAttrValue(tag, "src");
    if (!src) return tag;
    const realImg = await resolveSafeLocalAsset(src, htmlDir, realRoot);
    if (!realImg) return tag;
    const ext = path.extname(realImg).toLowerCase().replace(/^\./, "");
    const mime = LIVE_HTML_MIME_MAP[ext];
    if (!mime) return tag;
    try {
      const bytes = await readFile(realImg);
      if (bytes.length > MAX_SINGLE_ASSET_BYTES) return tag;
      const b64 = bytes.toString("base64");
      if (b64.length + 32 > budget.left) return tag;
      budget.left -= b64.length + 32;
      const dataUri = `data:${mime};base64,${b64}`;
      return tag.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/i, `src="${dataUri}"`);
    } catch {
      return tag;
    }
  });

  // 5. Extract allowed external HTTPS origins for Paseo HtmlFrame CSP
  const origins = extractSafeHttpsOrigins(html);

  // 6. Inject sandbox storage shim near start of <head> and mobile live bridge before </body>
  const shim = buildLiveHtmlStorageShim();
  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length;
    html = html.slice(0, idx) + shim + html.slice(idx);
  } else {
    html = shim + html;
  }

  const bridgeScript = buildMobileLiveHtmlBridgeScript();
  const bodyClose = html.search(/<\/body\s*>/i);
  if (bodyClose >= 0) {
    html = html.slice(0, bodyClose) + bridgeScript + html.slice(bodyClose);
  } else {
    const htmlClose = html.search(/<\/html\s*>/i);
    if (htmlClose >= 0) {
      html = html.slice(0, htmlClose) + bridgeScript + html.slice(htmlClose);
    } else {
      html += bridgeScript;
    }
  }

  return {
    html,
    resourceDomains: origins,
    connectDomains: origins,
  };
}
