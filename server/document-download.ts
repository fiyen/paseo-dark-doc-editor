import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { getImageMimeType, isImageExt, type DocExt } from "../shared/types";
import { withFileLock } from "./office-sync";
import { resolveDocPath } from "./workspace";

// Keep each base64 response within 512 KiB on the existing Paseo connection.
const CHUNK_SIZE = 384 * 1024;
const mediaTypes: Partial<Record<DocExt, string>> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  odt: "application/vnd.oasis.opendocument.text",
  rtf: "application/rtf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppt: "application/vnd.ms-powerpoint",
  odp: "application/vnd.oasis.opendocument.presentation",
};

function versionOf(st: BigIntStats) {
  const version = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
  return createHash("sha256").update(version).digest("hex");
}

export async function readDocumentChunk(root: string, relPath: string, offset: number, expectedRevision?: string) {
  const clean = relPath.replace(/\\/g, "/");
  if (/^(?:\/|[a-z]:)/i.test(clean) || clean.split("/").some(part => !part || /^\.|^~\$/.test(part))) {
    throw new Error("Invalid document path");
  }
  const { absPath, ext } = await resolveDocPath(root, clean);
  if (path.resolve(await realpath(root), clean) !== absPath) throw new Error("Choose the original file");

  // Release the save lock between reads. A save or atomic replacement invalidates
  // the transfer instead of allowing two different versions into the same file.
  return withFileLock(absPath, async () => {
    const handle = await open(absPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat({ bigint: true });
      const size = Number(info.size);
      if (!info.isFile() || !Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || offset < 0 || offset >= size) {
        throw new Error("Invalid document range");
      }
      const revision = versionOf(info);
      if ((offset > 0 || expectedRevision !== undefined) && expectedRevision !== revision) {
        throw new Error("File changed during download");
      }
      const bytes = Buffer.alloc(Math.min(size - offset, CHUNK_SIZE));
      for (let n = 0; n < bytes.length;) {
        const { bytesRead } = await handle.read(bytes, n, bytes.length - n, offset + n);
        if (!bytesRead) throw new Error("Incomplete file");
        n += bytesRead;
      }
      if (versionOf(await stat(absPath, { bigint: true })) !== revision) throw new Error("File changed during download");
      const mimeType = mediaTypes[ext] ??
        (isImageExt(ext) && ext !== "svg" ? getImageMimeType(ext) : "application/octet-stream");
      return { name: path.basename(absPath), mimeType, size, revision, offset, data: bytes.toString("base64") };
    } finally {
      await handle.close();
    }
  });
}
