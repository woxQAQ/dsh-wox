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
    DSH["DSH Agent Loop (LlmAdapter)"] -->|stream| ADP["AgyAcpAdapter"]
    ADP --> CONV["Conversation (6-State FSM)"]
    CONV -->|AcpSession handle| AGY["agy acp --process-per-session"]
    AGY -.->|"Native built-in tools"| WS["Workspace / Shell"]
    AGY -->|"HTTP MCP (Bearer)"| MCP["McpBridge -> McpTenant (127.0.0.1)"]
    MCP -->|"park / resume / detach"| CONV
```

### Module Layout

- `src/index.ts` — Thin Cordis plugin entry (`llm-agy-acp`) wiring lifecycle events and host capabilities onto `AgyAcpAdapter`.
- `src/adapter.ts` — Deep external module (`AgyAcpAdapter` / `createAgyAcpAdapter`) implementing DSH `LlmAdapter` + `warmup` / `notify` / `dispose`, owning the shared ACP client, MCP bridge, catalog, and LRU/TTL pool.
- `src/conversation.ts` — Single-conversation state machine (`cold | idle | streaming | parked | settling | detached`) owning serialization, turn streaming, and parked MCP detach/recovery.
- `src/prompt-codec.ts` — Pure request projection, incremental vs `<dsh_history>` planning, tool compaction/delta, and output bounding.
- `src/permission-gate.ts` — Reported tool-call identity tracking and symlink-aware `sandbox:policy` + MCP permission gate.
- `src/native-steps.ts` — Native built-in tool step & `plan` tracker emitting durable session events or fallback reasoning traces.
- `src/notice-filter.ts` — In-band `⚠` warning/error notice buffer and `LlmError` classifier.
- `src/usage-tracker.ts` — Exact per-step `TurnUsageTracker` and fallback usage normalization.
- `src/acp-client.ts` & `src/jsonrpc.ts` — Long-lived `agy acp` NDJSON peer exposing handle-scoped `AcpSession` objects.
- `src/mcp-bridge.ts` — Loopback Streamable HTTP/SSE MCP server exposing handle-scoped `McpTenant` objects.
- `src/spawner.ts` — `AcpSpawner` adapters (`createSubprocessSpawner` and Node `child_process` fallback).
- `src/catalog.ts`, `src/config.ts`, `src/step-events.ts`, `src/client.js` — Dynamic model catalog, Schemastery `Config`, durable session event contract, and browser step renderer.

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
