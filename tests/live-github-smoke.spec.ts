import { expect, it } from 'vitest'
import { findLinkedPr, liveSmokeIssue, liveSmokeOptions } from '../scripts/live-github-smoke.mjs'

it('builds a docs-only smoke issue with a unique marker', () => {
  const issue = liveSmokeIssue({ stamp: '20261223T120000', agent: 'agent-bot', repo: 'acme/widgets' })
  expect(issue.title).toBe('[live-smoke] README smoke 20261223T120000')
  expect(issue.body).toContain('README.md')
  expect(issue.body).toContain('@agent-bot')
  expect(issue.body).toContain('Live smoke 20261223T120000')
  expect(issue.marker).toBe('<!-- dsh-live-smoke:20261223T120000 -->')
  expect(issue.labels).toEqual(['dsh-live-smoke'])
})

it('finds a linked agent-authored PR by timeline cross-reference or fallback', () => {
  const pulls = [{ number: 7, user: { login: 'agent-bot' }, created_at: '2026-12-23T12:00:00Z', body: 'Closes #4', title: 'smoke' }]
  expect(findLinkedPr([{ event: 'cross-referenced', source: { issue: { number: 7, pull_request: {} } } }], pulls, 4, 'agent-bot', '2026-12-23T11:00:00Z')?.number).toBe(7)
  expect(findLinkedPr([], pulls, 4, 'agent-bot', '2026-12-23T11:00:00Z')?.number).toBe(7)
  expect(findLinkedPr([], pulls, 4, 'someone-else', '2026-12-23T11:00:00Z')).toBeNull()
})

it('requires an explicit dedicated repo and agent and defaults to a dry-run-safe output path', () => {
  expect(() => liveSmokeOptions([], {})).toThrow('--repo owner/name')
  expect(() => liveSmokeOptions(['--repo', 'acme/widgets'], {})).toThrow('--agent')
  expect(() => liveSmokeOptions([], { LIVE_GITHUB_SMOKE_REPO: 'not-a-repo' })).toThrow('--repo owner/name')
})

it('validates a merged PR, local host/review evidence, closed issue and release in one live-smoke run', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { DatabaseSync } = await import('node:sqlite')
  const { runLiveSmoke } = await import('../scripts/live-github-smoke.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'live-smoke-'))
  try {
    const dbPath = join(dir, 'state.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.exec('CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const put = (key: string, value: unknown) => db.prepare('INSERT INTO kv(key,value) VALUES (?,?)').run(key, JSON.stringify(value))
    put('environment:pack-revision', 1)
    put('environment:pack-version:1', { gates: [{ id: 'repo-check', command: 'pnpm check' }], rules: [] })
    put('environment:acceptance:t1', [{ id: 'a1', ticketId: 't1', status: 'verified', commit: 'head-sha', pullRequest: { number: 11 }, gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }])
    put('review-record:t1', [{ id: 'r1', ticketId: 't1', prNumber: 11, head: 'head-sha', verdict: 'approve', sessionId: 'master', summary: 'approved' }])
    db.prepare('INSERT INTO ticket(id,value) VALUES (?,?)').run('t1', JSON.stringify({ id: 't1', channels: [{ source: 'github', address: { url: 'https://github.com/acme/smoke/issues/4' } }] }))
    db.close()
    const issue = { number: 4, html_url: 'https://github.com/acme/smoke/issues/4', state: 'open' }
    const pr = { number: 11, html_url: 'https://github.com/acme/smoke/pull/11', user: { login: 'agent-bot' }, created_at: '2026-12-23T12:05:00Z', title: 'live smoke' }
    const mergedPr = { ...pr, state: 'closed', merged_at: '2026-12-23T12:10:00Z', head: { sha: 'head-sha' }, merge_commit_sha: 'merge-sha' }
    const api = async (method: string, path: string) => ({ data: (() => {
      if (method === 'POST' && path === '/repos/acme/smoke/issues') return issue
      if (method === 'GET' && path.startsWith('/repos/acme/smoke/pulls?')) return [pr]
      if (method === 'GET' && path.includes('/timeline')) return [{ event: 'cross-referenced', source: { issue: { number: 11, pull_request: {} } } }]
      if (method === 'GET' && path === '/repos/acme/smoke/pulls/11') return mergedPr
      if (method === 'GET' && path.includes('/pulls/11/files')) return [{ filename: 'README.md', patch: '+Live smoke 20261223T120000' }]
      if (method === 'GET' && path === '/repos/acme/smoke/commits/merge-sha') return { parents: [{ sha: 'head-sha' }] }
      if (method === 'GET' && path === '/repos/acme/smoke/issues/4') return { ...issue, state: 'closed' }
      if (method === 'GET' && path.startsWith('/repos/acme/smoke/releases/tags/')) return { tag_name: path.split('/').pop(), html_url: 'https://github.com/acme/smoke/releases/tag/test' }
      throw new Error(`unexpected ${method} ${path}`)
    })() })
    const result = await runLiveSmoke({ repo: 'acme/smoke', agent: 'agent-bot', db: dbPath, timeoutSeconds: 60, pollSeconds: 1, stamp: '20261223T120000', dryRun: false, out: join(dir, 'out.json'), titlePrefix: '[live-smoke]' }, { api, now: () => Date.parse('2026-12-23T12:09:00Z'), pause: async () => {} })
    expect(result).toMatchObject({ ok: true, issue: { number: 4 }, pr: { number: 11, mergeCommit: 'merge-sha' }, acceptance: { verified: true, acceptanceId: 'a1' }, review: { approved: true, reviewId: 'r1' } })
    expect(result.release).toMatchObject({ tag: 'dsh-20261223-merge-sh' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
