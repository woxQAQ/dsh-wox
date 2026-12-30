/**
 * Interactive Mermaid SVG diagram component with theme-aware layout,
 * tall-diagram collapse/expand, copy/download actions, and zoom/pan lightbox.
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
  type WheelEvent,
} from "react";
import {
  colorToCss,
  cornersPath,
  fmtNum,
  renderMermaidScene,
  serializeSceneToSvg,
  strokeToPathD,
  type RenderedScene,
} from "../mermaid/index.ts";
import type { MermaidLocaleKey } from "./locales.ts";
import { createBrowserTextMeasurer } from "./measure.ts";
import { readHostThemePalette } from "./theme.ts";
import {
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconClose,
  IconCode,
  IconCopy,
  IconDiagram,
  IconDownload,
  IconExpand,
} from "./icons.tsx";

export type TranslateMermaid = (key: MermaidLocaleKey, params?: Record<string, string>) => string;

export type PortalComponent = ComponentType<{ readonly children: ReactNode }>;

function writeClipboardText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  }
  return Promise.resolve(false);
}

function downloadSvgFile(svg: string, filename: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

function kindLabelKey(kind: RenderedScene["kind"]): MermaidLocaleKey {
  switch (kind) {
    case "flow":
      return "kind.flow";
    case "sequence":
      return "kind.sequence";
    case "pie":
      return "kind.pie";
    case "class":
      return "kind.class";
    case "er":
      return "kind.er";
    case "mindmap":
      return "kind.mindmap";
    case "git":
      return "kind.git";
    case "gantt":
      return "kind.gantt";
  }
}

/** Pure React renderer for a `RenderedScene` — zero `dangerouslySetInnerHTML`. */
export const MermaidSceneSvg = memo(function MermaidSceneSvg({
  scene,
  fontFamily,
  className,
}: {
  readonly scene: RenderedScene;
  readonly fontFamily: string;
  readonly className?: string | undefined;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${fmtNum(scene.width)} ${fmtNum(scene.height)}`}
      width={scene.width}
      height={scene.height}
      className={className}
      role="img"
      aria-label={`Mermaid ${scene.kind} diagram`}
    >
      {scene.items.map((item, idx) => {
        switch (item.kind) {
          case "fill": {
            const r = Math.min(item.radius, item.rect.w / 2, item.rect.h / 2);
            return (
              <rect
                key={idx}
                x={item.rect.x}
                y={item.rect.y}
                width={item.rect.w}
                height={item.rect.h}
                rx={r > 0 ? r : undefined}
                ry={r > 0 ? r : undefined}
                fill={colorToCss(item.color)}
              />
            );
          }
          case "corners":
            return (
              <path
                key={idx}
                d={cornersPath(item.rect, item.radii)}
                fill={colorToCss(item.color)}
              />
            );
          case "polygon": {
            const pts = item.points.map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`).join(" ");
            return <polygon key={idx} points={pts} fill={colorToCss(item.color)} />;
          }
          case "path": {
            const d = item.strokes.map(strokeToPathD).filter(Boolean).join(" ");
            if (d.length === 0) return null;
            return (
              <path
                key={idx}
                d={d}
                fill="none"
                stroke={colorToCss(item.color)}
                strokeWidth={item.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={
                  item.dash !== undefined
                    ? `${fmtNum(item.dash[0])} ${fmtNum(item.dash[1])}`
                    : undefined
                }
              />
            );
          }
          case "text":
            return (
              <text
                key={idx}
                x={item.x}
                y={item.y}
                fill={colorToCss(item.color)}
                fontSize={item.size}
                fontFamily={fontFamily}
                fontWeight={item.bold ? 600 : undefined}
                textAnchor={item.align === "center" ? "middle" : "start"}
                dominantBaseline="central"
              >
                {item.text}
              </text>
            );
        }
      })}
    </svg>
  );
});

