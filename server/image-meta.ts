import { open, readFile } from "node:fs/promises";

export interface ImageDimensions {
  width: number;
  height: number;
}

const FALLBACK_DIMS: ImageDimensions = { width: 1200, height: 800 };

function parsePngDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width > 0 && height > 0 && width < 100_000 && height < 100_000) {
    return { width, height };
  }
  return null;
}

function parseGifDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;
  const sig = buf.toString("ascii", 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseBmpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 26) return null;
  if (buf[0] !== 0x42 || buf[1] !== 0x4d) return null; // "BM"
  const width = buf.readInt32LE(18);
  const height = Math.abs(buf.readInt32LE(22));
  return width > 0 && height > 0 && width < 100_000 && height < 100_000 ? { width, height } : null;
}

function parseWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 30) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8X" && buf.length >= 30) {
    const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8 " && buf.length >= 30) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function parseJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset += 1;

    // Standalone markers without length field
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    offset += segLen;
  }
  return null;
}

function parseSvgDimensions(text: string): ImageDimensions | null {
  const svgTag = /<svg\b([^>]*)>/i.exec(text)?.[1];
  if (!svgTag) return null;

  const numAttr = (name: string): number | null => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`, "i").exec(svgTag);
    const raw = (m?.[1] ?? m?.[2] ?? "").trim();
    if (!raw || raw.endsWith("%")) return null;
    const v = Number.parseFloat(raw);
    return Number.isFinite(v) && v > 0 ? v : null;
  };

  const w = numAttr("width");
  const h = numAttr("height");
  if (w && h) return { width: Math.round(w), height: Math.round(h) };

  const vb = /\bviewBox\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(svgTag);
  const vbRaw = (vb?.[1] ?? vb?.[2] ?? "").trim();
  if (vbRaw) {
    const parts = vbRaw.split(/[\s,]+/).map((p) => Number.parseFloat(p));
    if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) {
      return { width: Math.round(parts[2]!), height: Math.round(parts[3]!) };
    }
  }
  return null;
}

export function parseImageDimensionsFromBuffer(buf: Buffer, ext: string): ImageDimensions {
  const low = ext.toLowerCase().replace(/^\./, "");
  if (low === "svg") {
    return parseSvgDimensions(buf.toString("utf8", 0, Math.min(buf.length, 16_384))) ?? FALLBACK_DIMS;
  }
  return (
    parsePngDimensions(buf) ??
    parseJpegDimensions(buf) ??
    parseWebpDimensions(buf) ??
    parseGifDimensions(buf) ??
    parseBmpDimensions(buf) ??
    FALLBACK_DIMS
  );
}

/**
 * Read natural pixel dimensions from an image file header without decoding pixels.
 */
export async function readImageDimensions(absPath: string, ext: string): Promise<ImageDimensions> {
  const low = ext.toLowerCase().replace(/^\./, "");
  try {
    if (low === "svg") {
      const fh = await open(absPath, "r");
      try {
        const buf = Buffer.alloc(16_384);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        return parseImageDimensionsFromBuffer(buf.subarray(0, bytesRead), "svg");
      } finally {
        await fh.close();
      }
    }
    // Read first 64 KB (enough for PNG/GIF/WebP/BMP + JPEG EXIF + SOF headers)
    const fh = await open(absPath, "r");
    try {
      const buf = Buffer.alloc(65_536);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      const slice = buf.subarray(0, bytesRead);
      const dims =
        parsePngDimensions(slice) ??
        parseJpegDimensions(slice) ??
        parseWebpDimensions(slice) ??
        parseGifDimensions(slice) ??
        parseBmpDimensions(slice);
      if (dims) return dims;
    } finally {
      await fh.close();
    }
    // Fallback for JPEGs with very large EXIF/ICC profiles before SOF marker
    if (low === "jpg" || low === "jpeg") {
      const full = await readFile(absPath);
      return parseJpegDimensions(full) ?? FALLBACK_DIMS;
    }
  } catch {
    // Fall through to default dimensions
  }
  return FALLBACK_DIMS;
}
