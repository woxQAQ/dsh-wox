/** Parser and UTC calendar helpers for `gantt` charts. */

import type { GanttDiagram, GanttTask } from "./ast.ts";
import { parseLabel, splitOnce, splitOnceWhitespace } from "./parse.ts";

const DAY = 86_400;

function divEuclid(a: number, b: number): number {
  return Math.floor(a / b);
}

function remEuclid(a: number, b: number): number {
  return ((a % b) + b) % b;
}

function daysFromCivil(y: number, m: number, d: number): number {
  const yr = m <= 2 ? y - 1 : y;
  const era = divEuclid(yr, 400);
  const yoe = yr - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function civilFromDays(z0: number): [number, number, number] {
  const z = z0 + 719_468;
  const era = divEuclid(z, 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

/** UTC timestamp (seconds) of the first day of the month containing `t`, shifted by `months`. */
export function monthStart(t: number, months: number): number {
  const [y, m] = civilFromDays(divEuclid(t, DAY));
  const index = y * 12 + (m - 1) + months;
  return daysFromCivil(divEuclid(index, 12), remEuclid(index, 12) + 1, 1) * DAY;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const WEEKDAYS = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Format UTC timestamp `t` (seconds) using strftime-like specifiers (`%Y`, `%m`, `%d`, `%H`, `%M`, ...). */
export function formatTime(t: number, format: string): string {
  const days = divEuclid(t, DAY);
  const secs = remEuclid(t, DAY);
  const [y, m, d] = civilFromDays(days);
  let out = "";
  for (let i = 0; i < format.length; i += 1) {
    const ch = format[i]!;
    if (ch !== "%") {
      out += ch;
      continue;
    }
    const next = format[i + 1];
    if (next === undefined) {
      out += "%";
      break;
    }
    i += 1;
    switch (next) {
      case "Y":
        out += String(y);
        break;
      case "y":
        out += pad2(remEuclid(y, 100));
        break;
      case "m":
        out += pad2(m);
        break;
      case "d":
        out += pad2(d);
        break;
      case "e":
        out += String(d);
        break;
      case "H":
        out += pad2(Math.floor(secs / 3600));
        break;
      case "M":
        out += pad2(Math.floor(secs / 60) % 60);
        break;
      case "S":
        out += pad2(secs % 60);
        break;
      case "b":
        out += MONTHS[m - 1] ?? "";
        break;
      case "a":
        out += WEEKDAYS[remEuclid(days, 7)] ?? "";
        break;
      case "%":
        out += "%";
        break;
      default:
        out += `%${next}`;
    }
  }
  return out;
}

const DATE_TOKENS = [
  "YYYY",
  "YY",
  "MM",
  "M",
  "DD",
  "D",
  "HH",
  "H",
  "mm",
  "m",
  "ss",
  "s",
  "X",
  "x",
] as const;

function parseDate(textRaw: string, format: string): number | undefined {
  let rest = textRaw.trim();
  let f = format;
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;

  const readNumber = (max: number): number | undefined => {
    let len = 0;
    while (len < max && len < rest.length && rest[len]! >= "0" && rest[len]! <= "9") {
      len += 1;
    }
    if (len === 0) return undefined;
    const n = Number.parseInt(rest.slice(0, len), 10);
    rest = rest.slice(len);
    return Number.isNaN(n) ? undefined : n;
  };

  while (f.length > 0) {
    const token = DATE_TOKENS.find((t) => f.startsWith(t));
    if (token === undefined) {
      const ch = f[0]!;
      if (!rest.startsWith(ch)) return undefined;
      rest = rest.slice(1);
      f = f.slice(1);
      continue;
    }
    f = f.slice(token.length);
    switch (token) {
      case "YYYY": {
        const v = readNumber(4);
        if (v === undefined) return undefined;
        year = v;
        break;
      }
      case "YY": {
        const v = readNumber(2);
        if (v === undefined) return undefined;
        year = 2000 + v;
        break;
      }
      case "MM":
      case "M": {
        const v = readNumber(2);
        if (v === undefined) return undefined;
        month = v;
        break;
      }
      case "DD":
      case "D": {
        const v = readNumber(2);
        if (v === undefined) return undefined;
        day = v;
        break;
      }
      case "HH":
      case "H": {
        const v = readNumber(2);
        if (v === undefined) return undefined;
        hour = v;
        break;
      }
      case "mm":
      case "m": {
        const v = readNumber(2);
        if (v === undefined) return undefined;
        minute = v;
        break;
      }
      case "ss":
      case "s": {
        const v = readNumber(2);
        if (v === undefined) return undefined;
        second = v;
        break;
      }
      case "X":
        return readNumber(12);
      case "x": {
        const ms = readNumber(15);
        return ms === undefined ? undefined : Math.trunc(ms / 1000);
      }
    }
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return daysFromCivil(year, month, day) * DAY + hour * 3600 + minute * 60 + second;
}

function parseDuration(raw: string): number | undefined {
  const text = raw.trim();
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w|M|y)$/u.exec(text);
  if (m === null) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = m[2]!;
  const factor: Record<string, number> = {
    ms: 0.001,
    s: 1,
    m: 60,
    h: 3600,
    d: DAY,
    w: 7 * DAY,
    M: 30 * DAY,
    y: 365 * DAY,
  };
  return Math.round(n * factor[unit]!);
}

function parseTask(
  name: string,
  spec: string,
  format: string,
  previous: number | undefined,
  tasks: readonly GanttTask[],
  ids: ReadonlyMap<string, number>,
): [string | undefined, GanttTask] | "invalidStart" | undefined {
  const parts = spec.split(",").map((s) => s.trim());
  const task: GanttTask = {
    name: parseLabel(name),
    start: 0,
    end: 0,
    done: false,
    active: false,
    crit: false,
    milestone: false,
  };
  while (parts.length > 0) {
    const first = parts[0]!;
    if (first === "done") task.done = true;
    else if (first === "active") task.active = true;
    else if (first === "crit") task.crit = true;
    else if (first === "milestone") task.milestone = true;
    else break;
    parts.shift();
  }

  let id: string | undefined;
  let startSpec: string | undefined;
  let endSpec: string;
  if (parts.length === 1) {
    endSpec = parts[0]!;
  } else if (parts.length === 2) {
    startSpec = parts[0]!;
    endSpec = parts[1]!;
  } else if (parts.length >= 3) {
    id = parts[0]!;
    startSpec = parts[1]!;
    endSpec = parts[2]!;
  } else {
    return undefined;
  }

  let start: number | undefined;
  if (startSpec !== undefined) {
    if (startSpec.startsWith("after ")) {
      const ends = startSpec
        .slice("after ".length)
        .split(/\s+/u)
        .map((ref) => ids.get(ref))
        .filter((idx): idx is number => idx !== undefined)
        .map((idx) => tasks[idx]!.end);
      start = ends.length > 0 ? Math.max(...ends) : previous;
    } else {
      start = parseDate(startSpec, format);
      if (start === undefined) return "invalidStart";
    }
  } else {
    start = previous;
  }
  if (start === undefined) return undefined;
  task.start = start;

  let end: number | undefined;
  if (endSpec.startsWith("until ")) {
    const starts = endSpec
      .slice("until ".length)
      .split(/\s+/u)
      .map((ref) => ids.get(ref))
      .filter((idx): idx is number => idx !== undefined)
      .map((idx) => tasks[idx]!.start);
    end = starts.length > 0 ? Math.min(...starts) : undefined;
  } else {
    const dur = parseDuration(endSpec);
    end = dur !== undefined ? task.start + dur : parseDate(endSpec, format);
  }
  if (end === undefined) return undefined;
  task.end = Math.max(task.start, end);
  return [id, task];
}

export function parseGanttDiagram(lines: string[]): GanttDiagram | undefined {
  const gantt: GanttDiagram = { sections: [], tasks: [] };
  let format = "YYYY-MM-DD";
  const ids = new Map<string, number>();

  for (const line of lines) {
    const [word, restRaw] = splitOnceWhitespace(line);
    const rest = restRaw.trim();
    switch (word) {
      case "title":
        gantt.title = parseLabel(rest);
        continue;
      case "dateFormat":
        format = rest;
        continue;
      case "axisFormat":
        gantt.axis = rest;
        continue;
      case "section":
        gantt.sections.push(parseLabel(rest));
        continue;
      case "excludes":
      case "includes":
      case "todayMarker":
      case "tickInterval":
      case "weekday":
      case "inclusiveEndDates":
      case "topAxis":
      case "displayMode":
      case "accTitle":
      case "accDescr":
      case "click":
        continue;
      default: {
        const pair = splitOnce(line, ":");
        if (pair === undefined) continue;
        const previous = gantt.tasks[gantt.tasks.length - 1]?.end;
        const parsed = parseTask(pair[0], pair[1], format, previous, gantt.tasks, ids);
        // Dropping an invalid start would also shift subsequent implicit tasks.
        if (parsed === "invalidStart") return undefined;
        if (parsed === undefined) continue;
        const [id, task] = parsed;
        if (gantt.sections.length > 0) {
          task.section = gantt.sections.length - 1;
        }
        if (id !== undefined && id.length > 0) {
          ids.set(id, gantt.tasks.length);
        }
        gantt.tasks.push(task);
      }
    }
  }

  return gantt.tasks.length > 0 ? gantt : undefined;
}
