import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { Ticket } from '../src/core/index.ts'
import { cleanupEndedWorktrees } from '../src/app/worktree-cleanup.ts'

const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
function fakeSubprocess(responses: Record<string, { exitCode: number; stdout?: string; stderr?: string }>) {
  const calls: string[][] = []
  const subprocess = {
    spawn: (spec: { argv: string[] }) => {
      calls.push(spec.argv)
      const response = responses[spec.argv.join(' ')] ?? { exitCode: 1, stderr: 'unexpected git command' }
      return { done: Promise.resolve({ exitCode: response.exitCode, signal: null }),
        collected: { stdout: reader(response.stdout ?? ''), stderr: reader(response.stderr ?? '') } }
    },
  } as unknown as SubprocessRuntime
  return { subprocess, calls }
}

const ended = (at: string, outcome: 'merged' | 'closed' | 'dropped') => ({ at, by: 'executor' as const, outcome })
const ticket = (id: string, directory: string, endedAt: string, outcome: 'merged' | 'closed' | 'dropped' = 'merged'): Ticket => ({
  id, title: id, decisionId: `d-${id}`, mandate: { strength: 'explicit', policyVersion: '', basis: { via: 'listed' },
    actor: { source: 'feishu', id: 'ou_a' }, scope: '' }, channels: [], assignments: [], inputs: [], undelivered: [],
  createdAt: '2026-12-20T00:00:00Z', updatedAt: endedAt, origin: { triggerId: `t-${id}`, triggerIds: [`t-${id}`] },
  execution: { name: id, directory, assignment: '' }, ended: ended(endedAt, outcome),
})

it('removes only clean merged worktrees older than the retention window and keeps dirty or unmerged work', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'worktree-cleanup-'))
  try {
    const repoBase = join(stateDir, 'repo-base')
    mkdirSync(join(repoBase, '.git'), { recursive: true })
    const clean = join(stateDir, 'work', 'clean'); const dirty = join(stateDir, 'work', 'dirty')
    const unregistered = join(stateDir, 'work', 'unregistered'); const recent = join(stateDir, 'work', 'recent')
    for (const path of [clean, dirty, unregistered, recent]) mkdirSync(path, { recursive: true })
    const old = '2026-12-20T00:00:00Z'; const recentEnd = '2026-12-29T00:00:00Z'
    const listCommand = `git -C ${repoBase} worktree list --porcelain`
    const removeCommand = `git -C ${repoBase} worktree remove --force ${clean}`
    const { subprocess, calls } = fakeSubprocess({
      [listCommand]: { exitCode: 0, stdout: [
        `worktree ${repoBase}`, '', `worktree ${clean}`, '', `worktree ${dirty}`, '', `worktree ${recent}`, '',
      ].join('\n') },
      [`git -C ${clean} status --porcelain --untracked-files=normal`]: { exitCode: 0, stdout: '' },
      [`git -C ${dirty} status --porcelain --untracked-files=normal`]: { exitCode: 0, stdout: ' M src/a.ts\n' },
      [`git -C ${recent} status --porcelain --untracked-files=normal`]: { exitCode: 0, stdout: '' },
      [removeCommand]: { exitCode: 0 },
    })
    const result = await cleanupEndedWorktrees([
      ticket('clean', clean, old), ticket('dirty', dirty, old), ticket('unregistered', unregistered, old), ticket('recent', recent, recentEnd),
    ], { stateDir, subprocess, retentionDays: 7, now: () => Date.parse('2026-12-30T00:00:00Z') })
    expect(result.removed).toEqual([clean])
    expect(result.skipped).toEqual(expect.arrayContaining([
      { directory: dirty, reason: 'worktree has uncommitted or untracked files' },
      { directory: unregistered, reason: 'not a registered Git worktree' },
    ]))
    expect(calls).toContainEqual(['git', '-C', repoBase, 'worktree', 'remove', '--force', clean])
    expect(calls).not.toContainEqual(['git', '-C', repoBase, 'worktree', 'remove', '--force', dirty])
    expect(calls).not.toContainEqual(['git', '-C', recent, 'status', '--porcelain', '--untracked-files=normal'])
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
})

it('does nothing when no repo-base worktree store exists', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'worktree-cleanup-none-'))
  try {
    const { subprocess, calls } = fakeSubprocess({})
    const result = await cleanupEndedWorktrees([ticket('old', join(stateDir, 'work', 'old'), '2026-12-20T00:00:00Z')], { stateDir, subprocess })
    expect(result).toEqual({ removed: [], skipped: [] })
    expect(calls).toEqual([])
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
})
