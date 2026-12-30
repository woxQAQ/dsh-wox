/**
 * Shared text helpers and parsers for flowchart, state, sequence, and pie diagrams,
 * plus the top-level `parseMermaid()` dispatcher.
 */

import {
  MAX_EDGES,
  type Diagram,
  type Dir,
  type EdgeHead,
  type FlowDiagram,
  type FlowEdge,
  type LineStyle,
  type NoteSide,
  type PieDiagram,
  type SequenceArrow,
  type SequenceDiagram,
  type SequenceEvent,
  type Shape,
} from "./ast.ts";
import { parseClassDiagram } from "./parse-class.ts";
import { parseErDiagram } from "./parse-er.ts";
import { parseGanttDiagram } from "./parse-gantt.ts";
import { parseGitDiagram } from "./parse-git.ts";
import { parseMindmapDiagram } from "./parse-mindmap.ts";

const UNSUPPORTED_KINDS = new Set([
  "journey",
  "timeline",
  "quadrantChart",
  "requirementDiagram",
  "C4Context",
  "sankey-beta",
  "xychart-beta",
  "block-beta",
  "packet-beta",
  "kanban",
  "architecture-beta",
  "radar-beta",
]);

/** Split `s` at the first occurrence of `sep`, or return `undefined` if absent. */
export function splitOnce(s: string, sep: string): [string, string] | undefined {
  const idx = s.indexOf(sep);
  if (idx === -1) return undefined;
  return [s.slice(0, idx), s.slice(idx + sep.length)];
}

/** Split `s` at the last occurrence of `sep`, or return `undefined` if absent. */
export function rsplitOnce(s: string, sep: string): [string, string] | undefined {
  const idx = s.lastIndexOf(sep);
  if (idx === -1) return undefined;
  return [s.slice(0, idx), s.slice(idx + sep.length)];
}

/** Split `s` at the first whitespace character. */
export function splitOnceWhitespace(s: string): [string, string] {
  const m = /\s/.exec(s);
  if (m === null) return [s, ""];
  return [s.slice(0, m.index), s.slice(m.index + 1)];
}

