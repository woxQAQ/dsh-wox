/**
 * Minimal async OpenType / TrueType / TTC monospace probe.
 *
 * Reads only the SFNT table directory plus the few bytes needed from `post`,
 * `OS/2`, and (as fallback for variable/CJK fonts that omit fixed-pitch flags)
 * `cmap` + `hhea` + `hmtx`. Never loads the full font file into memory.
 */

import { open, type FileHandle } from "node:fs/promises";

interface TableRecord {
  readonly offset: number;
  readonly length: number;
}

const ASCII_MONOSPACE_SAMPLES = [
  0x69, // 'i'
  0x6c, // 'l'
  0x6d, // 'm'
  0x57, // 'W'
  0x30, // '0'
  0x20, // ' '
] as const;

const MAX_TABLES = 256;
const MAX_CMAP_SUBTABLES = 64;
const MAX_CMAP_FORMAT4_BYTES = 512 * 1024;

async function readRange(
  handle: FileHandle,
  offset: number,
  length: number,
): Promise<Buffer | undefined> {
  if (offset < 0 || length <= 0) return undefined;
  const buf = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buf, 0, length, offset);
  return bytesRead === length ? buf : undefined;
}

function lookupFormat4Glyph(f4: Buffer, segCount: number, codePoint: number): number {
  const endCodesOff = 14;
  const startCodesOff = endCodesOff + segCount * 2 + 2;
  const idDeltaOff = startCodesOff + segCount * 2;
  const idRangeOff = idDeltaOff + segCount * 2;
  if (idRangeOff + segCount * 2 > f4.length) return 0;

  for (let s = 0; s < segCount; s += 1) {
    const endCode = f4.readUInt16BE(endCodesOff + s * 2);
    if (codePoint > endCode) continue;
    const startCode = f4.readUInt16BE(startCodesOff + s * 2);
    if (codePoint < startCode) return 0;
    const rangeOffset = f4.readUInt16BE(idRangeOff + s * 2);
    const idDelta = f4.readInt16BE(idDeltaOff + s * 2);
    if (rangeOffset === 0) {
      return (codePoint + idDelta) & 0xffff;
    }
    const glyphPos = idRangeOff + s * 2 + rangeOffset + (codePoint - startCode) * 2;
    if (glyphPos + 2 > f4.length) return 0;
    const rawGlyph = f4.readUInt16BE(glyphPos);
    return rawGlyph === 0 ? 0 : (rawGlyph + idDelta) & 0xffff;
  }
  return 0;
}

async function checkHmtxMonospace(
  handle: FileHandle,
  tables: ReadonlyMap<string, TableRecord>,
): Promise<boolean> {
  const cmap = tables.get("cmap");
  const hmtx = tables.get("hmtx");
  const hhea = tables.get("hhea");
  if (!cmap || !hmtx || !hhea) return false;

  const hheaBuf = await readRange(handle, hhea.offset, 36);
  if (!hheaBuf) return false;
  const numberOfHMetrics = hheaBuf.readUInt16BE(34);
  if (numberOfHMetrics === 0) return false;

  const cmapHdr = await readRange(handle, cmap.offset, 4);
  if (!cmapHdr) return false;
  const numSubtables = cmapHdr.readUInt16BE(2);
  if (numSubtables === 0 || numSubtables > MAX_CMAP_SUBTABLES) return false;

  const subRecords = await readRange(handle, cmap.offset + 4, numSubtables * 8);
  if (!subRecords) return false;

  let format4Offset = -1;
  for (let i = 0; i < numSubtables; i += 1) {
    const platformId = subRecords.readUInt16BE(i * 8);
    const encodingId = subRecords.readUInt16BE(i * 8 + 2);
    const relOffset = subRecords.readUInt32BE(i * 8 + 4);
    if (!((platformId === 3 && (encodingId === 1 || encodingId === 10)) || platformId === 0))
      continue;
    const fmtBuf = await readRange(handle, cmap.offset + relOffset, 2);
    if (fmtBuf && fmtBuf.readUInt16BE(0) === 4) {
      format4Offset = cmap.offset + relOffset;
      break;
    }
  }
  if (format4Offset < 0) return false;

  const f4Hdr = await readRange(handle, format4Offset, 14);
  if (!f4Hdr) return false;
  const f4Length = f4Hdr.readUInt16BE(2);
  if (f4Length < 14 || f4Length > MAX_CMAP_FORMAT4_BYTES) return false;

  const f4 = await readRange(handle, format4Offset, f4Length);
  if (!f4) return false;
  const segCount = f4.readUInt16BE(6) >> 1;
  if (segCount === 0) return false;

  let expectedWidth = -1;
  for (const cp of ASCII_MONOSPACE_SAMPLES) {
    const gid = lookupFormat4Glyph(f4, segCount, cp);
    if (gid === 0) return false;
    const metricIndex = gid < numberOfHMetrics ? gid : numberOfHMetrics - 1;
    const advBuf = await readRange(handle, hmtx.offset + metricIndex * 4, 2);
    if (!advBuf) return false;
    const width = advBuf.readUInt16BE(0);
    if (width === 0) return false;
    if (expectedWidth < 0) expectedWidth = width;
    else if (width !== expectedWidth) return false;
  }
  return expectedWidth > 0;
}

async function checkSfntDirectory(handle: FileHandle, directoryOffset: number): Promise<boolean> {
  const hdr = await readRange(handle, directoryOffset, 12);
  if (!hdr) return false;
  const numTables = hdr.readUInt16BE(4);
  if (numTables === 0 || numTables > MAX_TABLES) return false;

  const dir = await readRange(handle, directoryOffset + 12, numTables * 16);
  if (!dir) return false;

  const tables = new Map<string, TableRecord>();
  for (let i = 0; i < numTables; i += 1) {
    const off = i * 16;
    const tag = dir.toString("ascii", off, off + 4);
    tables.set(tag, {
      offset: dir.readUInt32BE(off + 8),
      length: dir.readUInt32BE(off + 12),
    });
  }

  const post = tables.get("post");
  if (post && post.length >= 16) {
    const fixedPitchBuf = await readRange(handle, post.offset + 12, 4);
    if (fixedPitchBuf && fixedPitchBuf.readUInt32BE(0) !== 0) return true;
  }

  const os2 = tables.get("OS/2");
  if (os2 && os2.length >= 42) {
    // PANOSE starts at byte 32; bProportion is byte 3 of PANOSE (value 9 = Monospaced).
    const propBuf = await readRange(handle, os2.offset + 35, 1);
    if (propBuf && propBuf.readUInt8(0) === 9) return true;
  }

  return checkHmtxMonospace(handle, tables);
}

/**
 * Inspect an OpenType / TrueType / TTC font file on disk to determine whether
 * the referenced face is monospaced.
 *
 * @param filePath - Absolute path to the font file.
 * @param faceIndex - Fontconfig `%{index}` value (low 16 bits select the TTC face).
 */
export async function inspectSfntMonospace(filePath: string, faceIndex = 0): Promise<boolean> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(filePath, "r");
    const sig = await readRange(handle, 0, 12);
    if (!sig) return false;
    const tag = sig.toString("ascii", 0, 4);
    if (tag === "ttcf") {
      const count = sig.readUInt32BE(8);
      const face = faceIndex & 0xffff;
      if (count === 0 || face >= count) return false;
      const offsetBuf = await readRange(handle, 12 + face * 4, 4);
      if (!offsetBuf) return false;
      return await checkSfntDirectory(handle, offsetBuf.readUInt32BE(0));
    }
    return await checkSfntDirectory(handle, 0);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}
