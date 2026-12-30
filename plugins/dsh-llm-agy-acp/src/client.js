/**
 * Browser half of `dsh-llm-agy-acp`:
 * 1. Projects durable ignorable `plugin:llm-agy-acp/step-start` and
 *    `plugin:llm-agy-acp/step-end` session records into first-class `agy-step`
 *    Chat nodes via `ctx.uiConversation.events.register` so Antigravity native
 *    tool steps render directly in the conversation panel across both standard
 *    and PTC modes (and survive page reloads and folding).
 * 2. Registers a keyed `conversation.chat.node` renderer (`key: 'agy-step'`)
 *    matching DSH's native `ToolRow` visual grammar (`DisclosureRow`,
 *    `TextShimmer`, `TerminalBlock`, `DiffBlock`, clickable `openFile` links).
 */
(() => {
  window.__ModuleLoader__.load({
    id: "dsh-llm-agy-acp",
    factory: (require) => {
      const React = require("react");
      const h = React.createElement;
      const { useCallback, useMemo, useState } = React;

      function loadPrimitives() {
        for (const id of [
          "@deepseek-ai/dsh-client-ui-primitives/client",
          "@deepseek-ai/dsh-client-ui-primitives",
        ]) {
          try {
            const mod = require(id);
            if (mod && typeof mod === "object" && mod !== React) return mod;
          } catch {
            // Try next module id.
          }
        }
        return {};
      }

      const P = loadPrimitives();
      const {
        DisclosureRow,
        TerminalBlock,
        TextShimmer,
        IconTerminalOutlineRegular,
        IconEditOutlineRegular,
        IconSearchOutlineRegular,
        IconGlobeOutlineRegular,
        IconCodeOutlineRegular,
      } = P;
      // Resolve patched primitives (`DiffBlock`, `diffTotals`, `FileTypeIcon`) on
      // `P` at render time so bridges installed after this plugin boots (e.g.
      // `dsh-diff-fast`, `dsh-file-icons`) take effect regardless of load order.
      const CHAT_DIFF_MAX_LINES = 9;

      const isZh = () => typeof navigator !== "undefined" && /^zh/i.test(navigator.language || "");
      const t = (en, zh) => (isZh() ? zh : en);
      const shimmer = (text, extraProps) =>
        TextShimmer
          ? h(TextShimmer, extraProps || null, text)
          : h("span", extraProps || null, text);

      const terminalLabels = () => ({
        commandLine: (line) => t(`Command line ${line}`, `命令第 ${line} 行`),
        signal: (sig) => t(`Signal ${sig}`, `信号 ${sig}`),
        exitCode: (code) => t(`Exit ${code}`, `退出码 ${code}`),
        noExitCode: t("No exit code", "无退出码"),
        running: t("Running", "运行中"),
        failed: t("Failed", "失败"),
        done: t("Done", "完成"),
        copy: t("Copy", "复制"),
        copied: t("Copied", "已复制"),
        noOutput: t("No output", "无输出"),
        collapseAria: t("Collapse output", "收起输出"),
        collapse: t("Collapse", "收起"),
        expandAria: (hidden) => t(`Show ${hidden} hidden lines`, `展开隐藏的 ${hidden} 行`),
        expand: (hidden) => t(`Show ${hidden} more lines`, `展开其余 ${hidden} 行`),
      });

      const diffLabels = () => ({
        codeLabel: t("Diff", "差异"),
        wrapLabel: t("Wrap", "换行"),
        unwrapLabel: t("No wrap", "不换行"),
        copy: t("Copy", "复制"),
        copied: t("Copied", "已复制"),
        collapseAria: t("Collapse diff", "收起差异"),
        collapse: t("Collapse", "收起"),
        expandAria: (hidden) => t(`Show ${hidden} hidden lines`, `展开隐藏的 ${hidden} 行`),
        expand: (hidden) => t(`Show ${hidden} more lines`, `展开其余 ${hidden} 行`),
      });

      function asString(value) {
        return typeof value === "string" && value.length > 0 ? value : undefined;
      }

      function normalizeDiffList(data) {
        if (!data || typeof data !== "object") return undefined;
        if (Array.isArray(data.diffs)) {
          const valid = data.diffs.filter(
            (item) =>
              item &&
              typeof item === "object" &&
              typeof item.path === "string" &&
              typeof item.newText === "string",
          );
          if (valid.length > 0) return valid;
        }
        if (
          data.diff &&
          typeof data.diff === "object" &&
          typeof data.diff.path === "string" &&
          typeof data.diff.newText === "string"
        ) {
          return [data.diff];
        }
        return undefined;
      }

      function normalizeStartState(event) {
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const diffs = normalizeDiffList(data);
        return {
          stepId: asString(data.stepId) || String(event.seq),
          tool: asString(data.tool) || "agy",
          kind: asString(data.kind) || "other",
          status: asString(data.status) || "running",
          title: asString(data.title),
          detail: asString(data.detail),
          command: asString(data.command),
          cwd: asString(data.cwd),
          path: asString(data.path),
          line: typeof data.line === "number" && Number.isFinite(data.line) ? data.line : undefined,
          diff: diffs ? diffs[0] : undefined,
          diffs,
          output: asString(data.output),
          exitCode:
            typeof data.exitCode === "number" && Number.isFinite(data.exitCode)
              ? data.exitCode
              : undefined,
          seq: event.seq,
          time: event.time,
        };
      }

      function mergeEndState(prev, event) {
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const diffs = normalizeDiffList(data) || prev.diffs;
        return {
          ...prev,
          status: asString(data.status) || "completed",
          title: asString(data.title) || prev.title,
          detail: asString(data.detail) || prev.detail,
          command: asString(data.command) || prev.command,
          cwd: asString(data.cwd) || prev.cwd,
          path: asString(data.path) || prev.path,
          line: typeof data.line === "number" && Number.isFinite(data.line) ? data.line : prev.line,
          diff: diffs ? diffs[0] : prev.diff,
          diffs,
          output: asString(data.output) !== undefined ? asString(data.output) : prev.output,
          exitCode:
            typeof data.exitCode === "number" && Number.isFinite(data.exitCode)
              ? data.exitCode
              : prev.exitCode,
          endTime: event.time,
        };
      }

      function fallbackState(matches) {
        let state = undefined;
        for (const match of matches || []) {
          const ev = match && match.event;
          if (!ev) continue;
          if (ev.type === "plugin:llm-agy-acp/step-start") state = normalizeStartState(ev);
          else if (ev.type === "plugin:llm-agy-acp/step-end") {
            state = state ? mergeEndState(state, ev) : normalizeStartState(ev);
          }
        }
        return state;
      }

      function isClosedLocation(loc) {
        if (!loc || typeof loc !== "object") return false;
        if (loc.kind === "step" && loc.step && loc.step.status === "closed") return true;
        if (
          (loc.kind === "step" || loc.kind === "turn") &&
          loc.turn &&
          loc.turn.status === "closed"
        )
          return true;
        return false;
      }

      function computeStepAnchorSeq(loc, startSeq) {
        if (
          loc &&
          loc.kind === "step" &&
          loc.step &&
          loc.step.start &&
          typeof loc.step.start.seq === "number"
        ) {
          const stepStartSeq = loc.step.start.seq;
          const offset = Math.max(1, startSeq - stepStartSeq);
          // Keep every `agy-step` strictly ordered in (stepStartSeq, stepStartSeq + 0.4),
          // ahead of live `assistant/live-chunk` (>= stepStartSeq + 0.5) and settled
          // `assistant/message` so steps never jump below the final reply while streaming.
          return stepStartSeq + 0.4 * (1 - 1 / (offset + 1));
        }
        return startSeq;
      }

      function sameStepData(left, right) {
        if (left === right) return true;
        if (!left || !right) return false;
        return (
          left.stepId === right.stepId &&
          left.tool === right.tool &&
          left.kind === right.kind &&
          left.status === right.status &&
          left.title === right.title &&
          left.detail === right.detail &&
          left.command === right.command &&
          left.cwd === right.cwd &&
          left.path === right.path &&
          left.line === right.line &&
          left.output === right.output &&
          left.exitCode === right.exitCode &&
          left.diff === right.diff &&
          left.diffs === right.diffs
        );
      }

      const agyStepDefinition = {
        kind: "agy-step",
        target: "chat",
        match: {
          "plugin:llm-agy-acp/step-start": (event) => {
            const id = event && event.data && asString(event.data.stepId);
            return { id: id || String(event.seq), role: "start" };
          },
          "plugin:llm-agy-acp/step-end": (event) => {
            const id = event && event.data && asString(event.data.stepId);
            return id ? { id, role: "update" } : null;
          },
        },
        start: (_context, match) => normalizeStartState(match.event),
        update: (context, match) => {
          if (match.event.type === "plugin:llm-agy-acp/step-end")
            return mergeEndState(context.state, match.event);
          return context.state;
        },
        publication: () => "immediate",
        buildViewNode: (context) => {
          const current = context.current.get("chat");
          const raw = context.state || fallbackState(context.matches);
          if (!raw) return current == null ? null : { ...current, visibility: "hidden" };
          const loc = (context.start && context.start.location) ||
            (context.matches[0] && context.matches[0].location) || { kind: "unresolved" };
          const effectiveStatus =
            raw.status === "running" && isClosedLocation(loc) ? "stopped" : raw.status;
          const data = effectiveStatus === raw.status ? raw : { ...raw, status: effectiveStatus };
          const startSeq =
            (context.start && context.start.event && context.start.event.seq) ??
            raw.seq ??
            (context.matches[0] && context.matches[0].event && context.matches[0].event.seq) ??
            0;
          const anchorSeq = computeStepAnchorSeq(loc, startSeq);
          if (
            current &&
            current.anchorSeq === anchorSeq &&
            current.visibility === "visible" &&
            current.location === loc &&
            sameStepData(current.data, data)
          ) {
            return current;
          }
          return {
            key: context.key,
            kind: "agy-step",
            id: context.id,
            target: "chat",
            anchorSeq,
            location: loc,
            visibility: "visible",
            data,
          };
        },
      };

      function activityTitle(data) {
        const kind = data.kind || "other";
        const tool = typeof data.tool === "string" ? data.tool : "agy";
        if (kind === "execute") return t("Run command", "运行命令");
        if (kind === "edit")
          return tool.includes("write") ? t("Write file", "写入文件") : t("Edit file", "编辑文件");
        if (kind === "read")
          return tool.includes("list")
            ? t("List directory", "列出目录")
            : t("Read file", "读取文件");
        if (kind === "search") return t("Search", "搜索");
        if (kind === "fetch") return t("Web search", "网页检索");
        return tool;
      }

      function activityIcon(data) {
        const kind = data.kind || "other";
        if (kind === "execute" && IconTerminalOutlineRegular)
          return h(IconTerminalOutlineRegular, { size: 14 });
        if (kind === "edit" && IconEditOutlineRegular)
          return h(IconEditOutlineRegular, { size: 14 });
        if (kind === "search" && IconSearchOutlineRegular)
          return h(IconSearchOutlineRegular, { size: 14 });
        if (kind === "fetch" && IconGlobeOutlineRegular)
          return h(IconGlobeOutlineRegular, { size: 14 });
        const CurrentFileTypeIcon = P.FileTypeIcon;
        if (kind === "read" && data.path && CurrentFileTypeIcon)
          return h(CurrentFileTypeIcon, { path: data.path, size: 14 });
        if (IconCodeOutlineRegular) return h(IconCodeOutlineRegular, { size: 14 });
        return null;
      }

      function isMeaningfulOutput(text, data) {
        if (!text) return false;
        const trimmed = text.trim();
        if (!trimmed || trimmed === "Completed." || trimmed === "completed") return false;
        if (data.tool && trimmed === `${data.tool}: completed`) return false;
        return true;
      }

      function AgyStepNodeView(props) {
        if (!DisclosureRow) return null;
        const node = props.node;
        const data = node && node.data ? node.data : {};
        const [localExpanded, setLocalExpanded] = useState(false);
        const localToggle = useCallback(() => setLocalExpanded((v) => !v), []);
        const injectedDisclosure =
          typeof props.useDisclosure === "function" ? props.useDisclosure() : null;
        const expanded = injectedDisclosure ? injectedDisclosure.expanded : localExpanded;
        const toggle = injectedDisclosure ? injectedDisclosure.toggle : localToggle;

        const status = data.status || "completed";
        const running = status === "running";
        const failed = status === "failed";
        const stopped = status === "cancelled" || status === "stopped";
        const output = typeof data.output === "string" ? data.output : "";
        const hasOutput = isMeaningfulOutput(output, data);

        const CurrentDiffBlock = P.DiffBlock;
        const CurrentDiffTotals = P.diffTotals;
        const diffList = normalizeDiffList(data);
        const isTerminal =
          data.kind === "execute" &&
          typeof data.command === "string" &&
          data.command.length > 0 &&
          Boolean(TerminalBlock);
        const isDiff = Boolean(diffList && diffList.length > 0 && CurrentDiffBlock);
        const expandable = isTerminal || isDiff || hasOutput;
        const open = expanded && expandable;

        const diffStat = useMemo(() => {
          if (!isDiff || !diffList || typeof CurrentDiffTotals !== "function") return null;
          try {
            return CurrentDiffTotals(diffList);
          } catch {
            return null;
          }
        }, [isDiff, diffList, CurrentDiffTotals]);

        const isFileStep =
          data.kind === "read" ||
          data.kind === "edit" ||
          data.kind === "delete" ||
          data.kind === "move";
        const summaryText = isFileStep
          ? data.path || data.title || data.detail || ""
          : data.title || data.command || data.path || data.detail || "";
        const canOpenPath =
          typeof data.path === "string" &&
          data.path.length > 0 &&
          typeof props.openFile === "function" &&
          !failed &&
          !stopped &&
          summaryText === data.path;

        const onOpenFile = useCallback(
          (event) => {
            event.stopPropagation();
            if (typeof props.openFile !== "function" || !data.path) return;
            if (typeof data.line === "number") props.openFile(data.path, { line: data.line });
            else props.openFile(data.path);
          },
          [props.openFile, data.path, data.line],
        );

        const onLinkKeyDown = useCallback((event) => {
          if (event.key === "Enter" || event.key === " ") event.stopPropagation();
        }, []);

        const summaryColor = failed
          ? "var(--dsw-alias-state-error-primary)"
          : stopped
            ? "var(--dsw-alias-state-warn-label)"
            : "inherit";

        const collapsedContent = summaryText
          ? h(
              React.Fragment,
              null,
              h("span", {
                "data-shimmer-decoration": true,
                "aria-hidden": true,
                style: {
                  flex: "none",
                  width: "2px",
                  height: "2px",
                  borderRadius: "1px",
                  margin: "0 8px",
                  background: "var(--dsw-alias-label-caption)",
                },
              }),
              canOpenPath
                ? h(
                    "button",
                    {
                      type: "button",
                      onClick: onOpenFile,
                      onKeyDown: onLinkKeyDown,
                      style: {
                        flex: "0 1 auto",
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        margin: 0,
                        padding: 0,
                        border: "none",
                        background: "none",
                        font: "inherit",
                        fontSize: "var(--dsh-content-font-size-secondary, 13px)",
                        lineHeight: "calc(24px + var(--dsh-content-font-delta, 0px))",
                        color: "inherit",
                        textDecoration: "underline dotted",
                        textDecorationColor: "currentColor",
                        textDecorationThickness: "1px",
                        textUnderlineOffset: "3px",
                        cursor: "pointer",
                      },
                    },
                    shimmer(data.path),
                  )
                : h(
                    "span",
                    {
                      style: {
                        flex: "1 1 auto",
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        fontSize: "var(--dsh-content-font-size-secondary, 13px)",
                        lineHeight: "calc(24px + var(--dsh-content-font-delta, 0px))",
                        color: summaryColor,
                      },
                    },
                    shimmer(summaryText),
                  ),
              typeof data.exitCode === "number" && data.exitCode !== 0
                ? h(
                    "span",
                    {
                      style: {
                        flex: "none",
                        marginLeft: "8px",
                        padding: "0 6px",
                        borderRadius: "999px",
                        fontSize: "11px",
                        lineHeight: "18px",
                        fontFamily: "var(--ds-font-family-code, ui-monospace, monospace)",
                        color: "var(--dsw-alias-state-error-primary)",
                        border: "0.5px solid var(--dsw-alias-state-error-primary)",
                      },
                    },
                    t(`Exit ${data.exitCode}`, `退出码 ${data.exitCode}`),
                  )
                : null,
              diffStat && !failed && !stopped
                ? h(
                    "span",
                    {
                      style: {
                        flex: "none",
                        marginLeft: "10px",
                        whiteSpace: "nowrap",
                        fontFamily: "var(--ds-font-family-code, ui-monospace, monospace)",
                        fontSize: "calc(var(--dsh-content-font-size-secondary, 13px) - 2px)",
                      },
                    },
                    h(
                      "span",
                      { style: { color: "var(--dsw-alias-state-success-primary)" } },
                      `+${diffStat.added}`,
                    ),
                    " ",
                    h(
                      "span",
                      { style: { color: "var(--dsw-alias-state-error-primary)" } },
                      `-${diffStat.removed}`,
                    ),
                  )
                : null,
            )
          : null;

        let body = null;
        if (open) {
          if (isTerminal) {
            body = h(
              "div",
              { style: { margin: "4px 0 4px 4px" } },
              h(TerminalBlock, {
                command: data.command,
                cwd: data.cwd || props.cwd,
                output: hasOutput ? output : undefined,
                exitCode: running
                  ? undefined
                  : typeof data.exitCode === "number"
                    ? data.exitCode
                    : failed
                      ? 1
                      : 0,
                running,
                runStateDot: false,
                labels: terminalLabels(),
              }),
            );
          } else if (isDiff && diffList && CurrentDiffBlock) {
            body = h(
              "div",
              { style: { margin: "4px 0 4px 4px" } },
              h(CurrentDiffBlock, {
                diffs: diffList,
                labels: diffLabels(),
                maxLines: CHAT_DIFF_MAX_LINES,
              }),
            );
          } else if (hasOutput) {
            body = h(
              "div",
              {
                style: {
                  margin: "4px 0 4px 4px",
                  padding: "10px 14px",
                  border: "0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2))",
                  borderRadius: "var(--dsw-radius-lg, 8px)",
                  background: "var(--dsw-alias-markdown-code-block, rgba(127, 127, 127, 0.08))",
                  font: "var(--dsw-font-markdown-code-block-small, 12px/1.5 ui-monospace, monospace)",
                  color: failed
                    ? "var(--dsw-alias-state-error-primary)"
                    : "var(--dsw-alias-label-secondary)",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  maxHeight: "240px",
                  overflowY: "auto",
                },
              },
              output,
            );
          }
        }

        return h(
          "div",
          {
            "data-agy-step": data.tool || "agy",
            "data-state": failed ? "error" : stopped ? "stopped" : running ? "running" : "ok",
            style: { display: "flex", flexDirection: "column" },
          },
          h(
            DisclosureRow,
            {
              icon: activityIcon(data),
              title: activityTitle(data),
              open,
              expandable,
              onToggle: toggle,
              running,
              expandOnRowClick: expandable,
              keepContentWhenOpen: true,
              collapsedContent,
            },
            body,
          ),
        );
      }

      return {
        name: "llm-agy-acp",
        inject: ["slots", "uiConversation"],
        apply(ctx) {
          ctx.effect(
            () => ctx.uiConversation.events.register(agyStepDefinition),
            "agy-acp: step conversation node",
          );
          ctx.effect(
            () =>
              ctx.slots.inject("conversation.chat.node", () =>
                ctx.slots.register(
                  { name: "conversation.chat.node", key: "agy-step" },
                  AgyStepNodeView,
                ),
              ),
            "agy-acp: step node renderer",
          );
        },
      };
    },
  });
})();
