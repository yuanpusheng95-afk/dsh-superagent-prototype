#!/usr/bin/env node
// Applies the repo-managed Coding Lane deployment assets to the local live state and merge wrapper.
// It never bypasses Environment Pack governance: a gate mismatch is reported and fails unless the pack is already active.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'

const check = process.argv.includes('--check')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const assets = join(root, 'deployments', 'superagent-prototype-coding-lane')
const dbPath = process.env.SUPERAGENT_STATE_DB || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite')
const desired = JSON.parse(readFileSync(join(assets, 'prompt-config.json'), 'utf8'))
const packManifest = JSON.parse(readFileSync(join(assets, 'environment-pack.json'), 'utf8'))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

if (!existsSync(dbPath)) {
  console.error(`install-coding-lane: state database not found: ${dbPath}`)
  process.exit(1)
}
const db = new DatabaseSync(dbPath)
let failure = false
try {
  const revisionRow = db.prepare("SELECT value FROM kv WHERE key = 'prompt-revision'").get()
  if (!revisionRow) throw new Error('prompt-revision is missing')
  const revision = Number(revisionRow.value)
  const current = JSON.parse(db.prepare('SELECT value FROM kv WHERE key = ?').get(`prompt-version:${revision}`).value)
  if (!same(current.config, desired)) {
    const next = { revision: revision + 1, previousRevision: revision, savedAt: new Date().toISOString(), source: 'bootstrap', config: desired }
    if (check) console.log(`prompt: would save revision ${next.revision} from ${revision}`)
    else {
      db.exec('BEGIN IMMEDIATE')
      db.prepare('INSERT OR REPLACE INTO kv(key, value) VALUES (?, ?)').run(`prompt-version:${next.revision}`, JSON.stringify(next))
      db.prepare("INSERT INTO kv(key, value) VALUES ('prompt-revision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(next.revision))
      db.exec('COMMIT')
      console.log(`prompt: saved revision ${next.revision} (was ${revision})`)
    }
  } else console.log(`prompt: revision ${revision} already matches the deployment config`)

  const packRevision = Number(db.prepare("SELECT value FROM kv WHERE key = 'environment:pack-revision'").get()?.value)
  const pack = Number.isFinite(packRevision) ? JSON.parse(db.prepare('SELECT value FROM kv WHERE key = ?').get(`environment:pack-version:${packRevision}`).value) : undefined
  if (!pack || !same(pack.gates, packManifest.gates) || !same(pack.rules, packManifest.rules)) {
    failure = true
    console.error(`environment-pack: active pack r${packRevision ?? '?'} does not match ${join(assets, 'environment-pack.json')}; create the required gate/rule candidates, replay or review them, approve them, then rerun this check`)
  } else console.log(`environment-pack: active r${packRevision} matches repo-managed gates and rules`)
} catch (error) {
  failure = true
  console.error(`install-coding-lane: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  db.close()
}

const planPath = join(assets, 'verification-plan.json')
try {
  const plan = JSON.parse(readFileSync(planPath, 'utf8'))
  if (plan.version !== 1 || !Array.isArray(plan.layers) || plan.layers.length === 0) throw new Error('expected version 1 with a non-empty layers array')
  const ids = new Set()
  for (const layer of plan.layers) {
    if (!layer || typeof layer.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(layer.id)) throw new Error(`invalid layer id: ${String(layer?.id)}`)
    if (ids.has(layer.id)) throw new Error(`duplicate layer id: ${layer.id}`)
    ids.add(layer.id)
    if (layer.kind === 'host-command' && layer.status === 'active' && !layer.gateId) throw new Error(`active host-command layer ${layer.id} needs a gateId`)
    if (layer.status === 'active' && layer.gateId && !packManifest.gates.some(gate => gate.id === layer.gateId)) throw new Error(`active layer ${layer.id} references unknown Environment Pack gate: ${layer.gateId}`)
    if (layer.kind !== 'host-command' && layer.kind !== 'manual-evidence' && !layer.recipe) throw new Error(`layer ${layer.id} needs a recipe`)
  }
  const activeGateIds = plan.layers.filter(layer => layer.status === 'active' && layer.gateId).map(layer => layer.gateId)
  for (const gate of packManifest.gates) if (!activeGateIds.includes(gate.id)) throw new Error(`Environment Pack gate ${gate.id} is not mapped to an active verification layer`)
  const planned = plan.layers.filter(layer => layer.status === 'planned').map(layer => layer.id)
  console.log(`verification-plan: v${plan.version} maps all ${activeGateIds.length} active gate(s); planned layers: ${planned.join(', ') || 'none'}`)
} catch (error) {
  failure = true
  console.error(`verification-plan: ${error instanceof Error ? error.message : String(error)}`)
}

const wrapper = join(homedir(), '.local', 'bin', 'gh-merge')
const content = `#!/bin/sh\n# Repo-managed superagent mechanical merge wrapper.\nexec /usr/local/bin/node "${join(root, 'scripts', 'gh-merge.mjs')}" "$@"\n`
if (existsSync(wrapper) && readFileSync(wrapper, 'utf8') === content) console.log(`wrapper: ${wrapper} already matches`)
else if (check) console.log(`wrapper: would write ${wrapper}`)
else {
  mkdirSync(dirname(wrapper), { recursive: true })
  writeFileSync(wrapper, content, { mode: 0o755 })
  chmodSync(wrapper, 0o755)
  console.log(`wrapper: wrote ${wrapper}`)
}

if (process.argv.includes('--check-remote')) {
  const repoIndex = process.argv.indexOf('--repo')
  const repo = (repoIndex >= 0 ? process.argv[repoIndex + 1] : undefined) || process.env.SUPERAGENT_REPOSITORY
  if (!repo) {
    failure = true
    console.error('branch-protection: --check-remote needs --repo owner/name or SUPERAGENT_REPOSITORY')
  } else {
    try {
      const wanted = JSON.parse(readFileSync(join(assets, 'branch-protection.json'), 'utf8'))
      const gh = process.env.GH_BIN || '/usr/local/bin/gh'
      const owner = repo.split('/')[0]
      const token = execFileSync(gh, ['auth', 'token', '--hostname', 'github.com', '--user', owner], {
        env: { ...process.env, GH_CONFIG_DIR: process.env.CODING_LANE_GH_CONFIG || join(homedir(), '.config', 'gh') }, encoding: 'utf8',
      }).trim()
      const response = await fetch(`https://api.github.com/repos/${repo}/branches/main/protection`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
      })
      if (!response.ok) throw new Error(`GET branch protection: HTTP ${response.status}`)
      const protection = await response.json()
      const expected = {
        enforce_admins: wanted.enforce_admins === true,
        required_approving_review_count: wanted.required_pull_request_reviews?.required_approving_review_count ?? 0,
        dismiss_stale_reviews: wanted.required_pull_request_reviews?.dismiss_stale_reviews === true,
        require_last_push_approval: wanted.required_pull_request_reviews?.require_last_push_approval === true,
        contexts: [...(wanted.required_status_checks?.contexts ?? [])].sort(),
        strict: wanted.required_status_checks?.strict === true,
        allow_force_pushes: wanted.allow_force_pushes === true,
        allow_deletions: wanted.allow_deletions === true,
      }
      const actual = {
        enforce_admins: protection.enforce_admins?.enabled === true,
        required_approving_review_count: protection.required_pull_request_reviews?.required_approving_review_count ?? 0,
        dismiss_stale_reviews: protection.required_pull_request_reviews?.dismiss_stale_reviews === true,
        require_last_push_approval: protection.required_pull_request_reviews?.require_last_push_approval === true,
        contexts: [...(protection.required_status_checks?.contexts ?? [])].sort(),
        strict: protection.required_status_checks?.strict === true,
        allow_force_pushes: protection.allow_force_pushes?.enabled === true,
        allow_deletions: protection.allow_deletions?.enabled === true,
      }
      if (!same(expected, actual)) {
        failure = true
        console.error(`branch-protection: live main protection differs from ${join(assets, 'branch-protection.json')}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`)
      } else console.log(`branch-protection: live ${repo} main protection matches repo-managed manifest`)
    } catch (error) {
      failure = true
      console.error(`branch-protection: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
if (failure) process.exitCode = 1
