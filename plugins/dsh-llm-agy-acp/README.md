# dsh-llm-agy-acp

Minimal DeepSeek Harness (`dsh`) LLM provider driving the local `agy` CLI from `PATH` over ACP v1 (`agy acp --process-per-session`).

## Design Principles

- **Zero auth / zero account sandboxing**: inherits the machine's signed-in `agy` environment directly from `PATH`.
- **Native-first ACP agent**: runs `agy acp` unmodified with its built-in workspace tools (`read_file`, `edit_file`, `run_command`, etc.), appending workspace rules and supplemental guidance through ACP's `_meta.antigravity.systemPrompt.append`.
- **Supplemental DSH MCP bridge**: exposes non-overlapping DSH tools (subagents, skills, todos, questions, workflows) on a per-session authenticated loopback Streamable HTTP MCP endpoint (`127.0.0.1`), parking calls until DSH finishes them and resuming the exact same ACP turn.
- **Sandbox enforcement**: `session/request_permission` enforces DSH's `sandbox:policy` (`read-only`, `workspace-write` with symlink-aware root containment, `danger-full-access`) for native tools and verifies server/tool identity for MCP tools.
- **Live catalog discovery**: reads available models and per-model `thought_level` options directly from `agy acp` `session/new` (`configOptions` + `models.availableModels`).

## Architecture

```mermaid
flowchart LR
    DSH["DSH Agent Loop (LlmAdapter)"] -->|stream| RT["AgyRuntime"]
    RT -->|ACP v1 stdio| AGY["agy acp --process-per-session"]
    AGY -.->|"Native built-in tools"| WS["Workspace / Shell"]
    AGY -->|"HTTP MCP (Bearer)"| MCP["McpBridge (127.0.0.1)"]
    MCP -->|"park / resume"| RT
```

### Module Layout

- `src/config.ts` — Schemastery configuration schema (`Config`) and live-value readers.
- `src/jsonrpc.ts` — Bidirectional newline-delimited JSON-RPC 2.0 peer (`JsonRpcPeer`).
- `src/acp-client.ts` — Long-lived `agy acp --process-per-session` process owner (`AcpClient`).
- `src/catalog.ts` — Dynamic model & per-model reasoning effort catalog (`ModelCatalog`).
- `src/mcp-bridge.ts` — Loopback Streamable HTTP/SSE MCP server (`McpBridge`).
- `src/protocol.ts` — Pure request projection, tool filtering/compaction, symlink-aware permission gate, and in-band error notice classification.
- `src/turn.ts` — Per-turn stream pump (`AcpTurn`) bridging ACP updates and parked MCP calls to DSH `StreamChunk`s.
- `src/runtime.ts` — Session lifecycle, incremental reuse vs `<dsh_history>` rebuild, and idle/LRU eviction (`AgyRuntime`).
- `src/adapter.ts` & `src/index.ts` — DSH `LlmAdapter` (`AgyAdapter`) and Cordis plugin entry (`llm-agy-acp`).

## Configuration

Configured under plugin id `llm-agy-acp` (auto-rendered in DSH Settings):

| Field              | Default       | Description                                                                      |
| ------------------ | ------------- | -------------------------------------------------------------------------------- |
| `provider`         | `agy`         | Provider route ID in DSH                                                         |
| `displayName`      | `Antigravity` | Provider group label in the model picker                                         |
| `command`          | `agy`         | `agy` binary on `PATH` or absolute path                                          |
| `extraArgs`        | `[]`          | Extra flags appended after `agy acp --process-per-session`                       |
| `defaultEffort`    | `high`        | Fallback `thought_level` when omitted                                            |
| `contextWindow`    | `512000`      | Advertised context window (also forwarded via `AGY_CLI_AUTO_COMPACT_OVERRIDE`)   |
| `traceNativeTools` | `true`        | Emit concise `[agy]` traces into reasoning chunks for native built-in tool calls |
| `warmup`           | `true`        | Probe model catalog on plugin load                                               |

## Build & Install

Via Nix (from repository root):

```sh
nix build .#dsh-llm-agy-acp
dsh plugin --profile web add ./result
```

Or locally with Bun:

```sh
cd plugins/dsh-llm-agy-acp
bun run test
bun run build
dsh plugin --profile web add .
```
