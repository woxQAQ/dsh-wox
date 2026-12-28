export const commands = ['heading', 'bold', 'italic', 'strike', 'code', 'fence', 'quote', 'list', 'task', 'link'] as const
export type Command = typeof commands[number]

interface Span { start: number; end: number; draftRev: number }
interface Draft { draft: string; draftRev: number; phase: string; occurrences: readonly { offset: number; length: number }[] }

interface MarkdownRun { start: number; end: number; style: string }

const marker = /^([ \t]*)([-+*]|(\d{1,9})[.)])([ \t]+)(?:\[[ xX]\]([ \t]+|$))?/
const muted = 'color: var(--dsw-alias-label-secondary);'
const codeStyle = 'font-family: var(--ds-font-family-code, monospace); background-color: var(--dsw-alias-interactive-bg-hover);'

// A closing fence must use the same character and at least as many ticks.
function nextFence(line: string, open: string): string {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match) return open
  const ticks = match[1]!
  const suffix = match[2]!
  if (open) return ticks.startsWith(open) && !suffix.trim() ? '' : open
  return ticks[0] === '`' && suffix.includes('`') ? '' : ticks
}

export function continueList(text: string, caret: number): { start: number; end: number; text: string } | null {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return null
  const start = text.lastIndexOf('\n', caret - 1) + 1
  const newline = text.indexOf('\n', caret)
  const line = text.slice(start, newline < 0 ? text.length : newline).replace(/\r$/, '')
  const match = marker.exec(line)
  if (!match || caret < start + match[0].length) return null
  // Spaced thematic breaks such as “- - -” are not list items.
  if (/^[ \t]*(?:-[ \t]*){3,}$|^[ \t]*(?:\*[ \t]*){3,}$/.test(line)) return null
  let fence = ''
  for (const previous of text.slice(0, start).split(/\r?\n/)) fence = nextFence(previous, fence)
  if (fence) return null
  const body = line.slice(match[0].length)
  if (!body.trim()) return { start, end: start + line.length, text: '' }
  const [, indent, bullet, digits, spaces, task] = match
  const next = digits ? String(Number(digits) + 1).padStart(digits.length, '0') + bullet!.slice(-1) : bullet
  const checkbox = task === undefined ? '' : '[ ]' + task
  return { start: caret, end: caret, text: `\n${indent}${next}${spaces}${checkbox}` }
}

const SYNTAX = 1, BOLD = 2, ITALIC = 4, STRIKE = 8, CODE = 16

// Mark matched delimiter pairs only. A single pass over the resulting flags
// coalesces nested styles into non-overlapping UTF-16 ranges.
function inlineFlags(line: string, from: number): Uint8Array {
  const flags = new Uint8Array(line.length)
  flags.fill(SYNTAX, 0, from)
  const opens = new Map<string, number>()
  const delimiters = /\\.|`+|\*+|_+|~{2,}/g
  delimiters.lastIndex = from
  // Index matching backtick runs once, including escaped ticks within code.
  const ticks = new Map<number, number>()
  if (line.includes('`')) {
    const previous = new Map<number, number>()
    for (const match of line.matchAll(/`+/g)) {
      const last = previous.get(match[0].length)
      if (last !== undefined) ticks.set(last, match.index)
      previous.set(match[0].length, match.index)
    }
  }
  let token: RegExpExecArray | null
  while ((token = delimiters.exec(line))) {
    const mark = token[0]
    const start = token.index
    const end = delimiters.lastIndex
    if (mark[0] === '\\') continue
    if (mark[0] === '`') {
      const close = ticks.get(start)
      if (close !== undefined) {
        flags.fill(SYNTAX, start, end)
        flags.fill(CODE, end, close)
        flags.fill(SYNTAX, close, close + mark.length)
        delimiters.lastIndex = close + mark.length
      }
      continue
    }
    if (mark.length > 3 || (mark[0] === '~' && mark.length !== 2)) continue
    const left = line[start - 1] ?? ''
    const right = line[end] ?? ''
    if (mark[0] === '_' && /[a-zA-Z0-9]/.test(left) && /[a-zA-Z0-9]/.test(right)) continue
    const open = opens.get(mark)
    if (open !== undefined && /\S/.test(left)) {
      const bit = mark === '~~' ? STRIKE : mark.length === 1 ? ITALIC : mark.length === 2 ? BOLD : BOLD | ITALIC
      flags.fill(SYNTAX, open, open + mark.length)
      for (let i = open + mark.length; i < start; i++) flags[i] = flags[i]! | bit
      flags.fill(SYNTAX, start, end)
      opens.delete(mark)
    } else if (/\S/.test(right)) {
      opens.set(mark, start)
    }
  }
  return flags
}

