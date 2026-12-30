/**
 * Built-in DSH product icons, symbol-kind badges, and file/folder icon adapters
 * that reuse `@deepseek-ai/dsh-client-ui-primitives/client` and optional
 * `ctx.fileIcons` from `dsh-file-icons` seamlessly.
 */

import { memo, type ReactNode } from "react";
import {
  FileTypeIcon,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconChevronsUpDownOutlineRegular,
  IconCloseOutlineRegular,
  IconCodeOutlineRegular,
  IconCompareSplitOutlineRegular,
  IconEyeOutlineRegular,
  IconFlatListOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenOutlineRegular,
  IconGoalOutlineRegular,
  IconInspectOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconWrapLinesOutlineRegular,
  PermissionIconReadOnlyRegular,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { SymbolKindNumber } from "../shared.ts";

export interface FileIconsBridgeLike {
  readonly resolveFolderUrl?: (pathOrName: string, expanded: boolean) => string;
  readonly isFolderIconsEnabled?: () => boolean;
}

interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

/** Code brackets glyph for the L1 activity rail. */
export function CodeBrowserRailIcon({ size = 18, className }: IconProps): ReactNode {
  return <IconInspectOutlineRegular size={size} className={className} />;
}

export function ChevronRightIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconChevronRightOutlineRegular size={size} className={className} />;
}

export function ChevronDownIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconChevronDownOutlineRegular size={size} className={className} />;
}

export function SearchIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconSearchOutlineRegular size={size} className={className} />;
}

export function RefreshIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconRefreshOutlineRegular size={size} className={className} />;
}

export function CollapseAllIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconChevronsUpDownOutlineRegular size={size} className={className} />;
}

export function CheckIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconCheckOutlineRegular size={size} className={className} />;
}

export function TargetIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconGoalOutlineRegular size={size} className={className} />;
}

export function ArrowLeftIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconChevronLeftOutlineRegular size={size} className={className} />;
}

export function ArrowRightIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconChevronRightOutlineRegular size={size} className={className} />;
}

export function CloseIcon({ size = 13, className }: IconProps): ReactNode {
  return <IconCloseOutlineRegular size={size} className={className} />;
}

export function LockIcon({ size = 12, className }: IconProps): ReactNode {
  return <PermissionIconReadOnlyRegular size={size} className={className} />;
}

export function WrapIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconWrapLinesOutlineRegular size={size} className={className} />;
}

export function SymbolIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconFlatListOutlineRegular size={size} className={className} />;
}

export function PreviewIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconEyeOutlineRegular size={size} className={className} />;
}

export function SplitPreviewIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconCompareSplitOutlineRegular size={size} className={className} />;
}

export function SourceCodeIcon({ size = 14, className }: IconProps): ReactNode {
  return <IconCodeOutlineRegular size={size} className={className} />;
}

export function FolderSvgIcon({
  expanded,
  size = 15,
  className,
}: {
  readonly expanded: boolean;
  readonly size?: number;
  readonly className?: string;
}): ReactNode {
  return expanded ? (
    <IconFolderOpenOutlineRegular size={size} className={className} />
  ) : (
    <IconFolderCloseRegular size={size} className={className} />
  );
}

/** File icon leveraging DSH's `FileTypeIcon` (automatically upgraded by `dsh-file-icons`). */
export const BrowserFileIcon = memo(function BrowserFileIcon({
  path,
  size = 15,
}: {
  readonly path: string;
  readonly size?: number;
}) {
  return <FileTypeIcon path={path} size={size} className="dcb-file-icon" />;
});

/** Folder icon using `dsh-file-icons` semantic folder SVGs when available, else DSH built-in folder icons. */
export const BrowserFolderIcon = memo(function BrowserFolderIcon({
  name,
  expanded,
  size = 15,
  fileIcons,
}: {
  readonly name: string;
  readonly expanded: boolean;
  readonly size?: number;
  readonly fileIcons?: FileIconsBridgeLike | undefined;
}) {
  const url =
    fileIcons?.isFolderIconsEnabled?.() !== false
      ? fileIcons?.resolveFolderUrl?.(name, expanded)
      : undefined;

  if (typeof url === "string" && url.length > 0) {
    return (
      <img
        src={url}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        className="dcb-folder-img"
        draggable={false}
      />
    );
  }
  return <FolderSvgIcon expanded={expanded} size={size} className="dcb-folder-svg" />;
});

interface SymbolBadgeSpec {
  readonly glyph: string;
  readonly tone: "type" | "fn" | "var" | "const" | "mod" | "prop";
}

function badgeForSymbolKind(kind: SymbolKindNumber): SymbolBadgeSpec {
  switch (kind) {
    case 5:
      return { glyph: "C", tone: "type" }; // Class
    case 11:
      return { glyph: "I", tone: "type" }; // Interface
    case 23:
      return { glyph: "S", tone: "type" }; // Struct
    case 10:
      return { glyph: "E", tone: "type" }; // Enum
    case 26:
      return { glyph: "T", tone: "type" }; // TypeParameter / Type
    case 12:
      return { glyph: "ƒ", tone: "fn" }; // Function
    case 6:
      return { glyph: "m", tone: "fn" }; // Method
    case 9:
      return { glyph: "c", tone: "fn" }; // Constructor
    case 2:
    case 3:
    case 4:
      return { glyph: "M", tone: "mod" }; // Module / Namespace / Package
    case 7:
    case 8:
    case 20:
      return { glyph: "p", tone: "prop" }; // Property / Field / Key
    case 14:
    case 22:
      return { glyph: "K", tone: "const" }; // Constant / EnumMember
    case 15:
      return { glyph: "#", tone: "mod" }; // Heading / String
    default:
      return { glyph: "v", tone: "var" };
  }
}

export const SymbolKindBadge = memo(function SymbolKindBadge({
  kind,
}: {
  readonly kind: SymbolKindNumber;
}) {
  const spec = badgeForSymbolKind(kind);
  return (
    <span className={`dcb-sym-badge dcb-sym-${spec.tone}`} aria-hidden="true">
      {spec.glyph}
    </span>
  );
});
