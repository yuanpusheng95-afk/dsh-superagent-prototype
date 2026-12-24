/** Plugin-owned GitHub watcher loop: actively polls open nightly PRs and feeds them into the normal DSH Source lane. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { key, type Trigger } from '../core/index.ts'
import { githubChannel, mentions } from '../sources/github-trigger.ts'

export interface PullRequestRow {
  number: number; title: string; body?: string | null; html_url: string; draft?: boolean
  user: { login: string; type?: string }; head: { ref: string; sha: string }
}
export interface GitHubPrWatcherOptions {
  repo: string; seenFile: string; agentLogin: string; receive: (trigger: Trigger) => unknown
  pollSeconds?: number; enabled?: boolean; onError?: (error: unknown) => void
  listPulls?: () => Promise<PullRequestRow[]>; setTimer?: (callback: () => void, delayMs: number) => () => void
}

function ghListPulls(repo: string, env: NodeJS.ProcessEnv, gh = '/usr/local/bin/gh'): Promise<PullRequestRow[]> {
  return new Promise((resolve, reject) => {
    let stdout = ''; let stderr = ''
    const child = spawn(gh, ['api', `repos/${repo}/pulls?state=open&per_page=100`], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.once('error', reject)
    child.once('close', code => { if (code !== 0) return reject(new Error(`gh pulls failed (${code}): ${stderr.slice(-800)}`)); try { resolve(JSON.parse(stdout) as PullRequestRow[]) } catch (error) { reject(error) } })
  })
}

/** Build the same PR trigger shape the GitHub Source emits, so the existing master/worker/review lane handles it. */
export function nightlyPullTrigger(pr: PullRequestRow, agentLogin: string, at = new Date().toISOString()): Trigger | undefined {
  if (!pr.head?.ref?.startsWith('nightly/') || pr.draft || !pr.user?.login) return undefined
  const human = pr.user.login.toLowerCase() !== agentLogin.toLowerCase()
  const body = pr.body ?? ''
  return { id: key('github-issue', String(pr.number)), source: 'github', threads: [{ source: 'github', id: String(pr.number) }],
    actor: { source: 'github', id: pr.user.login }, human, at, text: `${pr.title}\n\n${body}`,
    ...(mentions(body, agentLogin) ? { addressed: 'mention' as const } : {}),
    channel: githubChannel(pr.number, pr.html_url), url: pr.html_url,
    meta: { number: pr.number, isPr: true, prAuthor: pr.user.login, kind: 'pull' } }
}

/** One plugin-lifetime timer; it queries GitHub itself instead of depending on notification delivery or observePulls. */
export class GitHubPrWatcher {
  private readonly pollSeconds: number
  private readonly enabled: boolean
  private readonly setTimer: (callback: () => void, delayMs: number) => () => void
  private readonly list: () => Promise<PullRequestRow[]>
  private readonly onError: (error: unknown) => void
  private cancelTimer?: () => void
  private timerStarted = false
  private polling = false
  private readonly seen: Record<string, string>

  constructor(private readonly options: GitHubPrWatcherOptions) {
    this.pollSeconds = options.pollSeconds ?? 60
    this.enabled = options.enabled !== false && this.pollSeconds > 0
    this.setTimer = options.setTimer ?? ((callback, delayMs) => { const timer = setTimeout(callback, delayMs); timer.unref?.(); return () => clearTimeout(timer) })
    this.onError = options.onError ?? (() => {})
    this.list = options.listPulls ?? (() => ghListPulls(options.repo, { ...process.env,
      GH_CONFIG_DIR: process.env.CODING_LANE_GH_CONFIG || join(process.env.HOME || homedir(), '.config', 'gh') }))
    try { this.seen = JSON.parse(readFileSync(options.seenFile, 'utf8')) as Record<string, string> } catch { this.seen = {} }
  }

  start(): void {
    if (!this.enabled || this.timerStarted) return
    this.timerStarted = true
    void this.pollOnce()
    this.cancelTimer = this.setTimer(() => { void this.pollOnce() }, this.pollSeconds * 1000)
  }
  stop(): void { this.timerStarted = false; this.cancelTimer?.(); this.cancelTimer = undefined }

  async pollOnce(): Promise<number> {
    if (this.polling || !this.enabled) return 0
    this.polling = true
    try {
      let delivered = 0
      for (const pr of await this.list()) {
        const trigger = nightlyPullTrigger(pr, this.options.agentLogin)
        if (!trigger) continue
        const seenKey = `${pr.number}:${pr.head.sha}`
        if (this.seen[seenKey]) continue
        await this.options.receive(trigger)
        this.seen[seenKey] = new Date().toISOString(); delivered++
      }
      if (delivered) {
        mkdirSync(dirname(this.options.seenFile), { recursive: true })
        writeFileSync(this.options.seenFile, JSON.stringify(this.seen, null, 2) + '\n')
      }
      return delivered
    } catch (error) { this.onError(error); return 0 } finally { this.polling = false }
  }
}
