#!/usr/bin/env node
// First-stage nightly review: collect the day's merged PRs with their host-gate and superagent-review evidence and
// highlight rework signals for human/agent follow-up. It is read-only and never changes rules or approvals.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ghBin = () => process.env.GH_BIN || '/usr/local/bin/gh'
export const DEFAULT_NIGHTLY_CUTOVER = '2026-12-22T10:09:00.000Z'

function parseEvidence(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const rows = db.prepare("SELECT key, value FROM kv WHERE key LIKE 'review-record:%' OR key LIKE 'environment:acceptance:%' OR key LIKE 'tester-record:%'").all()
    const reviews = [], acceptances = [], testers = []
    for (const row of rows) {
      let value
      try { value = JSON.parse(row.value) } catch { continue }
      if (row.key.startsWith('review-record:')) {
        for (const review of Array.isArray(value) ? value : []) reviews.push({ ...review, ticketId: review.ticketId ?? row.key.slice('review-record:'.length) })
      } else if (row.key.startsWith('environment:acceptance:')) {
        for (const acceptance of Array.isArray(value) ? value : []) acceptances.push(acceptance)
      } else if (row.key.startsWith('tester-record:')) {
        for (const tester of Array.isArray(value) ? value : []) testers.push({ ...tester, ticketId: tester.ticketId ?? row.key.slice('tester-record:'.length) })
      }
    }
    return { reviews, acceptances, testers }
  } finally { db.close() }
}