/** Strip one surrounding pair of double quotes if present. */
export function unquote(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Normalize a node or edge label: unquote, strip Markdown string backticks,
 * convert `<br>` tags and `\n` escapes to newlines, and decode Mermaid HTML entities.
 */
export function parseLabel(raw: string): string {
  const unquoted = unquote(raw.trim());
  const isMarkdownStr = unquoted.length >= 2 && unquoted.startsWith("`") && unquoted.endsWith("`");
  const s = isMarkdownStr ? unquoted.slice(1, -1) : unquoted;
  let out = s
    .replaceAll("<br/>", "\n")
    .replaceAll("<br />", "\n")
    .replaceAll("<br>", "\n")
    .replaceAll("\\n", "\n")
    .replaceAll("#quot;", '"')
    .replaceAll("#amp;", "&")
    .replaceAll("#lt;", "<")
    .replaceAll("#gt;", ">");
  if (isMarkdownStr) {
    out = out.replaceAll("**", "").replaceAll("*", "");
  }
  return out.trim();
}

export function parseDirection(s: string): Dir {
  const token = s.trim().split(/\s+/u)[0] ?? "";
  switch (token) {
    case "LR":
      return "right";
    case "RL":
      return "left";
    case "BT":
      return "up";
    default:
      return "down";
  }
}

function stripComment(line: string): string {
  return line.trimStart().startsWith("%%") ? "" : line;
}

/**
 * Parse Mermaid source into a structured `Diagram`, or `undefined` when the
 * header is unrecognized or the diagram cannot be laid out safely.
 */
export function parseMermaid(source: string): Diagram | undefined {
  const rawLines = source
    .split(/\r?\n/u)
    .map(stripComment)
    .filter((l) => l.trim().length > 0);

  if (rawLines.length === 0) return undefined;

  let at = 0;
  let frontmatterTitle: string | undefined;
  if (rawLines[0]?.trim() === "---") {
    at = 1;
    while (at < rawLines.length) {
      const line = rawLines[at]!.trim();
      at += 1;
      if (line === "---") break;
      if (line.startsWith("title:")) {
        frontmatterTitle = unquote(line.slice("title:".length).trim());
      }
    }
  }

  const first = rawLines[at]?.trim();
  if (first === undefined) return undefined;
  const raw = rawLines.slice(at + 1);
  const rest = raw.map((l) => l.trim());
  const [kind, args] = splitOnceWhitespace(first);

  switch (kind) {
    case "gitGraph":
    case "gitGraph:": {
      const data = parseGitDiagram(args, rest);
      return data ? { kind: "git", data } : undefined;
    }
    case "graph":
    case "flowchart":
    case "flowchart-elk": {
      const trimmed = args.trim();
      const semi = splitOnce(trimmed, ";");
      const head = semi ? semi[0] : trimmed;
      const inline = semi ? semi[1] : "";
      const body: string[] = [];
      if (inline.trim().length > 0) body.push(inline.trim());
      body.push(...rest);
      const data = parseFlowchart(parseDirection(head.trim()), body);
      return data ? { kind: "flow", data } : undefined;
    }
    case "stateDiagram":
    case "stateDiagram-v2": {
      const data = parseStateDiagram(rest);
      return data ? { kind: "flow", data } : undefined;
    }
    case "sequenceDiagram": {
      const data = parseSequenceDiagram(rest);
      if (data.title === undefined && frontmatterTitle !== undefined) {
        data.title = frontmatterTitle;
      }
      return { kind: "sequence", data };
    }
    case "pie": {
      const data = parsePieDiagram(args, rest);
      if (data.title === undefined && frontmatterTitle !== undefined) {
        data.title = frontmatterTitle;
      }
      return { kind: "pie", data };
    }
    case "classDiagram":
    case "classDiagram-v2": {
      const data = parseClassDiagram(rest);
      return data ? { kind: "class", data } : undefined;
    }
    case "erDiagram": {
      const data = parseErDiagram(rest);
      return data ? { kind: "er", data } : undefined;
    }
    case "mindmap": {
      const data = parseMindmapDiagram(raw);
      return data ? { kind: "mindmap", data } : undefined;
    }
    case "gantt": {
      const data = parseGanttDiagram(rest);
      if (data === undefined) return undefined;
      if (data.title === undefined && frontmatterTitle !== undefined) {
        data.title = frontmatterTitle;
      }
      return { kind: "gantt", data };
    }
    default:
      if (UNSUPPORTED_KINDS.has(kind)) {
        return { kind: "unsupported", diagramType: kind };
      }
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Flowchart & State diagram
// ---------------------------------------------------------------------------

function closesEntity(before: string): boolean {
  const hash = before.lastIndexOf("#");
  if (hash === -1) return false;
  const tail = before.slice(hash + 1);
  return tail.length > 0 && tail.length <= 10 && /^[A-Za-z0-9]+$/u.test(tail);
}

function splitStatements(line: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inQuote = false;
  let inPipe = false;
  let round = 0;
  let square = 0;
  let curly = 0;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuote) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === '"') inQuote = false;
      continue;
    }
    if (ch === '"') {
      inQuote = true;
    } else if (ch === "|" && round === 0 && square === 0 && curly === 0) {
      inPipe = !inPipe;
    } else if (!inPipe) {
      if (ch === "(") round += 1;
      else if (ch === ")") round = Math.max(0, round - 1);
      else if (ch === "[") square += 1;
      else if (ch === "]") square = Math.max(0, square - 1);
      else if (ch === "{") curly += 1;
      else if (ch === "}") curly = Math.max(0, curly - 1);
      else if (
        ch === ";" &&
        round === 0 &&
        square === 0 &&
        curly === 0 &&
        !closesEntity(line.slice(start, i))
      ) {
        parts.push(line.slice(start, i));
        start = i + 1;
      }
    }
  }
  parts.push(line.slice(start));
  return parts;
}

