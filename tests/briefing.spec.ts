/** Briefing runtime health and effectiveness: persisted problems with routes back to their records, and recent quality-loop counts. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { overview } from '../src/app/views/overview.ts'
import type { AcceptanceEvidence, GateEvidence } from '../src/environment/model.ts'
import { KV } from '../src/kv.ts'
import { SettingsSchema } from '../src/policy.ts'
import { appendReview, newReview } from '../src/reviews.ts'
import { appendTesterEvidence } from '../src/app/tester.ts'
import { feishuKind } from '../src/sources/feishu.ts'
import { githubKind } from '../src/sources/github.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import type { ChannelRef, Ticket } from '../src/core/index.ts'
import { startRuntime } from './fixtures/host.ts'

let directory: string
let store: Store
const DAY = 86_400_000, HOUR = 3_600_000
const LOAD = { running: 0, queued: 0 }
const links = (_channel: ChannelRef) => ({ url: '', label: { zh: '', en: '' } })
const ago = (now: number, ms: number) => new Date(now - ms).toISOString()
const mandate = { strength: 'explicit' as const, policyVersion: 'v1', basis: { via: 'listed' as const },
  actor: { source: 'feishu', id: 'ou_alice' }, scope: '' }
const ticket = (id: string, fields: Partial<Ticket> = {}): Ticket => ({
  id, title: `Title ${id}`, decisionId: `d-${id}`, channels: [], undelivered: [], createdAt: ago(Date.now(), 2 * DAY),
  updatedAt: ago(Date.now(), HOUR), mandate, origin: { triggerId: `e-${id}`, triggerIds: [`e-${id}`] }, assignments: [], inputs: [], ...fields,
})
const gate = (gateId: string, status: GateEvidence['status']): GateEvidence => ({
  gateId, name: gateId, command: 'pnpm test', status, exitCode: status === 'passed' || status === 'skipped' ? 0 : 1,
  ...(status === 'skipped' ? { skipReason: 'not selected for this change' } : {}),
  startedAt: '2026-12-29T00:00:00.000Z', finishedAt: '2026-12-29T00:00:01.000Z', durationMs: 1000,
  stdoutTail: '', stderrTail: '', stdoutTruncated: false, stderrTruncated: false,
})
const acceptance = (id: string, ticketId: string, createdAt: string, status: AcceptanceEvidence['status'],
  gates: GateEvidence[], reason?: AcceptanceEvidence['reason']): AcceptanceEvidence => ({
  id, ticketId, assignmentId: 'a1', createdAt, startedAt: createdAt, finishedAt: createdAt, status,
  ...(reason ? { reason } : {}), gates,
})
/** A configured Source registry over the test Store, with both code lane Sources installed. */
function host() {
  store.saveSettings(SettingsSchema.parse({ policy: { sources: { feishu: { allowed: [{ id: 'ou_alice', name: 'Alice' }] },
    github: { allowed: [{ id: 'alice' }] } } } }))
  const sources = new SourceRegistry(() => store.settings())
  sources.register(feishuKind); sources.register(githubKind)
  return { store, sources, links }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-briefing-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

it('surfaces real stalled, review, gate, Source and Nightly problems while keeping fixed and ended records quiet', () => {
  const now = Date.now()
  const at = (ms: number) => ago(now, ms)
  const report = (state: 'blocked' | 'failed' | 'ready' | 'progress', summary: string) => ({ state, summary, at: at(2 * HOUR) })
  store.tickets.save(ticket('blocked', { title: 'Wait for design', assignments: [{ id: 'a-blocked', state: 'running',
    createdAt: at(3 * HOUR), report: report('blocked', 'Needs the design file') }] }))
  store.tickets.save(ticket('failed', { title: 'Broken build', assignments: [{ id: 'a-failed', state: 'running',
    createdAt: at(3 * HOUR), report: report('failed', 'LlmError: no adapter') }] }))
  store.tickets.save(ticket('delivery', { title: 'Undelivered input', delivery: { error: 'Input could not be delivered', at: at(HOUR) },
    assignments: [{ id: 'a-delivery', state: 'running', createdAt: at(3 * HOUR), report: report('progress', 'working') }] }))
  store.tickets.save(ticket('review', { title: 'Ready for review', assignments: [{ id: 'a-review', state: 'running',
    createdAt: at(3 * HOUR), report: report('ready', 'Done') }] }))
  store.tickets.save(ticket('rejected', { title: 'Gate rejected', assignments: [{ id: 'a-rejected', state: 'running',
    createdAt: at(3 * HOUR), report: report('progress', 'fixing') }] }))
  store.tickets.save(ticket('fixed', { title: 'Fixed gate', assignments: [{ id: 'a-fixed', state: 'running',
    createdAt: at(3 * HOUR), report: report('progress', 'fixing') }] }))
  store.tickets.save(ticket('ended', { title: 'Ended rejected', ended: { at: at(HOUR), by: 'human', outcome: 'stopped' } }))
  store.set(KV.environment.acceptance('rejected'), [acceptance('a-rej', 'rejected', at(2 * HOUR), 'rejected',
    [gate('lint', 'passed'), gate('test', 'failed')], 'gates-failed')])
  // A rejection superseded by a later verified acceptance is no longer an active problem.
  store.set(KV.environment.acceptance('fixed'), [acceptance('a-old', 'fixed', at(4 * HOUR), 'rejected', [gate('test', 'failed')], 'gates-failed'),
    acceptance('a-new', 'fixed', at(HOUR), 'verified', [gate('test', 'passed')])])
  store.set(KV.environment.acceptance('ended'), [acceptance('a-ended', 'ended', at(HOUR), 'rejected', [gate('test', 'failed')], 'gates-failed')])
  const nightly = join(directory, 'nightly'); mkdirSync(nightly)
  writeFileSync(join(nightly, 'nightly-runs.jsonl'), [
    { startedAt: at(2 * HOUR), finishedAt: at(HOUR), ok: false, date: at(2 * HOUR).slice(0, 10), error: 'nightly review failed', stages: [] },
    { startedAt: at(DAY + HOUR), finishedAt: at(DAY), ok: true, date: at(DAY + HOUR).slice(0, 10),
      publication: { ok: false, error: 'git push timed out' }, stages: [] },
    { startedAt: at(2 * DAY), finishedAt: at(2 * DAY - HOUR), ok: true, date: at(2 * DAY).slice(0, 10), publication: { ok: true }, stages: [] },
    { startedAt: at(10 * DAY), finishedAt: at(10 * DAY - HOUR), ok: false, date: at(10 * DAY).slice(0, 10), error: 'old failure', stages: [] },
  ].map(item => JSON.stringify(item)).join('\n') + '\n')
  const view = overview(host(), { feishu: { state: 'error', detail: 'socket closed' } }, 'v1', LOAD, undefined,
    { stateDir: directory, now: () => now })
  expect(view.health).toContainEqual({ kind: 'ticket-stalled', tone: 'warning', action: 'blocked', ticket: { id: 'blocked', title: 'Wait for design' },
    detail: 'Needs the design file' })
  expect(view.health).toContainEqual({ kind: 'ticket-stalled', tone: 'error', action: 'failed', ticket: { id: 'failed', title: 'Broken build' },
    detail: 'LlmError: no adapter' })
  expect(view.health).toContainEqual({ kind: 'ticket-stalled', tone: 'error', action: 'delivery', ticket: { id: 'delivery', title: 'Undelivered input' },
    detail: 'Input could not be delivered' })
  expect(view.health).toContainEqual({ kind: 'ticket-review', tone: 'warning', ticket: { id: 'review', title: 'Ready for review' }, review: { phase: 'review' } })
  expect(view.health).toContainEqual({ kind: 'gate-rejected', tone: 'error', ticket: { id: 'rejected', title: 'Gate rejected' },
    reason: 'gates-failed', gates: { total: 2, failed: 1 } })
  expect(view.health).toContainEqual({ kind: 'source-error', tone: 'error', source: { id: 'feishu', title: { zh: '飞书', en: 'Feishu' },
    health: [{ name: 'feishu', state: 'error', detail: 'socket closed' }] } })
  expect(view.health.filter(item => item.kind === 'nightly-failed')).toEqual([{ kind: 'nightly-failed', tone: 'error',
    run: { startedAt: expect.any(String), date: at(2 * HOUR).slice(0, 10), error: 'nightly review failed' } }])
  // The newer failed run supersedes the older unpublished run; only the latest Nightly run is current health.
  expect(view.health.filter(item => item.kind === 'nightly-unpublished')).toEqual([])
  // Fixed gates, ended Tickets and old Nightly failures do not linger in the health list.
  expect(view.health.filter(item => 'ticket' in item).map(item => item.ticket.id).sort())
    .toEqual(['blocked', 'delivery', 'failed', 'rejected', 'review'])
  // Errors come before warnings, so the most severe problems render first.
  expect(view.health.map(item => item.tone)).toEqual([...Array(view.health.filter(item => item.tone === 'error').length).fill('error'),
    ...Array(view.health.filter(item => item.tone === 'warning').length).fill('warning')])
})

it('clears older Nightly failures and unpublished warnings after a later successful run while surfacing a still-failing latest run', () => {
  const now = Date.parse('2026-12-29T12:00:00.000Z')
  const nightly = join(directory, 'nightly'); mkdirSync(nightly)
  const run = (startedAt: string, ok: boolean, extra: Record<string, unknown> = {}) => ({ startedAt, finishedAt: startedAt, ok, stages: [], ...extra })
  const writeRuns = (runs: ReturnType<typeof run>[]) => writeFileSync(join(nightly, 'nightly-runs.jsonl'),
    runs.map(item => JSON.stringify(item)).join('\n') + '\n')
  const nightlyHealth = () => overview(host(), {}, 'v1', LOAD, undefined, { stateDir: directory, now: () => now })
    .health.filter(item => item.kind === 'nightly-failed' || item.kind === 'nightly-unpublished')
  // The reported case: the 2026-12-26 failure was followed by successful runs on 12-27, 12-28 and 12-29.
  writeRuns([
    run('2026-12-25T20:17:17.833Z', false, { date: '2026-12-26', error: 'DSH nightly Session did not finish within 180s' }),
    run('2026-12-26T20:05:47.394Z', true, { date: '2026-12-27' }),
    run('2026-12-27T20:32:48.752Z', true, { date: '2026-12-28' }),
    run('2026-12-28T19:47:59.494Z', true, { date: '2026-12-29' }),
  ])
  expect(nightlyHealth()).toEqual([])
  // A later successful run also clears an earlier unpublished warning.
  writeRuns([
    run('2026-12-26T20:05:47.394Z', true, { date: '2026-12-27', publication: { ok: false, error: 'git push timed out' } }),
    run('2026-12-27T20:32:48.752Z', true, { date: '2026-12-28', publication: { ok: true } }),
  ])
  expect(nightlyHealth()).toEqual([])
  // A later run clears an earlier failure; if the latest run could not publish, only that warning remains.
  writeRuns([
    run('2026-12-26T20:05:47.394Z', false, { date: '2026-12-27', error: 'nightly review failed' }),
    run('2026-12-27T20:32:48.752Z', true, { date: '2026-12-28', publication: { ok: false, error: 'git push timed out' } }),
  ])
  expect(nightlyHealth()).toEqual([{ kind: 'nightly-unpublished', tone: 'warning',
    run: { startedAt: '2026-12-27T20:32:48.752Z', date: '2026-12-28', error: 'git push timed out' } }])
  // A still-failing latest run stays visible after earlier successes and failures, showing the latest failure only.
  writeRuns([
    run('2026-12-25T20:17:17.833Z', true, { date: '2026-12-26', publication: { ok: true } }),
    run('2026-12-26T20:05:47.394Z', false, { date: '2026-12-27', error: 'first failure' }),
    run('2026-12-27T20:32:48.752Z', false, { date: '2026-12-28', error: 'earlier failure' }),
    run('2026-12-28T19:47:59.494Z', false, { date: '2026-12-29', error: 'DSH nightly Session did not finish within 180s' }),
  ])
  expect(nightlyHealth()).toEqual([{ kind: 'nightly-failed', tone: 'error',
    run: { startedAt: '2026-12-28T19:47:59.494Z', date: '2026-12-29', error: 'DSH nightly Session did not finish within 180s' } }])
  // A latest failure older than the seven-day window is still ignored.
  writeRuns([run('2026-12-19T20:00:00.000Z', false, { date: '2026-12-20', error: 'old failure' })])
  expect(nightlyHealth()).toEqual([])
})

it('refines ready Tickets in runtime health by tester queue, live run, stall, result, timeout, revision and local confirmation while conflicts stay Working', () => {
  let activeHead: string | undefined
  const now = Date.now()
  const at = (ms: number) => ago(now, ms)
  const head = 'a'.repeat(40), pr = { number: 85, url: 'https://github.com/acme/widgets/pull/85' }
  const ready = ticket('refined', { title: 'Refined review', updatedAt: at(10 * 60_000), follows: [{ thread: 'github:85', own: true }],
    assignments: [{ id: 'a1', state: 'running', createdAt: at(20 * 60_000), report: { state: 'ready', summary: 'Done', at: at(10 * 60_000) } }] })
  store.tickets.save(ready)
  store.threads.save({ key: 'github:85', ref: { source: 'github', id: '85' }, createdAt: at(20 * 60_000), subscriptions: ['refined'],
    correlated: [], pending: [], meta: { number: 85, isPr: true, facts: {} } })
  store.set(KV.environment.acceptance('refined'), [{ ...acceptance('acc-refined', 'refined', at(9 * 60_000), 'verified', [gate('test', 'passed')]),
    commit: head, pullRequest: pr }])
  const withTester = { ...host(), testerEnabled: () => true, testerActive: (_ticketId: string, candidate: string) => activeHead === candidate }
  const health = () => overview(withTester, {}, 'v1', LOAD).health.find(item => item.kind === 'ticket-review')
  // No run record and a ready report older than the queue grace exposes the unscheduled tester instead of claiming it runs.
  expect(health()).toMatchObject({ ticket: { id: 'refined' }, review: { phase: 'acceptance-timeout', head, prNumber: 85 } })
  const saveRun = (run: Record<string, unknown>) => store.set('tester-run:refined', [run])
  saveRun({ ticketId: 'refined', head, state: 'queued', step: 'queued', queuedAt: at(5_000), updatedAt: at(5_000) })
  expect(health()).toMatchObject({ review: { phase: 'acceptance-queued', head, prNumber: 85 } })
  const running = { ticketId: 'refined', head, state: 'running', step: 'session', queuedAt: at(20_000), startedAt: at(19_000),
    updatedAt: at(1_000), deadlineAt: at(-60_000), sessionId: 'tester-1' }
  saveRun(running)
  activeHead = head
  expect(health()).toMatchObject({ review: { phase: 'acceptance-running', head, prNumber: 85 } })
  // A persisted running hash without a live task in this process is a stall, not progress.
  activeHead = undefined
  expect(health()).toMatchObject({ review: { phase: 'acceptance-timeout', head, prNumber: 85 } })
  appendTesterEvidence(store, { ticketId: 'refined', head, verdict: 'fail', summary: 'Acceptance tester failed: tester Session did not finish within 600s',
    checks: [], failures: ['tester Session did not finish within 600s'], at: at(8 * 60_000), error: 'tester Session did not finish within 600s' })
  expect(health()).toMatchObject({ review: { phase: 'acceptance-timeout', head, prNumber: 85 } })
  saveRun({ ...running, state: 'passed', step: 'done', finishedAt: at(7 * 60_000) })
  appendTesterEvidence(store, { ticketId: 'refined', head, verdict: 'pass', summary: 'Verified', checks: [], failures: [], at: at(7 * 60_000) })
  expect(health()).toMatchObject({ review: { phase: 'acceptance-result', head, prNumber: 85 } })
  appendReview(store, newReview({ ticketId: 'refined', prNumber: 85, head, verdict: 'request_changes', summary: 'Fix it',
    sessionId: 'master', hostAcceptanceId: 'acc-refined', createdAt: at(6 * 60_000) }))
  expect(health()).toMatchObject({ review: { phase: 'revision', head, prNumber: 85 } })
  store.tickets.save({ ...ready, follows: [{ thread: 'github:85', own: true, merge: { conflict: true, observedAt: at(7 * 60_000) } }] })
  expect(health()).toBeUndefined()
  store.tickets.save(ready)
  appendReview(store, newReview({ ticketId: 'refined', prNumber: 85, head, verdict: 'approve', summary: 'Approved',
    sessionId: 'master', hostAcceptanceId: 'acc-refined', createdAt: at(5 * 60_000) }))
  expect(health()).toMatchObject({ review: { phase: 'confirm', head, prNumber: 85 } })
})

it('keeps the runtime health list empty when nothing needs attention', () => {
  const now = Date.now()
  store.tickets.save(ticket('ok', { title: 'All good', assignments: [{ id: 'a1', state: 'ended', createdAt: ago(now, 2 * HOUR),
    report: { state: 'dropped', summary: 'nothing to do', at: ago(now, HOUR) } }] }))
  const view = overview(host(), {}, 'v1', LOAD, undefined, { stateDir: directory, now: () => now })
  expect(view.health).toEqual([])
})

it('computes recent effectiveness counts only from persisted Tickets, Assignments, acceptance, reviews and Nightly reports', () => {
  const now = Date.parse('2026-12-29T12:00:00.000Z')
  const at = (ms: number) => ago(now, ms)
  const assignment = (id: string, createdAt: string) => ({ id, state: 'ended' as const, createdAt, endedAt: createdAt })
  store.tickets.save(ticket('new-open', { createdAt: at(2 * DAY), assignments: [assignment('a1', at(2 * DAY)), assignment('a2', at(DAY))] }))
  store.tickets.save(ticket('merged', { createdAt: at(6 * DAY), ended: { at: at(DAY), by: 'executor', outcome: 'merged' } }))
  store.tickets.save(ticket('old-open', { createdAt: at(10 * DAY), assignments: [assignment('a3', at(10 * DAY)), assignment('a4', at(3 * DAY))] }))
  store.tickets.save(ticket('old-merged', { createdAt: at(20 * DAY), ended: { at: at(9 * DAY), by: 'executor', outcome: 'merged' } }))
  store.tickets.save(ticket('closed', { createdAt: at(2 * DAY), ended: { at: at(12 * HOUR), by: 'executor', outcome: 'closed' } }))
  store.set(KV.environment.acceptance('merged'), [acceptance('acc-1', 'merged', at(2 * DAY), 'verified',
    [gate('lint', 'passed'), gate('test', 'passed'), gate('ui', 'skipped')])])
  store.set(KV.environment.acceptance('new-open'), [acceptance('acc-2', 'new-open', at(DAY), 'rejected',
    [gate('lint', 'failed'), gate('test', 'passed')], 'gates-failed')])
  store.set(KV.environment.acceptance('old-merged'), [acceptance('acc-old', 'old-merged', at(9 * DAY), 'verified', [gate('test', 'passed')])])
  appendReview(store, newReview({ ticketId: 'merged', prNumber: 1, head: 'a'.repeat(40), verdict: 'approve', summary: 'ok',
    sessionId: 's1', hostAcceptanceId: 'acc-1', createdAt: at(3 * DAY) }))
  appendReview(store, newReview({ ticketId: 'merged', prNumber: 1, head: 'b'.repeat(40), verdict: 'request_changes', summary: 'fix',
    sessionId: 's2', hostAcceptanceId: 'acc-1', createdAt: at(4 * DAY) }))
  appendReview(store, newReview({ ticketId: 'old-merged', prNumber: 2, head: 'c'.repeat(40), verdict: 'approve', summary: 'ok',
    sessionId: 's3', hostAcceptanceId: 'acc-old', createdAt: at(10 * DAY) }))
  const nightly = join(directory, 'nightly'); mkdirSync(nightly)
  const today = at(2 * DAY).slice(0, 10), yesterday = at(3 * DAY).slice(0, 10), old = at(20 * DAY).slice(0, 10)
  writeFileSync(join(nightly, `nightly-${today}.md`), '# digest')
  writeFileSync(join(nightly, `nightly-reflect-${today}.json`), JSON.stringify({ lessons: [{ title: 'l1' }, { title: 'l2' }],
    ruleCandidates: [{ id: 'r1' }], gateCandidates: [{ id: 'g1' }], testCandidates: [{ id: 't1', title: 'T', path: 'tests/t.spec.ts' }] }))
  writeFileSync(join(nightly, `nightly-${yesterday}.md`), '# digest')
  writeFileSync(join(nightly, `nightly-reflect-${yesterday}.json`), JSON.stringify({ lessons: [{ title: 'l3' }], ruleCandidates: [] }))
  writeFileSync(join(nightly, `nightly-run-${yesterday}.json`), JSON.stringify({ date: yesterday,
    testCandidates: [{ id: 't2', title: 'T2', path: 'tests/t2.spec.ts', status: 'proposed' }] }))
  writeFileSync(join(nightly, `nightly-${old}.md`), '# old digest')
  writeFileSync(join(nightly, `nightly-reflect-${old}.json`), JSON.stringify({ lessons: [{ title: 'old' }], ruleCandidates: [{ id: 'old' }] }))
  const view = overview(host(), {}, 'v1', LOAD, undefined, { stateDir: directory, now: () => now })
  expect(view.effectiveness).toEqual({
    windowDays: 7,
    tickets: { opened: 3, merged: 1, openNow: 2 },
    assignments: { total: 3, rework: 2 },
    gates: { verified: 1, rejected: 1, passed: 3, failed: 1, skipped: 1 },
    reviews: { approved: 1, changesRequested: 1 },
    nightly: { reports: 2, lessons: 3, ruleCandidates: 1, gateCandidates: 1, testCandidates: 2 },
  })
})

it('serves runtime health and effectiveness through the management GET overview route', async () => {
  const h = await startRuntime()
  try {
    const now = Date.now()
    const at = (ms: number) => ago(now, ms)
    const current = ticket('api-1', { title: 'API ticket', createdAt: at(HOUR), updatedAt: at(HOUR),
      assignments: [{ id: 'a1', state: 'running', createdAt: at(HOUR), report: { state: 'ready', summary: 'Done', at: at(30 * 60_000) } }] })
    h.runtime.store.tickets.save(current)
    h.runtime.environment.recordAcceptance(acceptance('acc-api', 'api-1', at(20 * 60_000), 'verified', [gate('test', 'passed')]), current)
    appendReview(h.runtime.store, newReview({ ticketId: 'api-1', prNumber: 7, head: 'd'.repeat(40), verdict: 'approve', summary: 'ok',
      sessionId: 's', hostAcceptanceId: 'acc-api', createdAt: at(10 * 60_000) }))
    const response = await h.api('GET', 'overview')
    expect(response.status).toBe(200)
    expect(response.body.health).toEqual([{ kind: 'ticket-review', tone: 'warning', ticket: { id: 'api-1', title: 'API ticket' }, review: { phase: 'confirm', prNumber: 7 } }])
    expect(response.body.effectiveness).toEqual({ windowDays: 7, tickets: { opened: 1, merged: 0, openNow: 1 },
      assignments: { total: 1, rework: 0 }, gates: { verified: 1, rejected: 0, passed: 1, failed: 0, skipped: 0 },
      reviews: { approved: 1, changesRequested: 0 }, nightly: { reports: 0, lessons: 0, ruleCandidates: 0, gateCandidates: 0, testCandidates: 0 } })
  } finally { await h.stop() }
})
