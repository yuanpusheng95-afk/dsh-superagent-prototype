import { expect, it } from 'vitest'
import { buildNightlyReport } from '../scripts/nightly-review.mjs'

const base = { repo: 'acme/widgets', since: '2026-12-21T00:00:00Z', until: '2026-12-22T00:00:00Z' }
const merged = [{ number: 3, title: 'Fix retry', merged_at: '2026-12-21T10:00:00Z', head: { sha: 'a'.repeat(40) }, files: [{ filename: 'src/retry.ts' }] },
  { number: 4, title: 'Follow-up', merged_at: '2026-12-21T12:00:00Z', head: { sha: 'b'.repeat(40) }, files: [{ filename: 'src/retry.ts' }, { filename: 'docs/retry.md' }] }]

it('summarises merged work and flags review loops, rejected ready claims and shared files', () => {
  const report = buildNightlyReport({ ...base, merged,
    reviews: [{ prNumber: 3, verdict: 'request_changes', summary: 'Missing test', createdAt: '2026-12-21T09:00:00Z' },
      { prNumber: 3, verdict: 'approve', summary: 'Now covered', createdAt: '2026-12-21T09:20:00Z' },
      { prNumber: 4, verdict: 'approve', summary: 'Fine', createdAt: '2026-12-21T11:00:00Z' }],
    acceptances: [{ pullRequest: { number: 3 }, status: 'rejected', reason: 'gates-failed', message: 'red-check failed' },
      { pullRequest: { number: 3 }, status: 'verified', commit: 'a'.repeat(40), gates: [{ gateId: 'repo-check' }, { gateId: 'red-check' }] },
      { pullRequest: { number: 4 }, status: 'verified', commit: 'b'.repeat(40), gates: [{ gateId: 'repo-check' }] }] })
  expect(report.merged).toBe(2)
  expect(report.signals).toEqual(expect.arrayContaining([
    expect.stringContaining('needed 1 request_changes round'),
    expect.stringContaining('1 rejected ready claim'),
    expect.stringContaining('PR #3 and PR #4 both touched src/retry.ts'),
  ]))
  expect(report.markdown).toContain('verified: repo-check, red-check')
  expect(report.markdown).toContain('approve after 1 request_changes')
})

it('flags missing approval/host evidence and reports when there is nothing to review', () => {
  const report = buildNightlyReport({ ...base, merged: [merged[0]!], reviews: [], acceptances: [] })
  expect(report.signals).toEqual(expect.arrayContaining([expect.stringContaining('without a verified host acceptance'), expect.stringContaining('without an approved superagent review')]))
  expect(buildNightlyReport({ ...base, merged: [], reviews: [], acceptances: [] }).markdown).toContain('No merged pull requests')
})

it('excludes legacy merges before the configured cutover', () => {
  const report = buildNightlyReport({ ...base, cutover: '2026-12-21T11:00:00Z', merged, reviews: [], acceptances: [] })
  expect(report.merged).toBe(1)
  expect(report.markdown).toContain('Legacy cutover: 2026-12-21T11:00:00Z')
  expect(report.signals).toEqual(expect.arrayContaining([expect.stringContaining('PR #4')]))
})

it('includes failed acceptance-tester details so reflection can distinguish tester defects from environment blockers', () => {
  const report = buildNightlyReport({ ...base, merged: [merged[0]!], reviews: [], acceptances: [
    { pullRequest: { number: 3 }, ticketId: 'ticket-3', status: 'verified', commit: 'a'.repeat(40), gates: [{ gateId: 'repo-check' }] },
  ] as never, testers: [
    { ticketId: 'ticket-3', head: 'c'.repeat(40), verdict: 'fail', summary: 'Tester evidence write failed', failures: ['EPERM writing ~/.dsh/state'] },
    { ticketId: 'ticket-3', head: 'a'.repeat(40), verdict: 'pass', summary: 'Verified', failures: [] },
  ] })
  expect(report.signals).toEqual(expect.arrayContaining([expect.stringContaining(`acceptance tester at ${'c'.repeat(12)} reported fail: Tester evidence write failed — EPERM writing ~/.dsh/state`)]))
  expect(report.signals.join('\n')).not.toContain('reported pass')
})
