import { mobileHtmlGestureScript } from "./mobile-html-gesture";
import { htmlSelectionScript } from "./html-selection";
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
 * - Element-first semantic anchoring (`coordSpace: "element"` / `"element_box"`, plus `anchorTargets[]` for multi-element boxes) so markers track BOTH cross-device scaling AND exact element visibility/animation timing on ANY HTML.
 * - Full ancestor-chain effective visibility (`display`, `visibility`, `opacity`, `hidden`, `aria-hidden`, `overflow` clip) + `MutationObserver` (`childList` + `attributes`) + transition/animation settle passes.
 * - Stage-normalized fallback (`coordSpace: "stage"`) when boxing across unrelated cards or empty stage areas.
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
var momRaf=0,selTimer=0,posTimer=0,mutTimer=0,settleTimer=0,restoreTimer=0,lastSelText="",lastPosKey="",savedMarkers=[],markerLayer=null,initialHashSeen="",quickBoxEl=null,hoverBoxEl=null,tempSelEl=null,qDrag=null,suppressCtxUntil=0;
var INLINE_RE=/^(a|abbr|b|bdi|bdo|br|cite|code|data|dfn|em|i|kbd|mark|q|rb|rp|rt|rtc|ruby|s|samp|small|span|strong|sub|sup|time|u|var|wbr|tspan)$/;
var SEM_ATTRS=["data-e","data-id","data-key","data-testid","data-test-id","data-step","data-fragment-index","data-node","data-name","data-slide","data-tab","data-panel","name","aria-label"];
${htmlSelectionScript()}
${!opts?.sourceTag || opts.sourceTag === "dark-doc-editor-mobile-html" ? mobileHtmlGestureScript : ""}
function stopMom(){if(momRaf){cancelAnimationFrame(momRaf);momRaf=0;}}
function normTxt(s){return String(s||"").replace(/\\s+/g," ").trim();}
function compactTxt(s){return String(s||"").replace(/\\s+/g,"").toLowerCase();}
function clamp01(v){return Math.max(0,Math.min(1,v));}
function isSelfVisible(el){if(!el||el.nodeType!==1)return false;if(el.hidden===true)return false;if(el.getAttribute&&el.getAttribute("aria-hidden")==="true")return false;var cs=window.getComputedStyle?window.getComputedStyle(el):null;if(cs){if(cs.display==="none"||cs.visibility==="hidden"||cs.visibility==="collapse")return false;var op=parseFloat(cs.opacity);if(!isNaN(op)&&op<0.08)return false;}return true;}
function isEffectivelyVisible(el){try{if(!el||el.nodeType!==1||!el.getBoundingClientRect)return false;if(el.isConnected===false)return false;var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;var cur=el;while(cur&&cur.nodeType===1){if(!isSelfVisible(cur))return false;var cs=window.getComputedStyle?window.getComputedStyle(cur):null;if(cs&&cur!==el&&(cs.overflow==="hidden"||cs.overflow==="clip"||cs.overflowY==="hidden"||cs.overflowX==="hidden")){var pr=cur.getBoundingClientRect();if(pr.width<2||pr.height<2)return false;if(r.right<=pr.left+1||r.left>=pr.right-1||r.bottom<=pr.top+1||r.top>=pr.bottom-1)return false;}cur=cur.parentElement;}return true;}catch(e){return false;}}
function extractVisibleElText(root){try{if(!root)return "";if(!root.childNodes||root.childNodes.length===0)return normTxt(root.innerText||root.textContent);var parts=[],budget=0;var walk=function(n){if(!n||budget>1200)return;if(n.nodeType===3){var s=normTxt(n.nodeValue);if(s){parts.push(s);budget+=s.length;}return;}if(n.nodeType!==1)return;if(n.id==="__dde-live-markers__")return;var tg=n.tagName?n.tagName.toLowerCase():"";if(tg==="script"||tg==="style"||tg==="noscript")return;if(n!==root&&!isSelfVisible(n))return;if(!n.childNodes||n.childNodes.length===0){var lt=normTxt(n.innerText||n.textContent);if(lt){parts.push(lt);budget+=lt.length;}return;}for(var i=0;i<n.childNodes.length;i++)walk(n.childNodes[i]);};walk(root);return normTxt(parts.join(" "));}catch(e){return normTxt(root&&(root.innerText||root.textContent));}}
function buildVisibleDomSig(root){try{if(!root||!root.querySelectorAll)return "";var tags=["svg","table","tr","canvas","img","g","path","rect","circle","polygon","line"];var counts={},nodes=root.querySelectorAll(tags.join(","));for(var i=0;i<nodes.length;i++){var n=nodes[i];if(!n||!isEffectivelyVisible(n))continue;var t=n.tagName?n.tagName.toLowerCase():"";counts[t]=(counts[t]||0)+1;}var out=[];for(var k=0;k<tags.length;k++){if(counts[tags[k]])out.push(tags[k]+"="+counts[tags[k]]);}return out.join(",").slice(0,120);}catch(e){return "";}}
function buildAnchorTextSnapshot(el,fallbackText){var full=el?extractVisibleElText(el):"";if(!full&&fallbackText)full=normTxt(fallbackText);if(full.length<6&&el){var sig=buildVisibleDomSig(el);if(sig)return "__dom__:"+sig;}if(full.length<=160)return full;return full.slice(0,76).trim()+" || "+full.slice(-76).trim();}
function matchesAnchorContent(el,anchorText){var raw=String(anchorText||"").trim();if(!raw)return true;if(raw.indexOf("__dom__:")===0){var wantSig=raw.slice(8);if(!wantSig)return true;var curSig=buildVisibleDomSig(el);return !curSig||curSig===wantSig;}var tag=el&&el.tagName?el.tagName.toLowerCase():"";if(tag==="canvas"||tag==="img")return true;var cur=compactTxt(extractVisibleElText(el));if(cur.length<4)return false;var sep=raw.indexOf(" || ");if(sep>=0){var h=compactTxt(raw.slice(0,sep)),t=compactTxt(raw.slice(sep+4));var probes=[];if(h.length>=8){probes.push(h.slice(0,12));if(h.length>=22)probes.push(h.slice(-12));}if(t.length>=8){probes.push(t.slice(0,12));if(t.length>=22)probes.push(t.slice(-12));}for(var i=0;i<probes.length;i++){if(probes[i].length>=6&&cur.indexOf(probes[i])===-1)return false;}return true;}var w=compactTxt(raw);if(w.length<8)return true;if(cur.indexOf(w.slice(0,12))===-1)return false;if(w.length>=20&&cur.indexOf(w.slice(-12))===-1)return false;if(w.length>=44){var mid=Math.floor(w.length/2);if(cur.indexOf(w.slice(mid-6,mid+6))===-1)return false;}return true;}
function isTextLeafBlock(el){if(!el||!el.children||el.children.length===0)return true;for(var i=0;i<el.children.length;i++){var ch=el.children[i];var t=ch&&ch.tagName?ch.tagName.toLowerCase():"";if(!INLINE_RE.test(t))return false;}return true;}
function getScroller(){var se=document.scrollingElement||document.documentElement;if(se&&(se.scrollHeight>se.clientHeight+12||se.scrollWidth>se.clientWidth+12))return se;return null;}
function readHash(){var h=String(window.location.hash||window.__ddeLastHash||"").trim();return h&&h!=="#"?h:"";}
function escId(id){return String(id).replace(/([^a-zA-Z0-9_-])/g,"\\\\$1");}
function isUniqueSel(sel,target){try{var list=document.querySelectorAll(sel);if(list&&list.length===1)return true;if((!list||list.length===0)&&target&&document.querySelector(sel)===target)return true;return false;}catch(_){return false;}}
function semanticAttrSel(el){if(!el||!el.getAttribute)return "";for(var i=0;i<SEM_ATTRS.length;i++){var k=SEM_ATTRS[i];var v=el.getAttribute(k);if(v&&v.length>=1&&v.length<=80&&!/["\\\\\\r\\n]/.test(v)){return "["+k+'="'+v+'"]';}}return "";}
function buildCssPath(el){try{if(!el||el.nodeType!==1)return "";var parts=[],cur=el;for(var depth=0;depth<8&&cur&&cur.nodeType===1&&cur!==document.documentElement;depth++){if(cur.id){var idSel="#"+escId(cur.id);if(isUniqueSel(idSel,cur)){parts.unshift(idSel);return parts.join(" > ");}}var aSel=semanticAttrSel(cur);if(aSel&&isUniqueSel(aSel,cur)){parts.unshift(aSel);return parts.join(" > ");}var tag=cur.tagName.toLowerCase();if(tag==="body"){parts.unshift("body");break;}var idx=1,sib=cur.previousElementSibling;while(sib){if(sib.tagName===cur.tagName)idx++;sib=sib.previousElementSibling;}parts.unshift(tag+":nth-of-type("+idx+")");cur=cur.parentElement;}return parts.join(" > ").slice(0,380);}catch(e){return "";}}
function buildStableSelector(el){try{if(!el||el.nodeType!==1)return "";if(el.id){var idSel="#"+escId(el.id);if(isUniqueSel(idSel,el))return idSel;}var ownAttr=semanticAttrSel(el);if(ownAttr){if(isUniqueSel(ownAttr,el))return ownAttr;var anc=el.parentElement;for(var d=0;d<6&&anc&&anc.nodeType===1&&anc!==document.documentElement;d++){var pSel=anc.id?"#"+escId(anc.id):semanticAttrSel(anc);if(pSel){var scoped=pSel+" "+ownAttr;if(isUniqueSel(scoped,el))return scoped;}anc=anc.parentElement;}}return buildCssPath(el);}catch(e){return "";}}
function findStageInfo(){try{var pref=document.querySelector("#canvas,#slide-canvas,.reveal .slides,.slides,[data-slide-stage]");if(pref&&isEffectivelyVisible(pref)){var pr=pref.getBoundingClientRect();if(pr.width>=160&&pr.height>=120)return {el:pref,selector:pref.id?"#"+escId(pref.id):buildStableSelector(pref),rect:pr};}var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var se=document.scrollingElement||document.documentElement;var isLongScroll=se&&(se.scrollHeight>vh*1.35);var cands=document.querySelectorAll("body > *, body > * > *");var best=null,bestArea=0;for(var i=0;i<cands.length;i++){var el=cands[i];if(!el||el.id==="__dde-live-markers__"||!isEffectivelyVisible(el))continue;var cs=window.getComputedStyle?window.getComputedStyle(el):null;var tf=cs?(cs.transform||""):"";if(!tf||tf==="none")continue;var mm=/^matrix\\(([^)]+)\\)/.exec(tf);if(mm){var nums=mm[1].split(",").map(Number);if(Math.abs((nums[0]||1)-1)<0.02&&Math.abs((nums[3]||1)-1)<0.02)continue;}var r=el.getBoundingClientRect();if(r.width<160||r.height<120)continue;if(isLongScroll&&r.height<vh*0.45)continue;var area=r.width*r.height;if(area>bestArea&&area<=vw*vh*1.18){bestArea=area;best={el:el,selector:el.id?"#"+escId(el.id):buildStableSelector(el),rect:r};}}return best;}catch(e){return null;}}
function computePageSig(){try{var parts=[];var h=readHash();if(h)parts.push("h:"+h);var st=findStageInfo();var root=(st&&st.el)||document.body||document.documentElement;if(!root)return parts.join("|");var act=root.querySelectorAll("[aria-current='page'],[aria-current='step'],[aria-selected='true'],.cur,.current,.active[data-s],.active[data-slide],.slide.active,section.present");for(var i=0;i<act.length&&parts.length<4;i++){var el=act[i];if(!el||(el.closest&&el.closest("#__dde-live-markers__"))||!isEffectivelyVisible(el))continue;var t=normTxt(el.innerText||el.textContent).slice(0,32);if(t)parts.push("a:"+t);}var animEls=root.querySelectorAll("[data-e],[data-step],[data-fragment-index],.fragment,.fx,.mv");if(animEls&&animEls.length>0){var visN=0;for(var j=0;j<animEls.length;j++){if(isEffectivelyVisible(animEls[j]))visN++;}parts.push("v:"+visN+"/"+animEls.length);}return parts.join("|").slice(0,220);}catch(e){return "";}}
function collectVisibleStageCompactText(stageEl){try{var root=stageEl||document.body;if(!root)return "";return compactTxt(extractVisibleElText(root));}catch(e){return "";}}
function extractLegacyProbe(quote){var lines=String(quote||"").split(/\\r?\\n/).map(function(s){return s.replace(/\\s*\\[[^\\]]+\\]$/,"").trim();}).filter(function(s){return s.length>=6&&!(s.charAt(0)==="["&&s.charAt(s.length-1)==="]");});if(lines.length===0)return "";lines.sort(function(a,b){return b.length-a.length;});return compactTxt(lines[0]).slice(0,16);}
function resolveAnchorEl(sel,anchorText){if(sel){try{var el=document.querySelector(sel);if(el){if(!isEffectivelyVisible(el))return null;if(!matchesAnchorContent(el,anchorText))return null;return el;}}catch(_){}}var raw=String(anchorText||"").trim();if(raw.length>=8&&raw.indexOf("__dom__:")!==0){var nodes=document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,th,tr,blockquote,details,article,section,.card,div,svg,canvas");for(var i=0;i<nodes.length;i++){var n=nodes[i];if(!n||(n.closest&&n.closest("#__dde-live-markers__"))||!isEffectivelyVisible(n))continue;if(n.children&&n.children.length>14&&!isTextLeafBlock(n))continue;if(matchesAnchorContent(n,raw))return n;}}return null;}
function ensureMarkerLayer(){if(markerLayer&&markerLayer.parentNode)return markerLayer;var el=document.createElement("div");el.id="__dde-live-markers__";el.setAttribute("data-no-trail","1");el.style.cssText="pointer-events:none;z-index:2147483640;left:0;top:0;overflow:visible;";(document.body||document.documentElement).appendChild(el);markerLayer=el;return el;}
function allTargetsVisible(targets){if(!Array.isArray(targets)||targets.length===0)return true;for(var i=0;i<targets.length;i++){var s=targets[i];if(!s)continue;try{var el=document.querySelector(s);if(!el||!isEffectivelyVisible(el))return false;}catch(_){return false;}}return true;}
// Hide saved annotations during a gesture, never the outlines the user is adding to.
// Keep this filter on every repaint, including late marker updates and animation changes.
var selectionOutlinesOnly=false;
function setSelectionOutlinesOnly(active){
  if(selectionOutlinesOnly===active)return;
  selectionOutlinesOnly=active;
  if(savedMarkers.some(function(m){return m&&m.status!=="selected";}))renderLiveMarkers();
}
function renderLiveMarkers(){try{if(!savedMarkers||savedMarkers.length===0){if(markerLayer)markerLayer.innerHTML="";return;}var layer=ensureMarkerLayer();layer.innerHTML="";var curH=readHash();if(!initialHashSeen&&curH)initialHashSeen=curH;var curSig=computePageSig();var stageInfo=findStageInfo();var sc=getScroller();var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var maxS=sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0;var isScrollable=maxS>12&&!stageInfo;if(isScrollable&&sc){layer.style.position="absolute";layer.style.width="100%";layer.style.height=Math.max(vh,sc.scrollHeight)+"px";}else{layer.style.position="fixed";layer.style.width="100%";layer.style.height="100%";}var lr=layer.getBoundingClientRect();var sxOff=isScrollable?(window.scrollX||sc.scrollLeft||0):0;var syOff=isScrollable?(window.scrollY||sc.scrollTop||0):0;var stageTextCache=null;for(var i=0;i<savedMarkers.length;i++){var m=savedMarkers[i];if(!m||(selectionOutlinesOnly&&m.status!=="selected"))continue;if(m.htmlHash&&curH&&m.htmlHash!==curH)continue;if(m.htmlHash&&!curH){if(m.htmlPageSig&&curSig){if(m.htmlPageSig!==curSig)continue;}else if(stageInfo){continue;}}if(!allTargetsVisible(m.anchorTargets))continue;if(!m.htmlHash&&!m.coordSpace&&m.htmlPageSig&&curSig&&m.htmlPageSig!==curSig)continue;if(!m.htmlHash&&!m.htmlPageSig&&!m.anchorSelector&&(curH||stageInfo)){var probe=extractLegacyProbe(m.quote);if(probe.length>=8){if(stageTextCache===null)stageTextCache=collectVisibleStageCompactText(stageInfo&&stageInfo.el);if(stageTextCache&&stageTextCache.indexOf(probe)===-1)continue;}else if(curH&&initialHashSeen&&curH!==initialHashSeen){continue;}}var isPick=m.status==="selected";var isSent=m.status==="sent"||isPick;var isRes=m.status==="resolved";var stroke=isRes?"#22c55e":isSent?"#2563eb":"#f59e0b";var tint=isRes?"rgba(34,197,94,0.08)":isSent?"rgba(37,99,235,0.10)":"rgba(245,158,11,0.11)";var bx=0,by=0,bw=0,bh=0,hasBox=false,placed=false;var mx=clamp01(Number(m.x)||0),my=clamp01(Number(m.y)||0),mw=Number(m.w)||0,mh=Number(m.h)||0;if(m.coordSpace==="element"||m.coordSpace==="element_box"){var aEl=resolveAnchorEl(m.anchorSelector,m.anchorText);if(!aEl)continue;var aTag=aEl.tagName?aEl.tagName.toLowerCase():"";if(aTag==="canvas"&&m.htmlPageSig&&curSig&&m.htmlPageSig!==curSig)continue;var ar=aEl.getBoundingClientRect();if(m.coordSpace==="element_box"&&mw>0.005&&mh>0.005){var emw=clamp01(Math.min(mw,1-mx)),emh=clamp01(Math.min(mh,1-my));bx=ar.left+mx*ar.width-lr.left;by=ar.top+my*ar.height-lr.top;bw=emw*ar.width;bh=emh*ar.height;}else{bx=ar.left-lr.left-2;by=ar.top-lr.top-2;bw=ar.width+4;bh=ar.height+4;}hasBox=bw>=8&&bh>=8;placed=true;}else if(m.coordSpace==="stage"){var stEl=(m.anchorSelector&&document.querySelector(m.anchorSelector))||(stageInfo&&stageInfo.el);if(!stEl||!isEffectivelyVisible(stEl))continue;if(m.anchorText){if(!matchesAnchorContent(stEl,m.anchorText))continue;}else if((!m.anchorTargets||m.anchorTargets.length===0)&&m.htmlPageSig&&curSig&&m.htmlPageSig!==curSig){continue;}var cr=stEl.getBoundingClientRect();var cmw=clamp01(Math.min(mw,1-mx)),cmh=clamp01(Math.min(mh,1-my));bx=cr.left+mx*cr.width-lr.left;by=cr.top+my*cr.height-lr.top;bw=cmw*cr.width;bh=cmh*cr.height;hasBox=cmw>0.005&&cmh>0.005;placed=true;}if(!placed){var layerDocL=lr.left+sxOff,layerDocT=lr.top+syOff;bx=mx*vw-layerDocL;by=isScrollable?Math.round((typeof m.scrollRatio==="number"?m.scrollRatio*maxS:0)+my*vh-layerDocT):my*vh-lr.top;bw=mw*vw;bh=mh*vh;hasBox=mw>0.005&&mh>0.005;}if(isPick)tint="transparent";if(hasBox){var box=document.createElement("div");box.style.cssText="position:absolute;pointer-events:none;box-sizing:border-box;border:2px dashed "+stroke+";background:"+tint+";border-radius:4px;box-shadow:0 0 0 1px rgba(15,23,42,0.32);left:"+Math.round(bx)+"px;top:"+Math.round(by)+"px;width:"+Math.max(12,Math.round(bw))+"px;height:"+Math.max(12,Math.round(bh))+"px;";layer.appendChild(box);}if(isPick)continue;var btn=document.createElement("button");btn.type="button";btn.setAttribute("data-no-trail","1");btn.textContent="#"+String(m.number||i+1);btn.title=String(m.body||"");var minBtnX=Math.round(4-lr.left),minBtnY=Math.round(14-(lr.top+syOff));btn.style.cssText="position:absolute;pointer-events:auto;cursor:pointer;border:1.5px solid #ffffff;background:"+stroke+";color:#ffffff;font:700 11px/1 -apple-system,BlinkMacSystemFont,sans-serif;height:22px;min-width:24px;padding:0 6px;border-radius:11px;box-shadow:0 2px 6px rgba(0,0,0,0.36);left:"+Math.max(minBtnX,Math.round(bx))+"px;top:"+Math.max(minBtnY,Math.round(by))+"px;transform:translate(-6px,-12px);margin:0;";(function(mid){var stop=function(ev){ev.stopPropagation();};btn.addEventListener("pointerdown",stop,true);btn.addEventListener("touchstart",stop,{capture:true,passive:true});btn.addEventListener("click",function(ev){ev.stopPropagation();ev.preventDefault();send({type:"pin-tap",id:mid});});})(m.id);layer.appendChild(btn);}}catch(e){}}
function scheduleMarkerRefresh(){if(mutTimer)clearTimeout(mutTimer);mutTimer=setTimeout(function(){renderLiveMarkers();},110);if(settleTimer)clearTimeout(settleTimer);settleTimer=setTimeout(function(){renderLiveMarkers();},560);}
function emitPos(force){try{var sc=getScroller();var st=sc?Math.max(0,Math.round(sc.scrollTop)):0;var maxS=sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0;var sr=maxS>0?clamp01(st/maxS):0;var h=readHash();var key=Math.round(sr*1000)+":"+st+":"+h;if(!force&&key===lastPosKey)return;lastPosKey=key;send({type:"position-change",scrollRatio:sr,scrollTop:st,hash:h});}catch(e){}}
function schedulePos(ms){if(posTimer)clearTimeout(posTimer);posTimer=setTimeout(function(){emitPos(false);},ms);}
window.addEventListener("scroll",function(){schedulePos(280);},{passive:true});
window.addEventListener("hashchange",function(){schedulePos(100);scheduleMarkerRefresh();});
window.addEventListener("dde-hash-update",function(){schedulePos(100);scheduleMarkerRefresh();});
window.addEventListener("resize",function(){renderLiveMarkers();});
window.addEventListener("transitionend",function(){scheduleMarkerRefresh();},true);
window.addEventListener("animationend",function(){scheduleMarkerRefresh();},true);
document.addEventListener("toggle",function(){scheduleMarkerRefresh();},true);
try{var mo=new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var t=muts[i].target;if(t&&t.nodeType===1&&(t.id==="__dde-live-markers__"||(t.closest&&t.closest("#__dde-live-markers__"))))continue;scheduleMarkerRefresh();return;}});if(document.body)mo.observe(document.body,{attributes:true,attributeFilter:["class","style","aria-current","aria-selected","aria-hidden","hidden","open","data-step","data-state","data-active","opacity","visibility","transform"],subtree:true,childList:true});}catch(_){}
function revealTargetIfNeeded(sel,anchorText,targetH,stepsLeft){if(!sel||stepsLeft<=0)return;try{var el=document.querySelector(sel);if(!el)return;var det=el.closest?el.closest("details"):null;if(det&&det.open===false)det.open=true;if(isEffectivelyVisible(el)&&matchesAnchorContent(el,anchorText)){if(typeof el.scrollIntoView==="function"){try{el.scrollIntoView({behavior:"smooth",block:"center"});}catch(_){}}renderLiveMarkers();return;}if(targetH&&readHash()&&readHash()!==targetH){try{window.location.hash=targetH;window.dispatchEvent(new Event("hashchange"));}catch(_){}return;}try{var ke=new KeyboardEvent("keydown",{key:"ArrowRight",code:"ArrowRight",keyCode:39,which:39,bubbles:true,cancelable:true});window.dispatchEvent(ke);document.dispatchEvent(ke);}catch(_){}restoreTimer=setTimeout(function(){if(targetH&&readHash()&&readHash()!==targetH){try{window.location.hash=targetH;window.dispatchEvent(new Event("hashchange"));}catch(_){}return;}revealTargetIfNeeded(sel,anchorText,targetH,stepsLeft-1);},150);}catch(_){}}
function applyRestore(d){try{if(restoreTimer){clearTimeout(restoreTimer);restoreTimer=0;}var targetH="";if(d.selectedArea&&d.hash===""&&readHash()){window.__ddeLastHash="";window.location.hash="";}if(typeof d.hash==="string"&&d.hash.length>1){targetH=d.hash.charAt(0)==="#"?d.hash:"#"+d.hash;window.__ddeLastHash=targetH;if(window.location.hash!==targetH){try{window.location.hash=targetH;}catch(e){}}try{window.dispatchEvent(new Event("hashchange"));}catch(e){}}var doScroll=function(){if(d.anchorSelector||d.anchorText){var aEl=resolveAnchorEl(d.anchorSelector,d.anchorText);if(aEl&&typeof aEl.scrollIntoView==="function"){try{aEl.scrollIntoView({behavior:"smooth",block:"center"});}catch(_){}return;}if(d.anchorSelector){revealTargetIfNeeded(d.anchorSelector,d.anchorText||"",targetH,8);return;}}var sc=getScroller();if(!sc)return;var maxS=Math.max(0,sc.scrollHeight-sc.clientHeight);if(maxS<=0)return;if(typeof d.scrollRatio==="number"&&isFinite(d.scrollRatio)&&(d.selectedArea||d.scrollRatio>0.002)){sc.scrollTop=Math.round(clamp01(d.scrollRatio)*maxS);}else if(typeof d.scrollTop==="number"&&isFinite(d.scrollTop)&&d.scrollTop>0){sc.scrollTop=Math.min(maxS,Math.round(d.scrollTop));}};doScroll();setTimeout(doScroll,220);setTimeout(renderLiveMarkers,240);setTimeout(renderLiveMarkers,700);}catch(e){}}
function computeAnchorForBox(rx1,ry1,rx2,ry2,bestEl,containedEls,boxText){var stInfo=findStageInfo();var boxArea=Math.max(1,(rx2-rx1)*(ry2-ry1));var targetSels=[],seenTgt={};var bestSel=(bestEl&&isEffectivelyVisible(bestEl)&&(!stInfo||bestEl!==stInfo.el))?buildStableSelector(bestEl):"";if(Array.isArray(containedEls)){for(var ti=0;ti<containedEls.length&&targetSels.length<6;ti++){var ce=containedEls[ti];if(!ce||ce===bestEl||(stInfo&&ce===stInfo.el))continue;var cs=buildStableSelector(ce);if(cs&&cs!==bestSel&&!seenTgt[cs]){seenTgt[cs]=1;targetSels.push(cs);}}}var cleanBoxTxt=normTxt(boxText).slice(0,160);if(bestEl&&bestSel){var ar=bestEl.getBoundingClientRect();var elArea=Math.max(1,ar.width*ar.height);var ix=Math.max(0,Math.min(ar.right,rx2)-Math.max(ar.left,rx1));var iy=Math.max(0,Math.min(ar.bottom,ry2)-Math.max(ar.top,ry1));var inter=ix*iy;var boxCov=inter/boxArea,elCov=inter/elArea,iou=inter/Math.max(1,elArea+boxArea-inter);var tag=bestEl.tagName?bestEl.tagName.toLowerCase():"";var elSnap=buildAnchorTextSnapshot(bestEl,cleanBoxTxt);if(iou>=0.42&&elCov>=0.60&&elArea<=boxArea*1.65){if(tag!=="canvas"&&tag!=="img"&&tag!=="svg"&&boxCov>=0.68&&elCov>=0.72){return {coordSpace:"element",anchorSelector:bestSel,anchorTargets:targetSels,anchorText:elSnap,normRect:{x:0,y:0,w:1,h:1}};}var ex=clamp01((rx1-ar.left)/Math.max(1,ar.width));var ey=clamp01((ry1-ar.top)/Math.max(1,ar.height));var ex2=clamp01((Math.min(ar.right,rx2)-ar.left)/Math.max(1,ar.width));var ey2=clamp01((Math.min(ar.bottom,ry2)-ar.top)/Math.max(1,ar.height));return {coordSpace:"element_box",anchorSelector:bestSel,anchorTargets:targetSels,anchorText:elSnap,normRect:{x:ex,y:ey,w:Math.max(0.02,clamp01(ex2-ex)),h:Math.max(0.02,clamp01(ey2-ey))}};}if(boxCov>=0.68){var sx=clamp01((rx1-ar.left)/Math.max(1,ar.width));var sy=clamp01((ry1-ar.top)/Math.max(1,ar.height));var sx2=clamp01((Math.min(ar.right,rx2)-ar.left)/Math.max(1,ar.width));var sy2=clamp01((Math.min(ar.bottom,ry2)-ar.top)/Math.max(1,ar.height));return {coordSpace:"element_box",anchorSelector:bestSel,anchorTargets:targetSels,anchorText:elSnap,normRect:{x:sx,y:sy,w:Math.max(0.02,clamp01(sx2-sx)),h:Math.max(0.02,clamp01(sy2-sy))}};}}if(stInfo&&stInfo.rect.width>=160&&stInfo.rect.height>=120){var cr=stInfo.rect;var six=Math.min(cr.right,rx2)-Math.max(cr.left,rx1);var siy=Math.min(cr.bottom,ry2)-Math.max(cr.top,ry1);if(six>4&&siy>4){var nx=clamp01((rx1-cr.left)/cr.width);var ny=clamp01((ry1-cr.top)/cr.height);var nx2=clamp01((Math.min(cr.right,rx2)-cr.left)/cr.width);var ny2=clamp01((Math.min(cr.bottom,ry2)-cr.top)/cr.height);var nw=clamp01(nx2-nx);var nh=clamp01(ny2-ny);if(nw>=0.01&&nh>=0.01){return {coordSpace:"stage",anchorSelector:stInfo.selector,anchorTargets:targetSels,anchorText:cleanBoxTxt,normRect:{x:nx,y:ny,w:nw,h:nh}};}}}return {coordSpace:"viewport",anchorSelector:"",anchorTargets:targetSels,anchorText:cleanBoxTxt,normRect:null};}
function emitSel(){if(!EN_SEL)return;try{var sel=window.getSelection?window.getSelection():null;if(!sel||sel.isCollapsed||sel.rangeCount===0){if(lastSelText){lastSelText="";send({type:"clear-selection"});}return;}var txt=normTxt(sel.toString());if(txt.length<2){if(lastSelText){lastSelText="";send({type:"clear-selection"});}return;}if(txt===lastSelText)return;lastSelText=txt;var anchorEl=sel.anchorNode?(sel.anchorNode.nodeType===1?sel.anchorNode:sel.anchorNode.parentElement):null;var blk=anchorEl&&anchorEl.closest?anchorEl.closest("h1,h2,h3,h4,h5,h6,p,li,td,th,blockquote,details,summary,article,section,div"):anchorEl;var selHint=blk?buildStableSelector(blk):"";var para=blk?normTxt(extractVisibleElText(blk)).slice(0,500):txt.slice(0,500);var vw0=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh0=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var rr=sel.getRangeAt(0).getBoundingClientRect();var sx=clamp01(rr.left/vw0),sy=clamp01(rr.top/vh0),sw=Math.max(0.04,Math.min(1-sx,rr.width/vw0)),sh=Math.max(0.02,Math.min(1-sy,rr.height/vh0));var anc=computeAnchorForBox(rr.left,rr.top,rr.right,rr.bottom,blk,blk?[blk]:[],txt);var sc=getScroller();var maxS=sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0;var sr=maxS>0?clamp01(sc.scrollTop/maxS):0;send({type:"free-selection",selectedText:txt.slice(0,600),paragraphText:para,selectorHint:selHint,x:anc.normRect?anc.normRect.x:sx,y:anc.normRect?anc.normRect.y:sy,w:anc.normRect?anc.normRect.w:sw,h:anc.normRect?anc.normRect.h:sh,coordSpace:anc.coordSpace,anchorSelector:anc.anchorSelector,anchorTargets:anc.anchorTargets,anchorText:anc.anchorText,htmlHash:readHash(),htmlPageSig:computePageSig(),scrollRatio:sr});}catch(e){}}
if(EN_SEL){document.addEventListener("selectionchange",function(){if(selTimer)clearTimeout(selTimer);selTimer=setTimeout(emitSel,120);});}
function inspectViewportBox(rx1,ry1,rx2,ry2,forcedAnchor){var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var boxArea=Math.max(1,(rx2-rx1)*(ry2-ry1));var stInfo=findStageInfo();var refW=(stInfo&&stInfo.rect.width)||vw,refH=(stInfo&&stInfo.rect.height)||vh;var nodes=document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,th,tr,table,blockquote,figure,figcaption,pre,code,button,a,label,canvas,svg,g,img,details,summary,section,article,div,span");var texts=[],sels=[],seenT={},seenS={},bestAnchor=forcedAnchor||null,bestScore=forcedAnchor?9999:0,contained=[];for(var i=0;i<nodes.length;i++){var el=nodes[i];if(!el||!el.getBoundingClientRect)continue;if(el.id&&el.id.indexOf("__dde-")===0)continue;if(el.closest&&(el.closest("#__dde-live-markers__")||el.closest("[data-dde-ui='1']")))continue;if(stInfo&&el===stInfo.el)continue;var tag=el.tagName?el.tagName.toLowerCase():"";if(tag==="script"||tag==="style"||tag==="noscript")continue;if(!isEffectivelyVisible(el))continue;var r=el.getBoundingClientRect();var ix=Math.min(r.right,rx2)-Math.max(r.left,rx1);var iy=Math.min(r.bottom,ry2)-Math.max(r.top,ry1);if(ix<=2||iy<=2)continue;var inter=ix*iy;var elArea=Math.max(1,r.width*r.height);var elCov=inter/elArea,boxCov=inter/boxArea;if(Math.max(elCov,boxCov)<0.18)continue;var isWholeStage=r.width>=refW*0.92&&r.height>=refH*0.92&&tag!=="canvas"&&tag!=="svg"&&tag!=="img";var iou=inter/Math.max(1,elArea+boxArea-inter);var hasSemAttr=Boolean(el.id||semanticAttrSel(el));var isInline=INLINE_RE.test(tag);if(!forcedAnchor&&!isWholeStage&&(!isInline||hasSemAttr)){var anchorBonus=(hasSemAttr?1.35:1)*(/^(p|h[1-6]|li|tr|table|blockquote|figure|details|article|section|canvas|svg|g|img)$/.test(tag)?1.2:1)*(elArea>boxArea*2.6?0.65:1);var scVal=iou*anchorBonus;if(scVal>bestScore){bestScore=scVal;bestAnchor=el;}}if(!isWholeStage&&!isInline&&elCov>=0.58&&(hasSemAttr||isTextLeafBlock(el)||/^(canvas|svg|g|img|table|tr|blockquote|figure|p|h[1-6]|li)$/.test(tag))){contained.push({el:el,area:elArea,sem:hasSemAttr?1:0});}if(sels.length<6&&!isWholeStage&&(hasSemAttr||el.className||tag==="svg"||tag==="canvas"||tag==="img"||/^h[1-6]$/.test(tag))){var desc=buildStableSelector(el);if(desc&&!seenS[desc]){seenS[desc]=1;sels.push(desc);}}if(isTextLeafBlock(el)||/^(h[1-6]|p|li|td|th|blockquote|figcaption|button|a|label)$/.test(tag)){var t=normTxt(extractVisibleElText(el));if(t&&!seenT[t]&&texts.join(" ").length<650){seenT[t]=1;texts.push(t.slice(0,240));}}}var innerPool=contained.filter(function(item){return item.el!==bestAnchor;});innerPool.sort(function(a,b){return (b.sem-a.sem)||(b.area-a.area);});var topContained=[];for(var ci=0;ci<innerPool.length;ci++){var cand=innerPool[ci].el,dup=false;for(var pi=0;pi<topContained.length;pi++){if(topContained[pi].contains&&topContained[pi].contains(cand)){dup=true;break;}}if(!dup)topContained.push(cand);if(topContained.length>=6)break;}var joinedText=texts.join("\\n").slice(0,600);if(!joinedText&&bestAnchor)joinedText=normTxt(extractVisibleElText(bestAnchor)).slice(0,600);var anc=computeAnchorForBox(rx1,ry1,rx2,ry2,bestAnchor,topContained,joinedText);var sc3=getScroller();var maxS3=sc3?Math.max(0,sc3.scrollHeight-sc3.clientHeight):0;var sr3=maxS3>0?clamp01(sc3.scrollTop/maxS3):0;return {text:joinedText,selectorHint:(anc.anchorSelector||sels.join(", ")).slice(0,300),coordSpace:anc.coordSpace,anchorSelector:anc.anchorSelector,anchorTargets:anc.anchorTargets,anchorText:anc.anchorText,normRect:anc.normRect,htmlHash:readHash(),htmlPageSig:computePageSig(),scrollRatio:sr3};}
function clearTempSel(){dropLiveBoxes();if(tempSelEl&&tempSelEl.parentNode)tempSelEl.parentNode.removeChild(tempSelEl);tempSelEl=null;}
function clearHoverBox(){if(hoverBoxEl&&hoverBoxEl.parentNode)hoverBoxEl.parentNode.removeChild(hoverBoxEl);hoverBoxEl=null;}
function clearQuickBox(){if(quickBoxEl&&quickBoxEl.parentNode)quickBoxEl.parentNode.removeChild(quickBoxEl);quickBoxEl=null;}
function showFixedBox(refName,x,y,w,h,styleCss){var el=refName==="quick"?quickBoxEl:refName==="hover"?hoverBoxEl:tempSelEl;if(!el||!el.parentNode){el=document.createElement("div");el.setAttribute("data-dde-ui","1");el.setAttribute("data-no-trail","1");el.id="__dde-"+refName+"-box__";(document.body||document.documentElement).appendChild(el);if(refName==="quick")quickBoxEl=el;else if(refName==="hover")hoverBoxEl=el;else tempSelEl=el;}el.style.cssText="position:fixed;pointer-events:none;box-sizing:border-box;z-index:2147483645;left:"+Math.round(x)+"px;top:"+Math.round(y)+"px;width:"+Math.max(4,Math.round(w))+"px;height:"+Math.max(4,Math.round(h))+"px;"+styleCss;}
function pickHoverEl(cx,cy){try{if(!document.elementFromPoint)return null;var el=document.elementFromPoint(cx,cy);var stInfo=findStageInfo();var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var refW=(stInfo&&stInfo.rect.width)||vw,refH=(stInfo&&stInfo.rect.height)||vh;while(el&&el.nodeType===1){var tg=el.tagName?el.tagName.toLowerCase():"";if(tg==="html"||tg==="body")return null;if((el.id&&el.id.indexOf("__dde-")===0)||(el.closest&&el.closest("#__dde-live-markers__")))return null;if(stInfo&&el===stInfo.el)return null;var r=el.getBoundingClientRect();var isWhole=r.width>=refW*0.92&&r.height>=refH*0.92&&tg!=="canvas"&&tg!=="svg"&&tg!=="img";var hasSem=Boolean(el.id||semanticAttrSel(el));if(!isWhole&&r.width>=12&&r.height>=10&&(!INLINE_RE.test(tg)||hasSem)){return el;}el=el.parentElement;}return null;}catch(_){return null;}}
document.addEventListener("mousedown",function(e){try{if(!e)return;if(e.target&&e.target.closest&&(e.target.closest("#__dde-live-markers__")||e.target.closest("[data-dde-ui='1']")))return;var isRight=e.button===2&&!e.shiftKey;var isAltLeft=e.button===0&&Boolean(e.altKey);if(!isRight&&!isAltLeft)return;if(isAltLeft){e.preventDefault();e.stopPropagation();}qDrag={append:!!(e.ctrlKey||e.metaKey),mode:isRight?"right":"alt",sx:e.clientX,sy:e.clientY,cx:e.clientX,cy:e.clientY,moved:false};}catch(_){}},true);
document.addEventListener("mousemove",function(e){try{if(!e)return;if(qDrag){qDrag.cx=e.clientX;qDrag.cy=e.clientY;if(!qDrag.moved&&Math.hypot(qDrag.cx-qDrag.sx,qDrag.cy-qDrag.sy)>=8){qDrag.moved=true;clearHoverBox();}if(qDrag.moved){var lx=Math.min(qDrag.sx,qDrag.cx),ly=Math.min(qDrag.sy,qDrag.cy),lw=Math.abs(qDrag.cx-qDrag.sx),lh=Math.abs(qDrag.cy-qDrag.sy);showFixedBox("quick",lx,ly,lw,lh,"border:2px dashed #2563eb;background:transparent;border-radius:4px;");}return;}if(e.altKey){var hel=pickHoverEl(e.clientX,e.clientY);if(hel){var hr=hel.getBoundingClientRect();showFixedBox("hover",hr.left-2,hr.top-2,hr.width+4,hr.height+4,"border:2px solid #38bdf8;background:transparent;border-radius:4px;");}else{clearHoverBox();}}else if(hoverBoxEl){clearHoverBox();}}catch(_){}},true);
var selectionList=[],adjusting=null;
function dropLiveBoxes(){
  if(adjusting)adjusting.cancel();
  selectionList.forEach(function(item){if(item.node.parentNode)item.node.parentNode.removeChild(item.node);});
  selectionList=[];
}
function liveBox(x,y,w,h,info,append){
  if(!append)dropLiveBoxes();
  if(selectionList.length>=24)return;
  var box=document.createElement("div");
  box.setAttribute("data-dde-ui","1");box.setAttribute("data-no-trail","1");
  box.style.cssText="position:fixed;box-sizing:border-box;pointer-events:none;z-index:2147483645;outline:2px solid #2585ff;border-radius:2px";
  var item={node:box,x:x,y:y,w:w,h:h,info:info};
  selectionList.push(item);
  function paint(r){box.style.left=r.x+"px";box.style.top=r.y+"px";box.style.width=r.w+"px";box.style.height=r.h+"px";}
  function report(resizing){
    var vw=Math.max(1,window.innerWidth),vh=Math.max(1,window.innerHeight);
    item.info.capture=snapshotArea(item.x,item.y,item.x+item.w,item.y+item.h);
    var regions=selectionList.map(function(b){
      var a=b.info, nr=a.normRect||{}, cw=a.capture.width, ch=a.capture.height;
      var vx=clamp01(b.x/cw),vy=clamp01(b.y/ch),vw=clamp01(b.w/cw),vh=clamp01(b.h/ch);
      return {page:1,x:vx,y:vy,w:vw,h:vh,capture:a.capture,
        ids:Array.from(new Set([a.anchorSelector].concat(a.anchorTargets||[]).filter(Boolean))).slice(0,8),
        binding:{coordSpace:a.coordSpace||"viewport",x:clamp01(nr.x==null?vx:nr.x),y:clamp01(nr.y==null?vy:nr.y),
          w:clamp01(nr.w==null?vw:nr.w),h:clamp01(nr.h==null?vh:nr.h),anchorSelector:a.anchorSelector||undefined,
          anchorText:(a.anchorText||"").slice(0,200),htmlHash:a.htmlHash||undefined,htmlPageSig:a.htmlPageSig||undefined,scrollRatio:a.scrollRatio}
      };
    });
    var r=regions[0];
    var common={type:"quick-region-selected",adjusting:resizing,append:append,left:r.x,top:r.y,width:r.w,height:r.h};
    if(regions.length===1){send(Object.assign(common,item.info));return;}
    var ids=[];
    regions.forEach(function(r){ids=ids.concat(r.ids);});
    send(Object.assign(common,{regions:regions,coordSpace:"viewport",htmlHash:item.info.htmlHash,htmlPageSig:item.info.htmlPageSig,
      anchorTargets:Array.from(new Set(ids)).slice(0,8),text:selectionList.map(function(a){return a.info.text||a.info.anchorText||a.info.selectorHint||"";}).join(" / ").slice(0,3000)}));
  }
  function begin(e,edge){
    if(e.button!==0)return;
    e.stopPropagation();e.preventDefault();
    var now=item;
    function move(ev){
      var dx=ev.clientX-e.clientX,dy=ev.clientY-e.clientY,vw=window.innerWidth,vh=window.innerHeight;
      var l=item.x,r=l+item.w,t=item.y,b=t+item.h;
      if(edge==="move"){
        l=Math.max(0,Math.min(vw-item.w,l+dx));t=Math.max(0,Math.min(vh-item.h,t+dy));r=l+item.w;b=t+item.h;
      }else{
        if(edge.includes("e"))r=Math.min(vw,Math.max(l+8,r+dx));
        if(edge.includes("w"))l=Math.max(0,Math.min(r-8,l+dx));
        if(edge.includes("s"))b=Math.min(vh,Math.max(t+8,b+dy));
        if(edge.includes("n"))t=Math.max(0,Math.min(b-8,t+dy));
      }
      now={x:l,y:t,w:r-l,h:b-t};paint(now);
    }
    function cancel(){window.removeEventListener("mousemove",move,true);window.removeEventListener("mouseup",done,true);adjusting=null;paint(item);}
    function done(ev){
      ev.stopPropagation();cancel();
      if(now===item)return;
      Object.assign(item,now);paint(item);
      box.style.visibility="hidden";
      try{item.info=inspectViewportBox(item.x,item.y,item.x+item.w,item.y+item.h,null);}finally{box.style.visibility="visible";}
      report(true);
    }
    adjusting={cancel:cancel};
    window.addEventListener("mousemove",move,true);window.addEventListener("mouseup",done,true);
  }
  if(SRC==="dark-doc-editor-oo"){
    ["nw","n","ne","e","se","s","sw","w","move"].forEach(function(edge){
      var node=document.createElement("div"),center=edge==="move";
      node.style.cssText="position:absolute;pointer-events:auto;box-sizing:border-box;border:1px solid #1672ec;background:#fff;border-radius:2px;width:9px;height:9px;transform:translate(-50%,-50%)";
      node.style.left=(center?50:edge.includes("e")?100:edge.includes("w")?0:50)+"%";
      node.style.top=(center?50:edge.includes("n")?0:edge.includes("s")?100:50)+"%";
      if(center)node.style.cssText+=";background:transparent;border:none;width:calc(100% - 10px);height:calc(100% - 10px);";
      node.style.cursor=center?"move":edge+"-resize";
      node.addEventListener("mousedown",function(e){begin(e,edge);});
      box.appendChild(node);
    });
  }
  paint(item);(document.body||document.documentElement).appendChild(box);report(false);
}
document.addEventListener("mouseup",function(e){
  if(!qDrag)return;
  var d=qDrag;qDrag=null;clearQuickBox();clearHoverBox();
  if(d.moved){
    if(d.mode==="right")suppressCtxUntil=Date.now()+450;
    var x=Math.min(d.sx,d.cx),y=Math.min(d.sy,d.cy),w=Math.max(8,Math.abs(d.sx-d.cx)),h=Math.max(8,Math.abs(d.sy-d.cy));
    liveBox(x,y,w,h,inspectViewportBox(x,y,x+w,y+h,null),d.append);
  }else if(d.mode==="alt"){
    var hit=pickHoverEl(e.clientX,e.clientY);if(!hit)return;
    var b=hit.getBoundingClientRect();
    liveBox(b.left,b.top,b.width,b.height,inspectViewportBox(b.left,b.top,b.right,b.bottom,hit),d.append);
  }
},true);
document.addEventListener("contextmenu",function(e){if(!e.shiftKey&&(Date.now()<suppressCtxUntil||(qDrag&&qDrag.mode==="right"&&e.buttons===2))){e.preventDefault();e.stopPropagation();}},true);
window.addEventListener("keydown",function(e){if(e.key==="Escape"&&adjusting){adjusting.cancel();e.preventDefault();return;}if(e.key==="Escape"&&qDrag){qDrag=null;clearQuickBox();clearHoverBox();e.preventDefault();}},true);
window.addEventListener("keyup",function(e){if(!e||!e.altKey)clearHoverBox();});
window.addEventListener("blur",function(){if(adjusting)adjusting.cancel();qDrag=null;clearQuickBox();clearHoverBox();});
window.addEventListener("message",function(ev){var d=ev.data;if(!d||d.source!=="dark-doc-editor-paseo")return;if(d.type==="set-markers"){savedMarkers=Array.isArray(d.markers)?d.markers:[];renderLiveMarkers();return;}if(d.type==="clear-selection"){lastSelText="";clearTempSel();try{window.getSelection().removeAllRanges();}catch(e){}return;}if(d.type==="trigger-resize"){try{window.dispatchEvent(new Event("resize"));}catch(e){}renderLiveMarkers();return;}if(d.type==="restore-position"){applyRestore(d);return;}if(d.type==="pan-start"){stopMom();return;}if(d.type==="pan-by"){stopMom();var sc=getScroller();if(sc){sc.scrollLeft+=Number(d.dx)||0;sc.scrollTop+=Number(d.dy)||0;}return;}if(d.type==="pan-end"){stopMom();var sc2=getScroller();if(!sc2)return;var vx=Number(d.vx)||0,vy=Number(d.vy)||0;if(Math.hypot(vx,vy)<1.2)return;(function step(){vx*=0.92;vy*=0.92;if(Math.hypot(vx,vy)<0.45){momRaf=0;return;}var pl=sc2.scrollLeft,pt=sc2.scrollTop;sc2.scrollLeft+=vx;sc2.scrollTop+=vy;if(sc2.scrollLeft===pl&&sc2.scrollTop===pt){momRaf=0;return;}momRaf=requestAnimationFrame(step);})();return;}if(d.type==="pick-object"){
  var vw=Math.max(1,window.innerWidth),vh=Math.max(1,window.innerHeight);
  var obj=pickHoverEl(d.rx*vw,d.ry*vh);
  if(!obj){send({type:"picked-object",requestId:d.requestId});return;}
  var bounds=obj.getBoundingClientRect();
  var info=inspectViewportBox(bounds.left,bounds.top,bounds.right,bounds.bottom,obj);
  info.capture=snapshotArea(bounds.left,bounds.top,bounds.right,bounds.bottom);
  send(Object.assign({type:"picked-object",requestId:d.requestId,left:clamp01(bounds.left/vw),top:clamp01(bounds.top/vh),width:clamp01(bounds.width/vw),height:clamp01(bounds.height/vh)},info));
  return;
}if(d.type==="inspect-region"){try{var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var rx1=Number(d.left||0)*vw,ry1=Number(d.top||0)*vh,rx2=rx1+Number(d.width||0)*vw,ry2=ry1+Number(d.height||0)*vh;var info=inspectViewportBox(rx1,ry1,rx2,ry2,null);info.capture=snapshotArea(rx1,ry1,rx2,ry2);send(Object.assign({type:"region-info",requestId:d.requestId||""},info));}catch(e){send({type:"region-info",requestId:d.requestId||"",text:"",selectorHint:"",coordSpace:"viewport",anchorSelector:"",anchorTargets:[],anchorText:"",normRect:null,htmlHash:readHash(),htmlPageSig:computePageSig(),scrollRatio:0});}}});window.addEventListener("load",function(){send({type:"ready"});setTimeout(renderLiveMarkers,180);setTimeout(renderLiveMarkers,900);});send({type:"ready"});})();</script>\n`;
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
