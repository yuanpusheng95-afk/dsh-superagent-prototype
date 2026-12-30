import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { applyNightlyTestProposal, applyNightlyTestProposalWithVerification, readNightlyView, verifyNightlyTestFile } from '../src/app/views/nightly.ts'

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

it('applies a proposed nightly test only on an explicit operator action and records the applied status', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-apply-'))
  try {
    const state = join(dir, 'state'); const root = join(dir, 'repo'); const nightly = join(state, 'nightly'); const proposals = join(nightly, 'test-proposals')
    mkdirSync(proposals, { recursive: true }); mkdirSync(root, { recursive: true })
    const artifact = join(proposals, '2026-12-24-new-test.proposal.txt')
    writeFileSync(artifact, 'import { expect, it } from "vitest"\nit("works", () => expect(1).toBe(1))\n')
    writeFileSync(join(nightly, 'nightly-2026-12-24.md'), '# Nightly review\n')
    const manifestPath = join(nightly, 'nightly-run-2026-12-24.json')
    writeFileSync(manifestPath, JSON.stringify({ date: '2026-12-24', testCandidates: [{ id: 'new-test', title: 'New test', path: 'tests/new.spec.ts', status: 'proposed', artifact }] }))
    const view = readNightlyView(state)
    expect(view.reports[0]?.testCandidates).toEqual([expect.objectContaining({ id: 'new-test', status: 'proposed' })])
    expect(applyNightlyTestProposal(state, root, { date: '2026-12-24', id: 'new-test' })).toEqual({ applied: true, path: 'tests/new.spec.ts' })
    expect(readFileSync(join(root, 'tests/new.spec.ts'), 'utf8')).toContain('works')
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).testCandidates[0]).toMatchObject({ status: 'applied', appliedAt: expect.any(String) })
    expect(() => applyNightlyTestProposal(state, root, { date: '2026-12-24', id: 'new-test' })).toThrow('already applied')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('rolls back an applied test file and manifest status when its verification fails, keeping it only on success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-verify-'))
  try {
    const state = join(dir, 'state'); const root = join(dir, 'repo'); const nightly = join(state, 'nightly'); const proposals = join(nightly, 'test-proposals')
    mkdirSync(proposals, { recursive: true }); mkdirSync(root, { recursive: true })
    const artifact = join(proposals, '2026-12-24-new-test.proposal.txt')
    writeFileSync(artifact, 'const value = 1\n')
    const manifestPath = join(nightly, 'nightly-run-2026-12-24.json')
    writeFileSync(manifestPath, JSON.stringify({ date: '2026-12-24', testCandidates: [{ id: 'new-test', title: 'New test', path: 'tests/new.spec.ts', status: 'proposed', artifact }] }))
    await expect(applyNightlyTestProposalWithVerification(state, root, { date: '2026-12-24', id: 'new-test' }, { verify: async () => ({ ok: false, output: 'test failed' }) }))
      .rejects.toThrow('nightly test verification failed')
    expect(existsSync(join(root, 'tests/new.spec.ts'))).toBe(false)
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).testCandidates[0].status).toBe('proposed')
    const applied = await applyNightlyTestProposalWithVerification(state, root, { date: '2026-12-24', id: 'new-test' }, { verify: async () => ({ ok: true, output: '1 passed' }) })
    expect(applied).toMatchObject({ applied: true, path: 'tests/new.spec.ts', verification: { ok: true, output: '1 passed' } })
    expect(readFileSync(join(root, 'tests/new.spec.ts'), 'utf8')).toContain('const value')
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).testCandidates[0].status).toBe('applied')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('requires both the new test and the repository typecheck to pass during verification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-typecheck-'))
  try {
    const root = join(dir, 'repo'); mkdirSync(root, { recursive: true })
    const vitestEntry = join(dir, 'vitest.mjs'); const tscEntry = join(dir, 'tsc.mjs')
    writeFileSync(vitestEntry, 'console.log("vitest passed"); process.exit(0)')
    writeFileSync(tscEntry, 'console.error("TS2322: bad generated type"); process.exit(2)')
    const failed = await verifyNightlyTestFile(root, 'tests/generated.spec.ts', { vitestEntry, tscEntry })
    expect(failed.ok).toBe(false)
    expect(failed.output).toContain('vitest passed')
    expect(failed.output).toContain('TS2322')
    writeFileSync(tscEntry, 'console.log("typecheck passed"); process.exit(0)')
    await expect(verifyNightlyTestFile(root, 'tests/generated.spec.ts', { vitestEntry, tscEntry }))
      .resolves.toMatchObject({ ok: true, output: expect.stringContaining('typecheck passed') })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('waits for verification streams to close before returning their output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-stream-close-'))
  try {
    const root = join(dir, 'repo'); mkdirSync(root, { recursive: true })
    const vitestEntry = join(dir, 'vitest.mjs'); const tscEntry = join(dir, 'tsc.mjs')
    writeFileSync(vitestEntry, ''); writeFileSync(tscEntry, '')
    const child = (stream: 'stdout' | 'stderr', text: string, code: number) => {
      const value = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> }
      value.stdout = new EventEmitter(); value.stderr = new EventEmitter(); value.kill = vi.fn()
      setImmediate(() => {
        // A process can report exit before the parent consumes buffered stdout/stderr; Node emits close after both drain.
        value.emit('exit', code, null)
        value[stream].emit('data', Buffer.from(text))
        value.emit('close', code, null)
      })
      return value
    }
    vi.resetModules()
    vi.doMock('node:child_process', () => ({ spawn: vi.fn((_node: string, args: string[]) => args[0] === vitestEntry
      ? child('stdout', 'vitest passed\n', 0) : child('stderr', 'TS2322: bad generated type\n', 2)) }))
    try {
      const { verifyNightlyTestFile: verify } = await import('../src/app/views/nightly.ts')
      const result = await verify(root, 'tests/generated.spec.ts', { vitestEntry, tscEntry })
      expect(result).toEqual({ ok: false, output: 'vitest passed\nTS2322: bad generated type' })
    } finally { vi.doUnmock('node:child_process'); vi.resetModules() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('keeps manifest errors and gate candidates readable for the Briefing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-briefing-'))
  try {
    const nightly = join(dir, 'nightly'); mkdirSync(nightly)
    writeFileSync(join(nightly, 'nightly-runs.jsonl'),
      JSON.stringify({ startedAt: '2026-12-28T03:17:00.000Z', finishedAt: null, ok: false, date: '2026-12-28', error: 'nightly review failed', stages: [] }) + '\n')
    writeFileSync(join(nightly, 'nightly-2026-12-27.md'), '# digest')
    writeFileSync(join(nightly, 'nightly-reflect-2026-12-27.json'),
      JSON.stringify({ lessons: [], ruleCandidates: [], gateCandidates: [{ id: 'lint', title: 'Lint gate', command: 'pnpm lint', timeoutSeconds: 30 }] }))
    const view = readNightlyView(dir)
    expect(view.runs[0]?.error).toBe('nightly review failed')
    expect(view.reports[0]?.reflection?.gateCandidates).toEqual([{ id: 'lint', title: 'Lint gate', command: 'pnpm lint', timeoutSeconds: 30 }])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('surfaces nightly publication failures and successful PR links in the run view', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-publication-view-'))
  try {
    const nightly = join(dir, 'nightly'); mkdirSync(nightly)
    const base = { startedAt: '2026-12-25T03:17:00.000Z', finishedAt: '2026-12-25T03:18:00.000Z', ok: true, date: '2026-12-25', stages: [] }
    writeFileSync(join(nightly, 'nightly-runs.jsonl'), JSON.stringify({ ...base, publication: { ok: false, error: 'git push timed out' } }) + '\n' + JSON.stringify({ ...base, startedAt: '2026-12-24T03:17:00.000Z', publication: { ok: true, prNumber: 42, prUrl: 'https://github.com/acme/widgets/pull/42', branch: 'nightly/2026-12-24-abcdef01' } }) + '\n')
    const runs = readNightlyView(dir).runs
    expect(runs[0]?.publication).toEqual({ ok: false, error: 'git push timed out' })
    expect(runs[1]?.publication).toMatchObject({ ok: true, prNumber: 42, branch: 'nightly/2026-12-24-abcdef01' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
