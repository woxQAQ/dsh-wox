# dsh-acp-agy

Antigravity (`agy acp`) adapter plugin for [`dsh-acp`](../dsh-acp).

Registers `agy acp --process-per-session` with the `ctx.acp` service (`preset: acp:agy`) and isolates Antigravity-specific dialect quirks (`AGY_CLI_AUTO_COMPACT_OVERRIDE`, `thought_level` labels, `update_steps` -> `plan` uplift, and in-band `⚠` notice classification) without duplicating any ACP transport, session driver, or UI code.