function isIdChar(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

function isAlnum(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch);
}

function idEnd(s: string): number {
  let end = 0;
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const nextIdx = i + ch.length;
    const nextCp = nextIdx < s.length ? s.codePointAt(nextIdx) : undefined;
    const nextCh = nextCp !== undefined ? String.fromCodePoint(nextCp) : undefined;
    const ok =
      isIdChar(ch) ||
      (ch === "-" && i > 0 && nextCh !== undefined && (isAlnum(nextCh) || nextCh === "_")) ||
      (ch === "." && i > 0 && nextCh !== undefined && isAlnum(nextCh));
    if (!ok) break;
    end = nextIdx;
    i = nextIdx;
  }
  return end;
}

const SHAPE_DELIMITERS: ReadonlyArray<readonly [string, string, Shape]> = [
  ["(((", ")))", "doubleCircle"],
  ["((", "))", "circle"],
  ["([", "])", "stadium"],
  ["[[", "]]", "subroutine"],
  ["[(", ")]", "cylinder"],
  ["{{", "}}", "hexagon"],
  ["[/", "/]", "lean"],
  ["[/", "\\]", "trapezoid"],
  ["[\\", "\\]", "leanLeft"],
  ["[\\", "/]", "trapezoidDown"],
  ["{", "}", "diamond"],
  ["(", ")", "round"],
  ["[", "]", "rect"],
  [">", "]", "asym"],
];

function parseShape(s: string): [Shape, string, string] | undefined {
  for (const [open, close, shape] of SHAPE_DELIMITERS) {
    if (!s.startsWith(open)) continue;
    const after = s.slice(open.length);
    let textEnd = 0;
    if (after.trimStart().startsWith('"')) {
      const q1 = after.indexOf('"');
      if (q1 === -1) return undefined;
      const q2 = after.indexOf('"', q1 + 1);
      if (q2 === -1) return undefined;
      textEnd = q2 + 1;
    }
    const closeIdx = after.indexOf(close, textEnd);
    if (closeIdx === -1) continue;
    if ((open === "[/" || open === "[\\") && textEnd === 0) {
      const inside = after.slice(0, closeIdx);
      if (inside.includes("/") || inside.includes("\\")) {
        const other = close.startsWith("/") ? "\\]" : "/]";
        const otherIdx = after.indexOf(other);
        if (otherIdx !== -1 && otherIdx < closeIdx) continue;
      }
    }
    return [shape, after.slice(0, closeIdx), after.slice(closeIdx + close.length)];
  }
  return undefined;
}

function parseArrowHead(rest: string): [EdgeHead, string] {
  if (rest.startsWith(">")) return ["arrow", rest.slice(1)];
  if (rest.startsWith("o") && /^\s/u.test(rest.slice(1))) return ["circle", rest.slice(1)];
  if (rest.startsWith("x") && /^\s/u.test(rest.slice(1))) return ["cross", rest.slice(1)];
  return ["none", rest];
}

function findInlineClosing(s: string, open: string): [number, number] | undefined {
  let i = 0;
  while (i + 1 < s.length) {
    if (s[i] === '"') {
      const end = s.indexOf('"', i + 1);
      if (end !== -1) {
        i = end + 1;
        continue;
      }
    }
    let len = 0;
    if (open === "--" && s[i] === "-" && s[i + 1] === "-") {
      let j = i;
      while (j < s.length && s[j] === "-") j += 1;
      len = j - i;
    } else if (open === "==" && s[i] === "=" && s[i + 1] === "=") {
      let j = i;
      while (j < s.length && s[j] === "=") j += 1;
      len = j - i;
    } else if (open.startsWith("-.") && s[i] === ".") {
      let dots = 0;
      while (i + dots < s.length && s[i + dots] === ".") dots += 1;
      if (s[i + dots] === "-") {
        let dashes = 0;
        while (i + dots + dashes < s.length && s[i + dots + dashes] === "-") dashes += 1;
        const leading = i > 0 && s[i - 1] === "-" ? 1 : 0;
        i -= leading;
        len = leading + dots + dashes;
      }
    }
    if (len > 0) {
      if (s.slice(0, i).trim().length > 0) return [i, len];
      return undefined;
    }
    i += 1;
  }
  return undefined;
}

