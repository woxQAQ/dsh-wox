/** Multi-language UI copy for `dsh-mermaid`. */

export const en = {
  "viewer.label": "Mermaid Diagram",
  "badge.mermaid": "Mermaid",
  "kind.flow": "Flowchart",
  "kind.sequence": "Sequence",
  "kind.pie": "Pie",
  "kind.class": "Class",
  "kind.er": "ER Diagram",
  "kind.mindmap": "Mindmap",
  "kind.git": "Git Graph",
  "kind.gantt": "Gantt",
  "action.diagram": "Diagram",
  "action.source": "Source",
  "action.copy": "Copy",
  "action.copied": "Copied",
  "action.download": "SVG",
  "action.fullscreen": "Fullscreen",
  "action.close": "Close",
  "action.zoomIn": "Zoom in",
  "action.zoomOut": "Zoom out",
  "action.zoomReset": "Reset zoom",
  "action.expand": "Expand diagram",
  "action.collapse": "Collapse diagram",
  "document.empty": "Empty Mermaid diagram.",
  "document.unsupported": "Unsupported Mermaid diagram type: {type}",
  "document.unrecognized": "Unable to render Mermaid syntax; showing source.",
} as const;

export type MermaidLocaleKey = keyof typeof en;
export type MermaidDict = Record<MermaidLocaleKey, string>;

export const zh: MermaidDict = {
  "viewer.label": "Mermaid 图表",
  "badge.mermaid": "Mermaid",
  "kind.flow": "流程图",
  "kind.sequence": "时序图",
  "kind.pie": "饼图",
  "kind.class": "类图",
  "kind.er": "ER 图",
  "kind.mindmap": "思维导图",
  "kind.git": "Git 提交图",
  "kind.gantt": "甘特图",
  "action.diagram": "图表",
  "action.source": "源码",
  "action.copy": "复制",
  "action.copied": "已复制",
  "action.download": "导出 SVG",
  "action.fullscreen": "全屏查看",
  "action.close": "关闭",
  "action.zoomIn": "放大",
  "action.zoomOut": "缩小",
  "action.zoomReset": "重置缩放",
  "action.expand": "展开全部",
  "action.collapse": "收起图表",
  "document.empty": "空的 Mermaid 图表。",
  "document.unsupported": "暂不支持的 Mermaid 图表类型：{type}",
  "document.unrecognized": "无法解析该 Mermaid 语法，以下显示源码。",
};

export const ja: MermaidDict = {
  ...en,
  "viewer.label": "Mermaid 図",
  "action.diagram": "図",
  "action.source": "ソース",
  "action.copy": "コピー",
  "action.copied": "コピー済み",
  "action.fullscreen": "全画面",
  "action.close": "閉じる",
  "action.expand": "展開",
  "action.collapse": "折りたたむ",
};
export const es: MermaidDict = { ...en };
export const fr: MermaidDict = { ...en };
export const de: MermaidDict = { ...en };
export const ru: MermaidDict = { ...en };
export const pt: MermaidDict = { ...en };

export const MERMAID_LOCALE_NS = "mermaid";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    mermaid: MermaidLocaleKey;
  }
}
