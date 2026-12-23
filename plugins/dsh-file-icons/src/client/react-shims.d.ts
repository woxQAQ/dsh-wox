/**
 * Minimal React / JSX + DSH dev-only type shims for offline Nix + TypeScript checks.
 * At runtime in DSH Web UI, `react` and `react/jsx-runtime` come from
 * `@deepseek-ai/dsh-client-ui-react`'s shared browser module table;
 * `@deepseek-ai/dsh-client-config/types` is an erased type-only import.
 */

declare module '@deepseek-ai/dsh-client-config/types' {
  export interface SyncedConfigRef<T> {
    get(): T | undefined
    subscribe(listener: () => void): () => void
  }

  export type SyncedConfig<T extends object> = {
    readonly [K in keyof T]?: SyncedConfigRef<T[K]>
  }
}

declare module 'react' {
  export type Key = string | number | bigint

  export type ReactNode =
    | ReactElement
    | string
    | number
    | bigint
    | boolean
    | null
    | undefined
    | Iterable<ReactNode>

  export interface ReactElement<P = unknown, T = unknown> {
    type: T
    props: P
    key: string | null
  }

  export interface SVGProps<T = SVGSVGElement> {
    key?: Key | null | undefined
    xmlns?: string | undefined
    width?: number | string | undefined
    height?: number | string | undefined
    viewBox?: string | undefined
    className?: string | undefined
    'aria-hidden'?: boolean | 'true' | 'false' | undefined
    dangerouslySetInnerHTML?: { readonly __html: string } | undefined
    children?: ReactNode | undefined
  }

  export function useId(): string
  export function useSyncExternalStore<Snapshot>(
    subscribe: (onStoreChange: () => void) => () => void,
    getSnapshot: () => Snapshot,
    getServerSnapshot?: () => Snapshot,
  ): Snapshot
  export const Fragment: unique symbol

  export namespace JSX {
    export type Element = ReactElement
    export interface ElementChildrenAttribute {
      children: object
    }
    export interface IntrinsicElements {
      svg: SVGProps<SVGSVGElement>
    }
  }
}

declare module 'react/jsx-runtime' {
  import type { Key, ReactElement, ReactNode } from 'react'
  export { Fragment } from 'react'
  export type { JSX } from 'react'
  export function jsx(type: unknown, props: Record<string, unknown>, key?: Key): ReactElement
  export function jsxs(type: unknown, props: Record<string, unknown>, key?: Key): ReactElement
  export function jsxDEV(type: unknown, props: Record<string, unknown>, key?: Key): ReactElement
  export type { ReactNode }
}
