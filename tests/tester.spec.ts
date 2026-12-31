import { describe, expect, it, vi } from 'vitest'
import * as testerModule from '../src/app/tester.ts'
import { appendTesterEvidence, buildTesterPrompt, latestTesterEvidence, parseTesterVerdict, pendingTesterWork, runTesterSession, testerEvidencePasses, testerRecords } from '../src/app/tester.ts'
import type { TesterEvidence } from '../src/app/tester.ts'

describe('independent acceptance tester evidence', () => {
  it('parses fenced and bare verdict JSON and rejects malformed verdicts', () => {
    expect(parseTesterVerdict('```json\n{"verdict":"pass","summary":"Verified.","checks":["ran tests"],"failures":[]}\n```')).toEqual({ verdict: 'pass', summary: 'Verified.', checks: ['ran tests'], failures: [] })
    expect(parseTesterVerdict('{"verdict":"fail","summary":"Missing edge case","checks":[],"failures":["empty input"]}').verdict).toBe('fail')
    expect(() => parseTesterVerdict('{"verdict":"maybe","summary":"x"}')).toThrow('verdict must be pass or fail')
    expect(() => parseTesterVerdict('no json')).toThrow('valid JSON')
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
  it('accepts a tester pass only when required real-browser UI evidence is complete for the same head', () => {
    const head = 'a'.repeat(40)
    const base = { ticketId: 't1', head, verdict: 'pass' as const, summary: 'ok', checks: [], failures: [], at: '2026-12-29T00:01:00Z' }
    const ui = { required: false, ran: false, ok: true, head }
    const desktop = { required: false, ran: false, ok: true, head }
    expect(testerEvidencePasses({ ...base, ui, desktop }, head)).toBe(true)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: false, ok: true, head, runner: 'ego-browser' }, desktop }, head)).toBe(false)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: true, ok: true, head: 'b'.repeat(40), runner: 'ego-browser' }, desktop }, head)).toBe(false)
    expect(testerEvidencePasses({ ...base, ui: { required: true, ran: true, ok: true, head, runner: 'ego-browser' }, desktop }, head)).toBe(true)
    expect(testerEvidencePasses({ ...base, ui, desktop: { required: true, ran: true, ok: true, head, runner: 'cua' } }, head)).toBe(false)
    expect(testerEvidencePasses({ ...base, ui, desktop: { required: true, ran: true, ok: true, head, runner: 'cua',
      evidencePath: '/tmp/desktop.json', screenshot: '/tmp/desktop.png' } }, head)).toBe(true)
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
  it('gives desktop Computer Use acceptance enough time to finish API review and live app checks', () => {
    const budget = (testerModule as unknown as { testerSessionTimeout?: (desktopRequired: boolean) => number }).testerSessionTimeout
    expect(budget?.(true)).toBe(900_000)
    expect(budget?.(false)).toBe(600_000)
  })
  it('includes the real UI smoke outcome and evidence path in a UI-change tester prompt', () => {
    const head = 'a'.repeat(40)
    const input = { ticketId: 't1', head, title: 'Fix Briefing', request: 'Make the Briefing readable', directory: '/tmp/t1' }
    expect(buildTesterPrompt(input)).toContain('web-ui-smoke was not selected')
    const prompt = buildTesterPrompt({ ...input, ui: { required: true, ran: true, ok: true, head, runner: 'ego-browser',
      evidencePath: '/tmp/ui-result.json', summary: 'screens: 简报, 工作; flows: 工作✓', changedPaths: ['packages/dsh-superagent-client/src/duty.tsx'] } })
    expect(prompt).toContain(`exact head ${head}: PASS`)
    expect(prompt).toContain('/tmp/ui-result.json')
    expect(prompt).toContain('The change affects the UI')
    expect(prompt).toContain('never claim a UI check you did not perform')
    expect(prompt).toContain('desktop-smoke was not selected')
    const desktopPrompt = buildTesterPrompt({ ...input,
      ui: { required: false, ran: false, ok: true, head },
      desktop: { required: true, head, repository: 'acme/widgets', artifactDir: '/tmp/desktop', resultPath: '/tmp/desktop/result.json',
        screenshotPath: '/tmp/desktop/smoke.png' } })
    expect(desktopPrompt).toContain('cua_run_code')
    expect(desktopPrompt).toContain('docs/013-desktop-smoke-isolation.md')
    expect(desktopPrompt).toContain('/tmp/desktop/smoke.png')
    expect(desktopPrompt).toContain('acme/widgets')
    expect(desktopPrompt).toContain('restored')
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
})
