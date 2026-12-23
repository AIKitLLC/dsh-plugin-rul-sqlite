/**
 * DeepSeek Harness (dsh) Cordis plugin integrating `rul-sqlite` (`rulite-mcp`) codegraph tools.
 *
 * Registers 4 compact, token-budgeted tools on `ctx.tools`:
 * - `rulite_explore`: single-call symbol/path/neighbor exploration with byte budget
 * - `rulite_blast_radius`: semantic + BFS impact analysis before editing
 * - `rulite_task_context`: ranked file context for a natural-language task
 * - `rulite_arch_audit`: ARCADE coupling, SCC cycles, and structural hotspots
 *
 * Keeps one persistent `rulite-mcp` sidecar per plugin activation and unwinds cleanly on dispose.
 *
 * @module @aikitllc/dsh-plugin-rul-sqlite
 */

import { RuliteSidecarClient, type RuliteMetricsSnapshot } from './client.js'

export { RuliteSidecarClient, type RuliteClientOptions, type RuliteMetricsSnapshot } from './client.js'

export const name = 'tool-rul-sqlite'
export const inject = ['tools'] as const

export interface Config {
  /** Path to the `rulite-mcp` executable (defaults to `RULITE_MCP_BIN` or `rulite-mcp`). */
  binaryPath?: string
  /** Default workspace directory when a tool call omits `path`. */
  workspacePath?: string
  /** Optional language hint for `graph_ingest` (`ts`, `rust`, etc.). */
  defaultLang?: string
  /** Default byte budget for `rulite_explore` (default 4096). */
  defaultBudgetBytes?: number
  /** Per-RPC timeout in milliseconds (default 30000). */
  timeoutMs?: number
}

/** Structural Cordis Context seam required by this plugin (avoids hard runtime coupling to DSH internals). */
export interface DshToolsContext {
  on(event: 'dispose', listener: () => void): unknown
  tools: {
    register(tool: Record<string, unknown>): unknown
  }
}

const QUERY_OUTPUT_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    handle: { type: 'string' as const, required: true },
    cached: { type: 'boolean' as const, required: true },
    ingestMs: { type: 'number' as const, required: true },
    queryMs: { type: 'number' as const, required: true },
    outputBytes: { type: 'integer' as const, required: true },
    payloadJson: { type: 'string' as const, required: true },
  },
}

const AUDIT_OUTPUT_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    handle: { type: 'string' as const, required: true },
    cached: { type: 'boolean' as const, required: true },
    ingestMs: { type: 'number' as const, required: true },
    queryMs: { type: 'number' as const, required: true },
    outputBytes: { type: 'integer' as const, required: true },
    metrics: {
      type: 'object' as const,
      required: true,
      additionalProperties: false,
      properties: {
        ingests: { type: 'integer' as const, required: true },
        handleCacheHits: { type: 'integer' as const, required: true },
        queries: { type: 'integer' as const, required: true },
        totalIngestMs: { type: 'number' as const, required: true },
        totalQueryMs: { type: 'number' as const, required: true },
        totalOutputBytes: { type: 'integer' as const, required: true },
      },
    },
    payloadJson: { type: 'string' as const, required: true },
  },
}

