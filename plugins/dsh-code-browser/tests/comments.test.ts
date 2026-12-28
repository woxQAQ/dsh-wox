import { describe, expect, it, mock } from 'bun:test'
import { insertLineComment, rangeLabel, selectCommentLine } from '../src/client/comments.ts'

describe('line comments', () => {
  it('retains the original Shift anchor in either direction and resets it on plain click', () => {
    const first = selectCommentLine(null, 7, true)
    expect(rangeLabel(first)).toBe('L7')
    const reverse = selectCommentLine(first, 3, true)
    expect(rangeLabel(reverse)).toBe('L3-L7')
    expect(rangeLabel(selectCommentLine(reverse, 10, true))).toBe('L7-L10')
    expect(rangeLabel(selectCommentLine(reverse, 2, false))).toBe('L2')
  })

  it('inserts one quote after existing numbered comments without setting or submitting the draft', () => {
    const draft = 'Existing text\n> ## User Comment 12\n## User Comment 3'
    const insertQuote = mock(() => true)
    const input = { state: { getSnapshot: () => ({ draft }) }, insertQuote, setDraft: mock(), submit: mock() }
    const range = selectCommentLine(selectCommentLine(null, 3, false), 2, true)
    expect(insertLineComment(() => input, '/src/my file.ts', range, 'before\r\ntwo\r\nthree\r\nafter', '  review  ')).toBe(true)
    expect(insertQuote).toHaveBeenCalledTimes(1)
    expect(insertQuote).toHaveBeenCalledWith(
      '## User Comment 13\nFile: `/src/my file.ts` (L2-L3)\n\n    two\n    three\n\nreview',
      { label: 'Comment 13', title: '/src/my file.ts:L2-L3', detail: '/src/my file.ts', body: 'review' },
    )
    expect(input.setDraft).not.toHaveBeenCalled()
    expect(input.submit).not.toHaveBeenCalled()
  })

  it('reports missing or locked sessions, skips blank bodies and bounds large excerpts', () => {
    const range = selectCommentLine(null, 1, false)
    const source = 'x'.repeat(2001)
    const insertQuote = mock((_quote: string) => false)
    const resolve = () => ({ state: { getSnapshot: () => ({ draft: '' }) }, insertQuote })
    expect(insertLineComment(resolve, 'a', range, source, '  ')).toBe(false)
    expect(insertLineComment(() => undefined, 'a', range, source, 'check')).toBe(false)
    expect(insertLineComment(() => { throw new Error('disposed') }, 'a', range, source, 'check')).toBe(false)
    expect(insertLineComment(resolve, 'a', range, source, 'check')).toBe(false)
    expect(insertQuote).toHaveBeenCalledTimes(1)
    expect(insertQuote.mock.calls[0]?.[0]).toBe('## User Comment 1\nFile: `a` (L1)\n\ncheck')
  })
})
