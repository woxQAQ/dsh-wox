/** Client locale dictionaries for `dsh-fonts`. */

export const FONTS_LOCALE_NS = "dsh-fonts";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    "dsh-fonts": FontsLocaleKey;
  }
}

export const zh = {
  "fontSize.text.title": "字号大小",
  "fontSize.text.description": "仅影响会话内容的字号",
  "fontSize.text.increase": "增大字号",
  "fontSize.text.decrease": "减小字号",
  "fontSize.code.title": "代码字号",
  "fontSize.code.description": "用于代码块、行内代码与工具输出",
  "fontSize.code.increase": "增大代码字号",
  "fontSize.code.decrease": "减小代码字号",
  "fontSize.terminal.title": "终端字号",
  "fontSize.terminal.description": "用于侧栏终端",
  "fontSize.terminal.increase": "增大终端字号",
  "fontSize.terminal.decrease": "减小终端字号",
  "fontSize.unit": "px",
  "fontSize.more": "更多字体设置",
  "fontFamily.ui.title": "UI 字体",
  "fontFamily.ui.description": "用于侧栏、设置、按钮等界面元素。留空使用默认字体",
  "fontFamily.text.title": "正文字体",
  "fontFamily.text.description": "用于会话正文与 Markdown 内容。留空跟随 UI 字体或默认字体",
  "fontFamily.code.title": "代码字体",
  "fontFamily.code.description":
    "用于代码块、行内代码与工具输出（仅筛选系统等宽字体）。留空使用默认字体",
  "fontFamily.terminal.title": "终端字体",
  "fontFamily.terminal.description": "用于侧栏终端（仅筛选系统等宽字体）。留空使用默认字体",
  "fontFamily.default": "默认",
  "fontFamily.defaultOption": "默认（系统内置字体栈）",
  "fontFamily.searchPlaceholder": "搜索系统字体或输入字体列表…",
  "fontFamily.searchPlaceholderMono": "搜索等宽字体或输入字体列表…",
  "fontFamily.loading": "正在读取系统字体…",
  "fontFamily.empty": "未找到匹配的字体",
  "fontFamily.loadError": "无法读取系统字体列表，可直接输入字体名后按 Enter",
  "fontFamily.refresh": "刷新系统字体列表",
  "fontFamily.clear": "恢复默认字体",
  "fontFamily.useCustom": "使用自定义字体「{value}」",
  "fontFamily.monoBadge": "仅等宽",
  "fontFamily.count": "共 {count} 款",
  "fontFamily.countFiltered": "{shown} / {total} 款",
} satisfies Record<string, string>;

export type FontsLocaleKey = keyof typeof zh;

export const en = {
  "fontSize.text.title": "Font size",
  "fontSize.text.description": "Only affects conversation content",
  "fontSize.text.increase": "Increase font size",
  "fontSize.text.decrease": "Decrease font size",
  "fontSize.code.title": "Code font size",
  "fontSize.code.description": "Used for code blocks, inline code, and tool output",
  "fontSize.code.increase": "Increase code font size",
  "fontSize.code.decrease": "Decrease code font size",
  "fontSize.terminal.title": "Terminal font size",
  "fontSize.terminal.description": "Used for the sidebar terminal",
  "fontSize.terminal.increase": "Increase terminal font size",
  "fontSize.terminal.decrease": "Decrease terminal font size",
  "fontSize.unit": "px",
  "fontSize.more": "More font settings",
  "fontFamily.ui.title": "UI font",
  "fontFamily.ui.description":
    "Used for sidebar, settings, buttons, and interface chrome. Leave empty for the default",
  "fontFamily.text.title": "Text font",
  "fontFamily.text.description":
    "Used for conversation text and Markdown content. Leave empty to follow UI or default font",
  "fontFamily.code.title": "Code font",
  "fontFamily.code.description":
    "Used for code blocks, inline code, and tool output (monospace fonts only). Leave empty for the default",
  "fontFamily.terminal.title": "Terminal font",
  "fontFamily.terminal.description":
    "Used for the sidebar terminal (monospace fonts only). Leave empty for the default",
  "fontFamily.default": "Default",
  "fontFamily.defaultOption": "Default (built-in font stack)",
  "fontFamily.searchPlaceholder": "Search system fonts or enter a list…",
  "fontFamily.searchPlaceholderMono": "Search monospace fonts or enter a list…",
  "fontFamily.loading": "Loading system fonts…",
  "fontFamily.empty": "No matching fonts",
  "fontFamily.loadError": "Could not load system fonts; enter a font name and press Enter",
  "fontFamily.refresh": "Refresh system font list",
  "fontFamily.clear": "Reset to default font",
  "fontFamily.useCustom": 'Use custom "{value}"',
  "fontFamily.monoBadge": "Monospace",
  "fontFamily.count": "{count} fonts",
  "fontFamily.countFiltered": "{shown} / {total}",
} satisfies Record<FontsLocaleKey, string>;

export const ja = {
  ...en,
  "fontSize.text.title": "フォントサイズ",
  "fontSize.text.description": "会話コンテンツにのみ適用",
  "fontSize.code.title": "コードのフォントサイズ",
  "fontSize.terminal.title": "ターミナルのフォントサイズ",
  "fontSize.more": "その他のフォント設定",
  "fontFamily.ui.title": "UI フォント",
  "fontFamily.ui.description":
    "サイドバー、設定、ボタンなどの UI 要素に使用します。空欄の場合はデフォルトを使用",
  "fontFamily.text.title": "テキストフォント",
  "fontFamily.text.description":
    "会話本文と Markdown コンテンツに使用します。空欄の場合は UI またはデフォルトに従います",
  "fontFamily.code.title": "コードフォント",
  "fontFamily.code.description":
    "コードブロック・インラインコード・ツール出力用（等幅フォントのみ）。空欄でデフォルト",
  "fontFamily.terminal.title": "ターミナルフォント",
  "fontFamily.terminal.description": "サイドバーターミナル用（等幅フォントのみ）。空欄でデフォルト",
  "fontFamily.default": "デフォルト",
  "fontFamily.monoBadge": "等幅のみ",
} satisfies Record<FontsLocaleKey, string>;

export const es = { ...en } satisfies Record<FontsLocaleKey, string>;
export const fr = { ...en } satisfies Record<FontsLocaleKey, string>;
export const de = { ...en } satisfies Record<FontsLocaleKey, string>;
export const ru = { ...en } satisfies Record<FontsLocaleKey, string>;
export const pt = { ...en } satisfies Record<FontsLocaleKey, string>;

export type FontsTranslator = (
  key: FontsLocaleKey,
  params?: Record<string, string | number>,
) => string;

export function formatLocaleParams(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/gu, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}
