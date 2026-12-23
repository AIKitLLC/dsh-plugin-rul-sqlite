/**
 * Benchmark: Traditional file-grep/read baseline vs DSH `@aikit/dsh-tool-rul-sqlite` plugin.
 *
 * Measures cold ingest latency, steady-state cached query latency, and output byte/token reduction
 * across real TypeScript modules (`deepseek-harness/packages/core` and `lumilink-be/src/modules/fleet`).
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { RuliteSidecarClient } from '../dist/client.js'

const RULITE_BIN = process.env.RULITE_MCP_BIN ?? '/Users/tuannguyen/.local/bin/rulite-mcp'

const TARGETS = [
  {
    label: 'deepseek-harness/packages/core',
    path: '/Users/tuannguyen/Projects/tuannx/deepseek-harness/packages/core',
    exploreQuery: 'defineTool',
    taskQuery: 'register tool schema validation and guarded tool execution pipeline',
    rgPattern: 'defineTool|ToolRegistry|tools/execute',
  },
  {
    label: 'lumilink-be/src/modules/fleet',
    path: '/Users/tuannguyen/Projects/AIKitLLC/lumilink-be/src/modules/fleet',
    exploreQuery: 'CreateFleetTask',
    taskQuery: 'create fleet task org role check and computer capability',
    rgPattern: 'CreateFleetTask|canChangeMachine|canDoFleetAction',
  },
]

function measureBaselineRgPlusRead(dirPath, pattern, maxFilesToRead = 8) {
  const t0 = performance.now()
  let rgOut = ''
  try {
    rgOut = execFileSync('rg', ['-l', pattern, dirPath], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
  } catch {
    rgOut = ''
  }
  const files = rgOut.split('\n').map(s => s.trim()).filter(Boolean)
  let totalReadBytes = Buffer.byteLength(rgOut, 'utf8')
  const sampled = files.slice(0, maxFilesToRead)
  for (const f of sampled) {
    try {
      totalReadBytes += Buffer.byteLength(readFileSync(f, 'utf8'), 'utf8')
    } catch {
      // ignore unreadable
    }
  }
  const durationMs = performance.now() - t0
  return {
    matchedFiles: files.length,
    filesRead: sampled.length,
    durationMs: Number(durationMs.toFixed(1)),
    outputBytes: totalReadBytes,
    estTokens: Math.round(totalReadBytes / 4),
  }
}

async function main() {
  const client = new RuliteSidecarClient({ binaryPath: RULITE_BIN })
  const rows = []

  try {
    for (const target of TARGETS) {
      const baseline = measureBaselineRgPlusRead(target.path, target.rgPattern, 8)

      // 1. Cold ingest + explore
      const exploreCold = await client.queryOp('graph_explore', target.path, {
        query: target.exploreQuery,
        depth: 1,
        max_matches: 8,
        budget_bytes: 4096,
      })

      // 2. Steady-state cached queries (0 ms re-ingest)
      const blast = await client.queryOp('graph_blast_radius', target.path, {
        query_text: target.taskQuery,
        k: 5,
        hops: 2,
      })

      const taskCtx = await client.queryOp('arcade_context', target.path, {
        action: 'context_for_task',
        query_text: target.taskQuery,
        max_files: 8,
      })

      const arch = await client.queryOp('arcade_report', target.path, { mode: 'summary' })

      const avgSteadyQueryMs = Number(
        ((exploreCold.queryMs + blast.queryMs + taskCtx.queryMs + arch.queryMs) / 4).toFixed(1),
      )
      const ruliteExploreBytes = exploreCold.rawBytes
      const ruliteContextBytes = taskCtx.rawBytes
      const tokenSavingsExplorePct = Number(
        (((baseline.outputBytes - ruliteExploreBytes) / Math.max(1, baseline.outputBytes)) * 100).toFixed(1),
      )
      const tokenSavingsContextPct = Number(
        (((baseline.outputBytes - ruliteContextBytes) / Math.max(1, baseline.outputBytes)) * 100).toFixed(1),
      )

      rows.push({
        target: target.label,
        baseline,
        rulite: {
          coldIngestMs: Number(exploreCold.ingestMs.toFixed(1)),
          exploreQueryMs: Number(exploreCold.queryMs.toFixed(1)),
          exploreBytes: ruliteExploreBytes,
          exploreEstTokens: Math.round(ruliteExploreBytes / 4),
          blastQueryMs: Number(blast.queryMs.toFixed(1)),
          blastBytes: blast.rawBytes,
          taskContextQueryMs: Number(taskCtx.queryMs.toFixed(1)),
          taskContextBytes: ruliteContextBytes,
          taskContextEstTokens: Math.round(ruliteContextBytes / 4),
          archReportQueryMs: Number(arch.queryMs.toFixed(1)),
          avgSteadyQueryMs,
          tokenSavingsExplorePct,
          tokenSavingsContextPct,
        },
      })
    }

    console.log(JSON.stringify({ metrics: client.getMetrics(), results: rows }, null, 2))
  } finally {
    client.dispose()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
