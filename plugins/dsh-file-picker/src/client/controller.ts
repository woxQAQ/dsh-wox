/**
 * Client-side composer file-picker coordinator.
 *
 * - Attaches capture-phase `click` interceptors to mounted `[data-composer-card]`
 *   elements so clicking `<input type="file">` cancels the OS system file dialog
 *   and opens the built-in Miller-column file picker instead.
 * - Commits confirmed selections: raster images flow through the composer's own
 *   `<input type="file">` `onChange` pipeline (preserving image limits, previews,
 *   and upload/inline semantics), while non-image files and folders insert as
 *   `@path` reference chips via `SessionInput.addReferences`.
 */

import type { SessionInput } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import {
  buildFileReferences,
  isImagesOnlyAccept,
  partitionSelection,
  type FilePickerEntry,
  type FilePickerListing,
} from "../shared.ts";
import { deliverFilesToInput, fetchHostDirectory, fetchHostImageFile } from "./api.ts";
import { formatMessage, type FilePickerLocaleKey } from "./locales.ts";

export interface FilePickerSessionRequest {
  readonly kind?: "composer" | undefined;
  readonly sessionId: SessionId;
  readonly fileInput: HTMLInputElement;
  readonly imagesOnly: boolean;
  readonly workspacePath: string | undefined;
}

export interface FilePickerDirectoryOptions {
  readonly initialPath?: string | undefined;
  readonly title?: string | undefined;
}

export interface FilePickerDirectoryRequest {
  readonly kind: "directory";
  readonly initialPath: string | undefined;
  readonly title: string | undefined;
  readonly resolve: (path: string | null) => void;
}

export type FilePickerActiveRequest =
  | (FilePickerSessionRequest & { readonly kind: "composer" })
  | FilePickerDirectoryRequest;

export interface IFilePickerService {
  /** Open the in-app Miller-column picker to choose a single directory path, or `null` if cancelled. */
  pickDirectory(options?: FilePickerDirectoryOptions): Promise<string | null>;
}

export interface FilePickerHostDeps {
  readonly resolveWorkspacePath: (sessionId: SessionId) => string | undefined;
  readonly resolveSessionInput: (sessionId: SessionId) => SessionInput | undefined;
  readonly listDirectory?: (path?: string, signal?: AbortSignal) => Promise<FilePickerListing>;
  readonly readImageFile?: (entry: FilePickerEntry, signal?: AbortSignal) => Promise<File>;
  readonly deliverFiles?: (fileInput: HTMLInputElement, files: readonly File[]) => boolean;
  readonly t: (key: FilePickerLocaleKey, params?: Record<string, string | number>) => string;
}

export interface CommitResult {
  readonly ok: boolean;
  readonly error?: string;
}

function isEnabledFileInput(target: EventTarget | null): target is HTMLInputElement {
  if (target === null || typeof target !== "object") return false;
  const el = target as Partial<HTMLInputElement>;
  return el.tagName === "INPUT" && el.type === "file" && el.disabled !== true;
}

/**
 * Coordinates composer file-input interception, active modal state, and
 * selection commit across all mounted composer cards.
 */
export class FilePickerController implements IFilePickerService {
  private active: FilePickerActiveRequest | null = null;
  // A mixed selection can be retried after references succeeded but image delivery failed.
  private readonly insertedRefs = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly listDir: (path?: string, signal?: AbortSignal) => Promise<FilePickerListing>;
  private readonly readImage: (entry: FilePickerEntry, signal?: AbortSignal) => Promise<File>;
  private readonly deliver: (fileInput: HTMLInputElement, files: readonly File[]) => boolean;

  constructor(private readonly deps: FilePickerHostDeps) {
    this.listDir = deps.listDirectory ?? ((path, signal) => fetchHostDirectory(path, signal));
    this.readImage = deps.readImageFile ?? ((entry, signal) => fetchHostImageFile(entry, signal));
    this.deliver = deps.deliverFiles ?? deliverFilesToInput;
  }

