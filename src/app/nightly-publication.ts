/** Publish only nightly-owned working-tree files to a dedicated branch and open a PR; never pushes main. */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

/** Git push credentials for Nightly branches: use the same publishing account as the PR author so last-push approval can come from the other account. */
export function nightlyPushEnvironment(env: NodeJS.ProcessEnv, ghConfig: string, publisherToken: string): NodeJS.ProcessEnv {
  return { ...env, GH_CONFIG_DIR: ghConfig, ...(publisherToken ? { GH_TOKEN: publisherToken } : {}) }
}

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

async function githubApi(gh: string, repo: string, env: NodeJS.ProcessEnv, cwd: string, payloadDir: string,
  method: string, path: string, payload?: unknown, counter = { value: 0 }): Promise<unknown> {
  const args = ['api', '--method', method, `repos/${repo}${path}`]
  if (payload !== undefined) {
    const file = join(payloadDir, `api-${++counter.value}.json`); writeFileSync(file, JSON.stringify(payload)); args.push('--input', file)
  }
  const result = await run(gh, args, { cwd, env }); const text = checked(result, `GitHub API ${method} ${path}`)
  try { return JSON.parse(text) } catch { throw new Error(`GitHub API ${method} ${path} returned non-JSON output`) }
}

/** GitHub Git Data API transport used when the local DSH process has no proxy route for a git smart-HTTP push. */
async function publishViaGitHubApi(input: PublicationsGitInput, files: string[], env: NodeJS.ProcessEnv, temp: string): Promise<{ branch: string; commit: string }> {
  const api = (method: string, path: string, payload?: unknown) => githubApi(input.gh, input.repo, input.apiEnv, input.root, temp, method, path, payload)
  const main = await api('GET', '/git/ref/heads/main') as { object?: { sha?: string } }
  const baseSha = main.object?.sha; if (!baseSha) throw new Error('GitHub main ref did not include a commit SHA')
  const baseCommit = await api('GET', `/git/commits/${baseSha}`) as { tree?: { sha?: string } }
  const baseTree = baseCommit.tree?.sha; if (!baseTree) throw new Error('GitHub main commit did not include a tree SHA')
  const tree = []
  for (const relative of files) {
    const content = readFileSync(resolve(temp, relative)).toString('base64')
    const blob = await api('POST', '/git/blobs', { content, encoding: 'base64' }) as { sha?: string }
    if (!blob.sha) throw new Error(`GitHub blob creation returned no SHA for ${relative}`)
    tree.push({ path: relative, mode: '100644', type: 'blob', sha: blob.sha })
  }
  const createdTree = await api('POST', '/git/trees', { base_tree: baseTree, tree }) as { sha?: string }
  if (!createdTree.sha) throw new Error('GitHub tree creation returned no SHA')
  const createdCommit = await api('POST', '/git/commits', { message: `nightly: record ${input.date} lessons and tests`, tree: createdTree.sha, parents: [baseSha] }) as { sha?: string }
  if (!createdCommit.sha) throw new Error('GitHub commit creation returned no SHA')
  const branch = nightlyBranchName(input.date, createdCommit.sha)
  await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: createdCommit.sha })
  return { branch, commit: createdCommit.sha }
}

interface PublicationsGitInput { gh: string; repo: string; root: string; date: string; apiEnv: NodeJS.ProcessEnv }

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
    const owner = input.repo.split('/')[0] ?? ''
    const authEnv = { cwd: input.root, env: { ...env, GH_CONFIG_DIR: ghConfig } }
    const ownerToken = await run(gh, ['auth', 'token', '--hostname', 'github.com', '--user', owner], authEnv)
    const agentLogin = input.agentLogin?.trim()
    const agentToken = agentLogin
      ? await run(gh, ['auth', 'token', '--hostname', 'github.com', '--user', agentLogin], authEnv)
      : undefined
    // The branch pusher and PR author must be the same account; otherwise branch protection's last-push approval rule
    // cannot be satisfied by the only other account (GitHub also forbids approving one's own PR).
    const token = agentToken?.code === 0 && agentToken.stdout.trim() ? agentToken.stdout.trim()
      : ownerToken.code === 0 ? ownerToken.stdout.trim() : ''
    const apiEnv = { ...env, GH_CONFIG_DIR: ghConfig, ...(token ? { GH_TOKEN: token } : {}) }
    let commit = checked(await run(git, ['-C', temp, 'rev-parse', 'HEAD'], { cwd: temp, env }), 'git rev-parse HEAD')
    let branch = nightlyBranchName(input.date, commit)
    const push = await run(git, ['-C', temp, '-c', 'http.version=HTTP/1.1', '-c', 'credential.helper=', '-c', `credential.helper=!${gh} auth git-credential`,
      'push', 'origin', `HEAD:refs/heads/${branch}`], { cwd: temp, env: nightlyPushEnvironment(env, ghConfig, token) })
    if (push.code !== 0 || push.error) {
      const pushError = (push.error ?? push.stderr ?? push.stdout).trim().slice(-1500)
      try {
        const fallback = await publishViaGitHubApi({ gh, repo: input.repo, root: input.root, date: input.date, apiEnv }, files, env, temp)
        commit = fallback.commit; branch = fallback.branch
      } catch (error) {
        throw new Error(`git push nightly branch failed: ${pushError}; GitHub API fallback failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const mention = input.agentLogin ? `@${input.agentLogin}` : ''
    const body = [`Nightly automation proposal for ${input.date}.`, '', 'Generated by the independent nightly DSH Session from nightly-only files: LESSONS.md and validated regression tests.', '',
      mention ? `${mention} Please route this PR through the normal host acceptance and superagent review before merge.` : 'Please route this through the normal host acceptance and superagent review before merge.', '',
      input.bodyNote ?? ''].filter(Boolean).join('\n')
    const payloadFile = join(temp, 'pr.json')
    writeFileSync(payloadFile, JSON.stringify({ title: `nightly: record ${input.date} lessons and tests`, head: branch, base: 'main', body }))
    const pr = await run(gh, ['api', '--method', 'POST', `repos/${input.repo}/pulls`, '--input', payloadFile], { cwd: input.root, env: apiEnv })
    if (pr.code !== 0) return { ok: false, branch, commit, error: `GitHub PR creation failed: ${(pr.stderr || pr.stdout).trim().slice(-1500)}` }
    let parsed: { html_url?: string; number?: number } = {}
    try { parsed = JSON.parse(pr.stdout) as typeof parsed } catch { /* keep branch even when output is not JSON */ }
    return { ok: true, branch, commit, ...(parsed.html_url ? { prUrl: parsed.html_url } : {}), ...(parsed.number ? { prNumber: parsed.number } : {}) }
  } finally {
    if (added) { await run(git, ['-C', input.root, 'worktree', 'remove', '--force', temp], { cwd: input.root, env }).catch(() => undefined) }
    rmSync(temp, { recursive: true, force: true })
  }
}
