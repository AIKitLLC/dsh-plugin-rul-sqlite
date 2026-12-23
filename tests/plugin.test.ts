import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { apply, inject, name } from '../src/index.js'

const RULITE_BIN = process.env.RULITE_MCP_BIN ?? '/Users/tuannguyen/.local/bin/rulite-mcp'
const SELF_SRC = resolve(import.meta.dirname, '..')

describe('@aikitllc/dsh-plugin-rul-sqlite', () => {
  it('exports Cordis metadata and registers 4 tools with cached handle reuse and clean dispose', async () => {
    expect(name).toBe('tool-rul-sqlite')
    expect(inject).toEqual(['tools'])

    const registered = new Map<string, { execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>> }>()
    const disposers: Array<() => void> = []

    const fakeCtx = {
      on(event: 'dispose', fn: () => void) {
        if (event === 'dispose') disposers.push(fn)
      },
      tools: {
        register(tool: { name: string; execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>> }) {
          registered.set(tool.name, tool)
        },
      },
    }

    apply(fakeCtx, {
      binaryPath: RULITE_BIN,
      workspacePath: SELF_SRC,
      defaultBudgetBytes: 2048,
    })

    expect([...registered.keys()]).toEqual([
      'rulite_explore',
      'rulite_blast_radius',
      'rulite_task_context',
      'rulite_arch_audit',
    ])

    try {
      const first = await registered.get('rulite_explore')!.execute({ query: 'RuliteSidecarClient', depth: 1 })
      expect(first.handle).toBeTruthy()
      expect(first.cached).toBe(false)
      expect(Number(first.outputBytes)).toBeGreaterThan(0)

      const second = await registered.get('rulite_task_context')!.execute({
        queryText: 'persistent stdio sidecar client handle cache',
        maxFiles: 5,
      })
      expect(second.handle).toBe(first.handle)
      expect(second.cached).toBe(true)
      expect(second.ingestMs).toBe(0)

      const audit = await registered.get('rulite_arch_audit')!.execute({ mode: 'summary' })
      expect(audit.cached).toBe(true)
      expect((audit.metrics as { ingests: number; handleCacheHits: number; queries: number })).toMatchObject({
        ingests: 1,
        handleCacheHits: 2,
        queries: 3,
      })
    } finally {
      for (const fn of disposers) fn()
    }
  }, 30_000)
})
