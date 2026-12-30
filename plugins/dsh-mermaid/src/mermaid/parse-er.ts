/** Parser for `erDiagram`. */

import { MAX_EDGES, type ErAttribute, type ErCard, type ErDiagram } from "./ast.ts";
import { parseDirection, parseLabel, splitOnce, unquote } from "./parse.ts";

function parseLink(line: string): [string, ErCard, boolean, ErCard, string] | undefined {
  for (let i = 2; i + 3 < line.length; i += 1) {
    const mid = line.slice(i, i + 2);
    const solid = mid === "--";
    if (!solid && mid !== "..") continue;

    const leftMark = line.slice(i - 2, i);
    let fromCard: ErCard;
    if (leftMark === "|o") fromCard = "zeroOrOne";
    else if (leftMark === "||") fromCard = "exactlyOne";
    else if (leftMark === "}o") fromCard = "zeroOrMore";
    else if (leftMark === "}|") fromCard = "oneOrMore";
    else continue;

    const rightMark = line.slice(i + 2, i + 4);
    let toCard: ErCard;
    if (rightMark === "o|") toCard = "zeroOrOne";
    else if (rightMark === "||") toCard = "exactlyOne";
    else if (rightMark === "o{") toCard = "zeroOrMore";
    else if (rightMark === "|{") toCard = "oneOrMore";
    else continue;

    return [line.slice(0, i - 2), fromCard, solid, toCard, line.slice(i + 4)];
  }
  return undefined;
}

function parseAttribute(line: string): ErAttribute | undefined {
  const quoteIdx = line.indexOf('"');
  const [main, comment] =
    quoteIdx !== -1 ? [line.slice(0, quoteIdx), unquote(line.slice(quoteIdx).trim())] : [line, ""];
  const words = main.trim().split(/\s+/u).filter(Boolean);
  if (words.length < 2) return undefined;
  const kind = words[0]!;
  const name = words[1]!;
  const keys = words
    .slice(2)
    .flatMap((w) => w.split(","))
    .map((w) => w.trim())
    .filter(Boolean)
    .join(", ");
  return { kind, name, keys, comment };
}

export function parseErDiagram(lines: string[]): ErDiagram | undefined {
  const er: ErDiagram = { dir: "down", entities: [], links: [] };
  const ids = new Map<string, number>();

  const getEntity = (head: string): number => {
    const bracket = splitOnce(head, "[");
    const [id, shown] = bracket
      ? [
          bracket[0].trim(),
          bracket[1].endsWith("]") ? parseLabel(bracket[1].slice(0, -1)) : undefined,
        ]
      : [head.trim(), undefined];
    let i = ids.get(id);
    if (i === undefined) {
      i = er.entities.length;
      er.entities.push({ id, label: unquote(id), attributes: [] });
      ids.set(id, i);
    }
    if (shown !== undefined) er.entities[i]!.label = shown;
    return i;
  };

  let body: number | undefined;
  for (const line of lines) {
    if (body !== undefined) {
      if (line === "}") {
        body = undefined;
      } else {
        const attr = parseAttribute(line);
        if (attr !== undefined) er.entities[body]!.attributes.push(attr);
      }
      continue;
    }
    if (line.startsWith("direction ")) {
      er.dir = parseDirection(line.slice("direction ".length).trim());
    } else if (line.endsWith("{")) {
      body = getEntity(line.slice(0, -1).trim());
    } else {
      const parsed = parseLink(line);
      if (parsed !== undefined) {
        const [leftRaw, fromCard, identifying, toCard, rightAndLabel] = parsed;
        const colon = splitOnce(rightAndLabel, ":");
        const [rightRaw, text] = colon ? [colon[0], parseLabel(colon[1])] : [rightAndLabel, ""];
        const left = leftRaw.trim();
        const right = rightRaw.trim();
        if (left.length === 0 || right.length === 0) continue;
        er.links.push({
          from: getEntity(left),
          to: getEntity(right),
          fromCard,
          toCard,
          identifying,
          label: text,
        });
      } else if (!/\s/u.test(line) && !line.startsWith("%") && !line.startsWith("}")) {
        getEntity(line);
      }
    }
  }

  return er.entities.length > 0 && er.links.length <= MAX_EDGES ? er : undefined;
}
