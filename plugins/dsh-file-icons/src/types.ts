/**
 * Shared configuration contract between the Host and Client halves of `dsh-file-icons`.
 */

export interface FileIconsConfig {
  /** Replace workspace file-tree directory icons with semantic @lobehub/assets-fileicon folder icons. */
  readonly folderIcons: boolean;
  /** Automatically switch icons that ship a `*_light.svg` variant when DSH uses a light theme. */
  readonly themeAware: boolean;
}

export const DEFAULT_FILE_ICONS_CONFIG: FileIconsConfig = {
  folderIcons: true,
  themeAware: true,
};
