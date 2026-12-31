import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { parseDesktopReleaseArgs, releaseAcceptanceVerdict } from '../scripts/desktop-release-acceptance.mjs'

const script = join(import.meta.dirname, '..', 'scripts', 'desktop-release-acceptance.mjs')
const git = (cwd: string, args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { encoding: 'utf8' }).trim()

function tempRepo(): { dir: string; base: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), 'release-cli-repo-'))
  git(dir, ['init', '-b', 'main'])
  writeFileSync(join(dir, 'README.md'), 'base\n')
  git(dir, ['add', '.']); git(dir, ['commit', '-m', 'base'])
  const base = git(dir, ['rev-parse', 'HEAD'])
  git(dir, ['checkout', '-b', 'feature'])
  writeFileSync(join(dir, 'feature.txt'), 'feature\n')
  git(dir, ['add', '.']); git(dir, ['commit', '-m', 'feature'])
  const head = git(dir, ['rev-parse', 'HEAD'])
  git(dir, ['update-ref', 'refs/remotes/origin/main', base])
  return { dir, base, head }
}

it('parses operator arguments and refuses unmerged feature commits or missing host acceptance state', () => {
  const args = parseDesktopReleaseArgs(['--workdir', '/tmp/work', '--head', 'abc', '--state-db', '/tmp/state.sqlite'])
  expect(args).toMatchObject({ workdir: '/tmp/work', head: 'abc', stateDb: '/tmp/state.sqlite' })
  const repo = tempRepo()
  try {
    const failed = spawnSync(process.execPath, [script, '--workdir', repo.dir, '--state-db', join(repo.dir, 'missing.sqlite')], { encoding: 'utf8' })
    expect(failed.status).toBe(1)
    expect(failed.stderr).toContain('is not merged into main')
    git(repo.dir, ['update-ref', 'refs/remotes/origin/main', repo.head])
    const missing = spawnSync(process.execPath, [script, '--workdir', repo.dir, '--state-db', join(repo.dir, 'missing.sqlite')], { encoding: 'utf8' })
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('host state database not found')
  } finally { rmSync(repo.dir, { recursive: true, force: true }) }
})

it('reports only host-recorded trusted Computer Use acceptance and skips only recorded non-applicable releases', () => {
  const head = 'a'.repeat(40)
  const deployed = { commit: head, mergedIntoMain: true, at: '2026-12-31T00:00:00Z' }
  const accepted = { commit: head, acceptanceId: 'rec-1', at: '2026-12-31T00:00:01Z' }
  expect(releaseAcceptanceVerdict({ deployed, accepted, latest: { status: 'passed', required: true, runner: 'cua', sessionId: 'release-1', cuaCalls: 2, evidencePath: '/tmp/e.json', screenshot: '/tmp/e.png' } }, { head, mergedIntoMain: true }))
    .toMatchObject({ ok: true, status: 'passed' })
  expect(releaseAcceptanceVerdict({ deployed, accepted, latest: { status: 'passed', required: true, runner: 'cua', sessionId: 'release-1', cuaCalls: 0, evidencePath: '/tmp/e.json', screenshot: '/tmp/e.png' } }, { head, mergedIntoMain: true }))
    .toMatchObject({ ok: false, status: 'failed', error: expect.stringContaining('trusted Computer Use session evidence') })
  expect(releaseAcceptanceVerdict({ deployed, accepted, latest: { status: 'failed', error: 'not-a-png' } }, { head, mergedIntoMain: true }))
    .toMatchObject({ ok: false, status: 'failed', error: expect.stringContaining('not-a-png') })
  expect(releaseAcceptanceVerdict({ deployed, accepted, latest: { status: 'skipped', reason: 'desktop-smoke is not selected' } }, { head, mergedIntoMain: true }))
    .toMatchObject({ ok: true, status: 'skipped', reason: 'desktop-smoke is not selected' })
  expect(releaseAcceptanceVerdict({ deployed, accepted, latest: { status: 'skipped' } }, { head, mergedIntoMain: false }))
    .toMatchObject({ ok: false, status: 'failed', error: expect.stringContaining('not merged into main') })
  expect(releaseAcceptanceVerdict({ deployed: { commit: 'b'.repeat(40), mergedIntoMain: true }, accepted, latest: { status: 'skipped' } }, { head, mergedIntoMain: true }))
    .toMatchObject({ ok: false, status: 'failed', error: expect.stringContaining('not recorded') })
})

it('CLI succeeds only when main ancestry and host-recorded trusted acceptance both exist', () => {
  const repo = tempRepo()
  const stateDir = mkdtempSync(join(tmpdir(), 'release-cli-state-'))
  try {
    git(repo.dir, ['update-ref', 'refs/remotes/origin/main', repo.head])
    const stateDb = join(stateDir, 'state.sqlite')
    const db = new DatabaseSync(stateDb)
    db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT)')
    const put = (key: string, value: unknown) => db.prepare('INSERT INTO kv(key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
    put('release:deployed', { commit: repo.head, mergedIntoMain: true, at: '2026-12-31T00:00:00Z' })
    put('release:accepted', { commit: repo.head, acceptanceId: 'rec-1', at: '2026-12-31T00:00:01Z' })
    put(`release:acceptance:${repo.head}`, [{ id: 'rec-1', head: repo.head, status: 'passed', required: true, runner: 'cua', sessionId: 'release-1', cuaCalls: 2,
      evidencePath: '/tmp/release.json', screenshot: '/tmp/release.png', at: '2026-12-31T00:00:01Z' }])
    db.close()
    const passed = spawnSync(process.execPath, [script, '--workdir', repo.dir, '--state-db', stateDb], { encoding: 'utf8' })
    expect(passed.status).toBe(0)
    expect(passed.stdout).toContain(`passed for deployed main ${repo.head}`)
  } finally { rmSync(repo.dir, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }) }
})
