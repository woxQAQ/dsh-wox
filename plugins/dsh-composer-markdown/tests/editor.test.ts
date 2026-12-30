import { expect, test, mock, spyOn } from "bun:test";
import { attachMarkdown, decorate } from "../src/client/editor.ts";

function setupEditor() {
  let changeRoot;
  const events = new EventTarget();
  const root = { getChildren: () => [] };
  const editor = {
    getEditorState: () => ({ _nodeMap: new Map([["root", root]]) }),
    registerNodeTransform: () => () => {},
    registerRootListener(listener) {
      let current = events;
      let cleanup = listener(current, null);
      changeRoot = (next) => {
        cleanup?.();
        cleanup = listener(next, current);
        current = next;
      };
      return () => changeRoot(null);
    },
    isComposing: () => false,
    update: (fn) => fn(),
  };
  const menuOpen = mock(() => false);
  const projection = { detectText: "- \uFFFC", caret: 3 };
  const input = {
    editor,
    projection,
    canInsertReferences: () => true,
    state: { getSnapshot: () => ({ phase: "plain" }) },
  };
  const span = { start: 3, end: 3, draftRev: 5 };
  const actions = { captureInsertion: () => span, insertText: mock(() => true) };
  const stop = attachMarkdown(input, actions, menuOpen);
  function enter(modifiers = {}, target = events) {
    const event = Object.assign(
      new Event("keydown", { cancelable: true }),
      { key: "Enter" },
      modifiers,
    );
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { events, changeRoot, stop, enter, actions, span, projection, menuOpen };
}

test("Enter continues only an editable list with an unambiguous caret", () => {
  const { stop, enter, actions, span, projection, menuOpen } = setupEditor();
  for (const opts of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { isComposing: true },
    { keyCode: 229 },
  ]) {
    expect(enter(opts)).toBe(false);
  }
  menuOpen.mockReturnValueOnce(true);
  expect(enter()).toBe(false);
  span.start = 0;
  expect(enter()).toBe(false);
  span.start = 3;
  expect(actions.insertText).not.toHaveBeenCalled();
  expect(enter()).toBe(true);
  expect(actions.insertText).toHaveBeenCalledWith("\n- ", span);
  projection.detectText = "1. ";
  expect(enter({ shiftKey: true })).toBe(true);
  expect(actions.insertText).toHaveBeenCalledWith("", { ...span, start: 0 });
  projection.detectText = "abc";
  expect(enter()).toBe(false);
  stop();
  projection.detectText = "- x";
  expect(enter()).toBe(false);
  expect(actions.insertText).toHaveBeenCalledTimes(2);
});

test("root changes reset IME suppression and unsubscribe releases both DOM listeners", () => {
  const { events, changeRoot, stop, enter, actions } = setupEditor();
  using _clock = spyOn(performance, "now").mockReturnValue(100);
  const second = new EventTarget();
  const firstRemoved = spyOn(events, "removeEventListener");
  const removed = spyOn(second, "removeEventListener");
  expect(enter()).toBe(true);
  events.dispatchEvent(new Event("compositionend"));
  expect(enter()).toBe(false);
  changeRoot(second);
  expect(firstRemoved).toHaveBeenCalledWith("compositionend", expect.any(Function));
  events.dispatchEvent(new Event("compositionend"));
  expect(enter()).toBe(false);
  expect(enter({}, second)).toBe(true);
  stop();
  expect(enter({}, second)).toBe(false);
  expect(removed).toHaveBeenCalledWith("compositionend", expect.any(Function));
  expect(actions.insertText).toHaveBeenCalledTimes(2);
});

test("styles cross node boundaries and clear without changing source or chips", () => {
  function text(value: string) {
    return {
      value,
      style: "",
      getType: () => "text",
      getTextContent() {
        return this.value;
      },
      getStyle() {
        return this.style;
      },
      setStyle(style: string) {
        this.style = style;
      },
    };
  }
  const start = text("**"),
    a = text("前"),
    b = text("后"),
    end = text("**");
  const chip = { getType: () => "reference-chip" };
  const root = { getChildren: () => [{ getChildren: () => [start, a, chip, b, end] }] };
  decorate(root);
  expect(a.style).toContain("font-weight: 700");
  expect(b.style).toBe(a.style);
  expect(a.value).toBe("前");
  decorate(root, true);
  expect(b.style).toBe("");
  end.value = "";
  decorate(root);
  expect(a.style).toBe("");
  expect(attachMarkdown({}, {}, () => false)).toBeUndefined();
});
