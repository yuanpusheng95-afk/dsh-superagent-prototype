import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readNightlyView } from '../src/app/views/nightly.ts'

it('merges per-trigger history with manifest fallback and loads reflection reports for the Nightly page', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-view-'))
  try {
    const nightly = join(dir, 'nightly'); mkdirSync(nightly)
    const manifest = { startedAt: '2026-12-23T19:17:00.000Z', finishedAt: '2026-12-23T19:17:33.000Z', ok: true, date: '2026-12-23', repo: 'acme/widgets', sessionId: 'nightly-session-1', stages: [{ name: 'review', exitCode: 0, durationMs: 5 }, { name: 'reflection', exitCode: 0, durationMs: 20 }] }
    writeFileSync(join(nightly, 'nightly-run-2026-12-23.json'), JSON.stringify(manifest))
    writeFileSync(join(nightly, 'nightly-2026-12-23.md'), '# Nightly review\n')
    writeFileSync(join(nightly, 'nightly-reflect-2026-12-23.md'), '# Nightly reflection\n')
    writeFileSync(join(nightly, 'nightly-reflect-2026-12-23.json'), JSON.stringify({ lessons: [{ title: 'Lesson one', text: 'Remember it.' }], ruleCandidates: [{ id: 'nightly-rule', title: 'Nightly rule', text: 'Do the check.' }] }))
    writeFileSync(join(nightly, 'nightly-runs.jsonl'), [
      JSON.stringify({ ...manifest, startedAt: '2026-12-24T19:17:00.000Z', date: '2026-12-24' }),
      JSON.stringify({ ...manifest, ok: false, startedAt: '2026-12-24T20:00:00.000Z', date: '2026-12-24', stages: [{ name: 'reflection', exitCode: 1, timedOut: true }] }),
    ].join('\n') + '\n')
    const view = readNightlyView(dir)
    expect(view.directory).toBe(nightly)
    expect(view.runs.map(run => [run.startedAt, run.ok, run.source])).toEqual([
      ['2026-12-24T20:00:00.000Z', false, 'history'],
      ['2026-12-24T19:17:00.000Z', true, 'history'],
      ['2026-12-23T19:17:00.000Z', true, 'manifest'],
    ])
    expect(view.reports).toHaveLength(1)
    expect(view.reports[0]).toMatchObject({ date: '2026-12-23', sessionId: 'nightly-session-1', digestMarkdown: '# Nightly review\n', reflectionMarkdown: '# Nightly reflection\n',
      reflection: { lessons: [{ title: 'Lesson one' }], ruleCandidates: [{ id: 'nightly-rule' }] } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('returns an empty Nightly view when the directory has no runs yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-view-empty-'))
  try { expect(readNightlyView(dir)).toEqual({ directory: join(dir, 'nightly'), runs: [], reports: [] }) }
  finally { rmSync(dir, { recursive: true, force: true }) }
})
