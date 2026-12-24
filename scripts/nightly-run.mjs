#!/usr/bin/env node
// Scheduled nightly loop: run stage-1 evidence digest, then stage-2 reflection with optional candidate staging.
// This wrapper never approves or activates rules; it only stages proposed candidates for operator review.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Parse the small CLI used by launchd/cron and tests without touching any external service. */
export function nightlyOptions(argv = process.argv.slice(2), env = process.env, now = new Date()) {
  const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined }
  const flag = name => argv.includes(name)
  // Launchd runs at local 03:17; use the local calendar date so an early-morning run does not overwrite the previous UTC-dated report.
  const localDate = value => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
  const date = option('--date') || localDate(now)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date must be YYYY-MM-DD')
  const db = option('--db') || env.SUPERAGENT_STATE_DB || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite')
  const outDir = option('--out-dir') || dirname(option('--out') || join(dirname(db), 'nightly', `nightly-${date}.md`))
  const repo = option('--repo') || env.SUPERAGENT_REPOSITORY
  if (!repo) throw new Error('--repo or SUPERAGENT_REPOSITORY is required')
  const liveRepo = option('--live-repo') || env.LIVE_GITHUB_SMOKE_REPO
  const liveAgent = option('--live-agent') || env.LIVE_GITHUB_SMOKE_AGENT
  if (Boolean(liveRepo) !== Boolean(liveAgent)) throw new Error('--live-repo and --live-agent must be provided together')
  const liveTimeoutSeconds = Number(option('--live-timeout-seconds') || 1800)
  if (!Number.isFinite(liveTimeoutSeconds) || liveTimeoutSeconds <= 0) throw new Error('--live-timeout-seconds must be positive')
  return {
    date, db, outDir, repo, liveRepo, liveAgent, liveTimeoutSeconds,
    digest: join(outDir, `nightly-${date}.md`),
    since: option('--since'), until: option('--until'), cutover: option('--cutover'),
    reflection: option('--reflection'), skipReflection: flag('--skip-reflection') || flag('--review-only'),
    stageCandidates: !flag('--no-stage-candidates'),
    autoPromote: !flag('--no-auto-promote'),
    manifest: join(outDir, `nightly-run-${date}.json`),
    history: join(outDir, 'nightly-runs.jsonl'),
  }
}

/** Build the two child commands without running them; exported for deterministic tests. */
export function nightlyCommands(options) {
  const review = [join(ROOT, 'scripts', 'nightly-review.mjs'), '--repo', options.repo, '--db', options.db, '--out', options.digest]
  if (options.since) review.push('--since', options.since)
  if (options.until) review.push('--until', options.until)
  if (options.cutover) review.push('--cutover', options.cutover)
  const commands = [{ name: 'review', args: review, timeoutMs: 180_000 }]
  if (!options.skipReflection) {
    const reflect = [join(ROOT, 'scripts', 'nightly-reflect.mjs'), '--db', options.db, '--digest', options.digest, '--out-dir', options.outDir, '--date', options.date]
    if (options.reflection) reflect.push('--reflection', options.reflection)
    if (options.stageCandidates) reflect.push('--stage-candidates')
    if (options.stageCandidates && options.autoPromote) reflect.push('--auto-promote')
    commands.push({ name: 'reflection', args: reflect, timeoutMs: 420_000 })
  }
  if (options.liveRepo && options.liveAgent) {
    commands.push({ name: 'live-github-smoke', args: [join(ROOT, 'scripts', 'live-github-smoke.mjs'), '--repo', options.liveRepo, '--agent', options.liveAgent, '--db', options.db, '--out', join(options.outDir, `live-github-smoke-${options.date}.json`), '--timeout-seconds', String(options.liveTimeoutSeconds)], timeoutMs: (options.liveTimeoutSeconds + 60) * 1000 })
  }
  return commands
}

export function appendNightlyHistory(historyPath, manifest) {
  appendFileSync(historyPath, JSON.stringify(manifest) + '\n')
}

function main() {
  const options = nightlyOptions()
  mkdirSync(options.outDir, { recursive: true })
  const startedAt = new Date().toISOString()
  const manifest = { startedAt, finishedAt: null, ok: false, date: options.date, repo: options.repo, db: options.db,
    trigger: process.env.NIGHTLY_TRIGGER || 'manual', stages: [] }
  for (const command of nightlyCommands(options)) {
    const stageStarted = Date.now()
    const run = spawnSync(process.execPath, command.args, {
      cwd: ROOT, env: process.env, encoding: 'utf8', timeout: command.timeoutMs, maxBuffer: 32 * 1024 * 1024,
    })
    if (run.stdout) process.stdout.write(run.stdout)
    if (run.stderr) process.stderr.write(run.stderr)
    manifest.stages.push({ name: command.name, exitCode: run.status, signal: run.signal, error: run.error?.message, durationMs: Date.now() - stageStarted,
      timedOut: run.error?.code === 'ETIMEDOUT' })
    if (run.status !== 0 || run.error) break
  }
  manifest.finishedAt = new Date().toISOString()
  manifest.ok = manifest.stages.length > 0 && manifest.stages.every(stage => stage.exitCode === 0)
  writeFileSync(options.manifest, JSON.stringify(manifest, null, 2) + '\n')
  appendNightlyHistory(options.history, manifest)
  console.log(`nightly run: ${manifest.ok ? 'ok' : 'FAILED'} → ${options.manifest}`)
  if (!manifest.ok) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
