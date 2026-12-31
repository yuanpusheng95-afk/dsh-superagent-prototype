#!/usr/bin/env node
// Read-only operator verification of post-merge desktop release acceptance written by the running host.
// It never runs Computer Use or accepts self-written evidence: the deployed runtime records the result after
// validating the actual cua_run_code Session, screenshot content, AX markers and restoration. This command
// verifies that the checked-out commit is merged into main and that the host state records its acceptance.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function git(workdir, args) {
  return spawnSync('git', ['-C', workdir, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

export function defaultStateDb() {
  return process.env.SUPERAGENT_STATE_DB || process.env.GH_MERGE_STATE_DB
    || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite')
}

export function parseDesktopReleaseArgs(args) {
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  return { workdir: resolve(option('--workdir') || ROOT), head: option('--head') || 'HEAD', stateDb: option('--state-db') || defaultStateDb() }
}

/** Read the host-owned release acceptance state for one deployed commit from the SQLite kv store. */
export function readHostReleaseState(stateDb, head) {
  if (!existsSync(stateDb)) return { error: `host state database not found: ${stateDb}` }
  let db
  try {
    db = new DatabaseSync(stateDb, { readOnly: true })
    const get = key => { const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key); return row ? JSON.parse(row.value) : undefined }
    const records = get(`release:acceptance:${head}`)
    return { deployed: get('release:deployed'), accepted: get('release:accepted'), pending: get('release:pending'),
      latest: Array.isArray(records) ? records.at(-1) : undefined }
  } catch (error) {
    return { error: `could not read host release state: ${error instanceof Error ? error.message : String(error)}` }
  } finally {
    try { db?.close() } catch {}
  }
}

/** Pure verdict over an already-merged checkout and the host-persisted release acceptance state. */
export function releaseAcceptanceVerdict(state, { head, mergedIntoMain }) {
  if (!mergedIntoMain) return { ok: false, status: 'failed', error: `${head} is not merged into main; desktop release acceptance only applies to deployed main` }
  if (state.error) return { ok: false, status: 'failed', error: state.error }
  if (!state.deployed || state.deployed.commit !== head || state.deployed.mergedIntoMain !== true) {
    return { ok: false, status: 'failed', error: `host has not recorded ${head} as the deployed merged-main commit; deploy main and start the host first` }
  }
  const record = state.latest
  if (record?.status === 'failed') return { ok: false, status: 'failed', error: `host-recorded desktop release acceptance failed for ${head}: ${record.error ?? record.summary ?? 'unknown failure'}` }
  if (state.accepted?.commit !== head) {
    return { ok: false, status: 'failed', error: `host has not accepted the deployed main revision ${head} yet; the deployed runtime runs release acceptance automatically on start or nightly` }
  }
  if (!record) return { ok: false, status: 'failed', error: `no host-recorded desktop release acceptance exists for deployed main ${head}` }
  if (record.status === 'skipped') return { ok: true, status: 'skipped', reason: record.reason ?? 'desktop-smoke is not selected for this deployed change set', record }
  if (record.status === 'passed') {
    if (record.required !== true || record.runner !== 'cua' || typeof record.sessionId !== 'string' || !record.sessionId
      || !(Number(record.cuaCalls) > 0) || typeof record.evidencePath !== 'string' || typeof record.screenshot !== 'string') {
      return { ok: false, status: 'failed', error: `host acceptance record for ${head} lacks trusted Computer Use session evidence (sessionId, cuaCalls, runner, artifacts)` }
    }
    return { ok: true, status: 'passed', record }
  }
  return { ok: false, status: 'failed', error: `unexpected host release acceptance status: ${String(record.status)}` }
}

function main() {
  const args = parseDesktopReleaseArgs(process.argv.slice(2))
  const headResult = git(args.workdir, ['rev-parse', '--verify', `${args.head}^{commit}`])
  const head = headResult.stdout.trim()
  if (headResult.status !== 0 || !/^[0-9a-f]{40}$/.test(head)) throw new Error(`desktop release acceptance could not resolve --head ${args.head}: ${(headResult.stderr || headResult.stdout || '').trim()}`)
  const checkout = git(args.workdir, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim()
  if (checkout !== head) throw new Error(`desktop release acceptance requires the deployed checkout at ${head}; ${args.workdir} is at ${checkout || 'unknown'}`)
  const dirty = git(args.workdir, ['status', '--porcelain', '--untracked-files=normal']).stdout.split('\n').map(line => line.trim()).filter(Boolean)
  if (dirty.length) throw new Error(`desktop release acceptance requires a clean deployed checkout at ${head}; dirty: ${dirty.slice(0, 5).join(', ')}`)
  let mainSha
  for (const ref of ['refs/remotes/origin/main', 'refs/heads/main', 'main']) {
    const resolved = git(args.workdir, ['rev-parse', '--verify', `${ref}^{commit}`])
    if (resolved.status === 0 && /^[0-9a-f]{40}$/.test(resolved.stdout.trim())) { mainSha = resolved.stdout.trim(); break }
  }
  if (!mainSha) throw new Error('desktop release acceptance could not resolve main (refs/remotes/origin/main or refs/heads/main)')
  const ancestor = git(args.workdir, ['merge-base', '--is-ancestor', head, mainSha])
  if (ancestor.status !== 0 && ancestor.status !== 1) throw new Error(`desktop release acceptance could not compare ${head} with main ${mainSha}: ${(ancestor.stderr || ancestor.stdout || '').trim()}`)
  const state = readHostReleaseState(args.stateDb, head)
  const verdict = releaseAcceptanceVerdict(state, { head, mergedIntoMain: ancestor.status === 0 })
  if (!verdict.ok) {
    console.error(`desktop release acceptance FAILED for ${head}: ${verdict.error}`)
    console.error('Fix the deployed revision and redeploy, or roll back to the last accepted release before accepting it.')
    process.exitCode = 1
    return
  }
  if (verdict.status === 'skipped') {
    console.log(`desktop release acceptance skipped: ${verdict.reason}`)
    console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason: verdict.reason })}`)
    return
  }
  const record = verdict.record
  console.log(`desktop release acceptance passed for deployed main ${head}`)
  console.log(`session: ${record.sessionId}; cua_run_code calls: ${record.cuaCalls}; screenshot: ${record.screenshot}; evidence: ${record.evidencePath}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