export function apply(ctx: DshToolsContext, config: Config = {}): void {
  const client = new RuliteSidecarClient({
    binaryPath: config.binaryPath,
    defaultWorkspacePath: config.workspacePath,
    defaultLang: config.defaultLang,
    timeoutMs: config.timeoutMs ?? 30_000,
  })
  const defaultBudget = config.defaultBudgetBytes ?? 4096

  ctx.on('dispose', () => {
    client.dispose()
  })

  ctx.tools.register({
    name: 'rulite_explore',
    description:
      'Compact single-call codegraph exploration powered by rul-sqlite. Finds matching symbols/files '
      + 'and their 1-2 hop neighbors within a strict byte budget (reuses cached graph handle across calls).',
    parameters: {
      query: { type: 'string', required: true, description: 'Symbol, path fragment, or identifier to explore.' },
      path: { type: 'string', description: 'Optional repo root directory (defaults to configured workspace).' },
      depth: { type: 'integer', description: 'Neighbor expansion hops (default 1).' },
      maxMatches: { type: 'integer', description: 'Maximum matched seed nodes (default 8).' },
      budgetBytes: { type: 'integer', description: 'Output byte cap (default 4096).' },
    },
    output: {
      schema: QUERY_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: { query: string; path?: string; depth?: number; maxMatches?: number; budgetBytes?: number }) {
      const res = await client.queryOp('graph_explore', args.path, {
        query: args.query,
        depth: args.depth ?? 1,
        max_matches: args.maxMatches ?? 8,
        budget_bytes: args.budgetBytes ?? defaultBudget,
      })
      return {
        handle: res.handle,
        cached: res.cached,
        ingestMs: Math.round(res.ingestMs * 10) / 10,
        queryMs: Math.round(res.queryMs * 10) / 10,
        outputBytes: res.rawBytes,
        payloadJson: JSON.stringify(res.data),
      }
    },
    presentCall: (args: { query: string }) => ({ card: 'generic', title: `rulite explore: ${args.query}`, kind: 'read', rawInput: args }),
  })

  ctx.tools.register({
    name: 'rulite_blast_radius',
    description:
      'Semantic + BFS blast-radius analysis powered by rul-sqlite. Predicts affected modules and callers '
      + 'before modifying code, without scanning files via shell grep.',
    parameters: {
      queryText: { type: 'string', required: true, description: 'Natural-language or symbol query describing the change.' },
      path: { type: 'string', description: 'Optional repo root directory (defaults to configured workspace).' },
      k: { type: 'integer', description: 'Number of semantic seed nodes (default 5).' },
      hops: { type: 'integer', description: 'BFS traversal depth (default 2).' },
    },
    output: {
      schema: QUERY_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: { queryText: string; path?: string; k?: number; hops?: number }) {
      const res = await client.queryOp('graph_blast_radius', args.path, {
        query_text: args.queryText,
        k: args.k ?? 5,
        hops: args.hops ?? 2,
      })
      return {
        handle: res.handle,
        cached: res.cached,
        ingestMs: Math.round(res.ingestMs * 10) / 10,
        queryMs: Math.round(res.queryMs * 10) / 10,
        outputBytes: res.rawBytes,
        payloadJson: JSON.stringify(res.data),
      }
    },
    presentCall: (args: { queryText: string }) => ({ card: 'generic', title: `rulite blast radius: ${args.queryText}`, kind: 'read', rawInput: args }),
  })

  ctx.tools.register({
    name: 'rulite_task_context',
    description:
      'Returns the top ranked files relevant to a coding task using ARCADE graph context (`context_for_task`). '
      + 'Use before reading files to avoid blind directory scans and cut prompt tokens.',
    parameters: {
      queryText: { type: 'string', required: true, description: 'Task description or feature/bug query.' },
      path: { type: 'string', description: 'Optional repo root directory (defaults to configured workspace).' },
      maxFiles: { type: 'integer', description: 'Maximum ranked files to return (default 8).' },
    },
    output: {
      schema: QUERY_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: { queryText: string; path?: string; maxFiles?: number }) {
      const res = await client.queryOp('arcade_context', args.path, {
        action: 'context_for_task',
        query_text: args.queryText,
        max_files: args.maxFiles ?? 8,
      })
      return {
        handle: res.handle,
        cached: res.cached,
        ingestMs: Math.round(res.ingestMs * 10) / 10,
        queryMs: Math.round(res.queryMs * 10) / 10,
        outputBytes: res.rawBytes,
        payloadJson: JSON.stringify(res.data),
      }
    },
    presentCall: (args: { queryText: string }) => ({ card: 'generic', title: `rulite context: ${args.queryText}`, kind: 'read', rawInput: args }),
  })

  ctx.tools.register({
    name: 'rulite_arch_audit',
    description:
      'Runs ARCADE architecture metrics or structural hotspot ranking on the cached rul-sqlite codegraph '
      + 'and returns plugin latency/byte telemetry.',
    parameters: {
      path: { type: 'string', description: 'Optional repo root directory (defaults to configured workspace).' },
      mode: {
        type: 'string',
        enum: ['summary', 'hotspots', 'analyze'],
        description: 'Audit mode: summary (fast ARCADE report), hotspots (top risky functions), or analyze (full smells).',
      },
      limit: { type: 'integer', description: 'Max hotspot rows when mode=hotspots (default 10).' },
    },
    output: {
      schema: AUDIT_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: { path?: string; mode?: 'summary' | 'hotspots' | 'analyze'; limit?: number }) {
      const mode = args.mode ?? 'summary'
      const op = mode === 'hotspots' ? 'graph_hotspots' : mode === 'analyze' ? 'arcade_analyze' : 'arcade_report'
      const extra = mode === 'hotspots' ? { limit: args.limit ?? 10 } : mode === 'summary' ? { mode: 'summary' } : {}
      const res = await client.queryOp(op, args.path, extra)
      const metrics: RuliteMetricsSnapshot = client.getMetrics()
      return {
        handle: res.handle,
        cached: res.cached,
        ingestMs: Math.round(res.ingestMs * 10) / 10,
        queryMs: Math.round(res.queryMs * 10) / 10,
        outputBytes: res.rawBytes,
        metrics,
        payloadJson: JSON.stringify(res.data),
      }
    },
    presentCall: (args: { mode?: string }) => ({ card: 'generic', title: `rulite arch audit (${args.mode ?? 'summary'})`, kind: 'read', rawInput: args }),
  })
}
