import { Component, useState, type ReactNode, type PointerEvent } from "react";
import { clampRatio, type WorkspaceTabs } from "./store.ts";

export class PaneBoundary extends Component<{ children: ReactNode; missing: string }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div role="alert" className="wb-home">
        {this.props.missing}
      </div>
    ) : (
      this.props.children
    );
  }
}
export function Pane({ render }: { render: () => unknown }) {
  return render() as ReactNode;
}

export function Divider({
  wb,
  down,
  label,
  width,
}: {
  wb: WorkspaceTabs;
  down: boolean;
  label: string;
  width: number;
}) {
  const [drag, setDrag] = useState<number>();
  const min = down ? 0.25 : Math.max(0.25, 400 / width);
  const max = down ? 0.75 : Math.min(0.75, 1 - 300 / width);
  const limit = (value: number) => Math.max(min, Math.min(max, clampRatio(value)));
  const ratio = limit(drag ?? wb.ratio);
  const offset = down ? `calc((100% - 36px) * ${ratio} + 36px)` : `${ratio * 100}%`;
  const position = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
    return limit(
      down
        ? (e.clientY - rect.top - 36) / (rect.height - 36)
        : (e.clientX - rect.left) / rect.width,
    );
  };
  return (
    <>
      <style>{`
      :has(> [data-shell-overlay] > .wb-grid) > :has(+ [data-rightbar-col]) {${down ? `height:calc((100% - 36px) * ${ratio});align-self:start` : `width:${offset};justify-self:start`}}
      .wb-center > .wb-bar {width:${down ? "100%" : offset}}
      .wb-side,.wb-divider {${down ? "top" : "left"}:${offset}}
    `}</style>
      <div
        role="separator"
        className="wb-divider"
        data-down={down || undefined}
        tabIndex={0}
        aria-label={label}
        aria-orientation={down ? "horizontal" : "vertical"}
        aria-valuemin={Math.round(min * 100)}
        aria-valuemax={Math.round(max * 100)}
        aria-valuenow={Math.round(100 * ratio)}
        onDoubleClick={() => wb.resize(0.5)}
        onKeyDown={(e) => {
          const keys = down ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
          const next =
            e.key === "Home"
              ? 0.25
              : e.key === "End"
                ? 0.75
                : e.key === keys[0]
                  ? ratio - 0.05
                  : e.key === keys[1]
                    ? ratio + 0.05
                    : null;
          if (next === null) return;
          e.preventDefault();
          e.stopPropagation();
          wb.resize(limit(next));
        }}
        onPointerDown={(e) => {
          if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) setDrag(position(e));
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && drag !== undefined)
            wb.resize(position(e));
          setDrag(undefined);
        }}
        onLostPointerCapture={() => setDrag(undefined)}
      />
    </>
  );
}