function parseEdge(s: string): [FlowEdge, string] | undefined {
  let rest = s.trimStart();
  let tail: EdgeHead = "none";
  for (const [mark, head] of [
    ["<", "arrow"],
    ["o", "circle"],
    ["x", "cross"],
  ] as const) {
    if (rest.startsWith(mark) && /^[-=.]/u.test(rest.slice(1))) {
      tail = head;
      rest = rest.slice(1);
      break;
    }
  }

  let bodyLen = 0;
  while (bodyLen < rest.length && "-=.~".includes(rest[bodyLen]!)) {
    bodyLen += 1;
  }
  if (bodyLen < 2 && !rest.startsWith("-.")) return undefined;

  let body = rest.slice(0, bodyLen);
  rest = rest.slice(bodyLen);
  let [head, afterHead] = parseArrowHead(rest);
  rest = afterHead;
  let text = "";

  const inlineOpen =
    body === "--" ||
    body === "==" ||
    (body.startsWith("-.") && body.slice(2).every((c) => c === "."));
  if (head === "none" && inlineOpen) {
    const found = findInlineClosing(rest, body);
    if (found !== undefined) {
      const [at, closeLen] = found;
      text = parseLabel(rest.slice(0, at));
      body += rest.slice(at, at + closeLen);
      rest = rest.slice(at + closeLen);
      [head, rest] = parseArrowHead(rest);
    }
  }

  const trimmed = rest.trimStart();
  if (trimmed.startsWith("|")) {
    const end = trimmed.indexOf("|", 1);
    if (end !== -1) {
      text = parseLabel(trimmed.slice(1, end));
      rest = trimmed.slice(end + 1);
    }
  }

  const line: LineStyle = body.includes("~")
    ? "hidden"
    : body.includes(".")
      ? "dotted"
      : body.includes("=")
        ? "thick"
        : "solid";

  let dashes = 0;
  for (const c of body) {
    if (c === "-" || c === "=") dashes += 1;
  }
  const span = Math.max(1, Math.min(16, Math.max(0, dashes - 2)));
  return [{ from: 0, to: 0, label: text, line, head, tail, span }, rest];
}

class FlowBuilder {
  readonly flow: FlowDiagram;
  readonly open: number[] = [];
  readonly ids = new Map<string, number>();
  readonly subgraphs: string[] = [];

  constructor(dir: Dir) {
    this.flow = { dir, nodes: [], edges: [], groups: [] };
  }

  finish(): FlowDiagram | undefined {
    if (this.flow.edges.length > MAX_EDGES) return undefined;
    const subgraphSet = new Set(this.subgraphs);
    if (this.flow.nodes.some((n) => subgraphSet.has(n.id))) return undefined;
    for (const g of this.flow.groups) {
      g.members = [...new Set(g.members)].sort((a, b) => a - b);
    }
    this.flow.groups = this.flow.groups.filter((g) => g.members.length > 0);
    return this.flow;
  }

  node(id: string): number {
    let i = this.ids.get(id);
    if (i === undefined) {
      i = this.flow.nodes.length;
      this.flow.nodes.push({ id, label: id, shape: "rect" });
      this.ids.set(id, i);
    }
    for (const g of this.open) {
      this.flow.groups[g]!.members.push(i);
    }
    return i;
  }

