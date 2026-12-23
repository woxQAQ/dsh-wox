/**
 * Minimal browser half of `dsh-llm-agy-acp`: registers a dedicated
 * `tool.call.toolview` renderer for `agy_native` using DSH's native
 * `DisclosureRow`, `TerminalBlock`, and `DiffBlock` primitives so mirrored
 * built-in tool steps never fall back to raw JSON parameter dumps.
 */
;(() => {
  window.__ModuleLoader__.load({
    id: 'dsh-llm-agy-acp',
    factory: (require) => {
      const React = require('react')
      const h = React.createElement
      const { useCallback, useState } = React

      function loadPrimitives() {
        for (const id of ['@deepseek-ai/dsh-client-ui-primitives/client', '@deepseek-ai/dsh-client-ui-primitives']) {
          try {
            const mod = require(id)
            if (mod && typeof mod === 'object' && mod !== React) return mod
          } catch {
            // Try next module id.
          }
        }
        return {}
      }

      const P = loadPrimitives()
      const {
        DisclosureRow,
        TerminalBlock,
        DiffBlock,
        FileTypeIcon,
        IconTerminalOutlineRegular,
        IconEditOutlineRegular,
        IconSearchOutlineRegular,
        IconGlobeOutlineRegular,
        IconCodeOutlineRegular,
      } = P

      const isZh = () => typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')
      const t = (en, zh) => (isZh() ? zh : en)
      const noop = () => undefined

      const terminalLabels = () => ({
        commandLine: (line) => t(`Command line ${line}`, `命令第 ${line} 行`),
        signal: (sig) => t(`Signal ${sig}`, `信号 ${sig}`),
        exitCode: (code) => t(`Exit ${code}`, `退出码 ${code}`),
        noExitCode: t('No exit code', '无退出码'),
        running: t('Running', '运行中'),
        failed: t('Failed', '失败'),
        done: t('Done', '完成'),
        copy: t('Copy', '复制'),
        copied: t('Copied', '已复制'),
        noOutput: t('No output', '无输出'),
        collapseAria: t('Collapse output', '收起输出'),
        collapse: t('Collapse', '收起'),
        expandAria: (hidden) => t(`Show ${hidden} hidden lines`, `展开隐藏的 ${hidden} 行`),
        expand: (hidden) => t(`Show ${hidden} more lines`, `展开其余 ${hidden} 行`),
      })

      const diffLabels = () => ({
        codeLabel: t('Diff', '差异'),
        wrapLabel: t('Wrap', '换行'),
        unwrapLabel: t('No wrap', '不换行'),
        copy: t('Copy', '复制'),
        copied: t('Copied', '已复制'),
        collapseAria: t('Collapse diff', '收起差异'),
        collapse: t('Collapse', '收起'),
        expandAria: (hidden) => t(`Show ${hidden} hidden lines`, `展开隐藏的 ${hidden} 行`),
        expand: (hidden) => t(`Show ${hidden} more lines`, `展开其余 ${hidden} 行`),
      })

      function parseArgs(raw) {
        if (typeof raw !== 'string' || raw.trim().length === 0) return {}
        try {
          const parsed = JSON.parse(raw)
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch {
          return {}
        }
      }

      function flattenResultText(block) {
        if (!block || !('kind' in block) || !Array.isArray(block.content)) return ''
        const parts = []
        for (const item of block.content) {
          if (item && item.type === 'text' && typeof item.text === 'string' && item.text.length > 0) {
            parts.push(item.text)
          }
        }
        return parts.join('\n').trim()
      }

      function activityTitle(args) {
        const kind = args.kind || 'other'
        const tool = typeof args.tool === 'string' ? args.tool : 'agy'
        if (kind === 'execute') return t('Run command', '运行命令')
        if (kind === 'edit') return tool.includes('write') ? t('Write file', '写入文件') : t('Edit file', '编辑文件')
        if (kind === 'read') return tool.includes('list') ? t('List directory', '列出目录') : t('Read file', '读取文件')
        if (kind === 'search') return t('Search', '搜索')
        if (kind === 'fetch') return t('Web search', '网页检索')
        return tool
      }

      function activityIcon(args) {
        const kind = args.kind || 'other'
        if (kind === 'execute' && IconTerminalOutlineRegular) return h(IconTerminalOutlineRegular, { size: 14 })
        if (kind === 'edit' && IconEditOutlineRegular) return h(IconEditOutlineRegular, { size: 14 })
        if (kind === 'search' && IconSearchOutlineRegular) return h(IconSearchOutlineRegular, { size: 14 })
        if (kind === 'fetch' && IconGlobeOutlineRegular) return h(IconGlobeOutlineRegular, { size: 14 })
        if (kind === 'read' && args.path && FileTypeIcon) return h(FileTypeIcon, { path: args.path, size: 14 })
        if (IconCodeOutlineRegular) return h(IconCodeOutlineRegular, { size: 14 })
        return null
      }

      function isMeaningfulOutput(text, args) {
        if (!text) return false
        const trimmed = text.trim()
        if (trimmed === 'Completed.' || trimmed === 'completed') return false
        if (args.tool && trimmed === `${args.tool}: completed`) return false
        return true
      }

      function AgyNativeRow(props) {
        if (!DisclosureRow) return null
        if (props.phase === 'preparing') {
          return h(DisclosureRow, {
            icon: IconCodeOutlineRegular ? h(IconCodeOutlineRegular, { size: 14 }) : null,
            title: 'Antigravity',
            open: false,
            expandable: false,
            onToggle: noop,
            running: true,
          })
        }

        const block = props.block
        const settled = Boolean(block && 'kind' in block)
        const argsRaw = (settled ? block.call?.argsRaw : block?.argsRaw) || ''
        const args = parseArgs(argsRaw)
        const running = !settled
        const failed = settled && block.isError === true
        const output = flattenResultText(block)

        const isTerminal = args.kind === 'execute' && typeof args.command === 'string' && args.command.length > 0 && Boolean(TerminalBlock)
        const isDiff = Boolean(args.diff && typeof args.diff === 'object' && DiffBlock)
        const hasOutput = isMeaningfulOutput(output, args)
        const expandable = isTerminal || isDiff || hasOutput

        const [open, setOpen] = useState(false)
        const onToggle = useCallback(() => setOpen((v) => !v), [])

        const summaryText = args.title || args.path || args.command || args.detail || ''
        const canOpenPath = typeof args.path === 'string' && args.path.length > 0 && typeof props.openFile === 'function'

        const collapsedContent = summaryText
          ? h(
              'span',
              {
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  opacity: 0.78,
                  fontSize: '12px',
                },
              },
              canOpenPath && summaryText === args.path
                ? h(
                    'a',
                    {
                      href: '#',
                      onClick: (e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        props.openFile(args.path, args.line)
                      },
                      style: {
                        color: 'inherit',
                        textDecoration: 'none',
                        fontFamily: 'var(--dsh-font-family-code-default, ui-monospace, monospace)',
                      },
                    },
                    summaryText,
                  )
                : h(
                    'span',
                    {
                      style: {
                        fontFamily: (args.kind === 'execute' || args.path)
                          ? 'var(--dsh-font-family-code-default, ui-monospace, monospace)'
                          : 'inherit',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      },
                    },
                    summaryText,
                  ),
            )
          : null

        let body = null
        if (open && expandable) {
          if (isTerminal) {
            body = h(
              'div',
              { style: { marginTop: '4px' } },
              h(TerminalBlock, {
                command: args.command,
                cwd: args.cwd || props.cwd,
                home: props.home,
                output: hasOutput ? output : undefined,
                exitCode: settled ? (failed ? 1 : 0) : undefined,
                running,
                runStateDot: false,
                labels: terminalLabels(),
              }),
            )
          } else if (isDiff) {
            body = h(
              'div',
              { style: { marginTop: '4px' } },
              h(DiffBlock, {
                diffs: [args.diff],
                labels: diffLabels(),
              }),
            )
          } else if (hasOutput) {
            body = h(
              'pre',
              {
                style: {
                  margin: '4px 0 0',
                  padding: '8px 10px',
                  borderRadius: '6px',
                  background: 'var(--dsh-surface-secondary, rgba(127, 127, 127, 0.08))',
                  fontSize: '12px',
                  lineHeight: 1.45,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  maxHeight: '280px',
                  overflow: 'auto',
                  fontFamily: 'var(--dsh-font-family-code-default, ui-monospace, monospace)',
                },
              },
              output,
            )
          }
        }

        return h(
          DisclosureRow,
          {
            icon: activityIcon(args),
            title: activityTitle(args),
            open: open && expandable,
            expandable,
            onToggle,
            running,
            expandOnRowClick: expandable,
            keepContentWhenOpen: true,
            collapsedContent,
          },
          body,
        )
      }

      return {
        name: 'llm-agy-acp',
        inject: ['slots'],
        apply(ctx) {
          ctx.effect(
            () =>
              ctx.slots.inject('tool.call.toolview', () =>
                ctx.slots.register({ name: 'tool.call.toolview', key: 'agy_native' }, AgyNativeRow),
              ),
            'agy-acp: native toolview',
          )
        },
      }
    },
  })
})()
