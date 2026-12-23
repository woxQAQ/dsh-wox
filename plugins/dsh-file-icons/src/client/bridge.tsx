/**
 * Non-invasive runtime bridge onto `@deepseek-ai/dsh-client-ui-primitives/client`.
 *
 * All DSH surfaces (`FileTree`, `TextTitle`, `TextPreview`, `PresentedFileCard`,
 * `ChangedFiles`, `FileCard`, `UserContent`, `QueueDock`, `DiffFile`, etc.) read
 * `FileTypeIcon`, `classifyFileType`, and `classifyLinkPath` dynamically from the
 * shared `ui-primitives` module exports object. Wrapping those three exports with
 * reversible delegates extends every surface uniformly and restores originals on
 * plugin disposal or HMR reload.
 */

import { useId, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import type {
  FileTypeIconProps,
  FileTypeProjectContext,
  LinkIconKind,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ICON_INSTANCE_ID_TOKEN } from './artwork.ts'
import type { FileIconRegistry } from './registry.ts'

export interface MutablePrimitivesExports {
  FileTypeIcon: (props: FileTypeIconProps) => ReactNode
  classifyFileType: (path: string, context?: FileTypeProjectContext) => string
  classifyLinkPath?: (path: string) => LinkIconKind
}

function CustomSquareFileIcon({
  artwork,
  size = 28,
  className,
}: {
  readonly artwork: string
  readonly size?: number | undefined
  readonly className?: string | undefined
}): ReactElement {
  const instanceId = `dsh-file-icon-${useId().replace(/[^\w-]/g, '')}`
  const markup = artwork.replaceAll(ICON_INSTANCE_ID_TOKEN, instanceId)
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
  )
}

export function installPrimitivesBridge(
  primitives: MutablePrimitivesExports,
  registry: FileIconRegistry,
): () => void {
  const originalClassifyFileType = primitives.classifyFileType
  const originalFileTypeIcon = primitives.FileTypeIcon
  const originalClassifyLinkPath = primitives.classifyLinkPath

  const wrappedClassifyFileType = (path: string, context?: FileTypeProjectContext): string => {
    const matched = registry.matchPath(path)
    if (matched !== undefined) return matched.id
    return originalClassifyFileType(path, context)
  }

  const wrappedFileTypeIcon = (props: FileTypeIconProps): ReactNode => {
    useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion)
    const rule = 'path' in props
      ? registry.matchPath(props.path)
      : registry.getByKind(props.kind)
    if (rule !== undefined) {
      return <CustomSquareFileIcon artwork={rule.artwork} size={props.size} className={props.className} />
    }
    return originalFileTypeIcon(props)
  }

  const wrappedClassifyLinkPath = originalClassifyLinkPath === undefined
    ? undefined
    : (path: string): LinkIconKind => {
        const matched = registry.matchPath(path)
        if (matched !== undefined) return matched.linkKind ?? 'code'
        return originalClassifyLinkPath(path)
      }

  primitives.classifyFileType = wrappedClassifyFileType
  primitives.FileTypeIcon = wrappedFileTypeIcon
  if (wrappedClassifyLinkPath !== undefined) {
    primitives.classifyLinkPath = wrappedClassifyLinkPath
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (primitives.classifyFileType === wrappedClassifyFileType) {
      primitives.classifyFileType = originalClassifyFileType
    }
    if (primitives.FileTypeIcon === wrappedFileTypeIcon) {
      primitives.FileTypeIcon = originalFileTypeIcon
    }
    if (
      wrappedClassifyLinkPath !== undefined
      && originalClassifyLinkPath !== undefined
      && primitives.classifyLinkPath === wrappedClassifyLinkPath
    ) {
      primitives.classifyLinkPath = originalClassifyLinkPath
    }
  }
}
