import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  Agent as HttpAgent,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import net from "node:net";
import { readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isChineseLocale, toOnlyOfficeLang } from "../shared/i18n";
import type { EditorSettings } from "../shared/settings";
import {
  type DocBlock,
  type DocExt,
  getImageMimeType,
  getOnlyOfficeDocumentType,
  isEditableOoxmlExt,
} from "../shared/types";
import { computeBlockDiffs, parseOoxmlBuffer } from "./ooxml";
import * as store from "./store";
import { makeFileVersion } from "./workspace";

interface PageTokenEntry {
  pngPath: string;
  expiresAt: number;
}

interface HtmlPreviewSession {
  token: string;
  workspaceRoot: string;
  relPath: string;
  absPath: string;
  version: string;
  createdAt: number;
}

const ASSET_MIME_MAP: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  pdf: "application/pdf",
};

function getAssetContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, "");
  return ASSET_MIME_MAP[ext] ?? "application/octet-stream";
}

function buildHtmlSelectionBridgeScript(token: string): string {
  const safeToken = JSON.stringify(token);
  // Zero-interference HTML bridge: NEVER intercepts normal clicks, hovers, scrolling, or widget operations.
  // Only responds to explicit parent "inspect-region" queries when the user finishes drawing a marquee box.
  return `\n<script data-dde-bridge="1">(function(){var T=${safeToken};function send(p){try{if(window.parent&&window.parent!==window){window.parent.postMessage(Object.assign({source:"dark-doc-editor-oo",sessionToken:T},p),"*");}}catch(e){}}window.addEventListener("load",function(){send({type:"ready"});});window.addEventListener("message",function(ev){var d=ev.data;if(!d||d.source!=="dark-doc-editor-paseo"||d.type!=="inspect-region")return;try{var vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1);var vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);var rx1=Number(d.left||0)*vw,ry1=Number(d.top||0)*vh,rx2=rx1+Number(d.width||0)*vw,ry2=ry1+Number(d.height||0)*vh;var nodes=document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,th,figcaption,button,a,label,canvas,svg,img,section,article,div");var texts=[],sels=[],seenT={},seenS={};for(var i=0;i<nodes.length;i++){var el=nodes[i];if(!el||!el.getBoundingClientRect)continue;var tag=el.tagName?el.tagName.toLowerCase():"";if(tag==="script"||tag==="style"||tag==="noscript")continue;var cs=window.getComputedStyle?window.getComputedStyle(el):null;if(cs&&(cs.display==="none"||cs.visibility==="hidden"||parseFloat(cs.opacity)<0.05))continue;var r=el.getBoundingClientRect();if(r.width<2||r.height<2)continue;var ix=Math.min(r.right,rx2)-Math.max(r.left,rx1);var iy=Math.min(r.bottom,ry2)-Math.max(r.top,ry1);if(ix<=2||iy<=2)continue;var areaRatio=(ix*iy)/Math.max(1,Math.min(r.width*r.height,Math.max(1,(rx2-rx1)*(ry2-ry1))));if(areaRatio<0.15)continue;if(sels.length<6&&(el.id||el.className||tag==="svg"||tag==="canvas"||tag==="img"||/^h[1-6]$/.test(tag))){var cls=typeof el.className==="string"?el.className.trim().split(/\\s+/).filter(Boolean).slice(0,2).join("."):"";var desc=tag+(el.id?"#"+el.id:"")+(cls?"."+cls:"");if(desc&&!seenS[desc]){seenS[desc]=1;sels.push(desc);}}if(el.children.length===0||/^(h[1-6]|p|li|td|th|figcaption|button|a|label)$/.test(tag)){var t=String(el.innerText||el.textContent||"").replace(/\\s+/g," ").trim();if(t&&!seenT[t]&&texts.join(" ").length<600){seenT[t]=1;texts.push(t.slice(0,220));}}}send({type:"region-info",requestId:d.requestId||"",text:texts.join("\\n").slice(0,600),selectorHint:sels.join(", ").slice(0,300)});}catch(e){send({type:"region-info",requestId:d.requestId||"",text:"",selectorHint:""});}});send({type:"ready"});})();</script>\n`;
}

function injectHtmlBridge(html: string, token: string): string {
  const script = buildHtmlSelectionBridgeScript(token);
  const bodyClose = html.search(/<\/body\s*>/i);
  if (bodyClose >= 0) {
    return html.slice(0, bodyClose) + script + html.slice(bodyClose);
  }
  const htmlClose = html.search(/<\/html\s*>/i);
  if (htmlClose >= 0) {
    return html.slice(0, htmlClose) + script + html.slice(htmlClose);
  }
  return html + script;
}

interface OnlyOfficeSession {
  token: string;
  sessionKey: string;
  workspaceRoot: string;
  relPath: string;
  absPath: string;
  ext: string;
  fileName: string;
  darkTheme: boolean;
  darkPaper: boolean;
  lang: string;
  /** Exact disk version (size:mtimeMs) this sessionKey opened or last persisted cleanly. */
  diskVersion: string;
  /** Marked true once a newer sessionKey is created for the same file path. */
  superseded: boolean;
  /** Snapshot of blocks/comments when served to ONLYOFFICE (or after last clean save), used to detect unsaved user work on stale callbacks. */
  servedBlocks?: DocBlock[];
  servedCommentKeys?: Set<string>;
  createdAt: number;
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function signJwtHs256(payload: unknown, secret: string): string {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64Url(JSON.stringify(payload));
  const signature = base64Url(createHmac("sha256", secret).update(`${header}.${body}`).digest());
  return `${header}.${body}.${signature}`;
}

export function detectContainerHostIp(overrideHost?: string): string {
  if (overrideHost?.trim()) return overrideHost.trim();
  const nets = os.networkInterfaces();
  const docker0 = nets["docker0"];
  if (docker0) {
    const v4 = docker0.find((n) => n.family === "IPv4" && !n.internal);
    if (v4?.address) return v4.address;
  }
  for (const [iface, list] of Object.entries(nets)) {
    if (!list || iface.startsWith("br-") || iface === "Meta") continue;
    for (const n of list) {
      if (n.family === "IPv4" && !n.internal) return n.address;
    }
  }
  return "host.docker.internal";
}

/** Collect all candidate client-reachable origins (loopback, Tailscale, LAN) so both local and remote Paseo clients auto-connect. */
export function detectClientOrigins(port: number): string[] {
  const seen = new Set<string>();
  const add = (host: string) => {
    const origin = `http://${host}:${port}`;
    seen.add(origin);
  };
  add("127.0.0.1");

  const nets = os.networkInterfaces();
  // Prefer Tailscale first for remote clients
  const tailscale = nets["tailscale0"];
  if (tailscale) {
    for (const n of tailscale) {
      if (n.family === "IPv4" && !n.internal) add(n.address);
    }
  }
  // Then regular LAN interfaces (skip docker bridges and proxy TUNs)
  for (const [iface, list] of Object.entries(nets)) {
    if (!list) continue;
    if (
      iface === "lo" ||
      iface === "docker0" ||
      iface.startsWith("br-") ||
      iface.startsWith("veth") ||
      iface === "Meta" ||
      iface === "tailscale0"
    ) {
      continue;
    }
    for (const n of list) {
      if (n.family === "IPv4" && !n.internal && !n.address.startsWith("198.18.")) {
        add(n.address);
      }
    }
  }
  return [...seen];
}

async function readRequestBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("Request body too large");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const DEFAULT_BRIDGE_PORT = 18791;

let ooHealthCache: { base: string; at: number; result: { available: boolean; message: string } } | null = null;

export async function checkOnlyofficeHealth(onlyofficeUrl: string): Promise<{ available: boolean; message: string }> {
  const base = onlyofficeUrl.trim().replace(/\/+$/, "");
  if (!base) return { available: false, message: "ONLYOFFICE URL not configured" };
  const now = Date.now();
  if (ooHealthCache && ooHealthCache.base === base) {
    const ttl = ooHealthCache.result.available ? 8_000 : 1_500;
    if (now - ooHealthCache.at < ttl) return ooHealthCache.result;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`${base}/healthcheck`, { signal: ctrl.signal as never });
    clearTimeout(timer);
    if (!res.ok) {
      const result = { available: false, message: `HTTP ${res.status}` };
      ooHealthCache = { base, at: Date.now(), result };
      return result;
    }
    const text = (await res.text()).trim().toLowerCase();
    if (text === "true" || text === "ok") {
      const result = { available: true, message: "ONLYOFFICE Docs online" };
      ooHealthCache = { base, at: Date.now(), result };
      return result;
    }
    const result = { available: false, message: `healthcheck returned: ${text.slice(0, 60)}` };
    ooHealthCache = { base, at: Date.now(), result };
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const result = { available: false, message: `Unreachable (${msg})` };
    ooHealthCache = { base, at: Date.now(), result };
    return result;
  }
}

