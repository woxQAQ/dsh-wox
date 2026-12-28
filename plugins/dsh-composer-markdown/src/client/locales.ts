export const en = {
  "open": "Markdown formatting",
  "heading": "Heading",
  "bold": "Bold",
  "italic": "Italic",
  "strike": "Strikethrough",
  "code": "Inline code",
  "fence": "Code block",
  "quote": "Quote",
  "list": "Bullet list",
  "task": "Task list",
  "link": "Link",
  "failed": "Could not format this selection. Place the cursor outside references and try again.",
  "close": "Close Markdown"
}
export const zh: Record<keyof typeof en, string> = {
  "open": "Markdown 排版",
  "heading": "标题",
  "bold": "粗体",
  "italic": "斜体",
  "strike": "删除线",
  "code": "行内代码",
  "fence": "代码块",
  "quote": "引用",
  "list": "无序列表",
  "task": "任务列表",
  "link": "链接",
  "failed": "无法格式化此选区，请将光标移到引用外再试。",
  "close": "关闭 Markdown"
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    composerMarkdown: keyof typeof en
  }
}
