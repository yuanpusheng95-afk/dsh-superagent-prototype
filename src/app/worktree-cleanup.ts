/** Automatic retention cleanup for clean, merged Ticket worktrees; never removes live, dirty, or unmerged work. */
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { Ticket } from '../core/index.ts'
import { captureAsWorker } from '../infra/environment.ts'

export interface WorktreeCleanupOptions {
  stateDir: string
  subprocess: SubprocessRuntime
  lifetime?: AbortSignal
  now?: () => number
  retentionDays?: number
  timeoutMs?: number
}

export interface WorktreeCleanupResult {
  removed: string[]
  skipped: { directory: string; reason: string }[]
}

/**
 * Remove clean worktrees for merged Tickets that ended before the retention cutoff.
 * Worktree branches are kept, and any dirty, unregistered, or unreadable worktree is left untouched.
 */
export async function cleanupEndedWorktrees(tickets: readonly Ticket[], options: WorktreeCleanupOptions): Promise<WorktreeCleanupResult> {
  const result: WorktreeCleanupResult = { removed: [], skipped: [] }
  const repoBase = join(options.stateDir, 'repo-base')
  if (!existsSync(join(repoBase, '.git'))) return result
  const rawRetention = options.retentionDays ?? Number(process.env.DSH_SUPERAGENT_WORKTREE_RETENTION_DAYS ?? 7)
  const retentionDays = Number.isFinite(rawRetention) ? Math.max(0, rawRetention) : 7
  const now = options.now?.() ?? Date.now()
  const cutoff = now - retentionDays * 86_400_000
  const timeoutMs = options.timeoutMs ?? 60_000
  const signalFor = (): AbortSignal => {
    const timeout = AbortSignal.timeout(timeoutMs)
    return options.lifetime ? AbortSignal.any([options.lifetime, timeout]) : timeout
  }
  const git = (args: string[], cwd: string) => captureAsWorker(options.subprocess, ['git', ...args], cwd, signalFor(), undefined,
    { stdout: 1 << 16, stderr: 1 << 16 })
  const list = await git(['-C', repoBase, 'worktree', 'list', '--porcelain'], repoBase)
  if (list.exitCode !== 0) return result
  const registered = new Set(list.stdout.split('\n').filter(line => line.startsWith('worktree '))
    .map(line => resolve(line.slice('worktree '.length).trim())))
  for (const ticket of tickets) {
    const ended = ticket.ended
    if (!ended || ended.outcome !== 'merged' || !ended.at || Date.parse(ended.at) > cutoff) continue
    const directory = ticket.execution?.directory
    if (!directory) continue
    const path = resolve(directory)
    if (!registered.has(path)) {
      result.skipped.push({ directory, reason: 'not a registered Git worktree' })
      continue
    }
    if (!existsSync(path)) {
      result.skipped.push({ directory, reason: 'directory is already missing' })
      continue
    }
    const status = await git(['-C', path, 'status', '--porcelain', '--untracked-files=normal'], path)
    if (status.exitCode !== 0) {
      result.skipped.push({ directory, reason: `could not inspect worktree: ${(status.error ?? status.stderr).trim().slice(0, 200)}` })
      continue
    }
    if (status.stdout.trim()) {
      result.skipped.push({ directory, reason: 'worktree has uncommitted or untracked files' })
      continue
    }
    const remove = await git(['-C', repoBase, 'worktree', 'remove', '--force', path], repoBase)
    if (remove.exitCode !== 0) {
      result.skipped.push({ directory, reason: `git worktree remove failed: ${(remove.error ?? remove.stderr).trim().slice(0, 200)}` })
      continue
    }
    result.removed.push(directory)
  }
  return result
}