  statement(s: string): void {
    if (s.length === 0) return;
    const [word] = splitOnceWhitespace(s);
    switch (word) {
      case "subgraph": {
        const rest = s.slice("subgraph".length).trim();
        const bracketIdx = rest.indexOf("[");
        const [id, titleRaw] =
          bracketIdx !== -1 && rest.endsWith("]")
            ? [rest.slice(0, bracketIdx).trim(), rest.slice(bracketIdx + 1, -1)]
            : [rest, rest];
        if (id.length > 0 && !/\s/u.test(id)) {
          this.subgraphs.push(id);
        }
        this.flow.groups.push({ title: parseLabel(titleRaw), members: [] });
        this.open.push(this.flow.groups.length - 1);
        return;
      }
      case "end":
        this.open.pop();
        return;
      case "direction": {
        const g = this.open[this.open.length - 1];
        if (g !== undefined) {
          const rest = s.slice("direction".length).trim();
          if (rest.length > 0) this.flow.groups[g]!.dir = parseDirection(rest);
        }
        return;
      }
      case "classDef":
      case "class":
      case "style":
      case "linkStyle":
      case "click":
      case "accTitle":
      case "accDescr":
        return;
      default:
        break;
    }

    const first = this.nodes(s);
    if (first === undefined) return;
    let [prev, rest] = first;
    while (true) {
      const parsedEdge = parseEdge(rest);
      if (parsedEdge === undefined) break;
      const [spec, afterEdge] = parsedEdge;
      const nextParsed = this.nodes(afterEdge);
      if (nextParsed === undefined) break;
      const [next, afterNext] = nextParsed;
      for (const from of prev) {
        for (const to of next) {
          if (this.flow.edges.length > MAX_EDGES) return;
          this.flow.edges.push({ ...spec, from, to });
        }
      }
      prev = next;
      rest = afterNext;
    }
  }

  private nodes(s: string): [number[], string] | undefined {
    const out: number[] = [];
    let rest = s.trimStart();
    while (true) {
      const one = this.oneNode(rest);
      if (one === undefined) return undefined;
      out.push(one[0]);
      rest = one[1].trimStart();
      if (rest.startsWith("&")) {
        rest = rest.slice(1).trimStart();
      } else {
        return [out, rest];
      }
    }
  }

  private oneNode(s: string): [number, string] | undefined {
    const end = idEnd(s);
    if (end === 0) return undefined;
    const id = s.slice(0, end);
    let rest = s.slice(end);
    const i = this.node(id);
    const sh = parseShape(rest);
    if (sh !== undefined) {
      const node = this.flow.nodes[i]!;
      node.shape = sh[0];
      node.label = parseLabel(sh[1]);
      rest = sh[2];
    }
    if (rest.startsWith(":::")) {
      const after = rest.slice(3);
      rest = after.slice(idEnd(after));
    }
    return [i, rest];
  }
}

function parseFlowchart(dir: Dir, lines: string[]): FlowDiagram | undefined {
  const b = new FlowBuilder(dir);
  for (const line of lines) {
    for (const stmt of splitStatements(line)) {
      b.statement(stmt.trim());
    }
  }
  return b.finish();
}

