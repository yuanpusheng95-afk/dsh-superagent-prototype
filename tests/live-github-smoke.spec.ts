import { expect, it } from 'vitest'
import { findLinkedPr, liveSmokeIssue, liveSmokeOptions } from '../scripts/live-github-smoke.mjs'

it('builds a docs-only smoke issue with a unique marker', () => {
  const issue = liveSmokeIssue({ stamp: '20261223T120000', agent: 'agent-bot', repo: 'acme/widgets' })
  expect(issue.title).toBe('[live-smoke] README smoke 20261223T120000')
  expect(issue.body).toContain('README.md')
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
