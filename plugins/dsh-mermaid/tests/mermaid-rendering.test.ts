/**
 * End-to-end behavioral tests for the native Mermaid parser, layout engine,
 * and SVG serializer across all 9 supported diagram families.
 */

import { describe, expect, it } from "bun:test";
import {
  DEFAULT_DARK_LOOK,
  DEFAULT_LIGHT_LOOK,
  colorToCss,
  parseMermaid,
  renderMermaidScene,
  renderMermaidSvg,
  serializeSceneToSvg,
} from "../src/mermaid/index.ts";

function assertValidSvg(svg: string | undefined, expectedKind: string): string {
  expect(svg).toBeDefined();
  const out = svg!;
  expect(out).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(out).toEndWith("</svg>");
  expect(out).toContain(`aria-label="Mermaid ${expectedKind} diagram"`);
  expect(out).not.toContain("NaN");
  expect(out).not.toContain("Infinity");
  return out;
}

describe("Mermaid end-to-end diagram rendering", () => {
  it("renders flowcharts with subgraphs, local direction, cycles, CJK labels, and shapes", () => {
    const source = `
flowchart TD
  %% Comment ignored
  A([开始]) -->|验证通过| B{是否缓存命中?}
  B -- 是 --> C[(Redis 缓存)]
  B -. 否 .-> D[[后端服务<br/>v2]]
  D ==> E(((完成)))
  C --> E
  E -. 重试 .-> A

  subgraph worker [后台任务]
    direction LR
    W1[拉取队列] --> W2[/处理数据/] --> W3{{写回存储}}
  end
`;
    const res = renderMermaidScene(source);
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    expect(res.diagram.kind).toBe("flow");
    expect(res.scene.width).toBeGreaterThan(100);
    expect(res.scene.height).toBeGreaterThan(100);

    const svg = assertValidSvg(serializeSceneToSvg(res.scene), "flow");
    expect(svg).toContain("开始");
    expect(svg).toContain("Redis 缓存");
    expect(svg).toContain("后端服务");
    expect(svg).toContain("后台任务");
    expect(svg).toContain("stroke-dasharray=");
  });

  it("keeps circle and cross heads adjacent to pipe labels", () => {
    const source = "flowchart LR\n A --o|yes| B --x|no| C";
    const diagram = parseMermaid(source);
    expect(diagram?.kind).toBe("flow");
    if (diagram?.kind !== "flow") return;
    expect(diagram.data.nodes.map((node) => node.id)).toEqual(["A", "B", "C"]);
    expect(diagram.data.edges).toMatchObject([
      { from: 0, to: 1, head: "circle", label: "yes" },
      { from: 1, to: 2, head: "cross", label: "no" },
    ]);
    const svg = assertValidSvg(renderMermaidSvg(source), "flow");
    expect(svg).toContain("yes");
    expect(svg).toContain("no");
  });

  it("handles inline statements separated by semicolons without splitting entities or quotes", () => {
    const source = `graph LR; A["a;b #lt;T#gt;"] -->|x;y| B & C; B --> D; C --> D`;
    const res = renderMermaidScene(source);
    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.diagram.kind !== "flow") return;
    expect(res.diagram.data.nodes.length).toBe(4);
    expect(res.diagram.data.edges.length).toBe(4);
    const svg = assertValidSvg(serializeSceneToSvg(res.scene), "flow");
    expect(svg).toContain("a;b &lt;T&gt;");
    expect(svg).toContain("x;y");
  });

  it("refuses pathological graphs exceeding MAX_EDGES instead of hanging layout", () => {
    const lhs = Array.from({ length: 25 }, (_, i) => `L${i}`).join(" & ");
    const rhs = Array.from({ length: 25 }, (_, i) => `R${i}`).join(" & ");
    const source = `flowchart TD\n  ${lhs} --> ${rhs}`;
    expect(renderMermaidScene(source).status).toBe("unrecognized");
  });

  it("renders stateDiagram-v2 with composite states, choices, forks, and start/end dots", () => {
    const source = `
stateDiagram-v2
  [*] --> Idle
  Idle --> Running : start
  state Running {
    [*] --> Fetching
    Fetching --> Parsing
    Parsing --> [*]
  }
  state check <<choice>>
  Running --> check
  check --> Done : ok
  check --> Idle : retry
  Done --> [*]
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "flow");
    expect(svg).toContain("Idle");
    expect(svg).toContain("Fetching");
    expect(svg).toContain("Done");
  });

  it("renders sequenceDiagram with actors, autonumber, activation, notes, and alt/loop frames", () => {
    const source = `
---
title: OAuth Login Flow
---
sequenceDiagram
  autonumber
  actor U as User
  participant A as App
  participant S as Auth Server

  U->>+A: Click sign in
  A->>+S: Request token
  alt credentials valid
    S-->>-A: 200 OK (JWT)
    Note over A,S: Token cached 1h
  else invalid
    S--xA: 401 Unauthorized
  end
  A->>A: Update local session
  A-->>-U: Redirect home
`;
    const res = renderMermaidScene(source);
    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.diagram.kind !== "sequence") return;
    expect(res.diagram.data.title).toBe("OAuth Login Flow");
    expect(res.diagram.data.numbered).toBe(true);
    const svg = assertValidSvg(serializeSceneToSvg(res.scene), "sequence");
    expect(svg).toContain("OAuth Login Flow");
    expect(svg).toContain("Auth Server");
    expect(svg).toContain("alt");
    expect(svg).toContain("[credentials valid]");
    expect(svg).toContain("[invalid]");
  });

  it("draws a visible outer circle for empty and zero-total pies", () => {
    for (const look of [DEFAULT_LIGHT_LOOK, DEFAULT_DARK_LOOK]) {
      for (const source of ["pie", 'pie\n  "Empty" : 0']) {
        const svg = assertValidSvg(renderMermaidSvg(source, { look }), "pie");
        expect(svg).toContain(`stroke="${colorToCss(look.line)}"`);
        expect(svg).not.toContain("%");
      }
    }
  });

  it("renders pie charts with title, percentages, and showData legend", () => {
    const source = `
pie showData
  title Runtime Memory Breakdown
  "Heap" : 42.5
  "Buffers" : 30
  "Code Cache" : 17.5
  "Other" : 10
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "pie");
    expect(svg).toContain("Runtime Memory Breakdown");
    expect(svg).toContain("Heap [42.5]");
    expect(svg).toContain("Buffers [30]");
    expect(svg).toContain("43%");
  });

  it("renders classDiagram with namespaces, generics, annotations, and UML relations", () => {
    const source = `
classDiagram
  direction LR
  namespace Core {
    class Repository~T~ {
      <<interface>>
      +findById(id: string) T
      +save(item: T) void
    }
    class UserRepo {
      -db: Connection
      +findById(id: string) User
    }
  }
  Repository <|.. UserRepo : implements
  UserRepo "1" *-- "0..*" User : stores
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "class");
    expect(svg).toContain("«interface»");
    expect(svg).toContain("Repository&lt;T&gt;");
    expect(svg).toContain("implements");
    expect(svg).toContain("0..*");
  });

  it("renders erDiagram with multi-column attributes and crow-foot relationships", () => {
    const source = `
erDiagram
  USER ||--o{ ORDER : places
  ORDER }|..|{ LINE_ITEM : contains
  USER {
    uuid id PK "Primary key"
    string email UK
  }
  ORDER {
    uuid id PK
    uuid user_id FK
  }
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "er");
    expect(svg).toContain("USER");
    expect(svg).toContain("ORDER");
    expect(svg).toContain("Primary key");
    expect(svg).toContain("places");
  });

  it("renders mindmap with indented branches and multiple node shapes", () => {
    const source = `
mindmap
  root((Architecture))
    Frontend
      [Components]
      (State)
    Backend
      {{Workers}}
      ::icon(fa fa-server)
      Database
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "mindmap");
    expect(svg).toContain("Architecture");
    expect(svg).toContain("Frontend");
    expect(svg).toContain("Workers");
    expect(svg).not.toContain("fa-server");
  });

  it("renders gitGraph with branches, merges, tags, and cherry-picks", () => {
    const source = `
gitGraph
  commit id: "init"
  branch feat order: 2
  checkout feat
  commit id: "feat-1"
  commit id: "feat-2" type: HIGHLIGHT
  checkout main
  merge feat tag: "v1.0.0"
  cherry-pick id: "feat-1"
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "git");
    expect(svg).toContain("main");
    expect(svg).toContain("feat");
    expect(svg).toContain("v1.0.0");
    expect(svg).toContain("feat-2");
  });

  it("treats the first of two gantt fields as a start, never an implicit task ID", () => {
    const base = "gantt\n  Task A : a1, 2024-01-01, 1d\n";
    expect(renderMermaidScene(base + "  Task B : b1, 3d").status).toBe("unrecognized");
    for (const spec of ["2024-01-02, 3d", "after a1, 3d", "3d"]) {
      const diagram = parseMermaid(base + `  Task B : ${spec}`);
      expect(diagram?.kind).toBe("gantt");
      if (diagram?.kind !== "gantt") return;
      expect(diagram.data.tasks[1]).toMatchObject({
        name: "Task B",
        start: Date.UTC(2024, 0, 2) / 1000,
        end: Date.UTC(2024, 0, 5) / 1000,
      });
    }
  });

  it("renders gantt charts with sections, after/until dependencies, and milestones", () => {
    const source = `
gantt
  title Release Plan
  dateFormat YYYY-MM-DD
  section Design
    Spec review :done, spec, 2026-01-01, 4d
    Architecture :active, arch, after spec, 5d
  section Delivery
    Implementation :crit, impl, after arch, 10d
    Launch :milestone, after impl, 0d
`;
    const svg = assertValidSvg(renderMermaidSvg(source), "gantt");
    expect(svg).toContain("Release Plan");
    expect(svg).toContain("Design");
    expect(svg).toContain("Implementation");
    expect(svg).toContain("Launch");
  });

  it("adapts colors across light/dark looks, narrows wide graphs, and escapes XML", () => {
    const source = `flowchart LR\n  A["<script>alert(1)</script> & Co"] --> B["Very long node description that should wrap cleanly under narrow widths"] --> C[End]`;
    const lightSvg = assertValidSvg(
      renderMermaidSvg(source, { look: DEFAULT_LIGHT_LOOK, maxWidth: 900 }),
      "flow",
    );
    const darkSvg = assertValidSvg(
      renderMermaidSvg(source, { look: DEFAULT_DARK_LOOK, maxWidth: 900 }),
      "flow",
    );
    expect(lightSvg).not.toBe(darkSvg);
    expect(lightSvg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(lightSvg).toContain("&amp; Co");
    expect(lightSvg).not.toContain("<script>");

    const wide = renderMermaidScene(source, { maxWidth: 1200 });
    const narrow = renderMermaidScene(source, { maxWidth: 320 });
    expect(wide.status).toBe("ok");
    expect(narrow.status).toBe("ok");
    if (wide.status === "ok" && narrow.status === "ok") {
      expect(narrow.scene.width).toBeLessThanOrEqual(wide.scene.width);
    }
  });

  it("separates bidirectional edge ports from plain outgoing edges on the same node side", () => {
    const source = `
flowchart TD
  A[Gateway] --> B[Service A]
  A <--> C[Service B]
`;
    const res = renderMermaidScene(source);
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;

    // Extract the two edge polylines (drawn with `look.line`).
    const edgeLines = res.scene.items.flatMap((item) => {
      if (item.kind !== "path") return [];
      return item.strokes.flatMap((st) =>
        st.kind === "polyline" && !st.closed ? [st.points] : [],
      );
    });
    expect(edgeLines.length).toBe(2);

    // Both edges leave the bottom side of A, but the bidirectional edge's tail
    // must be shifted away from the plain outgoing edge's port so its arrowhead
    // stays clear of the outgoing line.
    const startX = edgeLines.map((pts) => pts[0]![0]);
    expect(Math.abs(startX[0]! - startX[1]!)).toBeGreaterThan(10);
  });

  it("keeps other flowchart edges outside the backdrop of an edge label", () => {
    const cases = [
      {
        source: `
flowchart TD
  A[Primary Source] -->|Long descriptive edge label| B[Target Node]
  C[Secondary Source] --> B
`,
        needle: "Long descriptive",
      },
      {
        source: `
flowchart LR
  A[Primary Source] -->|Line 1<br/>Line 2<br/>Line 3| B[Target Node]
  C[Secondary Source] --> B
`,
        needle: "Line 1",
      },
    ];

    for (const { source, needle } of cases) {
      const res = renderMermaidScene(source);
      expect(res.status).toBe("ok");
      if (res.status !== "ok") continue;

      // Locate the edge label text and its immediately preceding backdrop fill rect.
      const labelTextIdx = res.scene.items.findIndex(
        (item) => item.kind === "text" && item.text.includes(needle),
      );
      expect(labelTextIdx).toBeGreaterThan(0);
      const labelBg = res.scene.items[labelTextIdx - 1];
      expect(labelBg?.kind).toBe("fill");
      if (labelBg?.kind !== "fill") continue;
      const rect = labelBg.rect;

      const edgeLines = res.scene.items.flatMap((item) => {
        if (item.kind !== "path") return [];
        return item.strokes.flatMap((st) =>
          st.kind === "polyline" && !st.closed ? [st.points] : [],
        );
      });
      expect(edgeLines.length).toBe(2);

      // Check whether an orthogonal/rounded polyline passes through the interior of `rect`.
      const intersectsRect = (pts: ReadonlyArray<readonly [number, number]>): boolean => {
        for (let i = 0; i + 1 < pts.length; i += 1) {
          const [x0, y0] = pts[i]!;
          const [x1, y1] = pts[i + 1]!;
          const minX = Math.min(x0, x1);
          const maxX = Math.max(x0, x1);
          const minY = Math.min(y0, y1);
          const maxY = Math.max(y0, y1);
          if (maxX > rect.x && minX < rect.x + rect.w && maxY > rect.y && minY < rect.y + rect.h) {
            return true;
          }
        }
        return false;
      };

      // Only the edge that owns the label should pass through its label backdrop;
      // the second (unlabeled) edge must stay clear of it.
      const intersecting = edgeLines.filter(intersectsRect);
      expect(intersecting.length).toBe(1);
    }
  });

  it("distinguishes unsupported Mermaid diagram kinds from unrecognized text", () => {
    expect(parseMermaid("timeline\n  title History\n  2024 : Launch")).toEqual({
      kind: "unsupported",
      diagramType: "timeline",
    });
    expect(renderMermaidScene("timeline\n  title History")).toEqual({
      status: "unsupported",
      diagramType: "timeline",
    });
    expect(renderMermaidScene("not a mermaid diagram at all")).toEqual({
      status: "unrecognized",
    });
  });
});
