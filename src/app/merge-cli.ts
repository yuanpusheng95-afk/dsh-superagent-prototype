/** Runs the deployment's mechanical merge CLI on behalf of the main Session without exposing it to shell timing rules. */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

export interface MechanicalMergeResult {
  merged: boolean
  exitCode: number | null
  signal: NodeJS.Signals | null
  output: string
  error?: string
}

export async function runMechanicalMerge(input: {
  cli?: string
  prNumber: number
  head: string
  repo: string
  /** The host's isolated superagent SQLite state; the merge CLI must verify the same evidence store, not the live default. */
  stateDb?: string
  cwd?: string
  timeoutMs?: number
}): Promise<MechanicalMergeResult> {
  const cli = input.cli ?? process.env.DSH_SUPERAGENT_MERGE_CLI ?? '/Users/zzsy/.local/bin/gh-merge'
  if (!existsSync(cli)) return { merged: false, exitCode: null, signal: null, output: '', error: `merge CLI not found: ${cli}` }
  return await new Promise(resolve => {
    const child = spawn(cli, ['pr', 'merge', String(input.prNumber), '--auto', '--merge', '--match-head-commit', input.head, '--repo', input.repo], {
      cwd: input.cwd, env: { ...process.env, CI: '1', ...(input.stateDb ? { GH_MERGE_STATE_DB: input.stateDb } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const add = (chunk: unknown) => { if (output.length < 2_000_000) output += String(chunk) }
    child.stdout?.on('data', add)
    child.stderr?.on('data', add)
    let settled = false
    const finish = (result: MechanicalMergeResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch {}
      finish({ merged: false, exitCode: null, signal: null, output, error: `mechanical merge timed out after ${Math.round((input.timeoutMs ?? 300_000) / 1000)}s` })
    }, input.timeoutMs ?? 300_000)
    child.once('error', error => finish({ merged: false, exitCode: null, signal: null, output, error: error.message }))
    child.once('close', (code, signal) => finish({ merged: code === 0, exitCode: code, signal, output }))
  })
}
