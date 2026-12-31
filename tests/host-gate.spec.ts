import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { checkHostAcceptance, hostAcceptanceVerdict, readReviewDecision, reviewDecisionForHead } from '../scripts/host-gate.mjs'

const gate = { id: 'repo-check', command: 'pnpm check' }
const head = 'reviewed-head'
const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'acceptance-1', ticketId: 'ticket-1', status: 'verified', commit: head, pullRequest: { number: 11 }, gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }],
  ...overrides,
})

it('requires a verified host acceptance for this PR and head covering every active gate', () => {
  expect(hostAcceptanceVerdict([record()], [gate], 11, head, 4)).toMatchObject({ verified: true, acceptanceId: 'acceptance-1' })
  expect(hostAcceptanceVerdict([record({ gates: [{ gateId: 'repo-check', status: 'skipped', command: 'pnpm check' }] })], [gate], 11, head, 4))
    .toMatchObject({ verified: true, acceptanceId: 'acceptance-1' })
  expect(hostAcceptanceVerdict([], [gate], 11, head, 4).verified).toBe(false)
})

it('fails closed on a different PR, a different head, a failed gate, a stale gate command, or a missing active gate', () => {
  expect(hostAcceptanceVerdict([record({ pullRequest: { number: 12 } })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record({ commit: 'old-head' })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record({ status: 'rejected' })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record({ gates: [{ gateId: 'repo-check', status: 'failed', command: 'pnpm check' }] })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record()], [{ id: 'repo-check', command: 'pnpm check --new' }], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record()], [gate, { id: 'extra', command: 'true' }], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record()], [], 11, head, 4).verified).toBe(false)
})

it('accepts only the latest superagent review for the exact head', () => {
  const history = [
    { id: 'r1', head: 'old-head', verdict: 'request_changes', sessionId: 'master', summary: 'Fix it' },
    { id: 'r2', head: 'new-head', verdict: 'request_changes', sessionId: 'master', summary: 'Still missing tests' },
    { id: 'r3', head: 'new-head', verdict: 'approve', sessionId: 'master', summary: 'Now complete' },
  ]
  expect(reviewDecisionForHead(history, 'new-head')).toMatchObject({ verdict: 'approve', reviewId: 'r3' })
  expect(reviewDecisionForHead(history, 'old-head')).toMatchObject({ verdict: 'request_changes', reviewId: 'r1' })
  expect(reviewDecisionForHead(history, 'unknown-head')).toBeUndefined()
  expect(reviewDecisionForHead([...history, { id: 'r4', head: 'new-head', verdict: 'request_changes', sessionId: 'master', summary: 'Regression' }], 'new-head')).toMatchObject({ verdict: 'request_changes' })
})

it('matches a supplied PR number and keeps the latest review among those matching both PR and head', () => {
  const history = [
    { id: 'r1', prNumber: 11, head: 'new-head', verdict: 'approve', sessionId: 'master', summary: 'Approved PR 11' },
    { id: 'r2', prNumber: 12, head: 'new-head', verdict: 'approve', sessionId: 'master', summary: 'Approved PR 12' },
  ]
  expect(reviewDecisionForHead(history, 'new-head', 11)).toMatchObject({ verdict: 'approve', reviewId: 'r1' })
  expect(reviewDecisionForHead(history, 'new-head', 12)).toMatchObject({ verdict: 'approve', reviewId: 'r2' })
  expect(reviewDecisionForHead(history, 'new-head', 13)).toBeUndefined()
  expect(reviewDecisionForHead(history, 'new-head')).toMatchObject({ verdict: 'approve', reviewId: 'r2' })
  const withRegression = [...history, { id: 'r3', prNumber: 11, head: 'new-head', verdict: 'request_changes', sessionId: 'master', summary: 'Regression for PR 11' }]
  expect(reviewDecisionForHead(withRegression, 'new-head', 11)).toMatchObject({ verdict: 'request_changes', reviewId: 'r3' })
  expect(reviewDecisionForHead(withRegression, 'new-head', 12)).toMatchObject({ verdict: 'approve', reviewId: 'r2' })
})