/** Pure report builder so the nightly digest can be tested without GitHub or SQLite. */
export function buildNightlyReport({ repo, since, until, cutover, merged, reviews, acceptances, testers = [] }) {
  const inWindow = merged.filter(pr => pr.merged_at && pr.merged_at >= since && pr.merged_at <= until && (!cutover || pr.merged_at >= cutover))
    .sort((a, b) => String(a.merged_at).localeCompare(String(b.merged_at)))
  const lines = [`# Nightly review — ${repo}`, '', `Window: ${since} → ${until}`, ...(cutover ? [`Legacy cutover: ${cutover} (earlier merges are outside this digest)`] : []), `Merged PRs: ${inWindow.length}`, '']
  const signals = []
  if (!inWindow.length) lines.push('No merged pull requests in this window.', '')
  else {
    lines.push('## Merged work', '', '| PR | Title | Head | Host gates | Superagent review |', '| --- | --- | --- | --- | --- |')
    for (const pr of inWindow) {
      const prReviews = reviews.filter(review => review.prNumber === pr.number).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      const requests = prReviews.filter(review => review.verdict === 'request_changes')
      const approvals = prReviews.filter(review => review.verdict === 'approve')
      const accepted = acceptances.filter(item => item.pullRequest?.number === pr.number)
      const verified = accepted.some(item => item.status === 'verified' && item.commit === pr.head?.sha)
      const gateIds = accepted.find(item => item.status === 'verified')?.gates?.map(gate => gate.gateId).filter(Boolean) ?? []
      lines.push(`| #${pr.number} | ${String(pr.title ?? '').replaceAll('|', '\\|')} | \`${String(pr.head?.sha ?? '').slice(0, 12)}\` | ${verified ? `verified: ${gateIds.join(', ') || 'none'}` : 'MISSING'} | ${approvals.length ? `approve${requests.length ? ` after ${requests.length} request_changes` : ''}` : 'MISSING'} |`)
      if (!verified) signals.push(`PR #${pr.number} merged without a verified host acceptance for its final head.`)
      if (!approvals.length) signals.push(`PR #${pr.number} merged without an approved superagent review in local state.`)
      if (requests.length) signals.push(`PR #${pr.number} needed ${requests.length} request_changes round(s) before approval: ${requests.map(item => String(item.summary ?? '').replaceAll('\n', ' ').slice(0, 180)).join(' / ')}`)
      const rejected = accepted.filter(item => item.status === 'rejected')
      if (rejected.length) signals.push(`PR #${pr.number} had ${rejected.length} rejected ready claim(s): ${rejected.map(item => `${item.reason ?? 'unknown'}${item.message ? ` — ${String(item.message).replaceAll('\n', ' ').slice(0, 120)}` : ''}`).join('; ')}`)
      const ticketIds = new Set(accepted.map(item => item.ticketId).filter(Boolean))
      for (const tester of testers.filter(item => ticketIds.has(item.ticketId) && item.verdict !== 'pass')) {
        const details = [tester.summary, ...(Array.isArray(tester.failures) ? tester.failures : [])]
          .filter(value => typeof value === 'string' && value.trim()).join(' — ').replaceAll('\n', ' ').slice(0, 320)
        signals.push(`PR #${pr.number} acceptance tester at ${String(tester.head ?? 'unknown').slice(0, 12)} reported ${String(tester.verdict ?? 'unknown')}${details ? `: ${details}` : ''}`)
      }
    }
    lines.push('')
  }
  const filesByPr = new Map(inWindow.map(pr => [pr.number, new Set((pr.files ?? []).map(file => file.filename))]))
  for (let i = 0; i < inWindow.length; i++) for (let j = i + 1; j < inWindow.length; j++) {
    // Docs/test overlaps are routine; a follow-up signal is useful only for production code or automation files.
    const shared = [...(filesByPr.get(inWindow[i].number) ?? [])]
      .filter(file => /^(?:src|scripts)\//.test(file) && filesByPr.get(inWindow[j].number)?.has(file))
    if (shared.length) signals.push(`Possible follow-up: PR #${inWindow[i].number} and PR #${inWindow[j].number} both touched ${shared.slice(0, 5).join(', ')}${shared.length > 5 ? ` and ${shared.length - 5} more` : ''}.`)
  }
  lines.push('## Rework and thin-evidence signals', '')
  if (signals.length) for (const signal of signals) lines.push(`- ${signal}`)
  else lines.push('No review, gate or follow-up signals detected from the available evidence.')
  lines.push('', '_Stage 1 digest only: no rule was created or approved. Review these signals before proposing rule candidates; gates are replayed and rules still require operator approval._', '')
  return { markdown: lines.join('\n'), merged: inWindow.length, signals }
}

async function main() {
  const args = process.argv.slice(2)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const now = option('--until') ?? new Date().toISOString()
  const untilMs = Date.parse(now)
  if (!Number.isFinite(untilMs)) throw new Error('--until must be an ISO timestamp')
  const since = option('--since') ?? new Date(untilMs - 24 * 60 * 60 * 1000).toISOString()
  if (!Number.isFinite(Date.parse(since))) throw new Error('--since must be an ISO timestamp')
  const repo = option('--repo') || process.env.SUPERAGENT_REPOSITORY
  if (!repo) throw new Error('--repo owner/name (or SUPERAGENT_REPOSITORY) is required')
  const dbPath = option('--db') || process.env.SUPERAGENT_STATE_DB || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite')
  if (!existsSync(dbPath)) throw new Error(`state database not found: ${dbPath}`)
  const owner = repo.split('/')[0]
  const token = process.env.GH_TOKEN || execFileSync(ghBin(), ['auth', 'token', '--hostname', 'github.com', '--user', owner], {
    env: { ...process.env, GH_CONFIG_DIR: process.env.CODING_LANE_GH_CONFIG || join(homedir(), '.config', 'gh') }, encoding: 'utf8',
  }).trim()
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }
  const closed = []
  for (let page = 1; page <= 5; page++) {
    const response = await fetch(`https://api.github.com/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`, { headers })
    if (!response.ok) throw new Error(`GET pulls: HTTP ${response.status}`)
    const batch = await response.json()
    closed.push(...batch)
    if (batch.length < 100 || batch.some(pr => pr.updated_at < since)) break
  }
  const merged = []
  for (const pr of closed.filter(item => item.merged_at && item.merged_at >= since && item.merged_at <= now)) {
    const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${pr.number}/files?per_page=100`, { headers })
    const files = response.ok ? await response.json() : []
    merged.push({ ...pr, files: Array.isArray(files) ? files : [] })
  }
  const { reviews, acceptances, testers } = parseEvidence(dbPath)
  const cutover = option('--cutover') ?? DEFAULT_NIGHTLY_CUTOVER
  if (!Number.isFinite(Date.parse(cutover))) throw new Error('--cutover must be an ISO timestamp')
  const report = buildNightlyReport({ repo, since, until: now, cutover, merged, reviews, acceptances, testers })
  const out = option('--out') || join(dirname(dbPath), 'nightly', `nightly-${now.slice(0, 10)}.md`)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, report.markdown)
  console.log(`nightly review: ${report.merged} merged PR(s), ${report.signals.length} signal(s) → ${out}`)
  for (const signal of report.signals) console.log(`- ${signal}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