export function markdownRuns(text: string): MarkdownRun[] {
  const runs: MarkdownRun[] = []
  let fence = ''
  let offset = 0
  for (const raw of text.split('\n')) {
    const base = offset
    offset += raw.length + 1
    const line = raw.replace(/\r$/, '')
    const wasCode = !!fence
    fence = nextFence(line, fence)
    const quote = /^ {0,3}(?:> ?)+/.exec(line)?.[0] ?? ''
    const content = line.slice(quote.length)
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(content)
    const prefix = heading ?? marker.exec(content)
    const level = heading?.[1]?.length ?? 0
    const size = [0, 1.55, 1.35, 1.2, 1.1, 1.05, 1][level]
    const block = level ? `font-size: ${size}em; font-weight: 700;` : quote ? muted : ''
    const flags = wasCode || fence
      ? new Uint8Array(line.length).fill(wasCode && fence ? CODE : SYNTAX)
      : inlineFlags(line, quote.length + (prefix?.[0].length ?? 0))
    for (let start = 0; start < line.length;) {
      if (line[start] === '\uFFFC') { start++; continue }
      const bits = flags[start]!
      let end = start + 1
      while (end < line.length && flags[end] === bits && line[end] !== '\uFFFC') end++
      let style = wasCode || fence ? '' : block
      if (bits & SYNTAX) style = (level ? block : '') + muted
      else if (bits & CODE) style += codeStyle
      else {
        if (bits & BOLD && !level) style += 'font-weight: 700;'
        if (bits & ITALIC) style += 'font-style: italic;'
        if (bits & STRIKE) style += 'text-decoration: line-through;'
      }
      // Lexical merges adjacent equal styles. Never split those runs again.
      const previous = runs.at(-1)
      if (previous && previous.end === base + start && previous.style === style) previous.end = base + end
      else if (style) runs.push({ start: base + start, end: base + end, style })
      start = end
    }
  }
  return runs
}

function format(command: Command, text: string): string {
  switch (command) {
    case 'bold': return `**${text}**`
    case 'italic': return `*${text}*`
    case 'strike': return `~~${text}~~`
    case 'link': return `[${text.replaceAll(']', '\\]')}](https://)`
    case 'code':
    case 'fence': {
      const block = command === 'fence' || text.includes('\n')
      let length = block ? 3 : 1
      for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1)
      const ticks = '`'.repeat(length)
      const pad = block ? '\n' : /^`|`$/.test(text) ? ' ' : ''
      return ticks + pad + text + pad + ticks
    }
    default: {
      const prefix = { heading: '## ', quote: '> ', list: '- ', task: '- [ ] ' }[command]
      return text.split('\n').map(line => prefix + line).join('\n')
    }
  }
}

export function edit(command: Command, input: Draft, span: Span, placeholder: string, liveSelection?: string) {
  const { draft, draftRev, phase, occurrences } = input
  const { start, end } = span
  if (phase !== 'plain' || draftRev !== span.draftRev || start < 0 || start > end || end > draft.length) return null
  // TokenSpan counts each chip as one character. The public draft expands
  // references and quotes, but does not publish a quote offset table.
  let from = start
  let to = end
  for (const { offset, length } of occurrences) {
    if (offset >= to) break
    if (offset >= from) return null
    from += length - 1
    to += length - 1
  }
  const quote = draft.indexOf('> ')
  const uncertain = quote >= 0 && quote < to
  let selected = draft.slice(from, to)
  if (uncertain && start !== end) {
    // A quote may have shifted all following offsets. Only accept visible
    // editable text that agrees with the editor selection length and draft.
    if (!liveSelection || liveSelection.length !== end - start || !draft.includes(liveSelection)) return null
    selected = liveSelection
  }
  const multiline = selected.includes('\n')
  const block = ['heading', 'quote', 'list', 'task', 'fence'].includes(command) || (command === 'code' && multiline)
  const before = block && from > 0 && (uncertain || draft[from - 1] !== '\n') ? '\n' : ''
  const after = block && to < draft.length && (uncertain || draft[to] !== '\n') ? '\n' : ''
  const trailing = block && selected.endsWith('\n') ? '\n' : ''
  const body = trailing ? selected.slice(0, -1) : selected
  return before + format(command, body || placeholder) + (trailing || after)
}
