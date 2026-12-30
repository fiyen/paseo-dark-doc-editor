import { withFileLock } from "./office-sync";
import { persistNoteFiles } from "./note-files";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Annotation, AnnotationStatus, DocBlock, LastAgentPatch, UserEditRecord } from "../shared/types";

export const STATE_DIR_NAME = ".paseo-doc-editor";

export interface NativeCommentResolution {
  resolved: boolean;
  resolution?: string;
  resolvedAt?: number;
}

export interface StaleConflictNotice {
  at: number;
  status: number;
  snapshotPath: string;
  droppedComments: string[];
  hadTextChanges: boolean;
}

export interface DocSidecarState {
  relPath: string;
  nextNumber: number;
  sentComments?: Record<string, string>;
  annotations: Annotation[];
  nativeCommentResolutions: Record<string, NativeCommentResolution>;
  initialNativeCommentIds?: string[];
  userEdits: UserEditRecord[];
  baselineVersion: string | null;
  baselineBlocks: DocBlock[];
  lastAgentPatch?: LastAgentPatch | null;
  lastStaleConflict?: StaleConflictNotice | null;
}

function defaultState(relPath: string): DocSidecarState {
  return {
    relPath,
    nextNumber: 1,
    annotations: [],
    nativeCommentResolutions: {},
    userEdits: [],
    baselineVersion: null,
    baselineBlocks: [],
    lastStaleConflict: null,
  };
}

export function docKey(relPath: string): string {
  return createHash("sha1").update(relPath).digest("hex").slice(0, 16);
}

export async function ensureStateDir(root: string): Promise<string> {
  const dir = path.join(root, STATE_DIR_NAME);
  await mkdir(dir, { recursive: true });
  const gitignorePath = path.join(dir, ".gitignore");
  try {
    await readFile(gitignorePath, "utf8");
  } catch {
    await writeFile(gitignorePath, "*\n", "utf8").catch(() => {});
  }
  return dir;
}

function stateFilePath(root: string, relPath: string): string {
  return path.join(root, STATE_DIR_NAME, "docs", docKey(relPath), "state.json");
}

export async function readDocState(root: string, relPath: string): Promise<DocSidecarState> {
  const file = stateFilePath(root, relPath);
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as Partial<DocSidecarState>;
    return {
      relPath,
      nextNumber: typeof parsed.nextNumber === "number" && parsed.nextNumber >= 1 ? parsed.nextNumber : 1,
      sentComments: parsed.sentComments ?? {},
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      nativeCommentResolutions: parsed.nativeCommentResolutions ?? {},
      ...(Array.isArray(parsed.initialNativeCommentIds)
        ? { initialNativeCommentIds: parsed.initialNativeCommentIds }
        : {}),
      userEdits: Array.isArray(parsed.userEdits) ? parsed.userEdits : [],
      baselineVersion: typeof parsed.baselineVersion === "string" ? parsed.baselineVersion : null,
      baselineBlocks: Array.isArray(parsed.baselineBlocks) ? parsed.baselineBlocks : [],
      lastAgentPatch: parsed.lastAgentPatch ?? null,
      lastStaleConflict: parsed.lastStaleConflict ?? null,
    };
  } catch {
    return defaultState(relPath);
  }
}

export async function writeDocState(root: string, relPath: string, state: DocSidecarState): Promise<void> {
  await ensureStateDir(root);
  const file = stateFilePath(root, relPath);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
  await rename(tmp, file);
}

export async function backupDocument(root: string, absPath: string, relPath: string): Promise<string> {
  const base = await ensureStateDir(root);
  const backupDir = path.join(base, "backups", docKey(relPath));
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(backupDir, `${stamp}_${path.basename(absPath)}`);
  await copyFile(absPath, target);
  return target;
}

