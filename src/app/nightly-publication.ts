/** Publish only nightly-owned working-tree files to a dedicated branch and open a PR; never pushes main. */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export interface NightlyPublication {
  ok: boolean; branch?: string; commit?: string; prUrl?: string; prNumber?: number; error?: string
}
export interface PublishNightlyInput {
  root: string; stateDir: string; date: string; files: string[]; repo: string; agentLogin?: string; sessionId?: string
  bodyNote?: string; env?: NodeJS.ProcessEnv; gitBin?: string; ghBin?: string
}

export const nightlyBranchName = (date: string, commit: string): string => `nightly/${date}-${commit.slice(0, 8)}`

interface RunResult { code: number | null; stdout: string; stderr: string; error?: string }
function run(command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number }): Promise<RunResult> {
  return new Promise(resolveRun => {
    let stdout = ''; let stderr = ''; let settled = false
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    const finish = (result: RunResult) => { if (!settled) { settled = true; clearTimeout(timer); resolveRun(result) } }
    child.stdout?.on('data', chunk => { if (stdout.length < 2_000_000) stdout += String(chunk) })
    child.stderr?.on('data', chunk => { if (stderr.length < 2_000_000) stderr += String(chunk) })
    child.once('error', error => finish({ code: null, stdout, stderr, error: error.message }))
    child.once('close', code => finish({ code, stdout, stderr }))
    if (options.input !== undefined) { child.stdin?.end(options.input) }
    const timer = setTimeout(() => { try { child.kill('SIGTERM') } catch { /* already gone */ } finish({ code: null, stdout, stderr, error: 'command timed out' }) }, options.timeoutMs ?? 120_000)
    timer.unref?.()
  })
}
const checked = (result: RunResult, activity: string): string => {
  if (result.code !== 0 || result.error) throw new Error(`${activity} failed: ${(result.error ?? result.stderr).trim().slice(-1500)}`)
  return result.stdout.trim()
}

/**
 * Create a temporary detached worktree at HEAD, copy only the passed nightly-owned files, commit and push a new
 * nightly/<date>-<commit> branch, then open a PR. Never advances local or remote main.
 */
export async function publishNightlyBranch(input: PublishNightlyInput): Promise<NightlyPublication> {
  const files = [...new Set(input.files.filter(relative => relative === 'LESSONS.md' || /^tests\/[a-z0-9][a-z0-9._-]*\.(spec|test)\.(ts|tsx|mjs)$/.test(relative)))]
  if (!files.length) return { ok: true }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^[^/\s]+\/[^/\s]+$/.test(input.repo)) throw new Error('invalid nightly publication input')
  const env: NodeJS.ProcessEnv = { ...(input.env ?? process.env), GIT_TERMINAL_PROMPT: '0' }
  const git = input.gitBin ?? '/usr/bin/git'; const gh = input.ghBin ?? '/usr/local/bin/gh'
  const ghConfig = env.CODING_LANE_GH_CONFIG || join(env.HOME || homedir(), '.config', 'gh')
  mkdirSync(join(input.stateDir, 'nightly'), { recursive: true })
  const temp = join(input.stateDir, 'nightly', `worktree-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
  let added = false
  try {
    checked(await run(git, ['-C', input.root, 'worktree', 'add', '--detach', temp, 'HEAD'], { cwd: input.root, env }), 'git worktree add')
    added = true
    for (const relative of files) {
      const source = resolve(input.root, relative); const target = resolve(temp, relative)
      if (!existsSync(source) || !target.startsWith(resolve(temp) + '/')) throw new Error(`nightly file is unavailable: ${relative}`)
      mkdirSync(dirname(target), { recursive: true }); copyFileSync(source, target)
    }
    checked(await run(git, ['-C', temp, 'add', '--', ...files], { cwd: temp, env }), 'git add')
    const status = checked(await run(git, ['-C', temp, 'status', '--porcelain'], { cwd: temp, env }), 'git status')
    if (!status) return { ok: true }
    checked(await run(git, ['-C', temp, '-c', 'user.name=dsh-superagent-nightly', '-c', 'user.email=nightly@users.noreply.github.com', 'commit', '-m', `nightly: record ${input.date} lessons and tests`], { cwd: temp, env }), 'git commit')
    const commit = checked(await run(git, ['-C', temp, 'rev-parse', 'HEAD'], { cwd: temp, env }), 'git rev-parse HEAD')
    const branch = nightlyBranchName(input.date, commit)
    checked(await run(git, ['-C', temp, '-c', 'http.version=HTTP/1.1', '-c', 'credential.helper=', '-c', `credential.helper=!${gh} auth git-credential`,
      'push', 'origin', `HEAD:refs/heads/${branch}`], { cwd: temp, env: { ...env, GH_CONFIG_DIR: ghConfig } }), 'git push nightly branch')
    const owner = input.repo.split('/')[0] ?? ''
    const ownerToken = await run(gh, ['auth', 'token', '--hostname', 'github.com', '--user', owner], { cwd: input.root, env: { ...env, GH_CONFIG_DIR: ghConfig } })
    const token = ownerToken.code === 0 ? ownerToken.stdout.trim() : ''
    const mention = input.agentLogin ? `@${input.agentLogin}` : ''
    const body = [`Nightly automation proposal for ${input.date}.`, '', 'Generated by the independent nightly DSH Session from nightly-only files: LESSONS.md and validated regression tests.', '',
      mention ? `${mention} Please route this PR through the normal host acceptance and superagent review before merge.` : 'Please route this through the normal host acceptance and superagent review before merge.', '',
      input.bodyNote ?? ''].filter(Boolean).join('\n')
    const payloadFile = join(temp, 'pr.json')
    writeFileSync(payloadFile, JSON.stringify({ title: `nightly: record ${input.date} lessons and tests`, head: branch, base: 'main', body }))
    const pr = await run(gh, ['api', '--method', 'POST', `repos/${input.repo}/pulls`, '--input', payloadFile], { cwd: input.root, env: { ...env, GH_CONFIG_DIR: ghConfig, ...(token ? { GH_TOKEN: token } : {}) } })
    if (pr.code !== 0) return { ok: false, branch, commit, error: `GitHub PR creation failed: ${(pr.stderr || pr.stdout).trim().slice(-1500)}` }
    let parsed: { html_url?: string; number?: number } = {}
    try { parsed = JSON.parse(pr.stdout) as typeof parsed } catch { /* keep branch even when output is not JSON */ }
    return { ok: true, branch, commit, ...(parsed.html_url ? { prUrl: parsed.html_url } : {}), ...(parsed.number ? { prNumber: parsed.number } : {}) }
  } finally {
    if (added) { await run(git, ['-C', input.root, 'worktree', 'remove', '--force', temp], { cwd: input.root, env }).catch(() => undefined) }
    rmSync(temp, { recursive: true, force: true })
  }
}
