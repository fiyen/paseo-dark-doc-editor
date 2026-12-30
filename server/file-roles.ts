import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { fileLabelSchema, type FileLabel, type FileRole } from "../shared/types";
import { makeFileVersion } from "./workspace";
import { withFileLock } from "./office-sync";
import { ensureStateDir, STATE_DIR_NAME } from "./store";

const registry = z.array(fileLabelSchema.extend({ relPath: z.string().min(1) }));
const fileName = "file-roles.json";

function cleanPath(value: string) {
  const rel = value.replace(/\\/g, "/");
  if (/^(?:\/|[a-z]:)/i.test(rel) || /[\x00-\x1f]/.test(rel) ||
      rel.split("/").some(segment => !segment || /^(?:\.|~\$|node_modules$)/.test(segment))) {
    throw new Error("Expected a visible workspace-relative file");
  }
  return rel;
}

async function validateFile(root: string, rel: string) {
  const file = path.resolve(root, cleanPath(rel));
  if (await realpath(file) !== file) throw new Error("Use an existing original file");
  const info = await stat(file);
  if (!info.isFile()) throw new Error("Expected a regular file");
  return makeFileVersion(info.size, info.mtimeMs);
}

async function checkRegistry(root: string) {
  const dir = path.join(root, STATE_DIR_NAME);
  const file = path.join(dir, fileName);
  for (const item of [dir, file]) {
    const info = await lstat(item).catch(err => {
      if (err.code !== "ENOENT") throw err;
      return null;
    });
    if (info && (item === dir ? !info.isDirectory() : !info.isFile())) throw new Error("Invalid file label store");
  }
  return file;
}

// One catalog per workspace, independent of review notes and source document bytes.
export async function readFileRoles(root: string): Promise<Map<string, FileLabel>> {
  const file = await checkRegistry(root);
  const raw = await readFile(file, "utf8").catch(err => {
    if (err.code !== "ENOENT") throw err;
    return "[]";
  });
  const records = registry.parse(JSON.parse(raw));
  return new Map(records.map(({ relPath, ...label }) => [cleanPath(relPath), label]));
}

export async function listMarkedFiles(root: string, role?: FileRole) {
  const base = await realpath(root);
  const labels = await readFileRoles(base);
  const rows = [];
  for (const [relPath, label] of labels) {
    if (role ? label.role !== role : label.role === "process") continue;
    try { await validateFile(base, relPath); } catch { continue; }
    rows.push({ relPath, ...label });
  }
  return rows;
}

export async function updateFileRoles(
  root: string, files: readonly { relPath: string; role: FileRole | null; unmarkedVersion?: string }[],
  source: FileLabel["source"],
) {
  const base = await realpath(root);
  const file = await checkRegistry(base);
  const changes = files.map(f => ({ ...f, relPath: cleanPath(f.relPath) }));
  if (new Set(changes.map(c => c.relPath)).size !== changes.length) throw new Error("Duplicate file");
  return withFileLock(file, async () => {
    const labels = await readFileRoles(base);
    const stale = new Set<string>();
    for (const { relPath, role, unmarkedVersion } of changes) {
      if (!role && source !== "manual") throw new Error("Only the user can clear a label");
      if (unmarkedVersion !== undefined) {
        // Automatic batches are snapshots. Never replace a label added while the agent was working.
        if (labels.has(relPath) || await validateFile(base, relPath).catch(() => null) !== unmarkedVersion) {
          stale.add(relPath);
        }
      } else await validateFile(base, relPath);
    }
    let dirty = false;
    const results = changes.map(({ relPath, role }) => {
      const previous = labels.get(relPath);
      if (stale.has(relPath) || (source === "ai" && previous?.source === "manual")) {
        return { relPath, fileLabel: previous ?? null, protected: true };
      }
      const fileLabel = role ? { role, source } : null;
      if (fileLabel) labels.set(relPath, fileLabel);
      else labels.delete(relPath);
      if (previous?.role !== fileLabel?.role || previous?.source !== fileLabel?.source) dirty = true;
      return { relPath, fileLabel, protected: false };
    });
    if (dirty) {
      await ensureStateDir(base);
      const tmp = file + "." + randomUUID() + ".tmp";
      const data = Array.from(labels, ([relPath, label]) => ({ relPath, ...label }));
      await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await rename(tmp, file);
    }
    return results;
  });
}
