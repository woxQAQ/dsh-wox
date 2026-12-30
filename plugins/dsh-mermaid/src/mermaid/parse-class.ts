/** Parser for `classDiagram` / `classDiagram-v2`. */

import { MAX_EDGES, type ClassDiagram, type ClassEnd, type Dir } from "./ast.ts";
import { parseDirection, parseLabel, splitOnce, unquote } from "./parse.ts";

function replaceGenerics(s: string): string {
  let open = true;
  let out = "";
  for (const ch of s) {
    if (ch === "~") {
      open = !open;
      out += open ? ">" : "<";
    } else {
      out += ch;
    }
  }
  return out;
}

function formatMember(s: string): string {
  let text = unquote(s.trim());
  if (text.endsWith("$") || text.endsWith("*")) {
    text = text.slice(0, -1);
  }
  return replaceGenerics(text.trim());
}

function findLinkAt(s: string): number | undefined {
  let quoted = false;
  for (let i = 0; i + 1 < s.length; i += 1) {
    const ch = s[i]!;
    if (ch === '"') {
      quoted = !quoted;
    } else if (!quoted && (ch === "-" || ch === ".") && s[i + 1] === ch) {
      return i;
    }
  }
  return undefined;
}

function parseLeftEnd(s: string): [string, ClassEnd] {
  for (const [mark, end] of [
    ["<|", "triangle"],
    ["()", "lollipop"],
    ["*", "diamond"],
    ["<", "arrow"],
  ] as const) {
    if (s.endsWith(mark)) return [s.slice(0, -mark.length), end];
  }
  if (s.endsWith("o")) {
    const rest = s.slice(0, -1);
    if (rest.endsWith(" ") || rest.endsWith('"')) return [rest, "openDiamond"];
  }
  return [s, "none"];
}

function parseRightEnd(s: string): [string, ClassEnd] {
  for (const [mark, end] of [
    ["|>", "triangle"],
    ["()", "lollipop"],
    ["*", "diamond"],
    [">", "arrow"],
  ] as const) {
    if (s.startsWith(mark)) return [s.slice(mark.length), end];
  }
  if (s.startsWith("o")) {
    const rest = s.slice(1);
    if (rest.startsWith(" ") || rest.startsWith('"')) return [rest, "openDiamond"];
  }
  return [s, "none"];
}

function splitCardinality(s: string, cardAfter: boolean): [string, string] {
  if (cardAfter) {
    if (s.endsWith('"')) {
      const inner = s.slice(0, -1);
      const q = inner.lastIndexOf('"');
      if (q !== -1) return [inner.slice(0, q).trim(), inner.slice(q + 1).trim()];
    }
  } else if (s.startsWith('"')) {
    const inner = s.slice(1);
    const q = inner.indexOf('"');
    if (q !== -1) return [inner.slice(q + 1).trim(), inner.slice(0, q).trim()];
  }
  return [s, ""];
}

export function parseClassDiagram(lines: string[]): ClassDiagram | undefined {
  const diagram: ClassDiagram = {
    dir: "down" as Dir,
    classes: [],
    relations: [],
    groups: [],
  };
  const ids = new Map<string, number>();
  const open: number[] = [];

  const getClass = (id: string): number => {
    let i = ids.get(id);
    if (i === undefined) {
      i = diagram.classes.length;
      diagram.classes.push({
        id,
        label: replaceGenerics(id),
        attributes: [],
        methods: [],
      });
      ids.set(id, i);
    }
    for (const g of open) {
      diagram.groups[g]!.members.push(i);
    }
    return i;
  };

  const declareClass = (rawHead: string): number => {
    const head = (rawHead.split(":::")[0] ?? rawHead).trim();
    const bracket = splitOnce(head, "[");
    const [name, shown] = bracket
      ? [
          bracket[0].trim(),
          bracket[1].endsWith("]") ? parseLabel(bracket[1].slice(0, -1)) : undefined,
        ]
      : [head, undefined];
    const id = name.split("~")[0] ?? name;
    const i = getClass(id);
    const cls = diagram.classes[i]!;
    if (shown !== undefined) cls.label = shown;
    else if (name.includes("~")) cls.label = replaceGenerics(name);
    return i;
  };

  const addMember = (i: number, line: string): void => {
    if (line.startsWith("<<") && line.endsWith(">>")) {
      diagram.classes[i]!.annotation = line.slice(2, -2).trim();
      return;
    }
    const text = formatMember(line);
    if (text.length === 0) return;
    const cls = diagram.classes[i]!;
    if (text.includes("(")) cls.methods.push(text);
    else cls.attributes.push(text);
  };

  const parseRelation = (line: string): boolean => {
    const colon = splitOnce(line, ":");
    const [main, text] = colon ? [colon[0], parseLabel(colon[1])] : [line, ""];
    const at = findLinkAt(main);
    if (at === undefined) return false;
    const dotted = main.slice(at, at + 2) === "..";
    const [left, fromEnd] = parseLeftEnd(main.slice(0, at));
    const [right, toEnd] = parseRightEnd(main.slice(at + 2));
    const [fromName, fromCard] = splitCardinality(left.trim(), true);
    const [toName, toCard] = splitCardinality(right.trim(), false);
    if (fromName.length === 0 || toName.length === 0) return false;
    const from = getClass(fromName.split("~")[0] ?? fromName);
    const to = getClass(toName.split("~")[0] ?? toName);
    diagram.relations.push({
      from,
      to,
      fromEnd,
      toEnd,
      dotted,
      label: text,
      fromCard,
      toCard,
    });
    return true;
  };

  let body: number | undefined;
  for (const line of lines) {
    if (body !== undefined) {
      if (line === "}") body = undefined;
      else addMember(body, line);
      continue;
    }
    if (line.startsWith("direction ")) {
      diagram.dir = parseDirection(line.slice("direction ".length).trim());
    } else if (line.startsWith("namespace ")) {
      const title = line.slice("namespace ".length).replace(/\{+$/u, "").trim();
      diagram.groups.push({ title: parseLabel(title), members: [] });
      open.push(diagram.groups.length - 1);
    } else if (line === "}") {
      open.pop();
    } else if (line.startsWith("class ")) {
      const rest = line.slice("class ".length).trimEnd();
      const opens = rest.endsWith("{");
      const head = opens ? rest.slice(0, -1).trim() : rest.trim();
      const i = declareClass(head);
      if (opens) body = i;
    } else if (line.startsWith("<<")) {
      const pair = splitOnce(line.slice(2), ">>");
      if (pair !== undefined) {
        const i = declareClass(pair[1].trim());
        diagram.classes[i]!.annotation = pair[0].trim();
      }
    } else if (!parseRelation(line)) {
      const colon = splitOnce(line, ":");
      if (colon !== undefined) {
        const name = colon[0].trim();
        if (name.length > 0 && !/\s/u.test(name)) {
          const i = getClass(name.split("~")[0] ?? name);
          addMember(i, colon[1].trim());
        }
      }
    }
  }

  if (diagram.classes.length === 0 || diagram.relations.length > MAX_EDGES) {
    return undefined;
  }
  for (const g of diagram.groups) {
    g.members = [...new Set(g.members)].sort((a, b) => a - b);
  }
  diagram.groups = diagram.groups.filter((g) => g.members.length > 0);
  return diagram;
}
