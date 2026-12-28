import { expect, test } from 'bun:test'
import { commands, edit, previewText } from '../src/client/format.ts'
import { en, zh } from '../src/client/locales.ts'

const input = (draft: string) => ({ draft, draftRev: 4, phase: 'plain', occurrences: [] })
const span = (start: number, end: number) => ({ start, end, draftRev: 4 })

test('formats selected UTF-16 text and supplies templates at the caret', () => {
  expect(edit('bold', input('a🐾你好'), span(1, 5), '')).toBe('**🐾你好**')
  for (const key of commands) {
    expect(edit(key, input(''), span(0, 0), zh[key])).toContain(zh[key])
    expect(edit(key, input(''), span(0, 0), en[key])).toContain(en[key])
  }
})

test('keeps block boundaries and trailing newlines', () => {
  expect(edit('task', input('a\nb\n'), span(0, 4), '')).toBe('- [ ] a\n- [ ] b\n')
  expect(edit('quote', input('abc'), span(1, 2), '')).toBe('\n> b\n')
  expect(edit('heading', input('x\ny'), span(2, 3), '')).toBe('## y')
})

test('uses longer delimiters for nested backticks', () => {
  expect(edit('code', input('`x`'), span(0, 3), '')).toBe('`` `x` ``')
  expect(edit('fence', input('```'), span(0, 3), '')).toBe('````\n```\n````')
})

test('rejects stale spans, invalid spans and locked phases', () => {
  for (const phase of ['claimed', 'sending', 'submitting', 'adjudicating']) {
    expect(edit('link', { ...input('A'), phase }, span(0, 1), '')).toBeNull()
  }
  for (const range of [span(-1, 0), span(1, 0), span(0, 2), { ...span(0, 1), draftRev: 3 }]) {
    expect(edit('italic', input('A'), range, '')).toBeNull()
  }
})

test('maps offsets after multiple file chips and refuses overlapping selections', () => {
  const state = { ...input('@aa @bb yes'), occurrences: [{ offset: 0, length: 3 }, { offset: 4, length: 3 }] }
  expect(edit('bold', state, span(4, 7), '')).toBe('**yes**')
  expect(edit('bold', state, span(1, 4), '')).toBeNull()
  expect(edit('bold', state, span(0, 1), '')).toBeNull()
  expect(edit('bold', state, span(1, 1), 'text')).toBe('**text**')
})

test('validates text after quotes and ordinary greater-than signs', () => {
  const state = input('> quote abc')
  expect(edit('strike', state, span(2, 5), '', 'abc')).toBe('~~abc~~')
  expect(edit('bold', state, span(0, 1), '')).toBeNull()
  expect(edit('bold', state, span(2, 5), '', 'other')).toBeNull()
  expect(edit('bold', input('a => b'), span(5, 6), '', 'b')).toBe('**b**')
  expect(edit('bold', input('a > b'), span(0, 1), '')).toBe('**a**')
})

test('neutralizes inline, reference and nested images before Markdown rendering', () => {
  const draft = '![x](https://example.org) [![y][ref]](url) ![ref]\n[ref]: https://example.org'
  expect(previewText(draft)).not.toContain('![')
  expect(previewText('**OK**')).toBe('**OK**')
  expect(previewText(draft).replaceAll('\u200B', '')).toBe(draft)
})