export async function saveConflictSnapshot(
  root: string,
  absPath: string,
  relPath: string,
  data: Buffer,
): Promise<string> {
  const base = await ensureStateDir(root);
  const conflictDir = path.join(base, "conflicts", docKey(relPath));
  await mkdir(conflictDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(conflictDir, `${stamp}_stale_oo_${path.basename(absPath)}`);
  await atomicWriteFile(target, data);
  return path.relative(root, target).replace(/\\/g, "/");
}

export async function recordStaleConflict(
  root: string,
  relPath: string,
  notice: StaleConflictNotice,
): Promise<void> {
  const state = await readDocState(root, relPath);
  state.lastStaleConflict = notice;
  await writeDocState(root, relPath, state);
}

export async function atomicWriteFile(absPath: string, data: Buffer): Promise<void> {
  const tmp = `${absPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, absPath);
}

export async function addAnnotation(
  root: string,
  relPath: string,
  input: {
    uploads?: import("../shared/types").NoteUpload[];
    page: number;
    x: number;
    y: number;
    w?: number;
    h?: number;
    htmlHash?: string;
    htmlPageSig?: string;
    coordSpace?: "viewport" | "stage" | "element" | "element_box";
    anchorSelector?: string;
    regions?: import("../shared/types").Region[];
    anchorTargets?: string[];
    anchorText?: string;
    timingStep?: number;
    scrollRatio?: number;
    blockId: string | null;
    quote: string;
    body: string;
    status?: AnnotationStatus;
    targetAgentId?: string;
    targetAgentTitle?: string;
  },
  now: number = Date.now(),
): Promise<Annotation> {
  const attachments = input.uploads?.length
    ? await persistNoteFiles(root, docKey(relPath), input.uploads) : undefined;
  const state = await readDocState(root, relPath);
  const status: AnnotationStatus = input.status ?? "open";
  const cleanTargets = Array.isArray(input.anchorTargets)
    ? input.anchorTargets.map((s) => s.trim().slice(0, 400)).filter(Boolean).slice(0, 8)
    : [];
  const annotation: Annotation = {
    id: randomUUID(),
    number: state.nextNumber,
    status,
    page: input.page,
    x: input.x,
    y: input.y,
    ...(input.w !== undefined ? { w: input.w } : {}),
    ...(input.h !== undefined ? { h: input.h } : {}),
    ...(input.htmlHash ? { htmlHash: input.htmlHash.startsWith("#") ? input.htmlHash : `#${input.htmlHash}` } : {}),
    ...(input.htmlPageSig ? { htmlPageSig: input.htmlPageSig.slice(0, 260) } : {}),
    ...(input.coordSpace ? { coordSpace: input.coordSpace } : {}),
    ...(input.anchorSelector ? { anchorSelector: input.anchorSelector.slice(0, 400) } : {}),
    ...(input.regions?.length ? { regions: input.regions } : {}),
    ...(cleanTargets.length > 0 ? { anchorTargets: cleanTargets } : {}),
    ...(input.anchorText ? { anchorText: input.anchorText.slice(0, 200) } : {}),
    ...(typeof input.timingStep === "number" && Number.isFinite(input.timingStep) && input.timingStep >= 0
      ? { timingStep: Math.round(input.timingStep) }
      : {}),
    ...(typeof input.scrollRatio === "number" && Number.isFinite(input.scrollRatio)
      ? { scrollRatio: Math.max(0, Math.min(1, input.scrollRatio)) }
      : {}),
    blockId: input.blockId,
    quote: input.quote,
    body: input.body.trim(),
    ...(attachments ? { attachments } : {}),
    createdAt: now,
    ...(status === "sent" ? { sentAt: now } : {}),
    ...(input.targetAgentId ? { targetAgentId: input.targetAgentId } : {}),
    ...(input.targetAgentTitle ? { targetAgentTitle: input.targetAgentTitle } : {}),
  };
  state.nextNumber += 1;
  state.annotations.push(annotation);
  await writeDocState(root, relPath, state);
  return annotation;
}

