import { describe, expect, it } from 'vitest'
import { appendTesterEvidence, latestTesterEvidence, parseTesterVerdict, testerRecords } from '../src/app/tester.ts'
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
})
