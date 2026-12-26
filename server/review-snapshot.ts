import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { atomicWriteFile, backupDocument } from "./store";
import { makeFileVersion, resolveDocPath } from "./workspace";

// Only explicit edit requests need a rollback point. Nothing is persisted until the user restores.
const snapshots = new Map<string, { path: string; bytes: Buffer; version: string }>();
const budget = 64 * 1024 * 1024;
const restoring = new Set<string>();

async function checked(path: string, version: string) {
  const st = await stat(path);
  if (!st.isFile() || makeFileVersion(st.size, st.mtimeMs) !== version) throw new Error("File changed. Refresh first.");
  return st;
}

export async function captureReview(root: string, relPath: string, expectedVersion: string) {
  const {absPath} = await resolveDocPath(root, relPath);
  const st = await checked(absPath, expectedVersion);
  if (st.size > budget) return { snapshotId: null };
  for (const [key, saved] of snapshots) {
    if (saved.path === absPath && saved.version === expectedVersion) return {snapshotId: key};
  }
  const bytes = await readFile(absPath);
  await checked(absPath, expectedVersion);
  const snapshotId = randomUUID();
  let size = bytes.length;
  for (const value of snapshots.values()) size += value.bytes.length;
  for (const [key, value] of snapshots) {
    if (size <= budget && snapshots.size < 12) break;
    snapshots.delete(key);
    size -= value.bytes.length;
  }
  snapshots.set(snapshotId, { path: absPath, bytes, version: expectedVersion });
  return {snapshotId};
}

export async function restoreReview(root: string, relPath: string, expectedVersion: string, snapshotId: string) {
  const {absPath} = await resolveDocPath(root, relPath);
  const saved = snapshots.get(snapshotId);
  if (!saved || saved.path !== absPath || restoring.has(absPath)) throw new Error("Snapshot unavailable.");
  restoring.add(absPath);
  try {
    await checked(absPath, expectedVersion);
    const backup = await backupDocument(root, absPath, relPath);
    await checked(absPath, expectedVersion);
    if (!(await readFile(backup)).equals(await readFile(absPath))) throw new Error("File changed. Refresh first.");
    await checked(absPath, expectedVersion);
    await atomicWriteFile(absPath, saved.bytes);
    return {};
  } finally {
    restoring.delete(absPath);
  }
}
