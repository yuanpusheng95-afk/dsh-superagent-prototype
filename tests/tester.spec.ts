import { describe, expect, it, vi } from 'vitest'
import { appendTesterEvidence, buildTesterPrompt, latestTesterEvidence, parseTesterVerdict, pendingTesterWork, runTesterSession,
  testerEvidencePasses, testerFailureRetryable, testerRecords, TESTER_MAX_INFRA_RETRIES } from '../src/app/tester.ts'
import type { TesterEvidence } from '../src/app/tester.ts'

describe('independent acceptance tester evidence', () => {
  it('parses fenced and bare verdict JSON and rejects malformed verdicts', () => {
    expect(parseTesterVerdict('```json\n{"verdict":"pass","summary":"Verified.","checks":["ran tests"],"failures":[]}\n```')).toEqual({ verdict: 'pass', summary: 'Verified.', checks: ['ran tests'], failures: [] })
    expect(parseTesterVerdict('{"verdict":"fail","summary":"Missing edge case","checks":[],"failures":["empty input"]}').verdict).toBe('fail')
    expect(() => parseTesterVerdict('{"verdict":"maybe","summary":"x"}')).toThrow('verdict must be pass or fail')
    expect(() => parseTesterVerdict('no json')).toThrow('valid JSON')
  })
  it('allows host retries only for interrupted, errored or timed-out acceptance runs', () => {
    expect(TESTER_MAX_INFRA_RETRIES).toBe(2)
    expect(testerFailureRetryable({ verdict: 'fail', summary: 'Acceptance tester failed', error: 'tester model unavailable' })).toBe(true)
    expect(testerFailureRetryable({ verdict: 'fail', summary: 'tester Session did not finish within 600s' })).toBe(true)
    expect(testerFailureRetryable({ verdict: 'fail', summary: 'Missing regression test' })).toBe(false)
    expect(testerFailureRetryable({ verdict: 'pass', summary: 'Verified independently' })).toBe(false)
  })
  it('binds evidence to the exact head and keeps only the latest matching record', () => {
    let value: TesterEvidence[] | undefined
    const store = { get: () => value, set: (_k: unknown, v: TesterEvidence[]) => { value = v }, atomic: <T>(run: () => T) => run() } as unknown as Parameters<typeof appendTesterEvidence>[0]
    const old = { ticketId: 't1', head: 'a'.repeat(40), verdict: 'fail' as const, summary: 'old', checks: [], failures: ['x'], at: '2026-12-29T00:00:00Z' }
    appendTesterEvidence(store, old); appendTesterEvidence(store, { ...old, verdict: 'pass', summary: 'new', at: '2026-12-29T00:01:00Z' })
    expect(testerRecords(store, 't1')).toHaveLength(2)
    expect(latestTesterEvidence(testerRecords(store, 't1'), 'a'.repeat(40))?.summary).toBe('new')
    expect(latestTesterEvidence(testerRecords(store, 't1'), 'b'.repeat(40))).toBeUndefined()
  })
  it('accepts a tester pass only when required real-browser UI evidence is complete for the same head and never requires desktop Computer Use', () => {
    const head = 'a'.repeat(40)
    const base = { ticketId: 't1', head, verdict: 'pass' as const, summary: 'ok', checks: [], failures: [], at: '2026-12-29T00:01:00Z' }
    const ui = { required: false, ran: false, ok: true, head }
    expect(testerEvidencePasses({ ...base, ui }, head)).toBe(true)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: false, ok: true, head, runner: 'ego-browser' } }, head)).toBe(false)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: true, ok: true, head: 'b'.repeat(40), runner: 'ego-browser' } }, head)).toBe(false)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: true, ok: true, head, runner: 'ego-browser' } }, head)).toBe(true)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: true, ok: false, head, runner: 'ego-browser' } }, head)).toBe(false)
    expect(testerEvidencePasses(base as never, head)).toBe(false)
  })
  it('gives a tester Session 600 seconds by default before timing out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const cancel = vi.fn()
      const agent = { whenIdle: () => new Promise<void>(() => {}), session: { snapshotEvents: () => [] }, cancel }
      const controller = {
        create: vi.fn(async () => ({ sessionId: 'tester-1' })),
        resolveAgent: vi.fn(async () => ({ agent })),
        prompt: vi.fn(async () => {}),
        rename: vi.fn(async () => {}),
      }
      let error: unknown
      void runTesterSession({ sessionController: controller } as never, {
        ticketId: 't1', head: 'a'.repeat(40), title: 'Acceptance', request: 'Fix it', directory: '/tmp/t1',
      }).catch(value => { error = value })
      for (let index = 0; index < 10; index++) await Promise.resolve()
      expect(controller.prompt).toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(300_000)
      expect(error).toBeUndefined()
      await vi.advanceTimersByTimeAsync(299_999)
      expect(error).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(error).toEqual(new Error('tester Session did not finish within 600s'))
      expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: false })
    } finally { vi.useRealTimers() }
  })
  it('includes the real UI smoke outcome and leaves desktop Computer Use to post-merge release acceptance', () => {
    const head = 'a'.repeat(40)
    const input = { ticketId: 't1', head, title: 'Fix Briefing', request: 'Make the Briefing readable', directory: '/tmp/t1' }
    const plain = buildTesterPrompt(input)
    expect(plain).toContain('web-ui-smoke was not selected')
    expect(plain).toContain('post-merge release acceptance')
    expect(plain).not.toContain('cua_run_code')
    expect(plain).not.toContain('docs/013-desktop-smoke-isolation.md')
    const prompt = buildTesterPrompt({ ...input, ui: { required: true, ran: true, ok: true, head, runner: 'ego-browser',
      evidencePath: '/tmp/ui-result.json', summary: 'screens: 简报, 工作; flows: 工作✓', changedPaths: ['packages/dsh-superagent-client/src/duty.tsx'] } })
    expect(prompt).toContain(`exact head ${head}: PASS`)
    expect(prompt).toContain('/tmp/ui-result.json')
    expect(prompt).toContain('The change affects the UI')
    expect(prompt).toContain('never claim a UI check you did not perform')
    expect(prompt).toContain('post-merge release acceptance')
    expect(prompt).not.toContain('cua_run_code')
  })
  it('finds ready verified heads with no tester evidence when recovering after a runtime restart', () => {
    const head = 'a'.repeat(40)
    const base = { id: 't1', ended: undefined, execution: { directory: '/tmp/t1' },
      assignments: [{ id: 'a1', state: 'running', report: { state: 'ready' } }] }
    const ticket = base as never
    const acceptance = { status: 'verified', commit: head, pullRequest: { number: 12, url: 'https://example.test/12' } } as never
    expect(pendingTesterWork([ticket], () => acceptance, () => [])).toEqual([
      { ticketId: 't1', head, directory: '/tmp/t1', prNumber: 12 },
    ])
    expect(pendingTesterWork([ticket], () => acceptance, () => [{ ticketId: 't1', head, verdict: 'fail', summary: 'old', checks: [], failures: [], at: '' }]))
      .toEqual([])
    expect(pendingTesterWork([ticket], () => acceptance, () => [{ ticketId: 't1', head: 'b'.repeat(40), verdict: 'pass', summary: 'old', checks: [], failures: [], at: '' }]))
      .toHaveLength(1)
    expect(pendingTesterWork([{ ...base, ended: { at: '2026-12-31T00:00:00Z' } } as never], () => acceptance, () => [])).toEqual([])
    expect(pendingTesterWork([{ ...base, assignments: [{ id: 'a1', state: 'running', report: { state: 'waiting' } }] } as never], () => acceptance, () => [])).toEqual([])
    expect(pendingTesterWork([ticket], () => ({ status: 'rejected', commit: head } as never), () => [])).toEqual([])
  })
  it('persists the latest tester run per head and classifies stale, timed-out and finished runs', async () => {
    type RunModule = typeof import('../src/app/tester-run.ts')
    const runs = await import('../src/app/tester-run.ts').catch(() => undefined) as RunModule | undefined
    expect(runs).toBeDefined()
    const mod = runs as RunModule
    let stored: unknown
    const store = { get: () => stored, set: (_key: unknown, value: unknown) => { stored = value },
      atomic: <T>(run: () => T) => run() } as unknown as Parameters<RunModule['saveTesterRun']>[0]
    const head = 'a'.repeat(40), nextHead = 'b'.repeat(40)
    const now = Date.parse('2026-12-30T12:00:00.000Z')
    const queued = { ticketId: 't1', head, state: 'queued' as const, step: 'queued' as const,
      queuedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }
    mod.saveTesterRun(store, queued)
    expect(mod.latestTesterRun(mod.testerRunRecords(store, 't1'), head)).toMatchObject({ state: 'queued' })
    expect(mod.testerRunStale(queued, now + 30_000)).toBe(false)
    expect(mod.testerRunStale(queued, now + 61_000)).toBe(true)
    const running = { ...queued, state: 'running' as const, step: 'session' as const,
      startedAt: new Date(now).toISOString(), deadlineAt: new Date(now + 60_000).toISOString() }
    mod.saveTesterRun(store, running)
    mod.saveTesterRun(store, { ...running, head: nextHead })
    expect(mod.testerRunRecords(store, 't1')).toHaveLength(2)
    expect(mod.latestTesterRun(mod.testerRunRecords(store, 't1'), head)).toMatchObject({ state: 'running' })
    expect(mod.testerRunStale(running, now + 59_000)).toBe(false)
    expect(mod.testerRunStale(running, now + 61_000)).toBe(true)
    expect(mod.testerRunFinished('passed')).toBe(true)
    expect(mod.testerRunFinished('running')).toBe(false)
    expect(mod.testerFailureTimedOut({ error: 'tester Session did not finish within 600s', summary: 'Acceptance tester failed' })).toBe(true)
    expect(mod.testerFailureTimedOut({ summary: 'Acceptance tester failed: The operation was aborted due to timeout' })).toBe(true)
    expect(mod.testerFailureTimedOut({ error: 'Missing edge case', summary: 'Missing edge case' })).toBe(false)
  })
})
