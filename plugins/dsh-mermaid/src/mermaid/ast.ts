/**
 * Mermaid diagram AST types ported from Winc's `winc-preview::markdown::mermaid`.
 *
 * Supported diagram families:
 * - Flowchart (`graph`, `flowchart`, `flowchart-elk`, including `subgraph` & local `direction`)
 * - State diagram (`stateDiagram`, `stateDiagram-v2`) -> lowered to `FlowDiagram`
 * - Sequence diagram (`sequenceDiagram`)
 * - Pie chart (`pie`)
 * - Class diagram (`classDiagram`, `classDiagram-v2`)
 * - Entity-relationship diagram (`erDiagram`)
 * - Mindmap (`mindmap`)
 * - Git commit graph (`gitGraph`)
 * - Gantt chart (`gantt`)
 */

export type Dir = "down" | "up" | "right" | "left";

export type Shape =
  | "rect"
  | "round"
  | "stadium"
  | "subroutine"
  | "cylinder"
  | "circle"
  | "doubleCircle"
  | "asym"
  | "diamond"
  | "hexagon"
  | "lean"
  | "leanLeft"
  | "trapezoid"
  | "trapezoidDown"
  | "start"
  | "end"
  | "bar";

export interface FlowNode {
  id: string;
  label: string;
  shape: Shape;
}

export type LineStyle = "solid" | "dotted" | "thick" | "hidden";

export type EdgeHead = "none" | "arrow" | "circle" | "cross";

export interface FlowEdge {
  from: number;
  to: number;
  label: string;
  line: LineStyle;
  head: EdgeHead;
  tail: EdgeHead;
  /** Minimum rank span between endpoints (`-->` = 1, `--->` = 2, clamped 1..16). */
  span: number;
}

export interface FlowGroup {
  title: string;
  /** Sorted, deduplicated indices into `nodes` / `classes`. */
  members: number[];
  /** Optional local subgraph direction (`direction TB/BT/LR/RL`). */
  dir?: Dir | undefined;
}

export interface FlowDiagram {
  dir: Dir;
  nodes: FlowNode[];
  edges: FlowEdge[];
  groups: FlowGroup[];
}

export interface SequenceActor {
  id: string;
  label: string;
  person: boolean;
}

export type SequenceArrow = "filled" | "plain" | "cross" | "open";

export type NoteSide = "left" | "right" | "over";

export type SequenceEvent =
  | {
      kind: "message";
      from: number;
      to: number;
      text: string;
      dotted: boolean;
      arrow: SequenceArrow;
      both: boolean;
      activate?: boolean | undefined;
    }
  | {
      kind: "note";
      side: NoteSide;
      actors: readonly [number, number];
      text: string;
    }
  | { kind: "begin"; frameKind: string; label: string }
  | { kind: "divide"; label: string }
  | { kind: "end" }
  | { kind: "activate"; actor: number; on: boolean };

export interface SequenceDiagram {
  actors: SequenceActor[];
  events: SequenceEvent[];
  numbered: boolean;
  title?: string | undefined;
}

export interface PieDiagram {
  title?: string | undefined;
  slices: Array<[string, number]>;
  showData: boolean;
}

export interface ClassBox {
  id: string;
  label: string;
  annotation?: string | undefined;
  attributes: string[];
  methods: string[];
}

export type ClassEnd = "none" | "triangle" | "diamond" | "openDiamond" | "arrow" | "lollipop";

export interface ClassRelation {
  from: number;
  to: number;
  fromEnd: ClassEnd;
  toEnd: ClassEnd;
  dotted: boolean;
  label: string;
  fromCard: string;
  toCard: string;
}

export interface ClassDiagram {
  dir: Dir;
  classes: ClassBox[];
  relations: ClassRelation[];
  groups: FlowGroup[];
}

export interface ErAttribute {
  kind: string;
  name: string;
  keys: string;
  comment: string;
}

export interface ErEntity {
  id: string;
  label: string;
  attributes: ErAttribute[];
}

export type ErCard = "zeroOrOne" | "exactlyOne" | "zeroOrMore" | "oneOrMore";

export interface ErLink {
  from: number;
  to: number;
  fromCard: ErCard;
  toCard: ErCard;
  identifying: boolean;
  label: string;
}

export interface ErDiagram {
  dir: Dir;
  entities: ErEntity[];
  links: ErLink[];
}

export type MindShape = "plain" | "rect" | "round" | "circle" | "bang" | "cloud" | "hexagon";

export interface MindNode {
  label: string;
  shape: MindShape;
  parent?: number | undefined;
}

export interface MindmapDiagram {
  nodes: MindNode[];
}

export type CommitKind = "normal" | "reverse" | "highlight" | "merge" | "cherryPick";

export interface GitCommit {
  id?: string | undefined;
  branch: number;
  parents: number[];
  picked?: number | undefined;
  tag?: string | undefined;
  kind: CommitKind;
}

export interface GitDiagram {
  dir: Dir;
  branches: string[];
  commits: GitCommit[];
}

export interface GanttTask {
  name: string;
  section?: number | undefined;
  /** Start timestamp in UTC seconds. */
  start: number;
  /** End timestamp in UTC seconds (>= start). */
  end: number;
  done: boolean;
  active: boolean;
  crit: boolean;
  milestone: boolean;
}

export interface GanttDiagram {
  title?: string | undefined;
  sections: string[];
  tasks: GanttTask[];
  axis?: string | undefined;
}

export type Diagram =
  | { kind: "flow"; data: FlowDiagram }
  | { kind: "sequence"; data: SequenceDiagram }
  | { kind: "pie"; data: PieDiagram }
  | { kind: "class"; data: ClassDiagram }
  | { kind: "er"; data: ErDiagram }
  | { kind: "mindmap"; data: MindmapDiagram }
  | { kind: "git"; data: GitDiagram }
  | { kind: "gantt"; data: GanttDiagram }
  | { kind: "unsupported"; diagramType: string };

/** Maximum number of edges permitted before refusing to lay out (matches Mermaid's default `maxEdges`). */
export const MAX_EDGES = 500;
