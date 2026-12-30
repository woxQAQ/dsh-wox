/**
 * Reversible runtime bridge onto `@deepseek-ai/dsh-client-ui-primitives/client`.
 *
 * Replaces `FileTypeIcon`, `classifyFileType`, and `classifyLinkPath` uniformly
 * with `@lobehub/assets-fileicon` across every DSH surface (`FileTree`,
 * `TextTitle`, `TextPreview`, `OfficeBody`, `PresentedFileCard`, `ChangedFiles`,
 * `FileCard`, `UserContent`, `QueueDock`, `PlanPreview`, `dsh-diff-fast`,
 * `dsh-file-picker`, etc.), and cleanly restores the stock exports on disposal.
 */

import { useId, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import type {
  FileTypeIconProps,
  FileTypeProjectContext,
  LinkIconKind,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import { classifyLobeFileIcon } from "./lobe-map.ts";
import {
  ICON_INSTANCE_ID_TOKEN,
  type FileIconRegistry,
  type ResolvedIconVisual,
} from "./registry.ts";

export interface MutablePrimitivesExports {
  FileTypeIcon: (props: FileTypeIconProps) => ReactNode;
  classifyFileType: (path: string, context?: FileTypeProjectContext) => string;
  classifyLinkPath?: (path: string) => LinkIconKind;
}

function CustomSvgArtworkIcon({
  artwork,
  size,
  className,
}: {
  readonly artwork: string;
  readonly size: number;
  readonly className?: string | undefined;
}): ReactElement {
  const instanceId = `dsh-file-icon-${useId().replace(/[^\w-]/g, "")}`;
  const markup = artwork.replaceAll(ICON_INSTANCE_ID_TOKEN, instanceId);
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 20 20"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

export function LobeFileIconView({
  visual,
  size = 28,
  className,
}: {
  readonly visual: ResolvedIconVisual;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
}): ReactElement {
  if (visual.kind === "artwork") {
    return <CustomSvgArtworkIcon artwork={visual.artwork} size={size} className={className} />;
  }
  const src = visual.kind === "asset" ? visual.url : visual.src;
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      className={className}
      data-lobe-file-icon={visual.kind === "asset" ? visual.iconName : undefined}
      style={{
        width: size,
        height: size,
        display: "block",
        flexShrink: 0,
        objectFit: "contain",
      }}
    />
  );
}

export function installPrimitivesBridge(
  primitives: MutablePrimitivesExports,
  registry: FileIconRegistry,
): () => void {
  const originalClassifyFileType = primitives.classifyFileType;
  const originalFileTypeIcon = primitives.FileTypeIcon;
  const originalClassifyLinkPath = primitives.classifyLinkPath;

  const wrappedClassifyFileType = (path: string, _context?: FileTypeProjectContext): string => {
    const custom = registry.matchPath(path);
    if (custom !== undefined) return custom.id;
    return classifyLobeFileIcon(path);
  };

  const wrappedFileTypeIcon = (props: FileTypeIconProps): ReactNode => {
    useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);
    const visual =
      "path" in props
        ? registry.resolveFileVisual(props.path)
        : registry.resolveKindVisual(props.kind);
    return <LobeFileIconView visual={visual} size={props.size} className={props.className} />;
  };

  const wrappedClassifyLinkPath =
    originalClassifyLinkPath === undefined
      ? undefined
      : (path: string): LinkIconKind => registry.classifyLinkPath(path);

  primitives.classifyFileType = wrappedClassifyFileType;
  primitives.FileTypeIcon = wrappedFileTypeIcon;
  if (wrappedClassifyLinkPath !== undefined) {
    primitives.classifyLinkPath = wrappedClassifyLinkPath;
  }

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (primitives.classifyFileType === wrappedClassifyFileType) {
      primitives.classifyFileType = originalClassifyFileType;
    }
    if (primitives.FileTypeIcon === wrappedFileTypeIcon) {
      primitives.FileTypeIcon = originalFileTypeIcon;
    }
    if (
      wrappedClassifyLinkPath !== undefined &&
      originalClassifyLinkPath !== undefined &&
      primitives.classifyLinkPath === wrappedClassifyLinkPath
    ) {
      primitives.classifyLinkPath = originalClassifyLinkPath;
    }
  };
}