function parseStateDiagram(lines: string[]): FlowDiagram | undefined {
  const b = new FlowBuilder("down");
  let scope = "";
  const scopes: string[] = [];

  const stateNode = (name: string, currentScope: string, isStart: boolean): number => {
    if (name === "[*]") {
      const id = `[*]${isStart ? "start" : "end"}${currentScope}`;
      const i = b.node(id);
      const node = b.flow.nodes[i]!;
      node.shape = isStart ? "start" : "end";
      node.label = "";
      return i;
    }
    const i = b.node(name);
    const node = b.flow.nodes[i]!;
    if (node.shape === "rect") node.shape = "round";
    return i;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("direction ")) {
      if (scopes.length === 0) {
        b.flow.dir = parseDirection(line.slice("direction ".length));
      }
      continue;
    }
    if (line === "}") {
      b.open.pop();
      scope = scopes.pop() ?? "";
      continue;
    }
    if (
      line === "--" ||
      line.startsWith("note ") ||
      line.startsWith("classDef ") ||
      line.startsWith("class ")
    ) {
      continue;
    }
    if (line.startsWith("state ")) {
      const rest = line.slice("state ".length).trim();
      if (rest.endsWith("{")) {
        const name = rest.slice(0, -1).trim();
        const asPair = splitOnce(name, " as ");
        const [title, id] = asPair
          ? [parseLabel(asPair[0]), asPair[1].trim()]
          : [parseLabel(name), name];
        const i = stateNode(id, scope, false);
        b.flow.groups.push({ title, members: [i] });
        b.open.push(b.flow.groups.length - 1);
        scopes.push(scope);
        scope = `@${id}`;
        continue;
      }
      const asPair = splitOnce(rest, " as ");
      if (asPair !== undefined) {
        const i = stateNode(asPair[1].trim(), scope, false);
        b.flow.nodes[i]!.label = parseLabel(asPair[0]);
        continue;
      }
      const stereo = splitOnce(rest, "<<");
      const [id, kind] = stereo ? [stereo[0], stereo[1]] : [rest, ""];
      const i = stateNode(id.trim(), scope, false);
      const node = b.flow.nodes[i]!;
      if (kind.startsWith("choice")) {
        node.shape = "diamond";
        node.label = "";
      } else if (kind.startsWith("fork") || kind.startsWith("join")) {
        node.shape = "bar";
        node.label = "";
      }
      continue;
    }

    const trans = splitOnce(line, "-->");
    if (trans !== undefined) {
      const [fromRaw, rest] = trans;
      const colon = splitOnce(rest, ":");
      const [toRaw, text] = colon ? [colon[0], colon[1]] : [rest, ""];
      const from = stateNode(fromRaw.trim(), scope, true);
      const to = stateNode(toRaw.trim(), scope, false);
      b.flow.edges.push({
        from,
        to,
        label: parseLabel(text),
        line: "solid",
        head: "arrow",
        tail: "none",
        span: 1,
      });
      continue;
    }

    const desc = splitOnce(line, ":");
    if (desc !== undefined) {
      const i = stateNode(desc[0].trim(), scope, false);
      const node = b.flow.nodes[i]!;
      const text = parseLabel(desc[1]);
      node.label = node.label === node.id ? text : `${node.label}\n${text}`;
      continue;
    }

    if (idEnd(line) === line.length && line.length > 0) {
      stateNode(line, scope, false);
    }
  }

  return b.finish();
}

// ---------------------------------------------------------------------------
// Sequence diagram
// ---------------------------------------------------------------------------

const SEQ_ARROWS: ReadonlyArray<readonly [string, boolean, SequenceArrow, boolean]> = [
  ["<<-->>", true, "filled", true],
  ["<<->>", false, "filled", true],
  ["-->>", true, "filled", false],
  ["->>", false, "filled", false],
  ["--x", true, "cross", false],
  ["-x", false, "cross", false],
  ["--)", true, "open", false],
  ["-)", false, "open", false],
  ["-->", true, "plain", false],
  ["->", false, "plain", false],
];

