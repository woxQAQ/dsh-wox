export const commands = ['heading', 'bold', 'italic', 'strike', 'code', 'fence', 'quote', 'list', 'task', 'link'] as const
export type Command = typeof commands[number]

interface Span { start: number; end: number; draftRev: number }
interface Draft { draft: string; draftRev: number; phase: string; occurrences: readonly { offset: number; length: number }[] }

// MarkdownText fetches HTTP images even without a delegate. Break the CommonMark
// image opener in the preview only, including reference-style images.
export function previewText(draft: string): string {
  return draft.replaceAll('![', '!\u200B[')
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
