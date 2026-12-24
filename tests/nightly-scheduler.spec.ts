import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { lastAssistantText, localDate, nextNightlyAt, NightlyScheduler, nightlyRunDates, parseNightlyAt, runDshNightlySession } from '../src/app/nightly-scheduler.ts'

afterEach(() => { vi.useRealTimers() })

it('computes the next local 03:17 wall-clock occurrence', () => {
  expect(parseNightlyAt('03:17')).toEqual({ hour: 3, minute: 17 })
  expect(() => parseNightlyAt('24:00')).toThrow('nightly time must be HH:MM')
  expect(nextNightlyAt(new Date(2026, 11, 24, 3, 16)).getDate()).toBe(24)
  expect(localDate(nextNightlyAt(new Date(2026, 11, 24, 3, 17)))).toBe('2026-12-25')
  expect(nextNightlyAt(new Date(2026, 11, 24, 3, 17)).getHours()).toBe(3)
})

it('reads dates from append-only history and the same-day manifest fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-scheduler-'))
  try {
    mkdirSync(join(dir, 'nightly'))
    writeFileSync(join(dir, 'nightly', 'nightly-runs.jsonl'), JSON.stringify({ date: '2026-12-23', startedAt: '2026-12-23T19:17:00Z' }) + '\n')
    writeFileSync(join(dir, 'nightly', 'nightly-run-2026-12-24.json'), '{}')
    expect([...nightlyRunDates(dir)].sort()).toEqual(['2026-12-23', '2026-12-24'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('catches up a missed today run on plugin start, then schedules the next run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-scheduler-'))
  try {
    let resolveRun!: () => void
    const run = vi.fn(() => new Promise<void>(resolve => { resolveRun = resolve }))
    const timers: { callback: () => void; delay: number; cancelled: boolean }[] = []
    const scheduler = new NightlyScheduler({ stateDir: dir, repo: 'acme/widgets', now: () => new Date(2026, 11, 24, 10, 0),
      setTimer: (callback, delay) => { const timer = { callback, delay, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true } }, run })
    scheduler.start()
    expect(run).toHaveBeenCalledWith({ reason: 'catch-up' })
    expect(timers).toHaveLength(0)
    resolveRun(); await vi.waitFor(() => expect(timers).toHaveLength(1))
    expect(timers[0]!.delay).toBeGreaterThan(0)
    expect(timers[0]!.cancelled).toBe(false)
    scheduler.stop(); expect(timers[0]!.cancelled).toBe(true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('runs at the scheduled timer without catching up when before 03:17', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-scheduler-'))
  try {
    const run = vi.fn(async () => undefined)
    const timers: { callback: () => void; delay: number }[] = []
    const scheduler = new NightlyScheduler({ stateDir: dir, repo: 'acme/widgets', now: () => new Date(2026, 11, 24, 2, 0),
      setTimer: (callback, delay) => { timers.push({ callback, delay }); return () => {} }, run })
    scheduler.start()
    expect(run).not.toHaveBeenCalled()
    expect(timers).toHaveLength(1)
    timers[0]!.callback()
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith({ reason: 'scheduled' }))
    scheduler.stop()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('reads the last durable assistant text from a DSH Session event list', () => {
  const events = [
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'first' }] } } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '{"lessons":[]}' }] } } },
  ]
  expect(lastAssistantText(events)).toBe('{"lessons":[]}')
  expect(lastAssistantText([])).toBe('')
})

it('creates a dedicated DSH Session, prompts it, and reads its assistant transcript output', async () => {
  const create = vi.fn(async () => ({ sessionId: 'nightly-2026-12-24-test' }))
  const prompt = vi.fn(async () => ({ accepted: true as const }))
  const rename = vi.fn(async () => undefined)
  const presetService = { ids: ['minimal', 'chat'], async list() { return this.ids.map(id => ({ id })) } }
  const get = vi.fn((name: string) => name === 'agentPresets' ? presetService : undefined)
  const ctx = { get, sessionController: {
    create, rename, prompt,
    resolveAgent: vi.fn(async () => ({ agent: { whenIdle: async () => undefined, session: { snapshotEvents: () => [
      { type: 'user/message', data: { content: [{ type: 'text', text: 'prompt' }] } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '{"lessons":[],"ruleCandidates":[]}' }] } } },
    ] } } })),
  } }
  const seen: string[] = []
  const result = await runDshNightlySession(ctx as never, 'nightly prompt', { root: '/tmp/repo', date: '2026-12-24', onSession: id => seen.push(id) })
  expect(result).toEqual({ sessionId: 'nightly-2026-12-24-test', raw: '{"lessons":[],"ruleCandidates":[]}' })
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ sessionId: expect.stringMatching(/^nightly-2026-12-24-/), cwd: '/tmp/repo' }))
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ agentPreset: 'chat' }))
  expect(seen).toEqual(['nightly-2026-12-24-test'])
  expect(rename).toHaveBeenCalledWith({ sessionId: 'nightly-2026-12-24-test', title: 'Nightly reflection — 2026-12-24' })
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'nightly-2026-12-24-test', mode: 'queue', content: [{ type: 'text', text: 'nightly prompt' }] }), expect.any(AbortSignal))
})
