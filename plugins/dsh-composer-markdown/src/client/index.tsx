import { useDeferredValue, useMemo, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { commands, edit, previewText, type Command } from './format.ts'
import { en, zh } from './locales.ts'

const locale = 'composerMarkdown'
type ToggleProps = PropsRuntime<'conversation.input.right'> & PropsLocale<typeof locale>
type DockProps = PropsRuntime<'conversation.input.dock'> & PropsLocale<typeof locale> & {
  canEdit(): boolean
  focus(): void
  warn(text: string): void
}

// Both slots receive the same stable actions object for a session.
function createPanel() {
  let open = false
  const listeners = new Set<() => void>()
  return {
    read: () => open,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    toggle() {
      open = !open
      for (const listener of listeners) listener()
    },
  }
}

const panels = new WeakMap<object, ReturnType<typeof createPanel>>()
function usePanel(key: object) {
  let panel = panels.get(key)
  if (!panel) panels.set(key, panel = createPanel())
  return { open: useSyncExternalStore(panel.subscribe, panel.read), toggle: panel.toggle }
}

function Toggle({ inputActions, t }: ToggleProps) {
  const { open, toggle } = usePanel(inputActions)
  return <button type="button" className="dsh-md-button" aria-expanded={open}
    title={t('open')} aria-label={t('open')} onMouseDown={e => e.preventDefault()} onClick={toggle}>
    <svg width="21" height="18" viewBox="0 0 24 18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="1" y="1" width="22" height="16" rx="3"/>
      <path d="M5 13V5l3.5 5L12 5v8M17.5 5v7m-3-3 3 3 3-3" strokeLinejoin="round"/>
    </svg>
  </button>
}

const symbols = { heading: 'H₂', bold: 'B', italic: 'I', strike: 'S', code: '<>',
  fence: '```', quote: '❞', list: '• ≡', task: '☑', link: '[]()' }

function selectedText(): string | undefined {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  if (!selection.anchorNode?.parentElement?.isContentEditable || !selection.focusNode?.parentElement?.isContentEditable) return
  if (range.cloneContents().querySelector('[contenteditable="false"]')) return
  return selection.toString()
}

function Panel({ input, inputActions, t, focus, canEdit, warn }: DockProps) {
  const { toggle } = usePanel(inputActions)
  const [preview, setPreview] = useState(true)
  const draft = useDeferredValue(input.draft)
  const labels = useMemo(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('footnotes'),
  }), [t])
  const disabled = input.phase !== 'plain' || !canEdit()
  function applyFormat(command: Command) {
    const span = inputActions.captureInsertion()
    const text = edit(command, input, span, t(command), input.draft.includes('> ') ? selectedText() : undefined)
    if (!canEdit() || text === null || !inputActions.insertText(text, span)) return warn(t('failed'))
    focus()
  }
  return <section className="dsh-md-panel" aria-label={t('open')}>
    <div className="dsh-md-row">
      <div className="dsh-md-tools">
        {commands.map(key => <button key={key} type="button" className="dsh-md-button"
          data-format={key} title={t(key)} aria-label={t(key)} disabled={disabled}
          onMouseDown={e => e.preventDefault()} onClick={() => applyFormat(key)}>{symbols[key]}</button>)}
      </div>
      <button type="button" className="dsh-md-button" aria-pressed={preview}
        onClick={() => setPreview(!preview)}>{t('preview')}</button>
      <button type="button" className="dsh-md-button" aria-label={t('close')} title={t('close')} onClick={() => { toggle(); focus() }}>×</button>
    </div>
    {preview && <div className="dsh-md-preview" role="region" aria-label={t('preview')} tabIndex={0}>
      {draft.trim() ? <MarkdownText text={previewText(draft)} omitHtml labels={labels} /> : t('empty')}
    </div>}
  </section>
}

function Dock(props: DockProps) {
  const { open } = usePanel(props.inputActions)
  return open ? <Panel key={props.sessionId} {...props} /> : null
}

export const inject = ['slots', 'locale', 'sessions', 'conversation']
export function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register(locale, { en, zh }))
  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'composer-markdown', locale, order: 10,
  }, Toggle))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'composer-markdown', locale, order: 30,
    inject(sessionId) {
      const scope = ctx.sessions.scope(sessionId)!
      const input = ctx.conversation.input.for(scope)
      return {
        canEdit: () => input.canInsertReferences(),
        focus: () => input.focus(),
        warn: (text: string) => input.notify('info', text),
      }
    },
  }, Dock))
}
