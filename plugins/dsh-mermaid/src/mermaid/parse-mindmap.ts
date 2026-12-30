/** Parser for `mindmap`. */

import type { MindNode, MindShape, MindmapDiagram } from "./ast.ts";
import { parseLabel } from "./parse.ts";

const MIND_SHAPES: ReadonlyArray<readonly [string, string, MindShape]> = [
  ["((", "))", "circle"],
  ["))", "((", "bang"],
  ["{{", "}}", "hexagon"],
  ["(", ")", "round"],
  [")", "(", "cloud"],
  ["[", "]", "rect"],
];

function parseMindNodeShape(s: string): [MindShape, string] {
  const idx = s.search(/[([{})]/u);
  if (idx === -1) return ["plain", s];
  const body = s.slice(idx);
  for (const [open, close, shape] of MIND_SHAPES) {
    if (
      body.length >= open.length + close.length &&
      body.startsWith(open) &&
      body.endsWith(close)
    ) {
      return [shape, body.slice(open.length, body.length - close.length)];
    }
  }
  return ["plain", s];
}

export function parseMindmapDiagram(lines: string[]): MindmapDiagram | undefined {
  const nodes: MindNode[] = [];
  const stack: Array<[number, number]> = [];

  for (const line of lines) {
    const text = line.trim();
    if (text.startsWith("::icon(") || text.startsWith(":::")) continue;

    let indent = 0;
    for (const ch of line) {
      if (ch === "\t") indent += 4;
      else if (/\s/u.test(ch)) indent += 1;
      else break;
    }

    while (stack.length > 1 && stack[stack.length - 1]![0] >= indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1]?.[1];
    const stripped = (text.split(":::")[0] ?? text).trim();
    const [shape, inner] = parseMindNodeShape(stripped);
    nodes.push({
      label: parseLabel(inner),
      shape,
      parent,
    });
    stack.push([indent, nodes.length - 1]);
  }

  return nodes.length > 0 ? { nodes } : undefined;
}
