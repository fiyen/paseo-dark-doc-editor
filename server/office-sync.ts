import type { DocBlock, LastAgentPatch } from "../shared/types";
import { patchDocxBuffer, parseDocxBuffer, type ParsedDocx } from "./ooxml";

// Serialize Agent edits, verified in-place acknowledgements and callback commits on the same path.
const fileSaveLocks = new Map<string, Promise<void>>();
export async function withFileLock<T>(absPath: string, fn: () => Promise<T>): Promise<T> {
  const prev = fileSaveLocks.get(absPath) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.catch(() => {}).then(() => next);
  fileSaveLocks.set(absPath, chained);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (fileSaveLocks.get(absPath) === chained) {
      fileSaveLocks.delete(absPath);
    }
  }
}


export type SaveResult = { ok: boolean; message: string; reload?: boolean; snapshotPath?: string };

export function sameDocument(a: ParsedDocx, b: ParsedDocx) {
  return a.blocks.length === b.blocks.length &&
    a.blocks.every((p,i) => {
      const q = b.blocks[i]!;
      return p.id === q.id && p.text === q.text && p.reviewText === q.reviewText &&
        p.hasImage === q.hasImage && p.hasMath === q.hasMath;
    }) &&
    JSON.stringify(a.nativeComments) === JSON.stringify(b.nativeComments) &&
    JSON.stringify(a.trackedChanges) === JSON.stringify(b.trackedChanges);
}

// The stored patch must describe the ENTIRE move from this editor's baseline to disk.
// A matching path, a new timestamp or a client acknowledgement alone is insufficient.
export function validatePatch(
  base: readonly DocBlock[] | undefined, baseVersion: string, disk: ParsedDocx, version: string,
  patch: LastAgentPatch | null | undefined,
): patch is LastAgentPatch {
  if (!base || !patch || patch.baseVersion !== baseVersion || patch.version !== version ||
      !patch.patches.length || base.length !== disk.blocks.length) return false;
  const byId = new Map(patch.patches.map(p => [p.blockId, p]));
  if (byId.size !== patch.patches.length) return false;
  for (const [i, before] of base.entries()) {
    const after = disk.blocks[i]!;
    if (before.id !== after.id) return false;
    const item = byId.get(before.id);
    if (!item) {
      if (before.text !== after.text) return false;
    } else {
      if (!item.inPlaceSafe || item.before !== before.text || item.after !== after.text) return false;
      byId.delete(before.id);
    }
  }
  return byId.size === 0;
}

// Keep the editor's document (including its formatting, images and comments). Replay
// ONLY verified, non-overlapping Agent replacements on untouched simple paragraphs.
export async function mergeOfficeText(base: DocBlock[], disk: ParsedDocx, incoming: ParsedDocx,
  bytes: Buffer, patch: LastAgentPatch) {
  if (base.length !== incoming.blocks.length || incoming.blocks.some((p,i) => p.id !== base[i]!.id)) return null;
  const edits = [];
  const expected = new Map(incoming.blocks.map(b => [b.id, b.text]));
  for (const item of patch.patches) {
    const p = incoming.blocks.find(b => b.id === item.blockId)!;
    if (p.text === item.after) continue;
    if (p.text !== item.before || p.hasImage || p.hasMath ||
        incoming.trackedChanges.some(t => t.blockId === p.id) ||
        incoming.nativeComments.some(c => c.blockId === p.id)) return null;
    edits.push({ blockId: p.id, newText: item.after });
    expected.set(p.id, item.after);
  }
  if (!edits.length) return { bytes, parsed: incoming, reload: false };
  if (sameDocument({ ...disk, blocks: base }, incoming)) return null;
  const { buffer } = await patchDocxBuffer(bytes, edits);
  const parsed = await parseDocxBuffer(buffer);
  if (parsed.blocks.length !== expected.size || parsed.blocks.some(p => expected.get(p.id) !== p.text) ||
      !sameDocument({ ...incoming, blocks: parsed.blocks }, parsed)) return null;
  return { bytes: buffer, parsed, reload: true };
}
