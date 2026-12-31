/**
 * Standard `tool.call.toolview` renderer for `key: 'acp_tool'`.
 *
 * Reads the structured `AcpToolMeta` written onto standard DSH `tool/call`
 * arguments and `tool/result.meta.acp`, rendering directly inside DSH's native
 * `ToolCallTree` with zero custom session-event plumbing.
 */

import { useCallback, useMemo, useState } from "react";
import type { AcpToolMeta } from "../shared.ts";

interface ToolViewPropsLike {
  readonly block?: {
    readonly phase?: string;
    readonly argsRaw?: string;
    readonly meta?: { readonly acp?: AcpToolMeta } | null;
    readonly isError?: boolean;
  };
  readonly cwd?: string;
  readonly openFile?: (path: string, opts?: { line?: number }) => void;
  readonly useDisclosure?: () => { expanded: boolean; toggle: () => void };
}

function parseToolMeta(block: ToolViewPropsLike["block"]): AcpToolMeta {
  if (block?.meta && typeof block.meta === "object" && block.meta.acp) {
    return block.meta.acp;
  }
  if (typeof block?.argsRaw === "string" && block.argsRaw.length > 0) {
    try {
      const parsed = JSON.parse(block.argsRaw) as Partial<AcpToolMeta>;
      if (parsed && typeof parsed === "object" && typeof parsed.tool === "string") {
        return {
          tool: parsed.tool,
          kind: parsed.kind ?? "other",
          status: parsed.status ?? "running",
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
          ...(parsed.command !== undefined ? { command: parsed.command } : {}),
          ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
          ...(parsed.path !== undefined ? { path: parsed.path } : {}),
          ...(parsed.line !== undefined ? { line: parsed.line } : {}),
          ...(parsed.diffs !== undefined ? { diffs: parsed.diffs } : {}),
          ...(parsed.output !== undefined ? { output: parsed.output } : {}),
          ...(parsed.exitCode !== undefined ? { exitCode: parsed.exitCode } : {}),
        };
      }
    } catch {
      // Partial JSON while streaming; fall through to default.
    }
  }
  return { tool: "acp_tool", kind: "other", status: "running" };
}

function kindLabel(meta: AcpToolMeta): string {
  switch (meta.kind) {
    case "execute":
      return "Run command";
    case "edit":
      return "Edit file";
    case "read":
      return "Read file";
    case "search":
      return "Search";
    case "fetch":
      return "Web fetch";
    case "delete":
      return "Delete file";
    case "move":
      return "Move file";
    default:
      return meta.tool;
  }
}

export function AcpToolView(props: ToolViewPropsLike) {
  const meta = useMemo(() => parseToolMeta(props.block), [props.block]);
  const [localOpen, setLocalOpen] = useState(false);
  const injected = typeof props.useDisclosure === "function" ? props.useDisclosure() : null;
  const expanded = injected ? injected.expanded : localOpen;
  const toggle = injected ? injected.toggle : () => setLocalOpen((v) => !v);

  const running = meta.status === "running" && props.block?.phase !== "result";
  const failed = meta.status === "failed" || props.block?.isError === true;
  const summary = meta.path ?? meta.command ?? meta.title ?? "";
  const hasBody = Boolean(meta.output || (meta.diffs && meta.diffs.length > 0) || meta.command);

  const onOpenPath = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      if (!meta.path || typeof props.openFile !== "function") return;
      if (typeof meta.line === "number") props.openFile(meta.path, { line: meta.line });
      else props.openFile(meta.path);
    },
    [meta.path, meta.line, props.openFile],
  );

  return (
    <div
      data-acp-tool={meta.tool}
      data-state={failed ? "error" : running ? "running" : "ok"}
      style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "13px" }}
    >
      <div
        role={hasBody ? "button" : undefined}
        tabIndex={hasBody ? 0 : undefined}
        onClick={hasBody ? toggle : undefined}
        onKeyDown={
          hasBody
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  toggle();
                }
              }
            : undefined
        }
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          cursor: hasBody ? "pointer" : "default",
          color: failed
            ? "var(--dsw-alias-state-error-primary, #ef4444)"
            : "var(--dsw-alias-label-secondary, inherit)",
        }}
      >
        <span style={{ fontWeight: 500, flex: "none" }}>{kindLabel(meta)}</span>
        {summary.length > 0 &&
          (meta.path && typeof props.openFile === "function" && summary === meta.path ? (
            <button
              type="button"
              onClick={onOpenPath}
              style={{
                border: "none",
                background: "none",
                padding: 0,
                font: "inherit",
                color: "inherit",
                textDecoration: "underline dotted",
                cursor: "pointer",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {meta.path}
            </button>
          ) : (
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: "var(--dsw-alias-label-tertiary, inherit)",
              }}
            >
              {summary}
            </span>
          ))}
        {typeof meta.exitCode === "number" && meta.exitCode !== 0 && (
          <span
            style={{
              fontSize: "11px",
              color: "var(--dsw-alias-state-error-primary, #ef4444)",
              fontFamily: "var(--ds-font-family-code, ui-monospace, monospace)",
            }}
          >
            exit {meta.exitCode}
          </span>
        )}
      </div>
      {expanded && hasBody && (
        <pre
          style={{
            margin: "2px 0 4px 12px",
            padding: "8px 10px",
            borderRadius: "var(--dsw-radius-md, 6px)",
            border: "0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2))",
            background: "var(--dsw-alias-markdown-code-block, rgba(127, 127, 127, 0.08))",
            fontFamily: "var(--ds-font-family-code, ui-monospace, monospace)",
            fontSize: "12px",
            lineHeight: 1.45,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: "260px",
            overflowY: "auto",
          }}
        >
          {meta.command ? `$ ${meta.command}\n${meta.output ?? ""}`.trim() : (meta.output ?? "")}
        </pre>
      )}
    </div>
  );
}
