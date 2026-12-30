interface Point {
  x: number;
  y: number;
}

// Mouseup precedes click. Keep the gesture outcome until click or the next press.
export function createPanGesture() {
  let origin: { x: number; y: number; pan: Point } | null = null;
  let moved = false;
  return {
    start(x: number, y: number, pan: Point) {
      origin = { x, y, pan };
      moved = false;
    },
    move(x: number, y: number) {
      if (!origin) return null;
      const dx = x - origin.x;
      const dy = y - origin.y;
      // Ignore small pointer jitter during a click, but allow dragging back to the origin.
      if (!moved && Math.hypot(dx, dy) <= 4) return null;
      moved = true;
      return { x: origin.pan.x + dx, y: origin.pan.y + dy };
    },
    end() {
      origin = null;
    },
    consumeDrag() {
      const dragged = moved;
      moved = false;
      return dragged;
    },
  };
}

export function bindWheelZoom(
  canvas: HTMLDivElement,
  setZoom: (update: (z: number) => number) => void,
) {
  // React delegates wheel events passively, so preventDefault needs a native listener.
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.deltaY === 0) return;
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    setZoom((z) => Math.max(0.25, Math.min(4, Number((z + delta).toFixed(2)))));
  };
  canvas.addEventListener("wheel", onWheel, { passive: false });
  return () => canvas.removeEventListener("wheel", onWheel);
}

export function observeDiagramWidth(el: HTMLDivElement, setMeasuredWidth: (width: number) => void) {
  if (typeof ResizeObserver === "undefined") return;
  const update = (w: number) => {
    if (w < 120) return;
    // Quantize to 40px buckets to avoid re-laying out on every pixel during drags.
    const quantized = Math.max(280, Math.floor((w - 32) / 40) * 40);
    setMeasuredWidth(quantized);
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
}
