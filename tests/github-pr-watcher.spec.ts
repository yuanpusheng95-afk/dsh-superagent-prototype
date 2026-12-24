import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { GitHubPrWatcher, nightlyPullTrigger, type PullRequestRow } from '../src/app/github-pr-watcher.ts'

const pr = (overrides: Partial<PullRequestRow> = {}): PullRequestRow => ({ number: 12, title: 'nightly: record lessons', body: '@agent-bot nightly proposal', html_url: 'https://github.com/acme/widgets/pull/12', draft: false, user: { login: 'owner', type: 'User' }, head: { ref: 'nightly/2026-12-24-abcdef01', sha: 'a'.repeat(40) }, ...overrides })

it('builds the normal GitHub PR trigger only for open non-draft nightly/* PRs', () => {
  const trigger = nightlyPullTrigger(pr(), 'agent-bot')!
  expect(trigger).toMatchObject({ source: 'github', addressed: 'mention', human: true, channel: { source: 'github', thread: 'github:12' }, meta: { number: 12, isPr: true, prAuthor: 'owner', kind: 'pull' } })
  expect(trigger.text).toContain('@agent-bot')
  expect(nightlyPullTrigger(pr({ head: { ref: 'feature/x', sha: 'b'.repeat(40) } }), 'agent-bot')).toBeUndefined()
  expect(nightlyPullTrigger(pr({ draft: true }), 'agent-bot')).toBeUndefined()
})

it('actively polls a nightly PR into receive once and persists its seen key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-watcher-'))
  try {
    const seenFile = join(dir, 'nightly/watcher-seen.json'); const receive = vi.fn(); const listPulls = vi.fn(async () => [pr(), pr({ number: 13, head: { ref: 'feature/other', sha: 'c'.repeat(40) } })])
    const watcher = new GitHubPrWatcher({ repo: 'acme/widgets', seenFile, agentLogin: 'agent-bot', receive, listPulls, pollSeconds: 30 })
    await expect(watcher.pollOnce()).resolves.toBe(1)
    expect(receive).toHaveBeenCalledTimes(1); expect(receive.mock.calls[0]![0]).toMatchObject({ source: 'github', addressed: 'mention', meta: { isPr: true, number: 12 } })
    await expect(watcher.pollOnce()).resolves.toBe(0)
    expect(receive).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(seenFile, 'utf8'))).toHaveProperty(`12:${'a'.repeat(40)}`)
    listPulls.mockResolvedValueOnce([pr({ head: { ref: 'nightly/2026-12-24-abcdef01', sha: 'd'.repeat(40) } })])
    await expect(watcher.pollOnce()).resolves.toBe(1)
    expect(receive).toHaveBeenCalledTimes(2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
