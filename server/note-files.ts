import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { tr } from "../shared/i18n";
import {
  MAX_ATTACHMENT_BYTES, noteFileSchema, sanitizeUploadFileName,
  type Annotation, type NoteFile, type NoteUpload, type PreparedNoteFile,
} from "../shared/types";

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Never accept a filesystem path from the client or from workspace-supplied note JSON.
async function attachmentDir(root: string, key: string, create: boolean): Promise<string> {
  if (!/^[a-f0-9]{16}$/.test(key)) throw new Error("Invalid document key");
  let dir = await realpath(root);
  for (const part of [".paseo-doc-editor", "docs", key, "attachments"]) {
    dir = path.join(dir, part);
    if (create) {
      try { await mkdir(dir, { mode: 0o700 }); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
    }
    if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid attachment directory");
  }
  return dir;
}

function location(dir: string, file: NoteFile): string {
  // Keep the original extension, including for long Unicode names.
  const ext = path.extname(sanitizeUploadFileName(file.fileName)).slice(0, 16);
  return path.join(dir, file.id + ext);
}

async function verifiedBytes(filePath: string, file: NoteFile): Promise<Buffer> {
  const info = await lstat(filePath);
  if (!info.isFile() || info.size !== file.size) throw new Error("Invalid attachment");
  const bytes = await readFile(filePath);
  if (digest(bytes) !== file.id) throw new Error("Attachment changed");
  return bytes;
}

export async function persistNoteFiles(root: string, key: string, uploads: NoteUpload[]): Promise<NoteFile[]> {
  const dir = await attachmentDir(root, key, true);
  const files: NoteFile[] = [];
  for (const upload of uploads) {
    const bytes = Buffer.from(upload.base64, "base64");
    if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES || bytes.toString("base64") !== upload.base64) {
      throw new Error("Invalid attachment: " + upload.fileName);
    }
    const file = noteFileSchema.parse({
      id: digest(bytes), size: bytes.length,
      fileName: sanitizeUploadFileName(upload.fileName), mimeType: upload.mimeType,
    });
    const filePath = location(dir, file);
    try {
      await writeFile(filePath, bytes, { flag: "wx", mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      await verifiedBytes(filePath, file);
    }
    files.push(file);
  }
  return files;
}

export async function prepareNoteFiles(
  root: string, key: string, notes: readonly Annotation[], locale?: string,
): Promise<PreparedNoteFile[]> {
  const files: PreparedNoteFile[] = [];
  let dir: string | undefined;
  for (const note of notes) {
    for (const ref of note.attachments ?? []) {
      try {
        const file = noteFileSchema.parse(ref);
        dir ??= await attachmentDir(root, key, false);
        const filePath = location(dir, file);
        const bytes = await verifiedBytes(filePath, file);
        files.push({
          ...file, note: note.number,
          payload: file.mimeType.startsWith("image/")
            ? { type: "image", data: bytes.toString("base64") }
            : { type: "uploaded_file", path: filePath },
        });
      } catch {
        throw new Error(tr(locale ?? "zh-CN", "review.missingAttachment", { num: note.number, name: ref.fileName }));
      }
    }
  }
  return files;
}
