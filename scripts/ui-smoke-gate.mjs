#!/usr/bin/env node
// Environment Pack gate bridge: run the isolated DSH Web UI smoke only when the Verification Plan selects
// web-ui-smoke for this change set. A non-selected gate exits successfully with an explicit skip message.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectVerificationLayers, VerificationPlanSchema } from '../src/verification/plan.ts'

function git(workdir, args) {
  return spawnSync('git', ['-C', workdir, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

function runPnpm(workdir, args, env) {
  const pnpm = process.env.PNPM_BIN || '/Users/zzsy/Library/pnpm/pnpm'
  const result = spawnSync(pnpm, args, { cwd: workdir, env, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.status !== 0) throw new Error(`pnpm ${args.join(' ')} failed (exit ${result.status})`)
}

function main() {
  const args = process.argv.slice(2)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const workdir = resolve(option('--workdir') || '.')
  const baseArg = option('--base')
  const headArg = option('--head')
  if (!baseArg || !headArg) throw new Error('Usage: node scripts/ui-smoke-gate.mjs --workdir <repo> --base <sha> --head <sha>')
  const baseResult = git(workdir, ['rev-parse', '--verify', `${baseArg}^{commit}`])
  const headResult = git(workdir, ['rev-parse', '--verify', `${headArg}^{commit}`])
  if (baseResult.status !== 0 || headResult.status !== 0) throw new Error(`UI smoke gate could not resolve --base ${baseArg} / --head ${headArg}`)
  const base = baseResult.stdout.trim()
  const head = headResult.stdout.trim()
  const changed = git(workdir, ['diff', '--name-only', `${base}...${head}`])
  if (changed.status !== 0) throw new Error(`UI smoke gate could not diff changes: ${(changed.stderr || changed.stdout || '').slice(-1000)}`)
  const changedPaths = changed.stdout.split('\n').map(path => path.trim()).filter(Boolean)
  const planPath = join(workdir, 'deployments', 'superagent-prototype-coding-lane', 'verification-plan.json')
  if (!existsSync(planPath)) throw new Error(`verification plan not found: ${planPath}`)
  const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')))
  const layer = selectVerificationLayers(plan, { phase: 'ready', changedPaths }).find(item => item.id === 'web-ui-smoke')
  if (!layer || layer.kind !== 'browser-e2e' || layer.status !== 'active') {
    console.log(`ui-smoke gate skipped: web-ui-smoke is not selected for ${changedPaths.length} changed path(s) at ready phase`)
    console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason: `web-ui-smoke is not selected for ${changedPaths.length} changed path(s) at ready phase` })}`)
    return
  }
  const env = { ...process.env }
  for (const name of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS']) delete env[name]
  runPnpm(workdir, ['install', '--frozen-lockfile', '--prefer-offline'], env)
  runPnpm(workdir, ['build'], env)
  const outDir = mkdtempSync(join(tmpdir(), 'dsh-ui-smoke-gate-'))
  try {
    const seedDb = process.env.DSH_WEB_SMOKE_SEED_DB || join(workdir, 'deployments', 'superagent-prototype-coding-lane', 'ui-smoke-seed.sqlite')
    if (!existsSync(seedDb)) throw new Error(`UI smoke seed fixture not found: ${seedDb}`)
    const run = spawnSync(process.execPath, [join(workdir, 'scripts', 'dsh-web-smoke.mjs'), '--out-dir', outDir,
      '--expected-head', head, '--base', base, '--phase', 'ready', '--seed-db', seedDb], { cwd: workdir, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 24 * 1024 * 1024 })
    if (run.stdout) process.stdout.write(run.stdout)
    if (run.stderr) process.stderr.write(run.stderr)
    if (run.status !== 0) throw new Error(`UI smoke gate failed (exit ${run.status}); ${(run.stderr || run.stdout || '').slice(-1500)}`)
    console.log(`ui-smoke gate passed for ${head} (${changedPaths.join(', ')})`)
  } finally { rmSync(outDir, { recursive: true, force: true }) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
