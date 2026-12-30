/** Built-in DSH product icons reused for the two-level sidebar rail and header controls. */

import type { ReactNode } from "react";
import {
  FishLogo,
  IconAppsAddOutlineRegular,
  IconLayersOutlineRegular,
  IconNewChatOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconWorkspaceTreeOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives/client";

interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

export function WorkspacesIcon({ size = 18, className }: IconProps): ReactNode {
  return <IconWorkspaceTreeOutlineRegular size={size} className={className} />;
}

export function PanelLeftIcon({ size = 16, className }: IconProps): ReactNode {
  return <IconPanelLeftOutlineRegular size={size} className={className} />;
}

export function NewChatIcon({ size = 15, className }: IconProps): ReactNode {
  return <IconNewChatOutlineRegular size={size} className={className} />;
}

export function AppsMoreIcon({ size = 18, className }: IconProps): ReactNode {
  return <IconAppsAddOutlineRegular size={size} className={className} />;
}

export function FallbackSectionIcon({ size = 18, className }: IconProps): ReactNode {
  return <IconLayersOutlineRegular size={size} className={className} />;
}

export function BrandFallbackMark({ size = 22, className }: IconProps): ReactNode {
  return <FishLogo size={size} className={className} />;
}