export async function triggerOnlyofficeForceSave(
  onlyofficeUrl: string,
  jwtSecret: string,
  sessionKey: string,
): Promise<{ ok: boolean; message: string }> {
  const base = onlyofficeUrl.trim().replace(/\/+$/, "");
  const payload: Record<string, unknown> = { c: "forcesave", key: sessionKey };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (jwtSecret.trim()) {
    const token = signJwtHs256({ payload }, jwtSecret.trim());
    payload.token = signJwtHs256(payload, jwtSecret.trim());
    headers["Authorization"] = `Bearer ${token}`;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${base}/coauthoring/CommandService.ashx`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal as never,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => ({}))) as { error?: number };
    if (data.error === 0) return { ok: true, message: "Force-save triggered" };
    if (data.error === 4) return { ok: true, message: "No unsaved changes in document" };
    return { ok: false, message: `CommandService error ${data.error ?? res.status}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export class LocalBridgeServer {
  private server: Server | null = null;
  private port = 0;
  private readonly bridgeId = randomBytes(8).toString("hex");
  private pageTokens = new Map<string, PageTokenEntry>();
  private pageTokenByPath = new Map<string, string>();
  private ooSessions = new Map<string, OnlyOfficeSession>();
  private htmlSessions = new Map<string, HtmlPreviewSession>();
  private ooEventStreams = new Map<string, Set<ServerResponse>>();
  private latestSessionKeyByPath = new Map<string, string>();
  private lastSavedByPath = new Map<string, { version: string; sessionKey: string; at: number }>();
  private fileSaveLocks = new Map<string, Promise<void>>();
  private getSettings: () => Promise<EditorSettings>;
  private preferredPort: number;
  private cachedSettings: { at: number; value: EditorSettings } | null = null;
  private readonly httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15_000 });
  private readonly httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15_000 });

  constructor(getSettings: () => Promise<EditorSettings>, preferredPort = 0) {
    this.getSettings = getSettings;
    this.preferredPort = preferredPort;
  }

  private async getCachedSettings(): Promise<EditorSettings> {
    const now = Date.now();
    if (this.cachedSettings && now - this.cachedSettings.at < 2000) {
      return this.cachedSettings.value;
    }
    const value = await this.getSettings();
    this.cachedSettings = { at: Date.now(), value };
    return value;
  }

  getBridgeId(): string {
    return this.bridgeId;
  }

  getLastOnlyOfficeSave(absPath: string): { version: string; sessionKey: string; at: number } | null {
    return this.lastSavedByPath.get(absPath) ?? null;
  }

  private async withFileLock<T>(absPath: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.fileSaveLocks.get(absPath) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.catch(() => {}).then(() => next);
    this.fileSaveLocks.set(absPath, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.fileSaveLocks.get(absPath) === chained) {
        this.fileSaveLocks.delete(absPath);
      }
    }
  }

  async ensureStarted(): Promise<number> {
    if (this.server && this.port > 0) return this.port;
    const createBridgeHttpServer = () => {
      const srv = createServer((req, res) => {
        void this.handleRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "application/json" });
          }
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        });
      });
      // Transparent WebSocket upgrade proxy to ONLYOFFICE Document Server
      srv.on("upgrade", (req, clientSocket, head) => {
        void this.handleUpgrade(req, clientSocket, head);
      });
      return srv;
    };

    const tryListen = (port: number) =>
      new Promise<{ srv: Server; port: number }>((resolve, reject) => {
        const srv = createBridgeHttpServer();
        const onErr = (err: Error) => {
          try {
            srv.close();
          } catch {
            // ignore
          }
          reject(err);
        };
        srv.once("error", onErr);
        srv.listen(port, "0.0.0.0", () => {
          srv.off("error", onErr);
          const addr = srv.address();
          if (addr && typeof addr === "object") {
            resolve({ srv, port: addr.port });
          } else {
            reject(new Error("Failed to bind local bridge port"));
          }
        });
      });

    let bound: { srv: Server; port: number };
    if (this.preferredPort > 0) {
      try {
        bound = await tryListen(this.preferredPort);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === "EADDRINUSE" || code === "EACCES") {
          bound = await tryListen(0);
        } else {
          throw err;
        }
      }
    } else {
      bound = await tryListen(0);
    }

    this.server = bound.srv;
    this.port = bound.port;
    return this.port;
  }

  getLocalOrigin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  getCandidateOrigins(): string[] {
    return this.port > 0 ? detectClientOrigins(this.port) : [];
  }

  getContainerOrigin(overrideHost?: string): string {
    const host = detectContainerHostIp(overrideHost);
    return `http://${host}:${this.port}`;
  }

  registerPageImage(pngPath: string): string {
    const existing = this.pageTokenByPath.get(pngPath);
    if (existing) {
      const entry = this.pageTokens.get(existing);
      if (entry) {
        entry.expiresAt = Date.now() + 6 * 3600_000;
        return `${this.getLocalOrigin()}/__dde__/page/${existing}`;
      }
    }
    const token = randomBytes(18).toString("hex");
    this.pageTokens.set(token, { pngPath, expiresAt: Date.now() + 6 * 3600_000 });
    this.pageTokenByPath.set(pngPath, token);
    if (this.pageTokens.size > 600) {
      const oldestKey = this.pageTokens.keys().next().value;
      if (oldestKey) {
        const old = this.pageTokens.get(oldestKey);
        this.pageTokens.delete(oldestKey);
        if (old) this.pageTokenByPath.delete(old.pngPath);
      }
    }
    return `${this.getLocalOrigin()}/__dde__/page/${token}`;
  }

  createOnlyOfficeSession(input: {
    workspaceRoot: string;
    relPath: string;
    absPath: string;
    ext: string;
    version: string;
    darkTheme: boolean;
    darkPaper: boolean;
    locale?: string;
  }): { editorUrl: string; editorPath: string; sessionKey: string } {
    const token = randomBytes(20).toString("hex");
    const sessionKey = createHash("sha256")
      .update(`${input.absPath}|${input.version}`)
      .digest("hex")
      .slice(0, 32);

    // Mark any older sessions for the same file with a different sessionKey as superseded
    // so delayed status=2 close callbacks from old sessions can never clobber newer disk edits.
    for (const prev of this.ooSessions.values()) {
      if (prev.absPath === input.absPath && prev.sessionKey !== sessionKey) {
        prev.superseded = true;
      }
    }
    this.latestSessionKeyByPath.set(input.absPath, sessionKey);

    this.ooSessions.set(token, {
      token,
      sessionKey,
      workspaceRoot: input.workspaceRoot,
      relPath: input.relPath,
      absPath: input.absPath,
      ext: input.ext,
      fileName: path.basename(input.absPath),
      darkTheme: input.darkTheme,
      darkPaper: input.darkPaper,
      lang: toOnlyOfficeLang(input.locale ?? "zh-CN"),
      diskVersion: input.version,
      superseded: false,
      createdAt: Date.now(),
    });

    if (this.ooSessions.size > 120) {
      const oldest = this.ooSessions.keys().next().value;
      if (oldest) this.ooSessions.delete(oldest);
    }

    const editorPath = `/__dde__/oo/editor/${token}`;
    return {
      editorUrl: `${this.getLocalOrigin()}${editorPath}`,
      editorPath,
      sessionKey,
    };
  }

  createHtmlPreviewSession(input: {
    workspaceRoot: string;
    relPath: string;
    absPath: string;
    version: string;
  }): { previewUrl: string; previewPath: string; token: string } {
    const token = randomBytes(20).toString("hex");
    this.htmlSessions.set(token, {
      token,
      workspaceRoot: input.workspaceRoot,
      relPath: input.relPath,
      absPath: input.absPath,
      version: input.version,
      createdAt: Date.now(),
    });
    if (this.htmlSessions.size > 120) {
      const oldest = this.htmlSessions.keys().next().value;
      if (oldest) this.htmlSessions.delete(oldest);
    }
    const encodedRel = input.relPath
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const previewPath = `/__dde__/html/${token}/${encodedRel}`;
    return {
      previewUrl: `${this.getLocalOrigin()}${previewPath}`,
      previewPath,
      token,
    };
  }

  async close(): Promise<void> {
    if (!this.server) return;
    for (const set of this.ooEventStreams.values()) {
      for (const stream of set) {
        try {
          stream.end();
        } catch {
          // ignore
        }
      }
    }
    this.ooEventStreams.clear();
    const srv = this.server;
    this.server = null;
    this.port = 0;
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url ?? "/";
    const parsedUrl = new URL(rawUrl, `http://127.0.0.1:${this.port}`);
    const pathname = parsedUrl.pathname;

    // Plugin-owned endpoints live under /__dde__/
    if (pathname.startsWith("/__dde__/")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === "/__dde__/ping") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, bridgeId: this.bridgeId }));
        return;
      }

      if (pathname.startsWith("/__dde__/page/")) {
        const token = pathname.slice("/__dde__/page/".length);
        const entry = this.pageTokens.get(token);
        if (!entry || entry.expiresAt < Date.now()) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const bytes = await readFile(entry.pngPath);
        const contentType = getImageMimeType(path.extname(entry.pngPath));
        res.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": "private, max-age=3600",
          "Content-Length": String(bytes.length),
        });
        res.end(bytes);
        return;
      }

      if (pathname.startsWith("/__dde__/html/")) {
        const rest = pathname.slice("/__dde__/html/".length);
        const slashIdx = rest.indexOf("/");
        const token = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
        const encodedRel = slashIdx >= 0 ? rest.slice(slashIdx + 1) : "";
        const session = this.htmlSessions.get(token);
        if (!session) {
          res.writeHead(404);
          res.end("HTML preview session not found");
          return;
        }
        try {
          const decodedRel = encodedRel
            ? encodedRel
                .split("/")
                .map((seg) => decodeURIComponent(seg))
                .join("/")
            : session.relPath;
          const realRoot = await realpath(session.workspaceRoot);
          const candidate = path.resolve(realRoot, decodedRel);
          if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
          }
          const realTarget = await realpath(candidate);
          if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
          }
          const rawBytes = await readFile(realTarget);
          const contentType = getAssetContentType(realTarget);
          if (realTarget === session.absPath) {
            const injected = Buffer.from(injectHtmlBridge(rawBytes.toString("utf8"), token), "utf8");
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Content-Length": String(injected.length),
            });
            res.end(injected);
          } else {
            res.writeHead(200, {
              "Content-Type": contentType,
              "Cache-Control": "private, max-age=60",
              "Content-Length": String(rawBytes.length),
            });
            res.end(rawBytes);
          }
        } catch {
          res.writeHead(404);
          res.end("Not found");
        }
        return;
      }

      if (pathname.startsWith("/__dde__/oo/file/")) {
        const token = pathname.slice("/__dde__/oo/file/".length);
        const session = this.ooSessions.get(token);
        if (!session) {
          res.writeHead(404);
          res.end("Session not found");
          return;
        }
        const [st, bytes] = await Promise.all([stat(session.absPath), readFile(session.absPath)]);
        const servedVer = makeFileVersion(st.size, st.mtimeMs);
        session.diskVersion = servedVer;
        if (isEditableOoxmlExt(session.ext)) {
          try {
            const parsed = await parseOoxmlBuffer(session.ext as DocExt, bytes);
            session.servedBlocks = parsed.blocks;
            session.servedCommentKeys = new Set(
              parsed.nativeComments.map((c) => `${c.author}|${c.text.trim()}`),
            );
          } catch {
            // Non-fatal
          }
        }
        console.log(`[dark-doc-editor] Serving file to ONLYOFFICE: ${session.fileName} (${bytes.length} bytes)`);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(session.fileName)}`,
          "Content-Length": String(bytes.length),
        });
        res.end(bytes);
        return;
      }

      if (pathname.startsWith("/__dde__/oo/callback/") && req.method === "POST") {
        const token = pathname.slice("/__dde__/oo/callback/".length);
        const session = this.ooSessions.get(token);
        if (!session) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: 0 }));
          return;
        }
        const rawBody = await readRequestBody(req);
        let body: { status?: number; url?: string } = {};
        try {
          body = JSON.parse(rawBody) as { status?: number; url?: string };
        } catch {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: 0 }));
          return;
        }
        console.log(`[dark-doc-editor] ONLYOFFICE callback: ${session.fileName} status=${body.status}`);
        if ((body.status === 2 || body.status === 6) && typeof body.url === "string" && body.url) {
          await this.persistOnlyOfficeSave(session, body.url, body.status);
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: 0 }));
        return;
      }

      if (pathname.startsWith("/__dde__/oo-plugin/")) {
        const rest = pathname.slice("/__dde__/oo-plugin/".length);
        const parts = rest.split("/").filter(Boolean);
        // Expected: /__dde__/oo-plugin/<sessionToken>/<asset>
        if (parts.length === 2) {
          const [token, asset] = parts as [string, string];
          if (asset === "config.json") {
            const body = JSON.stringify(this.buildOnlyOfficePluginConfig());
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(body);
            return;
          }
          if (asset === "index.html") {
            const html = this.buildOnlyOfficePluginHtml(token);
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            res.end(html);
            return;
          }
          if (asset === "code.js") {
            const js = this.buildOnlyOfficePluginCode(token);
            res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
            res.end(js);
            return;
          }
        }
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      if (pathname.startsWith("/__dde__/oo/events/")) {
        const token = pathname.slice("/__dde__/oo/events/".length);
        if (!this.ooSessions.has(token)) {
          res.writeHead(404);
          res.end("Session not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(": ok\n\n");
        let set = this.ooEventStreams.get(token);
        if (!set) {
          set = new Set();
          this.ooEventStreams.set(token, set);
        }
        set.add(res);
        req.on("close", () => {
          set?.delete(res);
          if (set && set.size === 0) this.ooEventStreams.delete(token);
        });
        return;
      }

      if (pathname.startsWith("/__dde__/oo/cmd/") && req.method === "POST") {
        const token = pathname.slice("/__dde__/oo/cmd/".length);
        if (!this.ooSessions.has(token)) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Session not found" }));
          return;
        }
        const rawBody = await readRequestBody(req, 512 * 1024);
        const streams = this.ooEventStreams.get(token);
        let delivered = 0;
        if (streams) {
          const payload = `data: ${rawBody.replace(/\r?\n/g, " ")}\n\n`;
          for (const s of streams) {
            try {
              s.write(payload);
              delivered += 1;
            } catch {
              streams.delete(s);
            }
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, delivered }));
        return;
      }

      if (pathname.startsWith("/__dde__/oo/editor/")) {
        const token = pathname.slice("/__dde__/oo/editor/".length);
        const session = this.ooSessions.get(token);
        if (!session) {
          const reqLang = (parsedUrl.searchParams.get("lang") ?? "").toLowerCase();
          res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            reqLang.startsWith("zh")
              ? "<h3>ONLYOFFICE 会话已过期，请点击顶栏刷新。</h3>"
              : "<h3>ONLYOFFICE session expired. Please click Refresh in the top bar.</h3>",
          );
          return;
        }
        const settings = await this.getSettings();
        const forwardedHost = req.headers.host || `127.0.0.1:${this.port}`;
        const requestOrigin = `http://${forwardedHost}`;
        const isMobile = parsedUrl.searchParams.get("type") === "mobile";
        const isCompact = parsedUrl.searchParams.get("compact") === "1";
        const forceEdit = parsedUrl.searchParams.get("mode") === "edit";
        const langOverride = parsedUrl.searchParams.get("lang");
        const html = this.buildOnlyOfficeHtml(session, settings, requestOrigin, {
          isMobile,
          isCompact,
          viewOnly: isMobile && !forceEdit,
          langOverride: langOverride ? toOnlyOfficeLang(langOverride) : undefined,
        });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
      return;
    }

    // All other paths are transparently reverse-proxied to ONLYOFFICE Document Server
    await this.proxyHttpToOnlyOffice(req, res);
  }

  private async proxyHttpToOnlyOffice(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const settings = await this.getCachedSettings();
    const targetBase = new URL(settings.onlyofficeUrl.trim() || "http://127.0.0.1:8088");
    const isHttps = targetBase.protocol === "https:";
    const reqFn = isHttps ? httpsRequest : httpRequest;

    const forwardedHost = req.headers.host || `127.0.0.1:${this.port}`;
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: targetBase.host,
      "x-forwarded-host": forwardedHost,
      "x-forwarded-proto": "http",
    };

    const proxyReq = reqFn(
      {
        hostname: targetBase.hostname,
        port: targetBase.port || (isHttps ? 443 : 80),
        method: req.method,
        path: req.url ?? "/",
        headers,
        agent: isHttps ? this.httpsAgent : this.httpAgent,
      },
      (proxyRes) => {
        const outHeaders: Record<string, string | string[] | undefined> = { ...proxyRes.headers };
        // Allow embedding inside Paseo iframe on any host/origin
        delete outHeaders["x-frame-options"];
        delete outHeaders["X-Frame-Options"];
        if (typeof outHeaders["content-security-policy"] === "string") {
          outHeaders["content-security-policy"] = outHeaders["content-security-policy"].replace(
            /frame-ancestors[^;]*;?/gi,
            "",
          );
        }
        res.writeHead(proxyRes.statusCode ?? 502, outHeaders);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end(`ONLYOFFICE upstream error: ${err.message}`);
    });

    req.pipe(proxyReq);
  }

  private async handleUpgrade(req: IncomingMessage, clientSocket: net.Socket | import("node:stream").Duplex, head: Buffer): Promise<void> {
    try {
      const settings = await this.getSettings();
      const targetBase = new URL(settings.onlyofficeUrl.trim() || "http://127.0.0.1:8088");
      const port = Number(targetBase.port) || (targetBase.protocol === "https:" ? 443 : 80);

      const upstream = net.connect(port, targetBase.hostname, () => {
        const forwardedHost = req.headers.host || `127.0.0.1:${this.port}`;
        const lines: string[] = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i]!;
          const lk = k.toLowerCase();
          const v = req.rawHeaders[i + 1] ?? "";
          if (lk === "host") {
            lines.push(`Host: ${targetBase.host}`);
          } else if (lk === "x-forwarded-host" || lk === "x-forwarded-proto") {
            continue;
          } else {
            lines.push(`${k}: ${v}`);
          }
        }
        lines.push(`X-Forwarded-Host: ${forwardedHost}`);
        lines.push("X-Forwarded-Proto: http");
        lines.push("", "");
        upstream.write(lines.join("\r\n"));
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });

      upstream.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => upstream.destroy());
    } catch {
      clientSocket.destroy();
    }
  }

  private async persistOnlyOfficeSave(
    session: OnlyOfficeSession,
    downloadUrl: string,
    status: number = 2,
  ): Promise<void> {
    const settings = await this.getSettings();
    // ONLYOFFICE may report a downloadUrl pointing to the proxy host (e.g. 100.64.0.10:<port>/cache/...);
    // rewrite back to direct local upstream if it points to our own bridge port to avoid hairpin issues.
    let fetchUrl = downloadUrl;
    try {
      const u = new URL(downloadUrl);
      if (Number(u.port) === this.port) {
        const ooBase = new URL(settings.onlyofficeUrl.trim() || "http://127.0.0.1:8088");
        u.protocol = ooBase.protocol;
        u.hostname = ooBase.hostname;
        u.port = ooBase.port;
        fetchUrl = u.toString();
      }
    } catch {
      // keep original
    }

    const res = await fetch(fetchUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch saved document from ONLYOFFICE: HTTP ${res.status}`);
    }
    const nextBytes = Buffer.from(await res.arrayBuffer());
    if (nextBytes.length === 0) return;

    await this.withFileLock(session.absPath, async () => {
      const stNow = await stat(session.absPath);
      const currentDiskVersion = makeFileVersion(stNow.size, stNow.mtimeMs);
      const latestKey = this.latestSessionKeyByPath.get(session.absPath);
      const isStaleDisk = currentDiskVersion !== session.diskVersion;
      const isSupersededKey =
        session.superseded || (latestKey !== undefined && latestKey !== session.sessionKey);

      // HARD GUARD: If the disk file was modified after this ONLYOFFICE session opened/saved
      // (or a newer sessionKey replaced it), NEVER overwrite the newer file on disk!
      // Instead, inspect whether this stale session had real unsaved user comments/edits and
      // preserve a conflict snapshot so neither the Agent's nor the user's work is ever lost.
      if (isStaleDisk || isSupersededKey) {
        let droppedComments: string[] = [];
        let hadTextChanges = false;
        if (isEditableOoxmlExt(session.ext)) {
          try {
            const [diskBytes, staleParsed] = await Promise.all([
              readFile(session.absPath),
              parseOoxmlBuffer(session.ext as DocExt, nextBytes),
            ]);
            const diskParsed = await parseOoxmlBuffer(session.ext as DocExt, diskBytes);
            const diskCommentKeys = new Set(
              diskParsed.nativeComments.map((c) => `${c.author}|${c.text.trim()}`),
            );
            droppedComments = staleParsed.nativeComments
              .filter((c) => {
                const key = `${c.author}|${c.text.trim()}`;
                if (!c.text.trim() || diskCommentKeys.has(key)) return false;
                return !session.servedCommentKeys || !session.servedCommentKeys.has(key);
              })
              .map((c) => c.text.trim());
            if (session.servedBlocks) {
              hadTextChanges =
                computeBlockDiffs(session.servedBlocks, staleParsed.blocks, "onlyoffice", Date.now()).length > 0;
            }
          } catch {
            // Fall through to safe snapshot if inspection fails
            hadTextChanges = true;
          }
        } else {
          hadTextChanges = true;
        }

        if (droppedComments.length > 0 || hadTextChanges) {
          const snapshotPath = await store
            .saveConflictSnapshot(session.workspaceRoot, session.absPath, session.relPath, nextBytes)
            .catch(() => "");
          await store
            .recordStaleConflict(session.workspaceRoot, session.relPath, {
              at: Date.now(),
              status,
              snapshotPath,
              droppedComments,
              hadTextChanges,
            })
            .catch(() => {});
          console.log(
            `[dark-doc-editor] Blocked stale ONLYOFFICE save (status=${status}) for ${session.relPath}: disk=${currentDiskVersion} !== session=${session.diskVersion}; preserved unsaved user work (comments=${droppedComments.length}, textChanged=${hadTextChanges}) at ${snapshotPath}`,
          );
        } else {
          console.log(
            `[dark-doc-editor] Blocked stale ONLYOFFICE save (status=${status}) for ${session.relPath}: disk=${currentDiskVersion} !== session=${session.diskVersion} (no unsaved user edits)`,
          );
        }
        return;
      }

      const prevState = await store.readDocState(session.workspaceRoot, session.relPath);
      let beforeBlocks = prevState.baselineBlocks;
      let diskCommentsSig: string | null = null;
      let parsedNext: Awaited<ReturnType<typeof parseOoxmlBuffer>> | null = null;
      if (isEditableOoxmlExt(session.ext)) {
        try {
          const oldBytes = await readFile(session.absPath);
          const diskParsed = await parseOoxmlBuffer(session.ext as DocExt, oldBytes);
          // ALWAYS diff against the file currently on disk right before this ONLYOFFICE save —
          // never against an older stale baselineBlocks, or external/Agent disk edits get falsely
          // attributed to ONLYOFFICE as pending user edits!
          beforeBlocks = diskParsed.blocks;
          diskCommentsSig = diskParsed.nativeComments
            .map((c) => `${c.id}:${c.resolved ? 1 : 0}:${c.text}`)
            .sort()
            .join("|");
          parsedNext = await parseOoxmlBuffer(session.ext as DocExt, nextBytes);
          const nextCommentsSig = parsedNext.nativeComments
            .map((c) => `${c.id}:${c.resolved ? 1 : 0}:${c.text}`)
            .sort()
            .join("|");
          const diskDiffs = computeBlockDiffs(diskParsed.blocks, parsedNext.blocks, "onlyoffice", Date.now());
          if (diskDiffs.length === 0 && diskCommentsSig === nextCommentsSig) {
            console.log(`[dark-doc-editor] Skipped no-op ONLYOFFICE save for ${session.relPath} (matches disk)`);
            return;
          }
        } catch {
          // Proceed with normal save if inspection fails
        }
      }

      if (settings.autoBackup) {
        await store.backupDocument(session.workspaceRoot, session.absPath, session.relPath).catch(() => {});
      }

      await store.atomicWriteFile(session.absPath, nextBytes);
      const st = await stat(session.absPath);
      const newVersion = makeFileVersion(st.size, st.mtimeMs);

      // Advance diskVersion for this session (and any sibling tab sharing the exact same sessionKey)
      // and record that this disk write came from ONLYOFFICE so the frontend won't self-reload.
      const nextCommentKeys = parsedNext
        ? new Set(parsedNext.nativeComments.map((c) => `${c.author}|${c.text.trim()}`))
        : undefined;
      for (const s of this.ooSessions.values()) {
        if (!s.superseded && s.absPath === session.absPath && s.sessionKey === session.sessionKey) {
          s.diskVersion = newVersion;
          if (parsedNext) s.servedBlocks = parsedNext.blocks;
          if (nextCommentKeys) s.servedCommentKeys = nextCommentKeys;
        }
      }
      this.lastSavedByPath.set(session.absPath, {
        version: newVersion,
        sessionKey: session.sessionKey,
        at: Date.now(),
      });

      if (isEditableOoxmlExt(session.ext)) {
        try {
          const parsed = parsedNext ?? (await parseOoxmlBuffer(session.ext as DocExt, nextBytes));
          const diffs = computeBlockDiffs(beforeBlocks, parsed.blocks, "onlyoffice", Date.now());
          if (diffs.length > 0) {
            await store.appendUserEdits(session.workspaceRoot, session.relPath, diffs, newVersion, parsed.blocks);
          } else {
            await store.updateBaseline(session.workspaceRoot, session.relPath, newVersion, parsed.blocks, undefined, null);
          }
        } catch {
          // Non-fatal
        }
      }
    });
  }

  private static readonly OO_PLUGIN_GUID = "asc.{D4E2A910-7B3F-4E88-9C51-DA8C0DE71222}";

  private buildOnlyOfficePluginConfig() {
    return {
      name: "Paseo Anchor Sync",
      guid: LocalBridgeServer.OO_PLUGIN_GUID,
      baseUrl: "",
      minVersion: "7.0.0",
      version: "1.0.0",
      variations: [
        {
          description: "Locate paragraph or slide text and send targeted edit to Paseo agent session",
          url: "index.html",
          icons: [],
          isViewer: true,
          editors: ["word", "slide"],
          isVisual: false,
          isSystem: true,
          type: "system",
          isModal: false,
          isInsideMode: false,
          initDataType: "none",
          initData: "",
          events: ["onContextMenuShow", "onContextMenuClick", "onClick", "onExternalMouseUp"],
        },
      ],
    };
  }

  private buildOnlyOfficePluginHtml(sessionToken: string): string {
    const safeToken = JSON.stringify(sessionToken);
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Paseo Bridge Plugin</title>
<script type="text/javascript" src="/sdkjs-plugins/pluginBase.js"></script>
<script type="text/javascript">window.__DDE_SESSION_TOKEN__ = ${safeToken};</script>
<script type="text/javascript" src="./code.js"></script>
</head>
<body></body>
</html>`;
  }

  private buildOnlyOfficePluginCode(sessionToken: string): string {
    const channelName = JSON.stringify(`dde-oo-bridge:${sessionToken}`);
    const tokenJson = JSON.stringify(sessionToken);
    return `(function(window, undefined) {
  var CHANNEL_NAME = ${channelName};
  var SESSION_TOKEN = ${tokenJson};
  var bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null;

  function emitToHost(payload) {
    var msg = Object.assign({ source: "dark-doc-editor-oo-plugin", sessionToken: SESSION_TOKEN }, payload);
    if (bc) {
      try {
        bc.postMessage(msg);
        return;
      } catch (_) {}
    }
    try {
      if (window.parent && window.parent.parent && window.parent.parent !== window) {
        window.parent.parent.postMessage(msg, window.location.origin);
      }
    } catch (_) {}
  }

  function readParagraphAndNeighbors(done) {
    try {
      window.Asc.plugin.callCommand(function() {
        var res = { paragraphText: "", prevText: "", nextText: "" };
        try {
          if (typeof Api !== "undefined" && typeof Api.GetDocument === "function") {
          var doc = Api.GetDocument();
          var cur = null;
          if (doc && typeof doc.GetCurrentParagraph === "function") {
            cur = doc.GetCurrentParagraph();
          }
          if (cur && typeof cur.GetText === "function") {
            res.paragraphText = cur.GetText() || "";
          }
          if ((!res.paragraphText || !res.paragraphText.trim()) && doc && typeof doc.GetRangeBySelect === "function") {
            var rng = doc.GetRangeBySelect();
            if (rng && typeof rng.GetText === "function") {
              res.paragraphText = rng.GetText() || "";
            }
          }
          if (doc && typeof doc.GetAllParagraphs === "function" && res.paragraphText) {
            var all = doc.GetAllParagraphs() || [];
            var target = res.paragraphText.replace(/\\s+/g, "");
            var hitIdx = -1;
            if (cur && typeof cur.GetInternalId === "function") {
              var curId = cur.GetInternalId();
              for (var i = 0; i < all.length; i++) {
                if (all[i] && typeof all[i].GetInternalId === "function" && all[i].GetInternalId() === curId) {
                  hitIdx = i;
                  break;
                }
              }
            }
            if (hitIdx < 0 && target) {
              for (var j = 0; j < all.length; j++) {
                var t = (all[j] && typeof all[j].GetText === "function" ? all[j].GetText() : "") || "";
                if (t.replace(/\\s+/g, "") === target) {
                  hitIdx = j;
                  break;
                }
              }
            }
            if (hitIdx >= 0) {
              for (var p = hitIdx - 1; p >= 0; p--) {
                var pt = ((all[p] && all[p].GetText ? all[p].GetText() : "") || "").trim();
                if (pt) { res.prevText = pt.slice(0, 300); break; }
              }
              for (var n = hitIdx + 1; n < all.length; n++) {
                var nt = ((all[n] && all[n].GetText ? all[n].GetText() : "") || "").trim();
                if (nt) { res.nextText = nt.slice(0, 300); break; }
              }
            }
          }
          } else if (typeof Api !== "undefined" && typeof Api.GetPresentation === "function") {
            var pres = Api.GetPresentation();
            var slide = pres && typeof pres.GetCurrentSlide === "function" ? pres.GetCurrentSlide() : null;
            if (slide && typeof slide.GetAllShapes === "function") {
              var shapes = slide.GetAllShapes() || [];
              var slideTexts = [];
              for (var si = 0; si < shapes.length; si++) {
                var sh = shapes[si];
                var dc = sh && typeof sh.GetDocContent === "function" ? sh.GetDocContent() : null;
                if (!dc || typeof dc.GetElementsCount !== "function") continue;
                var ec = dc.GetElementsCount();
                for (var ei = 0; ei < ec; ei++) {
                  var elObj = dc.GetElement(ei);
                  var et = (elObj && typeof elObj.GetText === "function" ? elObj.GetText() : "") || "";
                  if (et.trim()) slideTexts.push(et.trim());
                }
              }
              if (slideTexts.length > 0 && !res.paragraphText) {
                res.paragraphText = slideTexts[0];
                if (slideTexts.length > 1) res.nextText = slideTexts[1].slice(0, 300);
              }
            }
          }
        } catch (_) {}
        return res;
      }, false, true, function(info) {
        done({
          paragraphText: (info && typeof info.paragraphText === "string") ? info.paragraphText.trim() : "",
          prevText: (info && typeof info.prevText === "string") ? info.prevText : "",
          nextText: (info && typeof info.nextText === "string") ? info.nextText : ""
        });
      });
    } catch (_) {
      done({ paragraphText: "", prevText: "", nextText: "" });
    }
  }

  function captureCurrentParagraph(trigger) {
    try {
      window.Asc.plugin.executeMethod("GetSelectedText", [{ Numbering: false, Math: false }], function(selectedText) {
        var sel = typeof selectedText === "string" ? selectedText.trim() : "";
        readParagraphAndNeighbors(function(info) {
          emitToHost({
            type: "paragraph-picked",
            trigger: trigger || "menu",
            selectedText: sel,
            paragraphText: info.paragraphText || sel,
            prevText: info.prevText,
            nextText: info.nextText
          });
        });
      });
    } catch (err) {
      emitToHost({ type: "plugin-error", message: String(err && err.message ? err.message : err) });
    }
  }

  var syncTimer = null;
  var pendingFromClick = false;
  var lastEmittedSel = "";

  function scheduleSelectionSync(fromClick) {
    // Do NOT auto-hijack casual clicks/shape selections in PowerPoint slide mode; slides use explicit box selection.
    if (window.Asc && window.Asc.plugin && window.Asc.plugin.info && window.Asc.plugin.info.editorType === "slide") {
      return;
    }
    if (fromClick) pendingFromClick = true;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function() {
      syncTimer = null;
      var wasClick = pendingFromClick;
      pendingFromClick = false;
      try {
        window.Asc.plugin.executeMethod("GetSelectedText", [{ Numbering: false, Math: false }], function(selectedText) {
          var sel = typeof selectedText === "string" ? selectedText.trim() : "";
          if (sel) {
            if (!wasClick && sel === lastEmittedSel) return;
            lastEmittedSel = sel;
            readParagraphAndNeighbors(function(info) {
              emitToHost({
                type: "selection-sync",
                trigger: "selection",
                selectedText: sel,
                paragraphText: info.paragraphText || sel,
                prevText: info.prevText,
                nextText: info.nextText
              });
            });
            return;
          }
          if (!wasClick) return;
          lastEmittedSel = "";
          readParagraphAndNeighbors(function(info) {
            if (!info.paragraphText) return;
            emitToHost({
              type: "selection-sync",
              trigger: "click",
              selectedText: "",
              paragraphText: info.paragraphText,
              prevText: info.prevText,
              nextText: info.nextText
            });
          });
        });
      } catch (_) {}
    }, 180);
  }

  function locateBySnippets(snippets, blockId, idx) {
    var i = idx || 0;
    if (!Array.isArray(snippets) || i >= snippets.length) {
      emitToHost({ type: "locate-result", blockId: blockId || null, found: false });
      return;
    }
    var q = String(snippets[i] || "").trim();
    if (!q) {
      locateBySnippets(snippets, blockId, i + 1);
      return;
    }
    try {
      window.Asc.plugin.executeMethod("SearchNext", [{ searchString: q, matchCase: false }, true], function(found) {
        if (found) {
          emitToHost({ type: "locate-result", blockId: blockId || null, found: true, matchedSnippet: q });
        } else {
          locateBySnippets(snippets, blockId, i + 1);
        }
      });
    } catch (err) {
      emitToHost({ type: "locate-result", blockId: blockId || null, found: false, error: String(err) });
    }
  }

  function applyInPlacePatches(patches, version) {
    if (!Array.isArray(patches) || patches.length === 0) {
      emitToHost({ type: "patch-result", ok: false, version: version || "", reason: "empty" });
      return;
    }
    try {
      window.Asc.scope = { patches: patches, version: version || "" };
      window.Asc.plugin.callCommand(function() {
        var list = (Asc.scope && Asc.scope.patches) || [];
        var ver = (Asc.scope && Asc.scope.version) || "";
        function norm(s) {
          return String(s || "")
            .replace(/[\\u200B-\\u200D\\uFEFF\\u00A0\\s]+/g, "")
            .replace(/[“”"'‘’\`]/g, "")
            .replace(/[（(]/g, "(")
            .replace(/[）)]/g, ")")
            .replace(/[，,]/g, ",")
            .replace(/[。．.]/g, ".")
            .replace(/[：:]/g, ":")
            .replace(/[；;]/g, ";")
            .toLowerCase();
        }
        try {
          if (typeof Api === "undefined" || typeof Api.GetDocument !== "function") {
            return { ok: false, version: ver, reason: "slide-reload" };
          }
          var doc = Api.GetDocument();
          if (!doc || typeof doc.GetAllParagraphs !== "function") {
            return { ok: false, version: ver, reason: "no-api" };
          }
          var allParas = doc.GetAllParagraphs() || [];
          var normTexts = [];
          for (var i = 0; i < allParas.length; i++) {
            var raw = (allParas[i] && typeof allParas[i].GetText === "function" ? allParas[i].GetText() : "") || "";
            normTexts.push(norm(raw));
          }
          function prevNonEmpty(idx) {
            for (var p = idx - 1; p >= 0; p--) {
              if (normTexts[p]) return normTexts[p];
            }
            return "";
          }
          function nextNonEmpty(idx) {
            for (var n = idx + 1; n < normTexts.length; n++) {
              if (normTexts[n]) return normTexts[n];
            }
            return "";
          }

          var plan = [];
          var usedIdx = {};
          for (var k = 0; k < list.length; k++) {
            var item = list[k];
            var targetNorm = norm(item.before);
            if (!targetNorm) return { ok: false, version: ver, reason: "empty-before" };
            var cands = [];
            for (var j = 0; j < normTexts.length; j++) {
              if (!usedIdx[j] && normTexts[j] === targetNorm) cands.push(j);
            }
            if (cands.length === 0) {
              return { ok: false, version: ver, reason: "not-found", blockId: item.blockId || null };
            }
            var chosen = cands[0];
            if (cands.length > 1) {
              var wantPrev = norm(item.prevText);
              var wantNext = norm(item.nextText);
              var bestScore = -1;
              var ties = 0;
              for (var c = 0; c < cands.length; c++) {
                var idx = cands[c];
                var score = 0;
                var pn = prevNonEmpty(idx);
                var nn = nextNonEmpty(idx);
                if (wantPrev && pn && (pn === wantPrev || pn.indexOf(wantPrev) >= 0 || wantPrev.indexOf(pn) >= 0)) score += 2;
                if (wantNext && nn && (nn === wantNext || nn.indexOf(wantNext) >= 0 || wantNext.indexOf(nn) >= 0)) score += 2;
                if (score > bestScore) { bestScore = score; chosen = idx; ties = 1; }
                else if (score === bestScore) { ties += 1; }
              }
              if (ties > 1) {
                return { ok: false, version: ver, reason: "ambiguous", blockId: item.blockId || null };
              }
            }
            var para = allParas[chosen];
            var elCount = typeof para.GetElementsCount === "function" ? para.GetElementsCount() : 0;
            var savedPr = null;
            for (var e = 0; e < elCount; e++) {
              var elObj = para.GetElement(e);
              var ct = elObj && typeof elObj.GetClassType === "function" ? elObj.GetClassType() : "";
              if (ct && ct !== "run") {
                return { ok: false, version: ver, reason: "complex-element:" + ct, blockId: item.blockId || null };
              }
              if (!savedPr && ct === "run" && elObj && typeof elObj.GetText === "function" && elObj.GetText()) {
                if (typeof elObj.GetTextPr === "function") savedPr = elObj.GetTextPr();
              }
            }
            usedIdx[chosen] = true;
            plan.push({ para: para, after: String(item.after || ""), savedPr: savedPr });
          }

          for (var m = 0; m < plan.length; m++) {
            var step = plan[m];
            var nr = Api.CreateRun();
            if (step.savedPr && typeof nr.SetTextPr === "function") {
              nr.SetTextPr(step.savedPr);
            }
            var lines = step.after.split(/\\r?\\n/);
            for (var li = 0; li < lines.length; li++) {
              if (li > 0 && typeof nr.AddLineBreak === "function") nr.AddLineBreak();
              if (lines[li]) nr.AddText(lines[li]);
            }
            step.para.RemoveAllElements();
            step.para.AddElement(nr);
          }
          return { ok: true, version: ver, appliedCount: plan.length };
        } catch (err) {
          return { ok: false, version: ver, reason: String(err && err.message ? err.message : err) };
        }
      }, false, true, function(res) {
        emitToHost({
          type: "patch-result",
          ok: Boolean(res && res.ok),
          version: (res && res.version) || version || "",
          appliedCount: (res && res.appliedCount) || 0,
          reason: (res && res.reason) || ""
        });
      });
    } catch (err) {
      emitToHost({ type: "patch-result", ok: false, version: version || "", reason: String(err) });
    }
  }

  function handleHostCommand(msg) {
    if (!msg || msg.source !== "dark-doc-editor-host" || msg.sessionToken !== SESSION_TOKEN) return;
    if (msg.type === "capture-selection") {
      captureCurrentParagraph("toolbar");
    } else if (msg.type === "locate-text") {
      locateBySnippets(msg.snippets || [], msg.blockId || null, 0);
    } else if (msg.type === "apply-patches") {
      applyInPlacePatches(msg.patches || [], msg.version || "");
    } else if (msg.type === "ping-plugin") {
      emitToHost({ type: "plugin-ready" });
    }
  }

  if (bc) {
    bc.onmessage = function(ev) {
      handleHostCommand(ev && ev.data);
    };
  }
  window.addEventListener("message", function(ev) {
    handleHostCommand(ev && ev.data);
  });

  window.Asc.plugin.init = function() {
    emitToHost({ type: "plugin-ready" });
  };

  window.Asc.plugin.button = function() {};

  window.Asc.plugin.onExternalMouseUp = function() {
    scheduleSelectionSync(false);
  };

  window.Asc.plugin.attachEvent("onClick", function() {
    scheduleSelectionSync(true);
  });

  window.Asc.plugin.attachEvent("onContextMenuShow", function(options) {
    var t = options && options.type;
    var items = [];
    if (t === "Selection" || t === "Target" || t === "Table" || t === "Shape" || !t) {
      items.push({
        id: "dde_send_paragraph",
        text: {
          en: "Select Paragraph for Paseo Composer",
          zh: "选中此段到右下角对话框",
          "zh-TW": "選取此段至右下角對話框",
          ja: "この段落を Paseo 入力欄へ送る",
          ko: "이 문단을 Paseo 입력창으로 보내기"
        }
      });
    }
    try {
      window.Asc.plugin.executeMethod("AddContextMenuItem", [{
        guid: window.Asc.plugin.guid,
        items: items
      }]);
    } catch (_) {}
  });

  window.Asc.plugin.attachContextMenuClickEvent("dde_send_paragraph", function() {
    captureCurrentParagraph("context-menu");
  });
})(window, undefined);
`;
  }

  private buildOnlyOfficeHtml(
    session: OnlyOfficeSession,
    settings: EditorSettings,
    requestOrigin?: string,
    opts: { isMobile?: boolean; isCompact?: boolean; viewOnly?: boolean; langOverride?: string } = {},
  ): string {
    const isMobile = Boolean(opts.isMobile);
    const isCompact = Boolean(opts.isCompact);
    const viewOnly = Boolean(opts.viewOnly);
    const resolvedLang =
      opts.langOverride ||
      (settings.uiLanguage && settings.uiLanguage !== "auto"
        ? toOnlyOfficeLang(settings.uiLanguage)
        : session.lang || "en");
    const containerOrigin = this.getContainerOrigin(settings.onlyofficeHostForContainer);
    const fileUrl = `${containerOrigin}/__dde__/oo/file/${session.token}`;
    const callbackUrl = `${containerOrigin}/__dde__/oo/callback/${session.token}`;
    const pluginOrigin = requestOrigin || this.getLocalOrigin();
    const pluginConfigUrl = `${pluginOrigin}/__dde__/oo-plugin/${session.token}/config.json`;

    const docConfig: Record<string, unknown> = {
      // ONLYOFFICE Community Edition blocks `type: "mobile"` editing with a commercial license prompt;
      // mobile browsers launch with `?compact=1` which keeps `type: "desktop"` + compact toolbar for free editing.
      type: isMobile ? "mobile" : "desktop",
      documentType: getOnlyOfficeDocumentType(session.ext),
      document: {
        fileType: session.ext,
        key: session.sessionKey,
        title: session.fileName,
        url: fileUrl,
        permissions: {
          edit: !viewOnly,
          comment: true,
          review: !viewOnly,
          download: true,
          print: true,
        },
      },
      editorConfig: {
        mode: viewOnly ? "view" : "edit",
        lang: resolvedLang,
        callbackUrl,
        user: {
          id:
            `paseo-${(settings.onlyofficeUserName.trim() || "Reviewer").toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`.replace(
              /-+$/,
              "",
            ) || "paseo-user",
          name: settings.onlyofficeUserName.trim() || "Reviewer",
        },
        plugins: {
          autostart: [LocalBridgeServer.OO_PLUGIN_GUID],
          pluginsData: [pluginConfigUrl],
        },
        customization: {
          autosave: true,
          forcesave: true,
          comments: true,
          compactHeader: true,
          compactToolbar: isCompact,
          hideRulers: isCompact,
          ...(isCompact ? { leftMenu: false, rightMenu: false } : {}),
          uiTheme: session.darkTheme ? "theme-contrast-dark" : "theme-light",
          review: {
            reviewDisplay: "simple",
            trackChanges: false,
            showReviewChanges: false,
          },
          features: {
            spellcheck: {
              mode: false,
            },
          },
          help: false,
          chat: false,
        },
      },
    };

    if (settings.onlyofficeJwtSecret.trim()) {
      docConfig.token = signJwtHs256(docConfig, settings.onlyofficeJwtSecret.trim());
    }

    const darkPaperCss = session.darkPaper
      ? `body.dark-paper #placeholder iframe { filter: invert(0.88) hue-rotate(180deg); }`
      : "";

    const bgColor = session.darkTheme ? "#14161a" : "#f5f6f8";
    const fgColor = session.darkTheme ? "#e5e7eb" : "#1f2937";
    const configJson = JSON.stringify(docConfig);
    const tokenJson = JSON.stringify(session.token);

    // Load api.js via same-origin relative path so local (127.0.0.1), Tailscale, and LAN clients all work seamlessly!
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${session.fileName} · Dark Doc Editor</title>
<style>
  html, body, #placeholder { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: ${bgColor}; color: ${fgColor}; font-family: system-ui, -apple-system, sans-serif; }
  #err { display: none; padding: 24px; line-height: 1.6; }
  #err code { background: rgba(127,127,127,0.16); padding: 2px 6px; border-radius: 4px; }
  ${darkPaperCss}
</style>
<script src="/web-apps/apps/api/documents/api.js" onerror="window.__ooLoadFailed=true"></script>
</head>
<body class="${session.darkPaper ? "dark-paper" : ""}">
  <div id="placeholder"></div>
  <div id="err"></div>
  <script>
    (function() {
      var SESSION_TOKEN = ${tokenJson};
      var CHANNEL_NAME = "dde-oo-bridge:" + SESSION_TOKEN;
      var bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null;

      function emitHost(payload) {
        try { window.parent.postMessage(payload, "*"); } catch (_) {}
        try {
          if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === "function") {
            window.ReactNativeWebView.postMessage(JSON.stringify(payload));
          }
        } catch (_) {}
      }

      function forwardToParent(msg) {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "plugin-ready") {
          emitHost({ source: "dark-doc-editor-oo", sessionToken: SESSION_TOKEN, type: "plugin-ready" });
        } else if (msg.type === "paragraph-picked" || msg.type === "selection-sync") {
          emitHost({
            source: "dark-doc-editor-oo",
            sessionToken: SESSION_TOKEN,
            type: msg.type,
            trigger: msg.trigger || "menu",
            selectedText: msg.selectedText || "",
            paragraphText: msg.paragraphText || "",
            prevText: msg.prevText || "",
            nextText: msg.nextText || ""
          });
        } else if (msg.type === "locate-result") {
          emitHost({
            source: "dark-doc-editor-oo",
            sessionToken: SESSION_TOKEN,
            type: "locate-result",
            blockId: msg.blockId || null,
            found: Boolean(msg.found),
            matchedSnippet: msg.matchedSnippet || ""
          });
        } else if (msg.type === "patch-result") {
          emitHost({
            source: "dark-doc-editor-oo",
            sessionToken: SESSION_TOKEN,
            type: "patch-result",
            ok: Boolean(msg.ok),
            version: msg.version || "",
            appliedCount: msg.appliedCount || 0,
            reason: msg.reason || ""
          });
        } else if (msg.type === "plugin-error") {
          emitHost({ source: "dark-doc-editor-oo", sessionToken: SESSION_TOKEN, type: "error", message: msg.message || "" });
        }
      }

      window.__ddeDispatchCommand = function(data) {
        if (!data || typeof data !== "object") return;
        var cmd = Object.assign({}, data, { source: "dark-doc-editor-host", sessionToken: SESSION_TOKEN });
        try { if (bc) bc.postMessage(cmd); } catch (_) {}
      };

      // Same-origin SSE channel so native mobile RNCWebView can dispatch commands without injectJavaScript
      if (typeof EventSource !== "undefined") {
        try {
          var es = new EventSource("/__dde__/oo/events/" + SESSION_TOKEN);
          es.onmessage = function(ev) {
            try {
              var parsed = JSON.parse(ev.data);
              window.__ddeDispatchCommand(parsed);
            } catch (_) {}
          };
        } catch (_) {}
      }

      if (bc) {
        bc.onmessage = function(ev) {
          var data = ev && ev.data;
          if (data && data.source === "dark-doc-editor-oo-plugin" && data.sessionToken === SESSION_TOKEN) {
            forwardToParent(data);
          }
        };
      }

      window.addEventListener("message", function(ev) {
        var data = ev && ev.data;
        if (!data || typeof data !== "object") return;
        if (data.source === "dark-doc-editor-oo-plugin" && data.sessionToken === SESSION_TOKEN) {
          forwardToParent(data);
          return;
        }
        if (data.source === "dark-doc-editor-paseo") {
          window.__ddeDispatchCommand(data);
        }
      });

      function showError(msg) {
        var el = document.getElementById("err");
        document.getElementById("placeholder").style.display = "none";
        el.style.display = "block";
        el.innerHTML = ${JSON.stringify(
          isChineseLocale(resolvedLang)
            ? "<h3>无法加载 ONLYOFFICE Document Server</h3><p>"
            : "<h3>Unable to load ONLYOFFICE Document Server</h3><p>",
        )} + msg + ${JSON.stringify(
          isChineseLocale(resolvedLang)
            ? "</p><p>可切换至 <b>Canvas 审阅改字</b> 视图立即继续查看、标记与无损改字。</p>"
            : "</p><p>Switch to <b>Canvas Review</b> mode to continue viewing, annotating, and losslessly editing right away.</p>",
        )};
        emitHost({ source: "dark-doc-editor-oo", sessionToken: SESSION_TOKEN, type: "error", message: msg });
      }
      if (window.__ooLoadFailed || typeof DocsAPI === "undefined") {
        showError(${JSON.stringify(
          isChineseLocale(resolvedLang)
            ? "未能加载 ONLYOFFICE 编辑器脚本（<code>/web-apps/apps/api/documents/api.js</code>）。"
            : "Failed to load ONLYOFFICE editor script (<code>/web-apps/apps/api/documents/api.js</code>).",
        )});
        return;
      }
      var config = ${configJson};
      config.events = {
        onAppReady: function() {
          emitHost({ source: "dark-doc-editor-oo", sessionToken: SESSION_TOKEN, type: "ready" });
          if (bc) {
            try { bc.postMessage({ source: "dark-doc-editor-host", sessionToken: SESSION_TOKEN, type: "ping-plugin" }); } catch (_) {}
          }
        },
        onDocumentStateChange: function(event) {
          emitHost({ source: "dark-doc-editor-oo", sessionToken: SESSION_TOKEN, type: "dirty", dirty: Boolean(event && event.data) });
        },
        onError: function(event) {
          var detail = event && event.data ? JSON.stringify(event.data) : "Unknown error";
          emitHost({ source: "dark-doc-editor-oo", sessionToken: SESSION_TOKEN, type: "error", message: detail });
        }
      };
      try {
        new DocsAPI.DocEditor("placeholder", config);
      } catch (e) {
        showError(e && e.message ? e.message : String(e));
      }
    })();
  </script>
</body>
</html>`;
  }
}
