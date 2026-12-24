/**
 * Minimal DSH dev-only type shim for offline Nix + TypeScript checks.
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