export async function updateAnnotation(
  root: string,
  relPath: string,
  id: string,
  patch: { body?: string; status?: AnnotationStatus; resolution?: string },
  now: number = Date.now(),
): Promise<Annotation> {
  const state = await readDocState(root, relPath);
  const target = state.annotations.find((a) => a.id === id);
  if (!target) throw new Error(`Annotation not found: ${id}`);
  if (patch.body !== undefined) {
    if (target.body !== patch.body.trim() && target.status === "sent" && !patch.status) target.status = "open";
    target.body = patch.body.trim();
  }
  if (patch.status !== undefined) {
    target.status = patch.status;
    if (patch.status === "resolved") target.resolvedAt = now;
    if (patch.status === "sent") target.sentAt = now;
    if (patch.status === "open") {
      delete target.resolvedAt;
      delete target.resolution;
    }
  }
  if (patch.resolution !== undefined) target.resolution = patch.resolution;
  if (patch.body !== undefined || patch.status !== undefined || patch.resolution !== undefined) {
    target.updatedAt = now;
  }
  await writeDocState(root, relPath, state);
  return target;
}

export async function deleteAnnotation(root: string, relPath: string, id: string): Promise<void> {
  const state = await readDocState(root, relPath);
  state.annotations = state.annotations.filter((a) => a.id !== id);
  await writeDocState(root, relPath, state);
}

export async function appendUserEdits(
  root: string,
  relPath: string,
  edits: readonly UserEditRecord[],
  newVersion: string,
  newBlocks: DocBlock[],
): Promise<void> {
  const state = await readDocState(root, relPath);
  // Merge consecutive edits to the same unacknowledged block to avoid noise
  for (const edit of edits) {
    const existing = state.userEdits.find((e) => !e.acknowledged && e.blockId === edit.blockId);
    if (existing) {
      existing.after = edit.after;
      existing.at = edit.at;
      existing.source = edit.source;
      existing.sentToAgent = false;
      if (existing.before === existing.after) {
        state.userEdits = state.userEdits.filter((e) => e.id !== existing.id);
      }
    } else {
      state.userEdits.push(edit);
    }
  }
  state.baselineVersion = newVersion;
  state.baselineBlocks = newBlocks;
  await writeDocState(root, relPath, state);
}

export async function updateBaseline(
  root: string,
  relPath: string,
  version: string,
  blocks: DocBlock[],
  initialNativeCommentIds?: string[],
  lastAgentPatch?: LastAgentPatch | null,
): Promise<void> {
  const state = await readDocState(root, relPath);
  state.baselineVersion = version;
  state.baselineBlocks = blocks;
  if (initialNativeCommentIds && state.initialNativeCommentIds === undefined) {
    state.initialNativeCommentIds = initialNativeCommentIds;
  }
  if (lastAgentPatch !== undefined) {
    state.lastAgentPatch = lastAgentPatch;
  }
  await writeDocState(root, relPath, state);
}

export async function setNativeCommentsResolved(
  root: string,
  relPath: string,
  ids: readonly string[],
  resolved: boolean,
  resolution?: string,
  now: number = Date.now(),
): Promise<number> {
  const state = await readDocState(root, relPath);
  for (const id of ids) {
    if (resolved) {
      state.nativeCommentResolutions[id] = {
        resolved: true,
        ...(resolution ? { resolution } : {}),
        resolvedAt: now,
      };
    } else {
      delete state.nativeCommentResolutions[id];
    }
  }
  await writeDocState(root, relPath, state);
  return ids.length;
}

// Only mark the exact, still-pending revisions that were acknowledged by the host.
export async function confirmDelivery(
  root: string,
  relPath: string,
  delivery: import("../shared/types").Delivery,
  now: number = Date.now(),
): Promise<void> {
  const state = await readDocState(root, relPath);
  const notes = new Map(delivery.notes.map(n => [n.id, n.revision]));
  const edits = new Map(delivery.edits.map(e => [e.id, e.revision]));
  for (const a of state.annotations) {
    if (a.status === "open" && notes.get(a.id) === (a.updatedAt ?? a.createdAt)) {
      a.status = "sent";
      a.sentAt = now;
    }
  }
  for (const e of state.userEdits) {
    if (edits.get(e.id) === e.at) e.sentToAgent = true;
  }
  state.sentComments = { ...state.sentComments, ...Object.fromEntries(delivery.comments.map(c => [c.id, c.text])) };
  await writeDocState(root, relPath, state);
}

