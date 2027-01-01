import {
  Component,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from "react";
import { clampRatio, type WorkspaceTabs, type LayoutNode } from "./store.ts";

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

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Drag {
  id: string;
  ratio: number;
}
interface DividerInfo extends Rect {
  id: string;
  down: boolean;
  ratio: number;
  min: number;
  max: number;
}
const BAR = 36;

// The native center is reduced by this layout. Its origin stays fixed, while
// the right track (even at width zero) spans the full first row of AppFrame.
export function centerRect(grid: Rect, center: Rect, right: Rect): Rect {
  return {
    left: center.left - grid.left,
    top: right.top - grid.top,
    width: Math.max(0, right.left - center.left),
    height: right.height,
  };
}
function useCenter(integrated: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Rect>();
  useLayoutEffect(() => {
    const grid = ref.current?.closest(".wb-grid");
    if (integrated && grid) {
      const measure = () =>
        setArea({ left: 0, top: 0, width: grid.clientWidth, height: grid.clientHeight });
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(grid);
      return () => observer.disconnect();
    }
    const frame = grid?.closest("[data-shell-overlay]")?.parentElement;
    const right = frame?.querySelector(":scope > [data-rightbar-col]");
    const center = right?.previousElementSibling;
    if (!grid || !frame || !right || !center) return;
    const update = () => {
      const next = centerRect(
        grid.getBoundingClientRect(),
        center.getBoundingClientRect(),
        right.getBoundingClientRect(),
      );
      setArea((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    for (const el of [
      grid,
      frame,
      right,
      center,
      center.previousElementSibling,
      right.nextElementSibling,
    ])
      if (el) observer.observe(el);
    return () => observer.disconnect();
  }, [integrated]);
  return { ref, area };
}

// Flatten the tree for React: reparenting a leaf must not remount an editor,
// composer or PTY. Only the leaf's coordinates change during resizing.
export function arrange(root: LayoutNode, width: number, height: number, drag?: Drag) {
  const panes = new Map<string, Rect>();
  const dividers: DividerInfo[] = [];
  function measure(node: LayoutNode, available: number): number {
    if (node.kind === "leaf") return 150;
    if (node.direction === "right" && available >= 720)
      return Math.max(measure(node.first, available / 2), measure(node.second, available / 2));
    return measure(node.first, available) + measure(node.second, available);
  }
  function place(node: LayoutNode, box: Rect) {
    if (node.kind === "leaf") {
      panes.set(node.id, box);
      return;
    }
    const { left, top, width, height } = box;
    const down = node.direction === "down" || width < 720;
    const span = down ? height : width;
    const a = down ? measure(node.first, width) : 400;
    const b = down ? measure(node.second, width) : 300;
    // In a short viewport soften the preferred row heights proportionally,
    // keeping the divider movable without letting one row consume the rest.
    const preferred = down ? Math.max(span, (a + b) / 0.85) : span;
    const min = clampRatio(a / preferred);
    const max = clampRatio(1 - b / preferred);
    const requested = drag?.id === node.id ? drag.ratio : node.ratio;
    const ratio = Math.max(min, Math.min(max, clampRatio(requested)));
    const offset = span * ratio;
    dividers.push({ ...box, id: node.id, down, ratio, min, max });
    place(node.first, down ? { ...box, height: offset } : { ...box, width: offset });
    place(
      node.second,
      down
        ? { ...box, top: top + offset, height: height - offset }
        : { ...box, left: left + offset, width: width - offset },
    );
  }
  place(root, { left: 0, top: 0, width, height });
  return { panes, dividers };
}

export function Layout({
  wb,
  integrated,
  native,
  ready,
  rotateLabel,
  label,
  render,
}: {
  wb: WorkspaceTabs;
  integrated: boolean;
  rotateLabel: string;
  native: ReactNode;
  ready: boolean;
  label: string;
  render: (paneId: string, width: number, parentWidth: number) => ReactNode;
}) {
  const { ref, area } = useCenter(integrated);
  const [drag, setDrag] = useState<Drag>();
  const { panes, dividers } = arrange(
    ready ? wb.layout : { kind: "leaf", id: "main" },
    area?.width ?? 0,
    area?.height ?? 0,
    drag,
  );
  const main = panes.get("main");
  return (
    <div ref={ref} className="wb-center" style={area}>
      {(integrated || area) && main && (
        <>
          {!integrated && (
            <style>{`:has(> [data-shell-overlay] .wb-grid) > :has(+ [data-rightbar-col]) {margin-top:${BAR}px;${dividers.length ? `width:${main.width}px;height:${Math.max(0, main.height - BAR)}px;box-sizing:border-box;align-self:start;justify-self:start;` : ""}}`}</style>
          )}
          {[...panes].map(([id, box]) => (
            <div key={id} className={id === "main" ? "wb-primary" : "wb-side"} style={box}>
              {render(
                id,
                box.width,
                dividers.find((d) => d.id === wb.parent(id)?.id)?.width ?? box.width,
              )}
              {id === "main" && native}
            </div>
          ))}
          {dividers.map(({ id, down, ratio, min, max, left, top, width, height }) => {
            const limit = (value: number) => Math.min(max, Math.max(min, value));
            const position = (event: PointerEvent<HTMLDivElement>) => {
              const rect = event.currentTarget.parentElement!.getBoundingClientRect();
              return limit(
                down
                  ? (event.clientY - rect.top - top) / height
                  : (event.clientX - rect.left - left) / width,
              );
            };
            return (
              <div
                key={`divider-${id}`}
                role="separator"
                className="wb-divider"
                data-down={down || undefined}
                tabIndex={min === max ? -1 : 0}
                style={
                  down
                    ? { left, top: top + height * ratio, width }
                    : { left: left + width * ratio, top, height }
                }
                aria-label={width >= 720 ? `${label} · ${rotateLabel}` : label}
                title={width >= 720 ? rotateLabel : label}
                aria-keyshortcuts={width >= 720 ? "Enter" : undefined}
                onContextMenu={(event) => {
                  if (width >= 720) {
                    event.preventDefault();
                    wb.resizeNode(id, ratio, down ? "right" : "down");
                  }
                }}
                aria-orientation={down ? "horizontal" : "vertical"}
                aria-valuemin={Math.round(min * 100)}
                aria-valuemax={Math.round(max * 100)}
                aria-valuenow={Math.round(ratio * 100)}
                onDoubleClick={() => wb.resizeNode(id, 0.5)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && width >= 720) {
                    event.preventDefault();
                    event.stopPropagation();
                    wb.resizeNode(id, ratio, down ? "right" : "down");
                    return;
                  }
                  const keys = down ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
                  const next =
                    event.key === "Home"
                      ? min
                      : event.key === "End"
                        ? max
                        : event.key === keys[0]
                          ? ratio - 0.05
                          : event.key === keys[1]
                            ? ratio + 0.05
                            : null;
                  if (next === null) return;
                  event.preventDefault();
                  event.stopPropagation();
                  wb.resizeNode(id, limit(next));
                }}
                onPointerDown={(e) => {
                  if (e.button === 0 && min < max) e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId))
                    setDrag({ id, ratio: position(e) });
                }}
                onPointerUp={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId) && drag?.id === id)
                    wb.resizeNode(id, position(e));
                  setDrag(undefined);
                }}
                onLostPointerCapture={() => setDrag(undefined)}
              />
            );
          })}
        </>
      )}
    </div>
  );
}