function MermaidLightbox({
  scene,
  fontFamily,
  code,
  t,
  Portal,
  onClose,
}: {
  readonly scene: RenderedScene;
  readonly fontFamily: string;
  readonly code: string;
  readonly t: TranslateMermaid;
  readonly Portal: PortalComponent;
  readonly onClose: () => void;
}): ReactNode {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const dragOrigin = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(4, Number((z + 0.2).toFixed(2))));
      } else if (e.key === "-") {
        setZoom((z) => Math.max(0.25, Number((z - 0.2).toFixed(2))));
      } else if (e.key === "0") {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const onWheel = useCallback((e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    setZoom((z) => Math.max(0.25, Math.min(4, Number((z + delta).toFixed(2)))));
  }, []);

  const onMouseDown = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      dragOrigin.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
      setDragging(true);
    },
    [pan],
  );

  const onMouseMove = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const origin = dragOrigin.current;
    if (origin === null) return;
    setPan({ x: origin.px + (e.clientX - origin.x), y: origin.py + (e.clientY - origin.y) });
  }, []);

  const onMouseUp = useCallback(() => {
    dragOrigin.current = null;
    setDragging(false);
  }, []);

  const onCopy = useCallback(() => {
    void writeClipboardText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1200);
    });
  }, [code]);

  const onDownload = useCallback(() => {
    downloadSvgFile(serializeSceneToSvg(scene, fontFamily), `mermaid-${scene.kind}.svg`);
  }, [scene, fontFamily]);

  const content = (
    <div
      className="dsh-mermaid-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={t("action.fullscreen")}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dsh-mermaid-lightbox-bar">
        <div className="dsh-mermaid-title">
          <IconDiagram />
          <span>{t("badge.mermaid")}</span>
          <span className="dsh-mermaid-sep">·</span>
          <span className="dsh-mermaid-kind">{t(kindLabelKey(scene.kind))}</span>
        </div>
        <div className="dsh-mermaid-actions">
          <div className="dsh-mermaid-lightbox-zoom">
            <button
              type="button"
              className="dsh-mermaid-btn"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.2).toFixed(2))))}
              aria-label={t("action.zoomOut")}
            >
              −
            </button>
            <button
              type="button"
              className="dsh-mermaid-btn"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              aria-label={t("action.zoomReset")}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="dsh-mermaid-btn"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.2).toFixed(2))))}
              aria-label={t("action.zoomIn")}
            >
              +
            </button>
          </div>
          <button type="button" className="dsh-mermaid-btn" onClick={onCopy}>
            {copied ? <IconCheck /> : <IconCopy />}
            <span>{copied ? t("action.copied") : t("action.copy")}</span>
          </button>
          <button type="button" className="dsh-mermaid-btn" onClick={onDownload}>
            <IconDownload />
            <span>{t("action.download")}</span>
          </button>
          <button
            type="button"
            className="dsh-mermaid-btn"
            onClick={onClose}
            aria-label={t("action.close")}
          >
            <IconClose />
          </button>
        </div>
      </div>
      <div
        className="dsh-mermaid-lightbox-canvas"
        data-dragging={dragging || undefined}
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className="dsh-mermaid-lightbox-surface"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          <MermaidSceneSvg scene={scene} fontFamily={fontFamily} />
        </div>
      </div>
    </div>
  );

  return <Portal>{content}</Portal>;
}

export interface MermaidDiagramCardProps {
  readonly code: string;
  readonly colorScheme: "light" | "dark";
  /** Arbitrary object identity that changes whenever theme tokens update. */
  readonly themeRevision: unknown;
  readonly maxInlineHeight: number;
  readonly initialView: "diagram" | "source";
  readonly t: TranslateMermaid;
  readonly Portal: PortalComponent;
  /** Optional raw code block provided by DSH's fence HOC (`children`) or document preview. */
  readonly sourceSlot?: ReactNode;
  /** When true, never collapses height (used in dedicated document preview tabs). */
  readonly fullPane?: boolean | undefined;
}

