/**
 * Standalone right-sidebar document preview body for `.mmd` and `.mermaid` files.
 */

import { useMemo, type ReactNode } from "react";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { DocumentPreviewProps } from "@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client";
import type {} from "@deepseek-ai/dsh-client-ui-theme/client";
import { parseMermaid } from "../mermaid/index.ts";
import type { MERMAID_LOCALE_NS } from "./locales.ts";
import { MermaidDiagramCard } from "./MermaidDiagram.tsx";

export type MermaidDocumentBodyProps = DocumentPreviewProps & PropsLocale<typeof MERMAID_LOCALE_NS>;

export function MermaidDocumentBody({
  content,
  useTheme,
  useDocumentPortal,
  t,
}: MermaidDocumentBodyProps): ReactNode {
  const activeTheme = useTheme((s) => s.active);
  const Portal = useDocumentPortal();
  const text = content.kind === "text" ? content.text : "";
  const parsed = useMemo(() => (text.trim().length > 0 ? parseMermaid(text) : undefined), [text]);

  if (content.kind !== "text") return null;

  if (text.trim().length === 0) {
    return (
      <div className="dsh-mermaid-doc" data-mermaid-document>
        <div className="dsh-mermaid-doc-body">
          <div className="dsh-mermaid-doc-notice">{t("document.empty")}</div>
        </div>
      </div>
    );
  }

  const rawPre = <pre className="dsh-mermaid-doc-pre">{text}</pre>;

  if (!content.eof) {
    return (
      <div className="dsh-mermaid-doc" data-mermaid-document>
        <div className="dsh-mermaid-doc-body">{rawPre}</div>
      </div>
    );
  }

  if (parsed === undefined) {
    return (
      <div className="dsh-mermaid-doc" data-mermaid-document>
        <div className="dsh-mermaid-doc-body">
          <div className="dsh-mermaid-doc-notice">{t("document.unrecognized")}</div>
          {rawPre}
        </div>
      </div>
    );
  }

  if (parsed.kind === "unsupported") {
    return (
      <div className="dsh-mermaid-doc" data-mermaid-document>
        <div className="dsh-mermaid-doc-body">
          <div className="dsh-mermaid-doc-notice">
            {t("document.unsupported", { type: parsed.diagramType })}
          </div>
          {rawPre}
        </div>
      </div>
    );
  }

  return (
    <div className="dsh-mermaid-doc" data-mermaid-document>
      <div className="dsh-mermaid-doc-body">
        <MermaidDiagramCard
          code={text}
          colorScheme={activeTheme.colorScheme}
          themeRevision={activeTheme}
          maxInlineHeight={0}
          initialView="diagram"
          t={t}
          Portal={Portal}
          sourceSlot={rawPre}
          fullPane
        />
      </div>
    </div>
  );
}
