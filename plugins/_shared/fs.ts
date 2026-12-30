import { createReadStream } from "node:fs";

/** Return undefined on overflow, including when the file grew since stat. */
export async function readBoundedFile(
  path: string,
  size: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer | undefined> {
  signal?.throwIfAborted();
  if (size > maxBytes) return undefined;

  // The end offset is inclusive, so one extra byte distinguishes an exact fit.
  const stream = createReadStream(path, { start: 0, end: maxBytes, signal });
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > maxBytes) return undefined;
      chunks.push(chunk);
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
  signal?.throwIfAborted();
  return Buffer.concat(chunks, total);
}
