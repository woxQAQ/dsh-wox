# dsh-acp

Generic Agent Client Protocol (ACP) runtime driver and Cordis plugin registry for DeepSeek Harness (`dsh`).

## Architecture

`dsh-acp` separates **LLM Providers** (`ctx.llm` + `dsh-agent-loop`) from **External ACP Agents** (`AcpAgentDriver` implementing DSH's `Agent` contract directly):

```mermaid
flowchart LR
    UI["DSH Web UI & SessionController"] --> AR["ctx.agents (AgentFactoryRouter)"]
    AR -- "DSH Presets (standard / ptc / chat / minimal)" --> LOOP["dsh-agent-loop (ReactLoopAgent)"]
    LOOP --> LLM["ctx.llm (Providers)"]
    AR -- "Runtime binding / legacy acp:*" --> DRV["AcpAgentDriver (AcpAgent)"]
    DRV --> REG["ctx.acp Registry (Adapter Plugins + customAgents)"]
    DRV --> PROTO["AcpClient (ACP v2 -> v1 fallback)"]
    PROTO <--> EXT["External ACP Subprocess"]
```

### Design Principles

- **Agent-neutral core**: `dsh-acp` contains zero vendor-specific agent logic. Concrete agents (such as [`dsh-acp-agy`](../dsh-acp-agy)) are separate thin plugins that `inject: ["acp"]` and register an `AcpAgentSpec` plus optional `AcpDialect` hooks.
- **Native tool-loop ownership**: External ACP agents run their own tool loop, system prompt, and model routing. `dsh-acp` projects ACP updates directly onto standard DSH Session events (`assistant/message` + `agent/assistant-stream`, `tool/call`, `tool/result`, `todo/write`, `approval/asked|decided`).
- **Capability-driven UI**: ACP sessions render normalized `configOptions` (`model`, `reasoning`, `mode`, custom options) in the composer and present native `session/request_permission` options through DSH's composer takeover without touching ordinary DSH sessions.
- **Pure plugin composition**: Disables the stock `agent-loop` row in `cordis.patch.yml`, mounts stock `AgentLoop` behind a factory-capturing `agents` proxy (preserving `ctx.agentLoop`, `inbox`, and `modelSelection` projections), and installs `AgentFactoryRouter` on `ctx.agents.setFactory`.

## Workspace launchers

With `dsh-workbench` enabled, use **+ → Agents** and choose a registered agent. The Host calls `ctx.acp.createSession(agentId, workspaceId)` through the owner-only `POST /api/acp.create` route. The DSH Session controller resolves the workspace directory and attaches the new Session. Switching workspaces while creation is pending leaves the new Session in its original workspace.

The router selects the ACP driver before startup and writes `plugin:acp/runtime-selected` to the Session log. The `acpRuntime` projection exposes the agent ID. A copied log retains its runtime even without the local options cache. A missing adapter blocks execution until it is registered again.

Legacy `acp:*` presets remain available for older Sessions and installations without the workbench. DSH resolves an existing Session's preset before handing control to the driver. A launcher-created Session keeps its original runtime even if the native UI emits a preset selection.

## Registering an Agent Plugin

```ts
export const name = "acp-my-agent";
export const inject = ["acp"];

export function apply(ctx, config) {
  ctx.effect(() =>
    ctx.acp.registerAgent({
      spec: {
        id: "my-agent",
        name: "My Agent",
        command: "my-agent",
        args: ["acp"],
        processMode: "per-session",
      },
    }),
  );
}
```

Users can also declare arbitrary local stdio ACP commands directly under `acp.customAgents` in `cordis.patch.yml`.
