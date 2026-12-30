import type { DownloadChunk } from "../shared/rpc";

export type ReadFileChunk = (relPath: string, offset: number, revision?: string) => Promise<DownloadChunk>;

// Both platforms use the authenticated workspace connection and the same revision
// checks. A closed view cannot start another read or hand a partial file to the OS.
export async function transferFile(
  read: ReadFileChunk, relPath: string, active: () => boolean,
  write: (part: DownloadChunk, end: number) => void, progress: (percent: number) => void,
) {
  let offset = 0;
  let revision: string | undefined;
  let size: number | undefined;
  while (active()) {
    const part = await read(relPath, offset, revision);
    if (!active()) return null;
    revision ??= part.revision;
    size ??= part.size;
    const padding = part.data.endsWith("==") ? 2 : part.data.endsWith("=") ? 1 : 0;
    const end = offset + part.data.length / 4 * 3 - padding;
    if (part.offset !== offset || part.revision !== revision || part.size !== size ||
        !Number.isSafeInteger(end) || end <= offset || end > size) throw new Error("Invalid file transfer");
    write(part, end);
    if (end === size) return part;
    offset = end;
    progress(Math.floor(100 * offset / size));
  }
  return null;
}
