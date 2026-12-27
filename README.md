# `@aikitllc/dsh-plugin-rul-sqlite`

> **Onboard via your AI agent:** Feed [`https://github-atlas.com/onboard.md`](https://github-atlas.com/onboard.md) into Claude Code, Codex, Cursor, or ChatGPT — it routes you straight to the right codegraph, PR review, or `rul-sqlite` integration.

DeepSeek Harness (`dsh`) Cordis plugin integrating [`rul-sqlite`](https://github.com/AIKitLLC/rul-sqlite) (`rulite-mcp`) for sub-millisecond persistent codegraph exploration, semantic + BFS blast-radius analysis, task-shaped file ranking, and ARCADE architectural audits.

## Tools Registered on `ctx.tools`

| Tool | Purpose |
|---|---|
| `rulite_explore` | Single-call symbol/file + 1–2 hop neighbor exploration within a strict `budgetBytes` cap (default `4096` B) |
| `rulite_blast_radius` | Semantic seed lookup + BFS impact analysis before editing code |
| `rulite_task_context` | Ranked file shortlist for a coding task (`arcade_context` `context_for_task`) |
| `rulite_arch_audit` | ARCADE architecture summary, hotspot ranking, or full smell analysis + latency/byte telemetry |

One persistent `rulite-mcp` sidecar process is started per plugin activation, caches ingested graph handles by canonical workspace path (`0 ms` re-ingest on steady queries), and shuts down cleanly on Cordis `dispose`.

## Prerequisites

Install the `rulite-mcp` binary (from [`AIKitLLC/rul-sqlite`](https://github.com/AIKitLLC/rul-sqlite)) on your `PATH`, or point `binaryPath` / `RULITE_MCP_BIN` at it.

## Usage in DeepSeek Harness (`cordis.patch.yml`)

```yaml
- id: tool-rul-sqlite
  name: "@aikitllc/dsh-plugin-rul-sqlite"
  config:
    binaryPath: rulite-mcp
    defaultBudgetBytes: 4096
    timeoutMs: 30000
```

## Measured Benchmark (Baseline `rg` + reading top 8 matched files vs `@aikitllc/dsh-plugin-rul-sqlite`)

| Codebase | Metric | Baseline (`rg` + 8 files) | `rulite_explore` (4 KB cap) | `rulite_task_context` | `rulite_blast_radius` / `arch` |
|---|---|---|---|---|---|
| `deepseek-harness/packages/core` | Latency | `31.9 ms` | **`0.4 ms`** *(cold ingest `30.6 ms` once)* | **`0.8 ms`** | `1.7 ms` / `2.2 ms` |
| | Output / Est. tokens | `198,710 B` (~`49,678` tok) | **`3,538 B`** (~`885` tok) | **`900 B`** (~`225` tok) | `26,099 B` |
| | Token savings | — | **`-98.2%`** | **`-99.5%`** | — |
| `lumilink-be/src/modules/fleet` (91 files, 570 nodes, 1,400 edges) | Latency | `15.6 ms` | **`0.4 ms`** *(warm ingest `3.1 ms`)* | **`0.3 ms`** | `0.8 ms` / `1.2 ms` |
| | Output / Est. tokens | `66,878 B` (~`16,720` tok) | **`3,263 B`** (~`816` tok) | **`1,191 B`** (~`298` tok) | `12,459 B` |
| | Token savings | — | **`-95.1%`** | **`-98.2%`** | — |

## Development

```bash
pnpm install
pnpm run build
pnpm test
```

## License

MIT — AI Kit LLC
