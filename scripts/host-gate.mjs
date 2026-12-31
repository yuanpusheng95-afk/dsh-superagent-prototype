#!/usr/bin/env node
// Reads the live Coding Environment Pack evidence written by the host. The merge CLI refuses to merge until the host
// verified the exact reviewed PR head against every gate in the active pack revision.
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const defaultStateDb = () => process.env.GH_MERGE_STATE_DB
  || join(process.env.HOME || '/Users/zzsy', '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite')

/** Pure evidence check over acceptance records; the latest matching verified record must cover every active gate. */
export function hostAcceptanceVerdict(records, activeGates, prNumber, head, revision) {
  if (!Array.isArray(activeGates) || activeGates.length === 0) {
    return { verified: false, reason: `active Environment Pack r${revision ?? '?'} defines no gates; host verification is impossible` }
  }
  const matching = records.filter(record => record?.status === 'verified' && record.commit === head && record.pullRequest?.number === prNumber)
  if (!matching.length) return { verified: false, reason: `no verified host acceptance for PR #${prNumber} at ${head}` }
  const record = matching.find(candidate => Array.isArray(candidate.gates) && candidate.gates.length === activeGates.length
    && activeGates.every(gate => candidate.gates.some(evidence => evidence.gateId === gate.id
      && (evidence.status === 'passed' || evidence.status === 'skipped') && evidence.command === gate.command)))
  if (!record) return { verified: false, reason: `verified host acceptances for PR #${prNumber} at ${head} do not cover all gates in active Environment Pack r${revision}` }
  return { verified: true, acceptanceId: record.id, ticketId: record.ticketId }
}

/** Read the live sqlite state (read-only) and check whether the host accepted this PR head under the active pack. */
export function checkHostAcceptance({ prNumber, head, dbPath = defaultStateDb() }) {
  let db
  try {
    if (!existsSync(dbPath)) return { verified: false, reason: `orchestrator state database not found at ${dbPath}` }
    db = new DatabaseSync(dbPath, { readOnly: true })
    const revisionRow = db.prepare("SELECT value FROM kv WHERE key = 'environment:pack-revision'").get()
    const revision = revisionRow ? Number(revisionRow.value) : undefined
    const packRow = revision === undefined ? undefined : db.prepare('SELECT value FROM kv WHERE key = ?').get(`environment:pack-version:${revision}`)
    if (!packRow) return { verified: false, reason: `active Environment Pack revision is missing (revision ${revision ?? 'unknown'})` }
    const pack = JSON.parse(packRow.value)
    const rows = db.prepare("SELECT value FROM kv WHERE key LIKE 'environment:acceptance:%'").all()
    const records = rows.flatMap(row => { try { const parsed = JSON.parse(row.value); return Array.isArray(parsed) ? parsed : [] } catch { return [] } })
    const verdict = hostAcceptanceVerdict(records, pack.gates, prNumber, head, revision)
    if (!verdict.verified) return { ...verdict, revision }
    const ticketRow = db.prepare('SELECT value FROM ticket WHERE id = ?').get(verdict.ticketId)
    let directory
    let sourceIssue
    let sourcePr = false
    let merge
    if (ticketRow) {
      try {
        const ticket = JSON.parse(ticketRow.value)
        directory = ticket.execution?.directory
        const follows = Array.isArray(ticket.follows) ? ticket.follows : []
        const active = follows.filter(item => !item?.closed).at(-1) ?? follows.at(-1)
        merge = active?.merge
        for (const channel of ticket.channels ?? []) {
          if (channel?.source !== 'github') continue
          const match = /\/issues\/(\d+)(?:$|[?#])/.exec(channel?.address?.url ?? '')
          if (match) { sourceIssue = Number(match[1]); break }
        }
        const triggerId = ticket.origin?.triggerId
        const triggerRow = triggerId ? db.prepare('SELECT value FROM trigger WHERE id = ?').get(triggerId) : undefined
        const trigger = triggerRow ? JSON.parse(triggerRow.value) : undefined
        if (trigger?.source === 'github' && trigger.meta?.isPr === true && trigger.meta?.number === prNumber) sourcePr = true
      } catch {}
    }
    const waiting = Array.isArray(merge?.dependsOn) ? merge.dependsOn.filter(item => !item?.resolved) : []
    if (waiting.length) {
      return { verified: false, revision, reason: `PR #${prNumber} waits for prerequisite pull request(s) ${waiting.map(item => String(item.thread ?? '').replace(/^github:/, '#')).join(', ')} to merge before merge` }
    }
    if (merge?.conflict) return { verified: false, revision, reason: `PR #${prNumber} conflicts with its base branch; the Worker must rebase before merge` }
    if (merge?.sync) return { verified: false, revision, reason: `PR #${prNumber} must synchronize with the latest main before merge` }
    return { ...verdict, revision, ...(directory ? { directory } : {}), ...(sourceIssue ? { sourceIssue } : {}), ...(sourcePr ? { sourcePr: true } : {}) }
  } catch (error) {
    return { verified: false, reason: `could not read host acceptance evidence: ${error instanceof Error ? error.message : String(error)}` }
  } finally {
    try { db?.close() } catch {}
  }
}
/** The latest superagent review recorded for a ticket at an exact head, optionally bound to that review's PR number. */
export function reviewDecisionForHead(history, head, prNumber) {
  const matching = Array.isArray(history)
    ? history.filter(item => item?.head === head && (prNumber === undefined || item?.prNumber === prNumber))
    : []
  const latest = matching.at(-1)
  return latest ? { verdict: latest.verdict, reviewId: latest.id, sessionId: latest.sessionId, summary: latest.summary } : undefined
}
export function readReviewDecision({ ticketId, head, prNumber, dbPath = defaultStateDb() }) {
  let db
  try {
    if (!existsSync(dbPath)) return { approved: false, reason: `orchestrator state database not found at ${dbPath}` }
    db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(`review-record:${ticketId}`)
    const history = row ? JSON.parse(row.value) : []
    const decision = reviewDecisionForHead(history, head, prNumber)
    const forPr = prNumber === undefined ? '' : ` for PR #${prNumber}`
    if (!decision) return { approved: false, reason: `no superagent review recorded for ticket ${ticketId}${forPr} at ${head}` }
    if (decision.verdict !== 'approve') return { approved: false, reason: `latest superagent review${forPr} for ${head} is ${decision.verdict}` }
    return { approved: true, reviewId: decision.reviewId, sessionId: decision.sessionId }
  } catch (error) {
    return { approved: false, reason: `could not read superagent review evidence: ${error instanceof Error ? error.message : String(error)}` }
  } finally {
    try { db?.close() } catch {}
  }
}
