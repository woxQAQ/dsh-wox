/** Built-in DSH product icons adapted with toolbar/lightbox default sizes. */

import type { ReactNode } from "react";
import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconDownloadOutlineRegular,
  IconFullscreenOutlineRegular,
  IconHubOutlineRegular,
  IconInspectOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives/client";

interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

export function IconDiagram({ size = 14, className }: IconProps): ReactNode {
  return <IconHubOutlineRegular size={size} className={className} />;
}

export function IconCode({ size = 14, className }: IconProps): ReactNode {
  return <IconInspectOutlineRegular size={size} className={className} />;
}

export function IconCopy({ size = 14, className }: IconProps): ReactNode {
  return <IconCopyOutlineRegular size={size} className={className} />;
}

export function IconCheck({ size = 14, className }: IconProps): ReactNode {
  return <IconCheckOutlineRegular size={size} className={className} />;
}

export function IconDownload({ size = 14, className }: IconProps): ReactNode {
  return <IconDownloadOutlineRegular size={size} className={className} />;
}

export function IconExpand({ size = 14, className }: IconProps): ReactNode {
  return <IconFullscreenOutlineRegular size={size} className={className} />;
}

export function IconClose({ size = 15, className }: IconProps): ReactNode {
  return <IconCloseOutlineRegular size={size} className={className} />;
}

export function IconChevronDown({ size = 13, className }: IconProps): ReactNode {
  return <IconChevronDownOutlineRegular size={size} className={className} />;
}

export function IconChevronUp({ size = 13, className }: IconProps): ReactNode {
  return <IconChevronUpOutlineRegular size={size} className={className} />;
}
