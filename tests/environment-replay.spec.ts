/** Real git/subprocess integration for Coding Environment Pack replay; unlike the runtime tests this uses real worktrees and commands. */
import { execFileSync, spawn as childSpawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { Store } from '../src/app/store.ts'
import { EnvironmentPack } from '../src/environment/engine.ts'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

/** Minimal local adapter exposing Node's child_process through the SubprocessRuntime shape captureAsWorker reads. */
const localSubprocess = {
  spawn(spec: { argv: readonly string[]; cwd: string; env?: Record<string, string> }) {
    if (spec.argv[0] === 'gh' || spec.argv[0] === 'git') {
      // Keep git hermetic and independent of the developer's global configuration.
      if (spec.argv[0] === 'git') {
        const child = childSpawn(spec.argv[0], [...spec.argv.slice(1)], { cwd: spec.cwd, env: { ...process.env, ...spec.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] })
        return collect(child)
      }
    }
    const child = childSpawn(spec.argv[0]!, spec.argv.slice(1), { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: ['ignore', 'pipe', 'pipe'] })
    return collect(child)
  },
} as unknown as SubprocessRuntime

function collect(child: ReturnType<typeof childSpawn>) {
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', chunk => { stdout += String(chunk) })
  child.stderr?.on('data', chunk => { stderr += String(chunk) })
  const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ exitCode: code, signal }))
  })
  const reader = (text: () => string) => ({ readFrom: () => ({ text: text(), nextOffset: text().length, lossy: false }) })
  return { done, collected: { stdout: reader(() => stdout), stderr: reader(() => stderr) } }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } }).trim()
}

it('replays a proposed gate in real detached git worktrees against a bad and a fixed commit, then approves it into the pack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-env-replay-test-'))
  directories.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  writeFileSync(join(repo, 'value.txt'), 'broken\n')
  git(repo, 'add', 'value.txt')
  git(repo, '-c', 'user.name=Tester', '-c', 'user.email=tester@example.com', 'commit', '-q', '-m', 'broken state')
  const broken = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'value.txt'), 'fixed\n')
  git(repo, 'add', 'value.txt')
  git(repo, '-c', 'user.name=Tester', '-c', 'user.email=tester@example.com', 'commit', '-q', '-m', 'fixed state')
  const fixed = git(repo, 'rev-parse', 'HEAD')

  const store = new Store(join(root, 'state', 'orchestrator.sqlite'))
  try {
    const pack = new EnvironmentPack({ store, subprocess: localSubprocess, lifetime: new AbortController().signal })
    const rework = pack.recordManualCase({ kind: 'human_rework', title: 'Broken value', summary: 'Review rejected the broken state.',
      tags: ['test'], snapshot: { directory: repo, commit: broken, branch: 'main' } })
    const accepted = pack.recordManualCase({ kind: 'human_accepted', title: 'Fixed value', summary: 'Review accepted the fixed state.',
      tags: ['test'], snapshot: { directory: repo, commit: fixed, branch: 'main' } })
    const command = `'${process.execPath}' -e "const fs=require('fs');if(fs.readFileSync('value.txt','utf8').trim()!=='fixed')process.exit(1)"`
    const candidate = pack.createCandidate({ title: 'Reject broken value', rationale: 'The rejected snapshot must fail this check while the fixed snapshot passes.',
      proposal: { kind: 'gate', gate: { id: 'value-is-fixed', name: 'Value must be fixed', command, timeoutSeconds: 10 } }, caseIds: [rework.id, accepted.id] })
    const replayed = await pack.replayCandidate(candidate.id)
    expect(replayed.status).toBe('replay_passed')
    expect(replayed.replay.results).toEqual([
      expect.objectContaining({ caseId: rework.id, expected: 'fail', actual: 'fail', ok: true, exitCode: 1 }),
      expect.objectContaining({ caseId: accepted.id, expected: 'pass', actual: 'pass', ok: true, exitCode: 0 }),
    ])
    expect(pack.active().gates).toEqual([])
    expect(pack.approveCandidate(candidate.id, 'tester', 'Replayed against both commits.').pack.gates).toEqual([expect.objectContaining({ id: 'value-is-fixed' })])
    // Replay left the source repository and its worktree registrations untouched.
    expect(git(repo, 'status', '--porcelain')).toBe('')
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('dsh-superagent-replay-')
  } finally { store.close() }
})