function parseSequenceDiagram(lines: string[]): SequenceDiagram {
  const seq: SequenceDiagram = {
    actors: [],
    events: [],
    numbered: false,
  };

  const getActor = (rawId: string): number => {
    const id = rawId.trim();
    const existing = seq.actors.findIndex((a) => a.id === id);
    if (existing !== -1) return existing;
    seq.actors.push({ id, label: id, person: false });
    return seq.actors.length - 1;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const [word, restRaw] = splitOnceWhitespace(line);
    const rest = restRaw.trim();

    switch (word) {
      case "participant":
      case "actor": {
        const asPair = splitOnce(rest, " as ");
        const [id, name] = asPair ? asPair : [rest, rest];
        const i = getActor(id);
        seq.actors[i]!.label = parseLabel(name);
        seq.actors[i]!.person = word === "actor";
        continue;
      }
      case "autonumber":
        seq.numbered = true;
        continue;
      case "title":
        seq.title = parseLabel(rest.replace(/^:+/u, ""));
        continue;
      case "activate":
      case "deactivate":
        seq.events.push({ kind: "activate", actor: getActor(rest), on: word === "activate" });
        continue;
      case "loop":
      case "alt":
      case "opt":
      case "par":
      case "critical":
      case "break":
      case "rect":
        seq.events.push({ kind: "begin", frameKind: word, label: parseLabel(rest) });
        continue;
      case "else":
      case "and":
      case "option":
        seq.events.push({ kind: "divide", label: parseLabel(rest) });
        continue;
      case "end":
        seq.events.push({ kind: "end" });
        continue;
      case "box":
      case "create":
      case "destroy":
      case "links":
      case "link":
      case "properties":
      case "details":
        continue;
      default:
        break;
    }

    if (word.toLowerCase() === "note") {
      const colon = splitOnce(rest, ":");
      const [placeRaw, text] = colon ? colon : [rest, ""];
      const place = placeRaw.trim();
      const lower = place.toLowerCase();
      let side: NoteSide = "over";
      let who = place;
      if (lower.startsWith("left of")) {
        side = "left";
        who = place.slice("left of".length);
      } else if (lower.startsWith("right of")) {
        side = "right";
        who = place.slice("right of".length);
      } else if (lower.startsWith("over")) {
        side = "over";
        who = place.slice("over".length);
      }
      const comma = splitOnce(who, ",");
      const [aRaw, bRaw] = comma ? comma : [who, who];
      seq.events.push({
        kind: "note",
        side,
        actors: [getActor(aRaw), getActor(bRaw)],
        text: parseLabel(text),
      });
      continue;
    }

    const msg = parseSequenceMessage(line, getActor);
    if (msg !== undefined) seq.events.push(msg);
  }

  return seq;
}

function parseSequenceMessage(
  line: string,
  getActor: (id: string) => number,
): SequenceEvent | undefined {
  const colon = splitOnce(line, ":");
  const [head, text] = colon ? colon : [line, ""];

  let bestIdx = Number.POSITIVE_INFINITY;
  let bestSpec: (typeof SEQ_ARROWS)[number] | undefined;
  for (const spec of SEQ_ARROWS) {
    const idx = head.indexOf(spec[0]);
    if (idx === -1) continue;
    if (
      idx < bestIdx ||
      (idx === bestIdx && bestSpec !== undefined && spec[0].length > bestSpec[0].length)
    ) {
      bestIdx = idx;
      bestSpec = spec;
    }
  }
  if (bestSpec === undefined) return undefined;

  const [mark, dotted, arrow, both] = bestSpec;
  const from = head.slice(0, bestIdx).trim();
  let to = head.slice(bestIdx + mark.length).trim();
  let activate: boolean | undefined;
  if (to.startsWith("+")) {
    activate = true;
    to = to.slice(1).trim();
  } else if (to.startsWith("-")) {
    activate = false;
    to = to.slice(1).trim();
  }
  if (from.length === 0 || to.length === 0) return undefined;

  return {
    kind: "message",
    from: getActor(from),
    to: getActor(to),
    text: parseLabel(text),
    dotted,
    arrow,
    both,
    activate,
  };
}

// ---------------------------------------------------------------------------
// Pie chart
// ---------------------------------------------------------------------------

function parsePieDiagram(args: string, lines: string[]): PieDiagram {
  const pie: PieDiagram = {
    slices: [],
    showData: args.includes("showData"),
  };
  const argsRest = args
    .trim()
    .replace(/^showData\b/u, "")
    .trim();
  if (argsRest.startsWith("title")) {
    pie.title = parseLabel(argsRest.slice("title".length));
  }
  for (const line of lines) {
    if (line.startsWith("title")) {
      pie.title = parseLabel(line.slice("title".length));
      continue;
    }
    if (line === "showData") {
      pie.showData = true;
      continue;
    }
    const pair = rsplitOnce(line, ":");
    if (pair !== undefined) {
      const value = Number(pair[1].trim());
      if (Number.isFinite(value) && value >= 0) {
        pie.slices.push([parseLabel(pair[0]), value]);
      }
    }
  }
  return pie;
}
