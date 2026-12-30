import type { FilePickerListing } from "../shared.ts";

/** Bound the optional parent lookup even when the transport ignores cancellation. */
export function waitForParent(
  scan: Promise<FilePickerListing>,
  controller: AbortController,
  timeoutMs: number,
): Promise<FilePickerListing | null> {
  return new Promise((resolve) => {
    const finish = (listing: FilePickerListing | null) => {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", cancel);
      resolve(listing);
    };
    const cancel = () => finish(null);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    controller.signal.addEventListener("abort", cancel);
    if (controller.signal.aborted) cancel();
    scan.then(finish, cancel);
  });
}
