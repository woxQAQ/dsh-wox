/**
 * Searchable, virtualized system font picker rendered into DSH's DocumentPortal.
 *
 * - Restricts selectable system fonts to monospace families for `code` and `terminal`.
 * - Previews each font option in its own typeface and displays localized aliases.
 * - Supports 1-click selection, 1-click reset to Default, manual refresh, keyboard
 *   navigation, and custom comma-separated font fallback stacks.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
} from 'react'
import {
  filterFontsForRole,
  isMonospaceRole,
  matchesFontQuery,
  normalizeFontFamily,
  parseFontFamilyList,
  type ExtendedFontRole,
  type SystemFontInfo,
} from '../shared.ts'
import type { FontsTranslator } from './locales.ts'
import type { SystemFontsState } from './state.ts'

const OPTION_ROW_HEIGHT = 34
const MAX_VISIBLE_ROWS = 8
const LIST_OVERSCAN = 6
const POPOVER_MARGIN = 12
const POPOVER_MIN_WIDTH = 260
const POPOVER_MAX_WIDTH = 360

export interface PortalComponentProps {
  readonly children?: ReactNode
  readonly onKeyDown?: (event: globalThis.KeyboardEvent) => void
}

export interface FontFamilyPickerProps {
  readonly role: ExtendedFontRole
  readonly value: string
  readonly ariaLabel: string
  readonly systemFonts: SystemFontsState
  readonly t: FontsTranslator
  readonly Portal: ComponentType<PortalComponentProps>
  readonly onEnsureLoaded: () => void
  readonly onRefresh: () => void
  readonly onChange: (value: string) => void
}

type PickerOption =
  | { readonly kind: 'default'; readonly key: string }
  | { readonly kind: 'custom'; readonly key: string; readonly rawValue: string; readonly normalized: string }
  | { readonly kind: 'font'; readonly key: string; readonly font: SystemFontInfo }

interface PopoverGeometry {
  readonly top: number
  readonly left: number
  readonly width: number
  readonly maxListHeight: number
}

function ChevronDownIcon({ size = 12 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 4.25L6 7.75L9.5 4.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.4" />
      <path d="M11 11L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function RefreshIcon() {
  return (
    <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M12.2 2V4.6H9.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ClearIcon() {
  return (
    <svg width={11} height={11} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M2.8 7.3L5.6 10.1L11.2 4.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function computePopoverGeometry(anchor: HTMLElement): PopoverGeometry {
  const rect = anchor.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.max(POPOVER_MIN_WIDTH, Math.min(POPOVER_MAX_WIDTH, Math.max(rect.width, 280), vw - POPOVER_MARGIN * 2))
  const left = Math.max(POPOVER_MARGIN, Math.min(rect.right - width, vw - POPOVER_MARGIN - width))

  const headerAndChrome = 68
  const desiredListHeight = OPTION_ROW_HEIGHT * MAX_VISIBLE_ROWS
  const spaceBelow = vh - rect.bottom - POPOVER_MARGIN - 4
  const spaceAbove = rect.top - POPOVER_MARGIN - 4

  if (spaceBelow >= headerAndChrome + OPTION_ROW_HEIGHT * 4 || spaceBelow >= spaceAbove) {
    const maxListHeight = Math.max(OPTION_ROW_HEIGHT * 3, Math.min(desiredListHeight, spaceBelow - headerAndChrome))
    return { top: rect.bottom + 4, left, width, maxListHeight }
  }

  const maxListHeight = Math.max(OPTION_ROW_HEIGHT * 3, Math.min(desiredListHeight, spaceAbove - headerAndChrome))
  const estimatedHeight = Math.min(spaceAbove, headerAndChrome + maxListHeight)
  return {
    top: Math.max(POPOVER_MARGIN, rect.top - 4 - estimatedHeight),
    left,
    width,
    maxListHeight,
  }
}

function previewFontStack(family: string, monospace: boolean): string {
  const normalized = normalizeFontFamily(family)
  const fallback = monospace ? 'var(--ds-font-family-code)' : 'var(--dsw-font-family)'
  return normalized === '' ? fallback : `${normalized}, ${fallback}`
}

export function FontFamilyPicker({
  role,
  value,
  ariaLabel,
  systemFonts,
  t,
  Portal,
  onEnsureLoaded,
  onRefresh,
  onChange,
}: FontFamilyPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [geometry, setGeometry] = useState<PopoverGeometry | undefined>(undefined)

  const anchorRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const listboxId = useId()

  const monoOnly = isMonospaceRole(role)
  const parsedFamilies = useMemo(() => parseFontFamilyList(value), [value])
  const primaryFamily = parsedFamilies[0]
  const extraCount = Math.max(0, parsedFamilies.length - 1)

  const roleFonts = useMemo(
    () => filterFontsForRole(systemFonts.fonts, role),
    [systemFonts.fonts, role],
  )

  const filteredFonts = useMemo(
    () => roleFonts.filter(font => matchesFontQuery(font, query)),
    [roleFonts, query],
  )

  const options = useMemo<readonly PickerOption[]>(() => {
    const items: PickerOption[] = []
    const trimmed = query.trim()
    if (trimmed === '') {
      items.push({ kind: 'default', key: '__default__' })
    } else {
      const normalizedCustom = normalizeFontFamily(trimmed)
      const exactMatch = !trimmed.includes(',')
        && filteredFonts.some(f => f.family.toLowerCase() === trimmed.toLowerCase())
      if (normalizedCustom !== '' && !exactMatch) {
        items.push({ kind: 'custom', key: `__custom__:${normalizedCustom}`, rawValue: trimmed, normalized: normalizedCustom })
      }
    }
    for (const font of filteredFonts) {
      items.push({ kind: 'font', key: `font:${font.family}`, font })
    }
    return items
  }, [query, filteredFonts])

  const close = useCallback((restoreFocus = false) => {
    setOpen(false)
    setQuery('')
    setScrollTop(0)
    if (restoreFocus) {
      queueMicrotask(() => { triggerRef.current?.focus() })
    }
  }, [])

  const openPicker = useCallback(() => {
    onEnsureLoaded()
    setQuery('')
    setScrollTop(0)
    setActiveIndex(0)
    setOpen(true)
  }, [onEnsureLoaded])

  const toggleOpen = useCallback(() => {
    if (open) close(false)
    else openPicker()
  }, [open, close, openPicker])

  const selectOption = useCallback((option: PickerOption) => {
    if (option.kind === 'default') {
      onChange('')
    } else if (option.kind === 'custom') {
      onChange(option.normalized)
    } else {
      onChange(option.font.family)
    }
    close(true)
  }, [onChange, close])

  // Keep active index bounded whenever the filtered list shrinks.
  useEffect(() => {
    setActiveIndex(idx => (options.length === 0 ? 0 : Math.min(idx, options.length - 1)))
  }, [options.length])

  // Position popover and focus search input on open.
  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return
    const updatePosition = () => {
      if (anchorRef.current) setGeometry(computePopoverGeometry(anchorRef.current))
    }
    updatePosition()
    queueMicrotask(() => { searchRef.current?.focus() })
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open])

  // Close on outside click.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (anchorRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [open, close])

  const scrollOptionIntoView = useCallback((nextIndex: number) => {
    const el = listRef.current
    if (!el) return
    const rowTop = nextIndex * OPTION_ROW_HEIGHT
    const rowBottom = rowTop + OPTION_ROW_HEIGHT
    if (rowTop < el.scrollTop) {
      el.scrollTop = rowTop
    } else if (rowBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = rowBottom - el.clientHeight
    }
  }, [])

  const onSearchKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (options.length === 0) return
      const next = (activeIndex + 1) % options.length
      setActiveIndex(next)
      scrollOptionIntoView(next)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (options.length === 0) return
      const next = (activeIndex - 1 + options.length) % options.length
      setActiveIndex(next)
      scrollOptionIntoView(next)
      return
    }
    if (event.key === 'Home') {
      if (options.length > 0) {
        setActiveIndex(0)
        scrollOptionIntoView(0)
      }
      return
    }
    if (event.key === 'End') {
      if (options.length > 0) {
        const last = options.length - 1
        setActiveIndex(last)
        scrollOptionIntoView(last)
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const current = options[activeIndex]
      if (current) {
        selectOption(current)
      } else if (query.trim() !== '') {
        onChange(normalizeFontFamily(query))
        close(true)
      }
    }
  }, [activeIndex, close, onChange, options, query, scrollOptionIntoView, selectOption])

  const onPortalKeyDown = useCallback((event: globalThis.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
  }, [close])

  const onClearClick = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    event.preventDefault()
    onChange('')
  }, [onChange])

  const onListScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop)
  }, [])

  // Windowed rendering for large font catalogs.
  const listHeight = geometry?.maxListHeight ?? OPTION_ROW_HEIGHT * MAX_VISIBLE_ROWS
  const totalHeight = options.length * OPTION_ROW_HEIGHT
  const startIndex = Math.max(0, Math.floor(scrollTop / OPTION_ROW_HEIGHT) - LIST_OVERSCAN)
  const visibleCount = Math.ceil(listHeight / OPTION_ROW_HEIGHT) + LIST_OVERSCAN * 2
  const endIndex = Math.min(options.length, startIndex + visibleCount)
  const visibleOptions = options.slice(startIndex, endIndex)

  const countLabel = query.trim() !== ''
    ? t('fontFamily.countFiltered', { shown: filteredFonts.length, total: roleFonts.length })
    : t('fontFamily.count', { count: roleFonts.length })

  const activeNormalized = normalizeFontFamily(value)

  return (
    <div ref={anchorRef} className="dsh-fonts-picker-anchor">
      <div className="dsh-fonts-picker-control" data-open={open ? 'true' : undefined}>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          className="dsh-fonts-picker-trigger"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          onClick={toggleOpen}
        >
          <span
            className={primaryFamily ? 'dsh-fonts-picker-label' : 'dsh-fonts-picker-label dsh-fonts-picker-label-placeholder'}
            style={primaryFamily ? { fontFamily: previewFontStack(primaryFamily, monoOnly) } : undefined}
            title={value || undefined}
          >
            {primaryFamily ?? t('fontFamily.default')}
          </span>
          {extraCount > 0 && <span className="dsh-fonts-picker-extra">+{extraCount}</span>}
          {value !== '' && <span className="dsh-fonts-picker-clear-spacer" aria-hidden="true" />}
          <span className="dsh-fonts-picker-chevron">
            <ChevronDownIcon />
          </span>
        </button>
        {value !== '' && (
          <button
            type="button"
            className="dsh-fonts-picker-clear"
            aria-label={t('fontFamily.clear')}
            title={t('fontFamily.clear')}
            onClick={onClearClick}
          >
            <ClearIcon />
          </button>
        )}
      </div>

      {open && geometry && (
        <Portal onKeyDown={onPortalKeyDown}>
          <div
            ref={popoverRef}
            className="dsh-fonts-popover"
            data-dsh-fonts-popover={role}
            style={{
              top: `${geometry.top}px`,
              left: `${geometry.left}px`,
              width: `${geometry.width}px`,
            }}
          >
            <div className="dsh-fonts-popover-header">
              <div className="dsh-fonts-search-wrap">
                <span className="dsh-fonts-search-icon">
                  <SearchIcon />
                </span>
                <input
                  ref={searchRef}
                  type="text"
                  className="dsh-fonts-search-input"
                  value={query}
                  placeholder={monoOnly ? t('fontFamily.searchPlaceholderMono') : t('fontFamily.searchPlaceholder')}
                  aria-label={ariaLabel}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    setQuery(e.currentTarget.value)
                    setActiveIndex(0)
                    setScrollTop(0)
                    if (listRef.current) listRef.current.scrollTop = 0
                  }}
                  onKeyDown={onSearchKeyDown}
                />
              </div>
              <button
                type="button"
                className="dsh-fonts-refresh-btn"
                aria-label={t('fontFamily.refresh')}
                title={t('fontFamily.refresh')}
                disabled={systemFonts.status === 'loading'}
                onClick={onRefresh}
              >
                <RefreshIcon />
              </button>
            </div>

            {systemFonts.status === 'ready' && (
              <div className="dsh-fonts-popover-meta">
                <span>{monoOnly ? t('fontFamily.monoBadge') : ''}</span>
                <span>{countLabel}</span>
              </div>
            )}

            {systemFonts.status === 'loading' && options.length <= 1 ? (
              <div className="dsh-fonts-status">{t('fontFamily.loading')}</div>
            ) : options.length === 0 ? (
              <div className="dsh-fonts-status">
                {systemFonts.status === 'error' ? t('fontFamily.loadError') : t('fontFamily.empty')}
              </div>
            ) : (
              <div
                ref={listRef}
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel}
                className="dsh-fonts-list"
                style={{ maxHeight: `${geometry.maxListHeight}px` }}
                onScroll={onListScroll}
              >
                <div style={{ position: 'relative', height: `${totalHeight}px` }}>
                  {visibleOptions.map((option, offset) => {
                    const index = startIndex + offset
                    const isActive = index === activeIndex
                    let isSelected = false
                    if (option.kind === 'default') {
                      isSelected = value === ''
                    } else if (option.kind === 'custom') {
                      isSelected = activeNormalized === option.normalized
                    } else {
                      isSelected =
                        parsedFamilies.length === 1
                        && parsedFamilies[0]!.toLowerCase() === option.font.family.toLowerCase()
                    }

                    return (
                      <button
                        key={option.key}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-active={isActive ? 'true' : undefined}
                        className={
                          option.kind === 'default'
                            ? 'dsh-fonts-option dsh-fonts-option-default'
                            : option.kind === 'custom'
                              ? 'dsh-fonts-option dsh-fonts-option-custom'
                              : 'dsh-fonts-option'
                        }
                        style={{
                          position: 'absolute',
                          top: `${index * OPTION_ROW_HEIGHT}px`,
                          left: 0,
                          right: 0,
                        }}
                        onMouseEnter={() => { setActiveIndex(index) }}
                        onMouseDown={(e) => { e.preventDefault() }}
                        onClick={() => { selectOption(option) }}
                      >
                        <span className="dsh-fonts-option-names">
                          {option.kind === 'default' ? (
                            <span className="dsh-fonts-option-primary">{t('fontFamily.defaultOption')}</span>
                          ) : option.kind === 'custom' ? (
                            <span className="dsh-fonts-option-primary">
                              {t('fontFamily.useCustom', { value: option.rawValue })}
                            </span>
                          ) : (
                            <>
                              <span
                                className="dsh-fonts-option-primary"
                                style={{ fontFamily: previewFontStack(option.font.family, monoOnly) }}
                              >
                                {option.font.family}
                              </span>
                              {option.font.localizedName && (
                                <span className="dsh-fonts-option-secondary">{option.font.localizedName}</span>
                              )}
                            </>
                          )}
                        </span>
                        {isSelected && (
                          <span className="dsh-fonts-option-check">
                            <CheckIcon />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {systemFonts.status === 'error' && options.length > 0 && (
              <div className="dsh-fonts-status">{t('fontFamily.loadError')}</div>
            )}
          </div>
        </Portal>
      )}
    </div>
  )
}