  getSnapshot = (): FilePickerActiveRequest | null => this.active;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Intercept `<input type="file">` clicks inside one mounted composer card.
   * Returns a disposer removing the listener cleanly on unmount or plugin unload.
   */
  attachComposerCard(card: Element, sessionId: SessionId): () => void {
    const onClickCapture = (event: Event): void => {
      const target = event.target;
      if (!isEnabledFileInput(target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.open({
        sessionId,
        fileInput: target,
        imagesOnly: isImagesOnlyAccept(target.accept),
        workspacePath: this.deps.resolveWorkspacePath(sessionId),
      });
    };
    card.addEventListener("click", onClickCapture, true);
    return () => {
      card.removeEventListener("click", onClickCapture, true);
      if (
        this.active !== null &&
        this.active.kind === "composer" &&
        this.active.sessionId === sessionId &&
        card.contains(this.active.fileInput)
      ) {
        this.close();
      }
    };
  }

  open(request: FilePickerSessionRequest): void {
    this.cancelPendingDirectory();
    this.insertedRefs.clear();
    this.active = { ...request, kind: "composer" };
    this.emit();
  }

  pickDirectory(options?: FilePickerDirectoryOptions): Promise<string | null> {
    this.cancelPendingDirectory();
    return new Promise<string | null>((resolve) => {
      this.active = {
        kind: "directory",
        initialPath: options?.initialPath,
        title: options?.title,
        resolve,
      };
      this.emit();
    });
  }

  close(expected = this.active): void {
    if (this.active === null || this.active !== expected) return;
    const prev = this.active;
    this.active = null;
    this.emit();
    if (prev.kind === "directory") {
      prev.resolve(null);
    } else {
      this.deps.resolveSessionInput(prev.sessionId)?.focus();
    }
  }

  commitDirectory(request: FilePickerDirectoryRequest, directoryPath: string): CommitResult {
    if (this.active !== request) return { ok: true };
    const trimmed = directoryPath.trim();
    if (trimmed.length === 0) return { ok: false };
    this.active = null;
    this.emit();
    request.resolve(trimmed);
    return { ok: true };
  }

  listDirectory = (path?: string, signal?: AbortSignal): Promise<FilePickerListing> =>
    this.listDir(path, signal);

  /**
   * Commit the user's selected files/folders to the originating composer.
   * Images upload via the composer's `<input type="file">`; non-image files
   * and folders insert as `@path` reference chips via `SessionInput.addReferences`.
   */
  async commit(
    request: FilePickerSessionRequest,
    entries: readonly FilePickerEntry[],
    signal?: AbortSignal,
  ): Promise<CommitResult> {
    const isCurrent = () => this.active === request && !signal?.aborted;
    if (!isCurrent()) return { ok: false };
    if (entries.length === 0) return { ok: true };
    const { images, references } = partitionSelection(entries);

    if (request.imagesOnly && references.length > 0) {
      return { ok: false, error: this.deps.t("imagesOnlyHint") };
    }

    const builtRefs =
      references.length > 0
        ? buildFileReferences(references)
        : { references: [], unsupportedPaths: [] };
    if (builtRefs.unsupportedPaths.length > 0) {
      return {
        ok: false,
        error: formatMessage(this.deps.t("errorUnsupportedPaths"), {
          paths: builtRefs.unsupportedPaths.join(", "),
        }),
      };
    }

    let imageFiles: File[] = [];
    if (images.length > 0) {
      try {
        imageFiles = await Promise.all(images.map((entry) => this.readImage(entry, signal)));
      } catch (error: unknown) {
        if (!isCurrent()) return { ok: false };
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          error: formatMessage(this.deps.t("errorReadFailed"), { message }),
        };
      }
    }
    if (!isCurrent()) return { ok: false };

    const pendingRefs = builtRefs.references.filter(({ ref }) => !this.insertedRefs.has(ref));
    if (pendingRefs.length > 0) {
      const input = this.deps.resolveSessionInput(request.sessionId);
      if (input === undefined) {
        return { ok: false, error: this.deps.t("errorSessionUnavailable") };
      }
      input.focus();
      if (!isCurrent()) return { ok: false };
      if (!input.addReferences(pendingRefs)) {
        return { ok: false, error: this.deps.t("errorReferenceInsertFailed") };
      }
      if (!isCurrent()) return { ok: false };
      for (const { ref } of pendingRefs) this.insertedRefs.add(ref);
    }

    if (imageFiles.length > 0) {
      if (!this.deliver(request.fileInput, imageFiles)) {
        return { ok: false, error: this.deps.t("errorComposerUnavailable") };
      }
    }

    if (!isCurrent()) return { ok: false };
    this.close();
    return { ok: true };
  }

  dispose(): void {
    this.cancelPendingDirectory();
    this.active = null;
    this.listeners.clear();
  }

  private cancelPendingDirectory(): void {
    if (this.active !== null && this.active.kind === "directory") {
      const pending = this.active;
      this.active = null;
      pending.resolve(null);
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