export function MermaidDiagramCard({
  code,
  colorScheme,
  themeRevision,
  maxInlineHeight,
  initialView,
  t,
  Portal,
  sourceSlot,
  fullPane = false,
}: MermaidDiagramCardProps): ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState(720);
  const [view, setView] = useState<"diagram" | "source">(initialView);
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setView(initialView);
  }, [initialView]);

  useEffect(() => {
    const el = containerRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const update = (w: number) => {
      if (w < 120) return;
      // Quantize to 40px buckets to avoid re-laying out on every pixel during drags.
      const quantized = Math.max(280, Math.floor((w - 32) / 40) * 40);
      setMeasuredWidth((prev) => (prev === quantized ? prev : quantized));
    };
    update(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width !== undefined) update(width);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  const palette = useMemo(() => readHostThemePalette(colorScheme), [colorScheme, themeRevision]);
  const measureText = useMemo(
    () => createBrowserTextMeasurer(palette.fontFamily),
    [palette.fontFamily],
  );

  const result = useMemo(
    () =>
      renderMermaidScene(code, {
        baseFontSize: 15,
        maxWidth: fullPane ? Math.max(measuredWidth, 900) : measuredWidth,
        look: palette.look,
        measureText,
      }),
    [code, fullPane, measuredWidth, palette.look, measureText],
  );

  const onCopy = useCallback(() => {
    void writeClipboardText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1200);
    });
  }, [code]);

  if (result.status !== "ok") {
    return sourceSlot ?? null;
  }

  const { scene } = result;
  const kindTitle = t(kindLabelKey(scene.kind));
  const isTall = !fullPane && maxInlineHeight > 0 && scene.height > maxInlineHeight;
  const collapsed = isTall && !expanded;

  if (view === "source" && sourceSlot !== undefined) {
    return (
      <div ref={containerRef} className="dsh-mermaid-source-wrap" data-mermaid-view="source">
        <div className="dsh-mermaid-source-bar">
          <div className="dsh-mermaid-title">
            <IconDiagram />
            <span>{t("badge.mermaid")}</span>
            <span className="dsh-mermaid-sep">·</span>
            <span className="dsh-mermaid-kind">{kindTitle}</span>
          </div>
          <div className="dsh-mermaid-segment" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={false}
              className="dsh-mermaid-seg-btn"
              onClick={() => setView("diagram")}
            >
              <IconDiagram size={13} />
              <span>{t("action.diagram")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={true}
              data-active="true"
              className="dsh-mermaid-seg-btn"
              onClick={() => setView("source")}
            >
              <IconCode size={13} />
              <span>{t("action.source")}</span>
            </button>
          </div>
        </div>
        {sourceSlot}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="dsh-mermaid-card"
      data-mermaid-kind={scene.kind}
      data-mermaid-view="diagram"
    >
      <div className="dsh-mermaid-header">
        <div className="dsh-mermaid-title">
          <IconDiagram />
          <span>{t("badge.mermaid")}</span>
          <span className="dsh-mermaid-sep">·</span>
          <span className="dsh-mermaid-kind">{kindTitle}</span>
        </div>
        <div className="dsh-mermaid-actions">
          {sourceSlot !== undefined && (
            <div className="dsh-mermaid-segment" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={true}
                data-active="true"
                className="dsh-mermaid-seg-btn"
                onClick={() => setView("diagram")}
              >
                <IconDiagram size={13} />
                <span>{t("action.diagram")}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={false}
                className="dsh-mermaid-seg-btn"
                onClick={() => setView("source")}
              >
                <IconCode size={13} />
                <span>{t("action.source")}</span>
              </button>
            </div>
          )}
          <button
            type="button"
            className="dsh-mermaid-btn"
            onClick={onCopy}
            title={t("action.copy")}
          >
            {copied ? <IconCheck /> : <IconCopy />}
            <span>{copied ? t("action.copied") : t("action.copy")}</span>
          </button>
          <button
            type="button"
            className="dsh-mermaid-btn"
            onClick={() =>
              downloadSvgFile(
                serializeSceneToSvg(scene, palette.fontFamily),
                `mermaid-${scene.kind}.svg`,
              )
            }
            title={t("action.download")}
          >
            <IconDownload />
            <span>{t("action.download")}</span>
          </button>
          <button
            type="button"
            className="dsh-mermaid-btn"
            onClick={() => setFullscreen(true)}
            title={t("action.fullscreen")}
            aria-label={t("action.fullscreen")}
          >
            <IconExpand />
          </button>
        </div>
      </div>

      <div
        className="dsh-mermaid-stage"
        data-collapsed={collapsed || undefined}
        style={collapsed ? { maxHeight: `${maxInlineHeight}px` } : undefined}
      >
        <MermaidSceneSvg
          scene={scene}
          fontFamily={palette.fontFamily}
          className="dsh-mermaid-svg"
        />
        {collapsed && <div className="dsh-mermaid-fade" aria-hidden="true" />}
      </div>

      {isTall && (
        <div className="dsh-mermaid-footer">
          <button
            type="button"
            className="dsh-mermaid-collapse-btn"
            onClick={() => setExpanded((v) => !v)}
          >
            {collapsed ? <IconChevronDown /> : <IconChevronUp />}
            <span>{collapsed ? t("action.expand") : t("action.collapse")}</span>
          </button>
        </div>
      )}

      {fullscreen && (
        <MermaidLightbox
          scene={scene}
          fontFamily={palette.fontFamily}
          code={code}
          t={t}
          Portal={Portal}
          onClose={() => setFullscreen(false)}
        />
      )}
    </div>
  );
}
