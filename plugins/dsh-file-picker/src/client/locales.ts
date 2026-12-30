/** Localized copy for the in-app composer file picker (`file-picker` namespace). */

export const FILE_PICKER_LOCALE_NS = "dsh-file-picker";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    "dsh-file-picker": FilePickerLocaleKey;
  }
}

export const zh = {
  title: "选择文件",
  titleImages: "选择图片",
  titleDirectory: "打开目录",
  workspace: "工作区",
  home: "主目录",
  editPath: "编辑路径",
  filterPlaceholder: "筛选当前目录…",
  clearFilter: "清除筛选",
  showHidden: "显示隐藏文件",
  cancel: "取消",
  confirm: "添加",
  confirmDirectory: "打开此目录",
  confirmCount: "添加 ({count})",
  confirming: "添加中…",
  loading: "加载中…",
  emptyDir: "此目录为空",
  noMatches: "无匹配项",
  truncated: "仅显示前部分条目，可输入路径或筛选定位",
  selectFolder: "选择文件夹 {name}",
  deselectFolder: "取消选择文件夹 {name}",
  removeSelection: "移除 {name}",
  clearSelection: "清空",
  selectedCount: "已选 {count} 项",
  imagesOnlyHint: "当前会话仅支持添加 PNG、JPG、WebP、GIF 图片",
  errorSessionUnavailable: "当前会话不可用，无法添加文件",
  errorComposerUnavailable: "输入框当前不可用，无法添加图片",
  errorUnsupportedPaths: "部分路径包含无法引用的字符：{paths}",
  errorReferenceInsertFailed: "无法将所选文件引用插入输入框",
  errorReadFailed: "读取文件失败：{message}",
} as const;

export type FilePickerLocaleKey = keyof typeof zh;
export type FilePickerLocaleDict = Record<FilePickerLocaleKey, string>;

export const en: FilePickerLocaleDict = {
  title: "Select Files",
  titleImages: "Select Images",
  titleDirectory: "Open Folder",
  workspace: "Workspace",
  home: "Home",
  editPath: "Edit path",
  filterPlaceholder: "Filter this folder…",
  clearFilter: "Clear filter",
  showHidden: "Show hidden files",
  cancel: "Cancel",
  confirm: "Add",
  confirmDirectory: "Open Folder",
  confirmCount: "Add ({count})",
  confirming: "Adding…",
  loading: "Loading…",
  emptyDir: "This folder is empty",
  noMatches: "No matching items",
  truncated: "Showing the first entries only — edit the path or filter to locate more",
  selectFolder: "Select folder {name}",
  deselectFolder: "Deselect folder {name}",
  removeSelection: "Remove {name}",
  clearSelection: "Clear",
  selectedCount: "{count} selected",
  imagesOnlyHint: "This session only accepts PNG, JPG, WebP, or GIF images",
  errorSessionUnavailable: "Session is unavailable; cannot add files",
  errorComposerUnavailable: "Composer is currently unavailable; cannot attach images",
  errorUnsupportedPaths: "Some paths contain unsupported characters: {paths}",
  errorReferenceInsertFailed: "Could not insert file references into the composer",
  errorReadFailed: "Failed to read file: {message}",
};

export const FILE_PICKER_DICTIONARIES = {
  zh,
  en,
  ja: en,
  es: en,
  fr: en,
  de: en,
  ru: en,
  pt: en,
} as const;

/** Interpolate `{name}` placeholders cleanly when formatting localized copy. */
export function formatMessage(template: string, params?: Record<string, string | number>): string {
  if (params === undefined) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/gu, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match,
  );
}