it('readReviewDecision rejects a same-ticket same-head approval recorded for a different PR and accepts the matching PR', () => {
  const directory = mkdtempSync(join(tmpdir(), 'host-gate-'))
  try {
    const dbPath = join(directory, 'orchestrator.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const history = [
      { id: 'r1', ticketId: 'ticket-1', prNumber: 11, head, verdict: 'request_changes', sessionId: 'master', summary: 'Changes for PR 11' },
      { id: 'r2', ticketId: 'ticket-1', prNumber: 12, head, verdict: 'approve', sessionId: 'master', summary: 'Approved PR 12' },
    ]
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('review-record:ticket-1', JSON.stringify(history))
    db.close()
    // PR 11's own latest review is request_changes; the later approval recorded for PR 12 at the same head must not approve it.
    expect(readReviewDecision({ ticketId: 'ticket-1', head, prNumber: 11, dbPath })).toMatchObject({ approved: false, reason: expect.stringContaining('request_changes') })
    expect(readReviewDecision({ ticketId: 'ticket-1', head, prNumber: 12, dbPath })).toMatchObject({ approved: true, reviewId: 'r2', sessionId: 'master' })
    expect(readReviewDecision({ ticketId: 'ticket-1', head, prNumber: 13, dbPath })).toMatchObject({ approved: false, reason: expect.stringContaining('PR #13') })
    // Omitting prNumber keeps the previous latest-for-that-head behavior.
    expect(readReviewDecision({ ticketId: 'ticket-1', head, dbPath })).toMatchObject({ approved: true, reviewId: 'r2' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('readReviewDecision picks the latest review matching the PR and head, ignoring later reviews for another PR', () => {
  const directory = mkdtempSync(join(tmpdir(), 'host-gate-'))
  try {
    const dbPath = join(directory, 'orchestrator.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const history = [
      { id: 'r1', ticketId: 'ticket-1', prNumber: 11, head, verdict: 'approve', sessionId: 'master', summary: 'Approved PR 11' },
      { id: 'r2', ticketId: 'ticket-1', prNumber: 11, head, verdict: 'request_changes', sessionId: 'master', summary: 'Regression in PR 11' },
      { id: 'r3', ticketId: 'ticket-1', prNumber: 12, head, verdict: 'approve', sessionId: 'master', summary: 'Approved PR 12' },
    ]
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('review-record:ticket-1', JSON.stringify(history))
    db.close()
    expect(readReviewDecision({ ticketId: 'ticket-1', head, prNumber: 11, dbPath })).toMatchObject({ approved: false, reason: expect.stringContaining('request_changes') })
    expect(readReviewDecision({ ticketId: 'ticket-1', head, prNumber: 12, dbPath })).toMatchObject({ approved: true, reviewId: 'r3' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('refuses mechanical merge while the followed pull request waits on a prerequisite, conflicts or needs main sync', () => {
  const directory = mkdtempSync(join(tmpdir(), 'host-gate-merge-queue-'))
  try {
    const dbPath = join(directory, 'orchestrator.sqlite'); const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE trigger (id TEXT PRIMARY KEY, value TEXT NOT NULL, at TEXT NOT NULL)')
    const set = (key: string, value: unknown) => db.prepare('INSERT OR REPLACE INTO kv VALUES (?, ?)').run(key, JSON.stringify(value))
    set('environment:pack-revision', 1)
    set('environment:pack-version:1', { revision: 1, rules: [], gates: [{ id: 'repo-check', name: 'Repo', command: 'pnpm check', timeoutSeconds: 60 }] })
    set('environment:acceptance:ticket-1', [record({ ticketId: 'ticket-1', pullRequest: { number: 11 }, commit: head })])
    const saveTicket = (merge: unknown) => db.prepare('INSERT OR REPLACE INTO ticket VALUES (?, ?)').run('ticket-1', JSON.stringify({
      id: 'ticket-1', origin: { triggerId: 'trigger-pr-11' }, follows: [{ thread: 'github:11', own: true, merge }] }))
    saveTicket({ observedAt: '2026-12-31T00:00:00Z', dependsOn: [{ thread: 'github:88' }] })
    expect(checkHostAcceptance({ prNumber: 11, head, dbPath })).toMatchObject({ verified: false, reason: expect.stringContaining('waits for prerequisite') })
    saveTicket({ observedAt: '2026-12-31T00:00:00Z', conflict: true, mergeableState: 'dirty' })
    expect(checkHostAcceptance({ prNumber: 11, head, dbPath })).toMatchObject({ verified: false, reason: expect.stringContaining('conflicts with its base') })
    saveTicket({ observedAt: '2026-12-31T00:00:00Z', dependsOn: [{ thread: 'github:88', resolved: { at: '2026-12-31T00:00:00Z', outcome: 'merged' } }],
      sync: { reason: 'dependency-merged', at: '2026-12-31T00:00:00Z' } })
    expect(checkHostAcceptance({ prNumber: 11, head, dbPath })).toMatchObject({ verified: false, reason: expect.stringContaining('synchronize with the latest main') })
    saveTicket({ observedAt: '2026-12-31T00:00:00Z', dependsOn: [{ thread: 'github:88', resolved: { at: '2026-12-31T00:00:00Z', outcome: 'merged' } }] })
    expect(checkHostAcceptance({ prNumber: 11, head, dbPath })).toMatchObject({ verified: true, ticketId: 'ticket-1' })
    db.close()
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

it('marks a verified acceptance as a source PR from the ticket origin trigger', () => {
  const directory = mkdtempSync(join(tmpdir(), 'host-gate-source-'))
  try {
    const dbPath = join(directory, 'orchestrator.sqlite'); const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE trigger (id TEXT PRIMARY KEY, value TEXT NOT NULL, at TEXT NOT NULL)')
    const set = (key: string, value: unknown) => db.prepare('INSERT INTO kv VALUES (?, ?)').run(key, JSON.stringify(value))
    set('environment:pack-revision', 1)
    set('environment:pack-version:1', { revision: 1, rules: [], gates: [{ id: 'repo-check', name: 'Repo', command: 'pnpm check', timeoutSeconds: 60 }] })
    set('environment:acceptance:ticket-1', [record({ ticketId: 'ticket-1', pullRequest: { number: 11 }, commit: head })])
    db.prepare('INSERT INTO ticket VALUES (?, ?)').run('ticket-1', JSON.stringify({ id: 'ticket-1', origin: { triggerId: 'trigger-pr-11' } }))
    db.prepare('INSERT INTO trigger VALUES (?, ?, ?)').run('trigger-pr-11', JSON.stringify({ id: 'trigger-pr-11', source: 'github', meta: { isPr: true, number: 11 } }), head)
    db.close()
    expect(checkHostAcceptance({ prNumber: 11, head, dbPath })).toMatchObject({ verified: true, sourcePr: true, ticketId: 'ticket-1' })
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
