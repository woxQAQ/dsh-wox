/**
 * Shared configuration contract between the Host and Client halves of `dsh-file-icons`.
 */

export interface FileIconsConfig {
  /** Enable Nix file-type icons (`*.nix`, and optionally `flake.lock`). */
  readonly enableNix: boolean
  /** Enable Justfile file-type icons (`justfile`, `.justfile`, `*.just`, `*.justfile`). */
  readonly enableJustfile: boolean
  /** Map `flake.lock` to the Nix icon instead of the default JSON/other icon. */
  readonly matchFlakeLock: boolean
}

export const DEFAULT_FILE_ICONS_CONFIG: FileIconsConfig = {
  enableNix: true,
  enableJustfile: true,
  matchFlakeLock: true,
}
