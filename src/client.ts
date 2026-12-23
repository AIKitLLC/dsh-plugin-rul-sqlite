/**
 * Persistent stdio JSON-RPC client for `rulite-mcp` (rul-sqlite v0.2+/v0.3+).
 *
 * Keeps one long-lived sidecar process and caches ingested repo handles by canonical path
 * so repeated codegraph queries pay zero re-ingest overhead.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

function detectRepoLang(dirPath: string): string | undefined {
  if (existsSync(join(dirPath, 'Cargo.toml'))) return 'rust'
  if (existsSync(join(dirPath, 'tsconfig.json')) || existsSync(join(dirPath, 'package.json'))) return 'ts'
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true })
    if (entries.some(e => e.name.endsWith('.ts') || e.name.endsWith('.tsx'))) return 'ts'
    if (entries.some(e => e.name.endsWith('.rs'))) return 'rust'
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue
      const sub = join(dirPath, e.name)
      if (existsSync(join(sub, 'Cargo.toml'))) return 'rust'
      if (existsSync(join(sub, 'package.json')) || existsSync(join(sub, 'tsconfig.json'))) return 'ts'
    }
  } catch {
    // ignore
  }
  return undefined
}

export interface RuliteClientOptions {
  /** Path to the `rulite-mcp` binary (defaults to `RULITE_MCP_BIN` or `rulite-mcp`). */
  binaryPath?: string
  /** Default workspace directory when a tool call omits `path`. */
  defaultWorkspacePath?: string
  /** Optional language hint passed to `graph_ingest` (e.g. `ts`, `rust`). */
  defaultLang?: string
  /** Per-RPC timeout in milliseconds (default 30_000). */
  timeoutMs?: number
}

export interface RuliteMetricsSnapshot {
  ingests: number
  handleCacheHits: number
  queries: number
  totalIngestMs: number
  totalQueryMs: number
  totalOutputBytes: number
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

export class RuliteSidecarClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private initPromise: Promise<void> | null = null
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private readonly handles = new Map<string, string>()
  private readonly binaryPath: string
  private readonly defaultWorkspacePath: string
  private readonly defaultLang?: string
  private readonly timeoutMs: number
  private readonly metrics: RuliteMetricsSnapshot = {
    ingests: 0,
    handleCacheHits: 0,
    queries: 0,
    totalIngestMs: 0,
    totalQueryMs: 0,
    totalOutputBytes: 0,
  }

  constructor(options: RuliteClientOptions = {}) {
    this.binaryPath = options.binaryPath ?? process.env.RULITE_MCP_BIN ?? 'rulite-mcp'
    this.defaultWorkspacePath = resolve(options.defaultWorkspacePath ?? process.cwd())
    this.defaultLang = options.defaultLang
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  getMetrics(): RuliteMetricsSnapshot {
    return { ...this.metrics }
  }

  private async ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initPromise) {
      return this.initPromise
    }

    const child = spawn(this.binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    this.proc = child

    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg: { id?: number; result?: unknown; error?: { message?: string; code?: number } }
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (typeof msg.id !== 'number') return
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        entry.reject(new Error(msg.error.message ?? `rulite-mcp RPC error ${msg.error.code ?? ''}`))
      } else {
        entry.resolve(msg.result)
      }
    })

    child.on('exit', (code, signal) => {
      const err = new Error(`rulite-mcp exited (code=${code}, signal=${signal})`)
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.reject(err)
        this.pending.delete(id)
      }
      this.proc = null
      this.initPromise = null
      this.handles.clear()
    })

    this.initPromise = this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: '@aikitllc/dsh-plugin-rul-sqlite', version: '0.1.0' },
    }).then(() => undefined)

    return this.initPromise
  }

  private rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolvePromise, rejectPromise) => {
      if (!this.proc || this.proc.killed) {
        rejectPromise(new Error('rulite-mcp process is not running'))
        return
      }
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new Error(`rulite-mcp RPC "${method}" timed out after ${this.timeoutMs}ms`))
      }, this.timeoutMs)

      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer })
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
      this.proc.stdin.write(payload)
    })
  }

  /** Executes a single `rulite.execute` catalog operation and parses its text JSON payload. */
  async executeOp<T = Record<string, unknown>>(
    op: string,
    args: Record<string, unknown>,
  ): Promise<{ data: T; rawBytes: number; durationMs: number }> {
    await this.ensureStarted()
    const t0 = performance.now()
    const res = (await this.rpc('tools/call', {
      name: 'rulite.execute',
      arguments: { op, arguments: args },
    })) as { isError?: boolean; content?: Array<{ type: string; text?: string }> }
    const durationMs = performance.now() - t0
    const text = res?.content?.[0]?.text ?? ''
    if (res?.isError) {
      throw new Error(`rulite op "${op}" failed: ${text}`)
    }
    const rawBytes = Buffer.byteLength(text, 'utf8')
    const data = (text ? JSON.parse(text) : {}) as T
    return { data, rawBytes, durationMs }
  }

  /** Ensures a directory is ingested once and returns its cached handle. */
  async ensureIngested(targetPath?: string, forceReingest = false): Promise<{
    handle: string
    cached: boolean
    ingestMs: number
  }> {
    const canonical = resolve(targetPath ?? this.defaultWorkspacePath)
    if (!forceReingest) {
      const existing = this.handles.get(canonical)
      if (existing) {
        this.metrics.handleCacheHits += 1
        return { handle: existing, cached: true, ingestMs: 0 }
      }
    }

    const args: Record<string, unknown> = { path: canonical, cache: true }
    const lang = this.defaultLang ?? detectRepoLang(canonical)
    if (lang) args.lang = lang
    const { data, durationMs } = await this.executeOp<{ handle?: string }>('graph_ingest', args)
    if (!data.handle || typeof data.handle !== 'string') {
      throw new Error(`graph_ingest did not return a handle for ${canonical}`)
    }
    this.handles.set(canonical, data.handle)
    this.metrics.ingests += 1
    this.metrics.totalIngestMs += durationMs
    return { handle: data.handle, cached: false, ingestMs: durationMs }
  }

  /** Runs a graph query against an auto-ingested path and records latency + output byte metrics. */
  async queryOp<T = Record<string, unknown>>(
    op: string,
    targetPath: string | undefined,
    extraArgs: Record<string, unknown>,
  ): Promise<{
    handle: string
    cached: boolean
    ingestMs: number
    queryMs: number
    rawBytes: number
    data: T
  }> {
    const { handle, cached, ingestMs } = await this.ensureIngested(targetPath)
    const { data, rawBytes, durationMs } = await this.executeOp<T>(op, { handle, ...extraArgs })
    this.metrics.queries += 1
    this.metrics.totalQueryMs += durationMs
    this.metrics.totalOutputBytes += rawBytes
    return { handle, cached, ingestMs, queryMs: durationMs, rawBytes, data }
  }

  dispose(): void {
    if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM')
    }
    this.proc = null
    this.initPromise = null
    this.handles.clear()
  }
}