export async function resolveItems(
  root: string,
  relPath: string,
  input: {
    annotations?: ReadonlyArray<{ idOrNumber: string | number; resolution: string }>;
    nativeCommentIds?: ReadonlyArray<{ id: string; resolution: string }>;
    acknowledgeUserEdits?: boolean;
  },
  now: number = Date.now(),
): Promise<{ resolvedAnnotations: number; resolvedNativeComments: number; acknowledgedEdits: number }> {
  const state = await readDocState(root, relPath);
  let resolvedAnnotations = 0;
  let resolvedNativeComments = 0;
  let acknowledgedEdits = 0;

  if (input.annotations) {
    for (const item of input.annotations) {
      const target = state.annotations.find(
        (a) => a.id === String(item.idOrNumber) || String(a.number) === String(item.idOrNumber).replace(/^#/, ""),
      );
      if (target) {
        target.status = "resolved";
        target.resolution = item.resolution;
        target.resolvedAt = now;
        resolvedAnnotations += 1;
      }
    }
  }

  if (input.nativeCommentIds) {
    for (const item of input.nativeCommentIds) {
      state.nativeCommentResolutions[item.id] = {
        resolved: true,
        resolution: item.resolution,
        resolvedAt: now,
      };
      resolvedNativeComments += 1;
    }
  }

  if (input.acknowledgeUserEdits) {
    for (const ed of state.userEdits) {
      if (!ed.acknowledged) {
        ed.acknowledged = true;
        acknowledgedEdits += 1;
      }
    }
  }

  await writeDocState(root, relPath, state);
  return { resolvedAnnotations, resolvedNativeComments, acknowledgedEdits };
}

export async function clearAcknowledgedEdits(
  root: string,
  relPath: string,
  opts?: { includeAll?: boolean; ids?: readonly string[] },
): Promise<void> {
  const state = await readDocState(root, relPath);
  if (opts?.includeAll) {
    state.userEdits = [];
  } else if (opts?.ids && opts.ids.length > 0) {
    const removeSet = new Set(opts.ids);
    state.userEdits = state.userEdits.filter((e) => !removeSet.has(e.id));
  } else {
    state.userEdits = state.userEdits.filter((e) => !e.acknowledged);
  }
  await writeDocState(root, relPath, state);
}

export async function clearResolvedAnnotations(root: string, relPath: string): Promise<number> {
  const state = await readDocState(root, relPath);
  const before = state.annotations.length;
  state.annotations = state.annotations.filter((a) => a.status !== "resolved");
  const removed = before - state.annotations.length;
  await writeDocState(root, relPath, state);
  return removed;
}

export interface DocReadingPosition {
  page?: number;
  scrollRatio?: number;
  scrollTop?: number;
  zoom?: number;
  htmlHash?: string;
  blockId?: string;
  updatedAt: number;
}

export interface WorkspaceSessionState {
  lastRelPath: string | null;
  lastAgentId?: string | null;
  docs: Record<string, DocReadingPosition>;
  updatedAt: number;
}

const MAX_SAVED_DOC_POSITIONS = 60;

function workspaceSessionPath(root: string): string {
  return path.join(root, STATE_DIR_NAME, "workspace-session.json");
}

function sanitizeDocPos(raw: unknown): DocReadingPosition | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const pos: DocReadingPosition = {
    updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
  if (typeof r.page === "number" && Number.isFinite(r.page) && r.page >= 1) {
    pos.page = Math.floor(r.page);
  }
  if (typeof r.scrollRatio === "number" && Number.isFinite(r.scrollRatio)) {
    pos.scrollRatio = Math.max(0, Math.min(1, r.scrollRatio));
  }
  if (typeof r.scrollTop === "number" && Number.isFinite(r.scrollTop) && r.scrollTop >= 0) {
    pos.scrollTop = Math.round(r.scrollTop);
  }
  if (typeof r.zoom === "number" && Number.isFinite(r.zoom) && r.zoom >= 0.5 && r.zoom <= 5) {
    pos.zoom = Math.round(r.zoom * 100) / 100;
  }
  if (typeof r.htmlHash === "string" && r.htmlHash.length > 0 && r.htmlHash.length <= 240) {
    pos.htmlHash = r.htmlHash.startsWith("#") ? r.htmlHash : `#${r.htmlHash}`;
  }
  if (typeof r.blockId === "string" && r.blockId.length > 0 && r.blockId.length <= 120) {
    pos.blockId = r.blockId;
  }
  return pos;
}

export async function readWorkspaceSession(root: string): Promise<WorkspaceSessionState> {
  return withFileLock(workspaceSessionPath(root), () => readWorkspaceSessionFile(root));
}

async function readWorkspaceSessionFile(root: string): Promise<WorkspaceSessionState> {
  const file = workspaceSessionPath(root);
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as Partial<WorkspaceSessionState>;
    const docs: Record<string, DocReadingPosition> = {};
    if (parsed.docs && typeof parsed.docs === "object") {
      for (const [k, v] of Object.entries(parsed.docs)) {
        if (typeof k !== "string" || !k) continue;
        const clean = sanitizeDocPos(v);
        if (clean) docs[k] = clean;
      }
    }
    return {
      lastRelPath: typeof parsed.lastRelPath === "string" && parsed.lastRelPath ? parsed.lastRelPath : null,
      lastAgentId: typeof parsed.lastAgentId === "string" && parsed.lastAgentId ? parsed.lastAgentId : null,
      docs,
      updatedAt: typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    };
  } catch (err) {
    // A broken or temporarily unreadable preference must not be treated as a
    // new workspace. In particular a scroll event must never overwrite it.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return { lastRelPath: null, lastAgentId: null, docs: {}, updatedAt: 0 };
  }
}

