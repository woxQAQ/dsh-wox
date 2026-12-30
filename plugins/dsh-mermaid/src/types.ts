/** Shared configuration contract between Host and Client halves of `dsh-mermaid`. */

export type MermaidDefaultView = "diagram" | "source";

export interface MermaidConfig {
  /** Initial presentation mode for settled Mermaid fences in Chat. */
  defaultView: MermaidDefaultView;
  /** Maximum inline height (px) before collapsing tall diagrams with an expand toggle (0 disables collapsing). */
  maxInlineHeight: number;
}

export const DEFAULT_MERMAID_CONFIG: MermaidConfig = {
  defaultView: "diagram",
  maxInlineHeight: 460,
};
