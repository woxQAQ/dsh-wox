import { continueList, markdownRuns } from "./format.ts";

// DSH bundles Lexical inside conversation. Use the editor’s own node classes
// so transforms run in its update, with its selection, history and references.
interface Leaf {
  getType(): string;
  getTextContent(): string;
  getStyle(): string;
  setStyle(style: string): void;
  splitText(...offsets: number[]): Leaf[];
}
interface Root {
  getChildren(): { getChildren(): Leaf[] }[];
}
interface Editor {
  getEditorState(): { _nodeMap?: Map<string, Root> };
  registerNodeTransform(klass: Function, transform: (root: Root) => void): () => void;
  registerRootListener(
    fn: (root: HTMLElement | null, previous: HTMLElement | null) => void | (() => void),
  ): () => void;
  isComposing(): boolean;
  update(fn: () => void, options: { tag: string[] }): void;
}
interface Input {
  editor?: Editor;
  projection?: { detectText: string; caret: number | null };
  canInsertReferences(): boolean;
  state: { getSnapshot(): { phase: string } };
}
interface Actions {
  captureInsertion(): { start: number; end: number; draftRev: number };
  insertText(text: string, span: { start: number; end: number; draftRev: number }): boolean;
}

const marker = "--dsh-md:1;";

export function decorate(root: Root, clear = false) {
  const nodes: { leaf: Leaf; start: number; end: number }[] = [];
  let text = "";
  for (const [i, block] of root.getChildren().entries()) {
    if (i) text += "\n";
    for (const leaf of block.getChildren()) {
      const type = leaf.getType();
      if (type === "text") {
        const start = text.length;
        text += leaf.getTextContent();
        nodes.push({ leaf, start, end: text.length });
      } else if (type === "composer-text-ref") text += leaf.getTextContent();
      else text += type === "linebreak" ? "\n" : "\uFFFC";
    }
  }

  const runs = clear ? [] : markdownRuns(text);
  let cursor = 0;
  for (const { leaf, start, end } of nodes) {
    const current = leaf.getStyle();
    if (current && !current.startsWith(marker)) continue;
    const cuts: number[] = [];
    const styles: string[] = [];
    for (let pos = start; pos < end;) {
      while (cursor < runs.length && runs[cursor]!.end <= pos) cursor++;
      const run = runs[cursor];
      const inside = run && run.start <= pos;
      styles.push(inside ? marker + run.style : "");
      pos = Math.min(end, inside ? run.end : (run?.start ?? end));
      if (pos < end) cuts.push(pos - start);
    }
    const parts = cuts.length ? leaf.splitText(...cuts) : [leaf];
    for (const [i, part] of parts.entries()) {
      const style = styles[i] ?? "";
      if (part.getStyle() !== style) part.setStyle(style);
    }
  }
}

export function attachMarkdown(input: Input, actions: Actions, menuOpen: () => boolean) {
  const editor = input.editor;
  const root = editor?.getEditorState?.()._nodeMap?.get("root");
  if (!editor || !root || !editor.registerNodeTransform || !editor.registerRootListener) return;
  const stopTransform = editor.registerNodeTransform(root.constructor, (node) => {
    if (!editor.isComposing()) decorate(node);
  });
  let ended = -Infinity;
  const compositionEnd = () => {
    ended = performance.now();
  };
  const onKey = (event: KeyboardEvent) => {
    if (
      event.key !== "Enter" ||
      event.defaultPrevented ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.isComposing ||
      event.keyCode === 229 ||
      editor.isComposing() ||
      performance.now() - ended < 10
    )
      return;
    const projection = input.projection;
    if (
      projection?.caret == null ||
      input.state.getSnapshot().phase !== "plain" ||
      !input.canInsertReferences() ||
      menuOpen()
    )
      return;
    const span = actions.captureInsertion();
    if (span.start !== span.end || span.start !== projection.caret) return;
    const next = continueList(projection.detectText, span.start);
    if (!next) return;
    if (!event.repeat)
      actions.insertText(next.text, { start: next.start, end: next.end, draftRev: span.draftRev });
    // A rejected list edit must never fall through to Enter-to-send.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const stopRoot = editor.registerRootListener((node) => {
    if (!node) return;
    ended = -Infinity;
    node.addEventListener("keydown", onKey, true);
    node.addEventListener("compositionend", compositionEnd);
    return () => {
      node.removeEventListener("keydown", onKey, true);
      node.removeEventListener("compositionend", compositionEnd);
    };
  });
  return () => {
    stopRoot();
    stopTransform();
    editor.update(() => decorate(root, true), { tag: ["history-merge", "skip-dom-selection"] });
  };
}
