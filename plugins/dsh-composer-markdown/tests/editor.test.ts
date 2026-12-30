import { expect, test, mock } from "bun:test";
import { attachMarkdown, decorate } from "../src/client/editor.ts";

test("Enter continues only an editable list with an unambiguous caret", () => {
  const events = new EventTarget();
  const root = { getChildren: () => [] };
  const editor = {
    getEditorState: () => ({ _nodeMap: new Map([["root", root]]) }),
    registerNodeTransform: () => () => {},
    registerRootListener(listener) {
      listener(events, null);
      return () => listener(null, events);
    },
    isComposing: () => false,
    update: (fn) => fn(),
  };
  let menu = false;
  const projection = { detectText: "- \uFFFC", caret: 3 };
  const input = {
    editor,
    projection,
    canInsertReferences: () => true,
    state: { getSnapshot: () => ({ phase: "plain" }) },
  };
  const span = { start: 3, end: 3, draftRev: 5 };
  const actions = { captureInsertion: () => span, insertText: mock(() => true) };
  const stop = attachMarkdown(input, actions, () => menu);
  function enter(modifiers = {}) {
    const event = Object.assign(
      new Event("keydown", { cancelable: true }),
      { key: "Enter" },
      modifiers,
    );
    events.dispatchEvent(event);
    return event.defaultPrevented;
  }
  for (const opts of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { isComposing: true },
    { keyCode: 229 },
  ]) {
    expect(enter(opts)).toBe(false);
  }
  menu = true;
  expect(enter()).toBe(false);
  menu = false;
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
