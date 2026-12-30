import { expect, it, spyOn } from "bun:test";
import {
  bindWheelZoom,
  createPanGesture,
  observeDiagramWidth,
} from "../src/client/interactions.ts";

it("suppresses the click following a pan, including a drag back to the origin", () => {
  const gesture = createPanGesture();
  const pan = { x: 10, y: 20 };
  gesture.start(5, 8, pan);
  expect(gesture.move(15, 6)).toEqual({ x: 20, y: 18 });
  expect(gesture.move(5, 8)).toEqual(pan);
  gesture.end();
  expect(gesture.move(20, 20)).toBeNull();
  expect(gesture.consumeDrag()).toBe(true);
  expect(gesture.consumeDrag()).toBe(false);
});

it("allows the next canvas click when a drag ended without a click", () => {
  const gesture = createPanGesture();
  gesture.start(0, 0, { x: 0, y: 0 });
  expect(gesture.move(8, 4)).not.toBeNull();
  gesture.end();
  gesture.start(8, 4, { x: 8, y: 4 });
  expect(gesture.move(9, 5)).toBeNull();
  gesture.end();
  expect(gesture.consumeDrag()).toBe(false);
});

it("cancels wheel scrolling, zooms only vertically and removes the listener", () => {
  const canvas = new EventTarget() as HTMLDivElement;
  const listen = spyOn(canvas, "addEventListener");
  let zoom = 1;
  const dispose = bindWheelZoom(canvas, (update) => {
    zoom = update(zoom);
  });
  expect(listen).toHaveBeenCalledWith("wheel", expect.any(Function), { passive: false });
  listen.mockRestore();
  const wheel = (deltaY: number) => {
    const event = Object.assign(new Event("wheel", { cancelable: true }), { deltaY });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(wheel(-1)).toBe(true);
  expect(zoom).toBe(1.15);
  wheel(0);
  expect(zoom).toBe(1.15);
  wheel(1);
  expect(zoom).toBe(1);
  dispose();
  expect(wheel(-1)).toBe(false);
  expect(zoom).toBe(1);
});

it("disconnects on fallback and measures the replacement card on recovery", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  const observed = new Set<Element>();
  let resize: (width: number) => void;
  class Observer {
    constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
      resize = (width) => callback([{ contentRect: { width } }]);
    }
    observe(el: Element) {
      observed.add(el);
    }
    disconnect() {
      observed.clear();
    }
  }
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
  try {
    const widths: number[] = [];
    const mount = (el: HTMLDivElement) => observeDiagramWidth(el, (w) => widths.push(w));
    const first = { clientWidth: 600 } as HTMLDivElement;
    const second = { clientWidth: 450 } as HTMLDivElement;
    const detach = mount(first);
    expect(observed.has(first)).toBe(true);
    detach?.();
    expect(observed.size).toBe(0);
    const cleanup = mount(second);
    expect(observed.has(second)).toBe(true);
    resize!(0);
    resize!(880);
    expect(widths).toEqual([560, 400, 840]);
    cleanup?.();
    expect(observed.size).toBe(0);
  } finally {
    if (original) Object.defineProperty(globalThis, "ResizeObserver", original);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
});
