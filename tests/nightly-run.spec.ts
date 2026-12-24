import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { appendNightlyHistory, nightlyCommands, nightlyOptions } from '../scripts/nightly-run.mjs'

it('schedules stage 1 and stage 2 with candidate staging by default', () => {
  const options = nightlyOptions(['--repo', 'acme/widgets', '--db', '/tmp/state/orchestrator.sqlite', '--date', '2026-12-23'], {}, new Date('2026-12-23T01:00:00Z'))
  const commands = nightlyCommands(options)
  expect(commands.map(command => command.name)).toEqual(['review', 'reflection'])
  expect(commands[0]!.args).toEqual(expect.arrayContaining(['--repo', 'acme/widgets', '--db', '/tmp/state/orchestrator.sqlite', '--out', '/tmp/state/nightly/nightly-2026-12-23.md']))
  expect(commands[1]!.args).toEqual(expect.arrayContaining(['--digest', '/tmp/state/nightly/nightly-2026-12-23.md', '--out-dir', '/tmp/state/nightly', '--date', '2026-12-23', '--stage-candidates', '--auto-promote']))
})

it('supports review-only and explicit reflection input for deterministic runs', () => {
  const options = nightlyOptions(['--repo', 'acme/widgets', '--db', '/tmp/state.sqlite', '--date', '2026-12-23', '--out-dir', '/tmp/out',
    '--reflection', '/tmp/reflection.json', '--no-stage-candidates'], {})
  const commands = nightlyCommands(options)
  expect(commands[1]!.args).toEqual(expect.arrayContaining(['--reflection', '/tmp/reflection.json']))
  expect(commands[1]!.args).not.toContain('--stage-candidates')
  expect(nightlyCommands(nightlyOptions(['--repo', 'acme/widgets', '--db', '/tmp/state.sqlite', '--review-only'], {})).map(command => command.name)).toEqual(['review'])
})

it('uses the local calendar date for an early-morning scheduled run', () => {
  const options = nightlyOptions(['--repo', 'acme/widgets', '--db', '/tmp/state.sqlite', '--out-dir', '/tmp/nightly'], {}, new Date(2026, 11, 24, 3, 17))
  expect(options.date).toBe('2026-12-24')
  expect(options.digest).toBe('/tmp/nightly/nightly-2026-12-24.md')
  expect(options.manifest).toBe('/tmp/nightly/nightly-run-2026-12-24.json')
})

it('requires an explicit repository and date format', () => {
  expect(() => nightlyOptions([], {})).toThrow('SUPERAGENT_REPOSITORY is required')
  expect(() => nightlyOptions(['--repo', 'acme/widgets', '--date', 'today'], {})).toThrow('--date must be YYYY-MM-DD')
})

it('adds an optional live-github-smoke stage only when a dedicated repo and agent are both configured', () => {
  const base = ['--repo', 'acme/widgets', '--db', '/tmp/state.sqlite', '--date', '2026-12-23', '--out-dir', '/tmp/out']
  expect(nightlyCommands(nightlyOptions(base, {})).map(command => command.name)).not.toContain('live-github-smoke')
  expect(() => nightlyOptions([...base, '--live-repo', 'acme/smoke'], {})).toThrow('--live-repo and --live-agent must be provided together')
  const commands = nightlyCommands(nightlyOptions([...base, '--live-repo', 'acme/smoke', '--live-agent', 'agent-bot', '--live-timeout-seconds', '120'], {}))
  const live = commands.find(command => command.name === 'live-github-smoke')
  expect(live?.args).toEqual(expect.arrayContaining(['--repo', 'acme/smoke', '--agent', 'agent-bot', '--db', '/tmp/state.sqlite', '--out', '/tmp/out/live-github-smoke-2026-12-23.json', '--timeout-seconds', '120']))
  expect(live?.timeoutMs).toBe(180_000)
})

it('allows disabling automatic nightly promotion without disabling review', () => {
  const base = ['--repo', 'acme/widgets', '--db', '/tmp/state.sqlite', '--date', '2026-12-23', '--out-dir', '/tmp/out']
  const commands = nightlyCommands(nightlyOptions([...base, '--no-auto-promote'], {}))
  expect(commands[1]!.args).toContain('--stage-candidates')
  expect(commands[1]!.args).not.toContain('--auto-promote')
})

it('appends one history record per triggered nightly run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-history-'))
  try {
    const path = join(dir, 'nightly-runs.jsonl')
    appendNightlyHistory(path, { startedAt: '2026-12-24T19:17:00.000Z', finishedAt: '2026-12-24T19:17:33.000Z', ok: true, date: '2026-12-25', stages: [] })
    appendNightlyHistory(path, { startedAt: '2026-12-25T19:17:00.000Z', finishedAt: '2026-12-25T19:17:40.000Z', ok: false, date: '2026-12-26', stages: [] })
    expect(readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([
      expect.objectContaining({ ok: true, date: '2026-12-25' }),
      expect.objectContaining({ ok: false, date: '2026-12-26' }),
    ])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