export async function saveWorkspaceSession(
  root: string,
  patch: {
    lastRelPath?: string | null;
    lastAgentId?: string | null;
    docPath?: string;
    docPos?: Partial<Omit<DocReadingPosition, "updatedAt">>;
  },
  now: number = Date.now(),
): Promise<WorkspaceSessionState> {
  // Position updates from other tabs can arrive together with a recipient change.
  // Serialize the entire read/merge/write cycle, not just the final file replacement.
  return withFileLock(workspaceSessionPath(root), () => mergeWorkspaceSession(root, patch, now));
}

async function mergeWorkspaceSession(
  root: string, patch: Parameters<typeof saveWorkspaceSession>[1], now: number,
): Promise<WorkspaceSessionState> {
  const state = await readWorkspaceSessionFile(root);
  if (patch.lastRelPath !== undefined) {
    state.lastRelPath = patch.lastRelPath && patch.lastRelPath.trim() ? patch.lastRelPath.trim() : null;
  }
  if (patch.lastAgentId !== undefined) {
    state.lastAgentId = patch.lastAgentId && patch.lastAgentId.trim() ? patch.lastAgentId.trim() : null;
  }
  if (patch.docPath && patch.docPath.trim() && patch.docPos) {
    const key = patch.docPath.trim();
    const prev = state.docs[key] ?? { updatedAt: now };
    const merged = sanitizeDocPos({
      ...prev,
      ...patch.docPos,
      updatedAt: now,
    });
    if (merged) state.docs[key] = merged;
    const entries = Object.entries(state.docs);
    if (entries.length > MAX_SAVED_DOC_POSITIONS) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      const nextDocs: Record<string, DocReadingPosition> = {};
      for (const [k, v] of entries.slice(0, MAX_SAVED_DOC_POSITIONS)) {
        nextDocs[k] = v;
      }
      state.docs = nextDocs;
    }
  }
  state.updatedAt = now;
  await ensureStateDir(root);
  const file = workspaceSessionPath(root);
  const tmp = `${file}.${process.pid}.${now}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
  await rename(tmp, file);
  return state;
}
