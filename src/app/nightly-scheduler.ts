/** In-process Magpie nightly scheduler: it lives with the superagent plugin, not in macOS LaunchAgent. */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface NightlyTrigger { reason: 'scheduled' | 'catch-up' }
export interface NightlySchedulerOptions {
  stateDir: string
  repo: string
  at?: string
  enabled?: boolean
  now?: () => Date
  setTimer?: (callback: () => void, delayMs: number) => () => void
  run?: (trigger: NightlyTrigger) => Promise<unknown>
  onError?: (error: unknown) => void
}

export const DEFAULT_NIGHTLY_AT = '03:17'

const pad = (value: number): string => String(value).padStart(2, '0')
export const localDate = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

export function parseNightlyAt(value = DEFAULT_NIGHTLY_AT): { hour: number; minute: number } {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error('nightly time must be HH:MM')
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

/** Next local wall-clock occurrence of the nightly time (today if still ahead, otherwise tomorrow). */
export function nextNightlyAt(now: Date, at = DEFAULT_NIGHTLY_AT): Date {
  const { hour, minute } = parseNightlyAt(at)
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  return next
}

/** Dates already having a nightly record; history is append-only, and a same-day manifest is the fallback. */
export function nightlyRunDates(stateDir: string): Set<string> {
  const directory = join(stateDir, 'nightly')
  const dates = new Set<string>()
  try {
    for (const line of readFileSync(join(directory, 'nightly-runs.jsonl'), 'utf8').split('\n')) {
      try {
        const item = JSON.parse(line) as { date?: unknown; startedAt?: unknown }
        if (typeof item.date === 'string') dates.add(item.date)
        else if (typeof item.startedAt === 'string') dates.add(localDate(new Date(item.startedAt)))
      } catch { /* Ignore a torn JSONL line; the next complete run still records its date. */ }
    }
  } catch { /* No history yet. */ }
  try {
    for (const file of readdirSync(directory)) {
      const match = /^nightly-run-(\d{4}-\d{2}-\d{2})\.json$/.exec(file)
      if (match) dates.add(match[1]!)
    }
  } catch { /* No directory yet. */ }
  return dates
}

/** The scheduler is owned by Runtime and disposed with its plugin lifetime. */
export class NightlyScheduler {
  private readonly at: string
  private readonly now: () => Date
  private readonly setTimer: (callback: () => void, delayMs: number) => () => void
  private readonly run: (trigger: NightlyTrigger) => Promise<unknown>
  private readonly onError: (error: unknown) => void
  private readonly enabled: boolean
  private readonly stateDir: string
  private started = false
  private running = false
  private cancelTimer?: () => void

  constructor(options: NightlySchedulerOptions) {
    this.stateDir = options.stateDir
    this.at = options.at ?? DEFAULT_NIGHTLY_AT
    parseNightlyAt(this.at)
    this.enabled = options.enabled !== false
    this.now = options.now ?? (() => new Date())
    this.setTimer = options.setTimer ?? ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs)
      timer.unref?.()
      return () => clearTimeout(timer)
    })
    this.run = options.run ?? (trigger => runNightlyTask({ stateDir: options.stateDir, repo: options.repo, reason: trigger.reason }))
    this.onError = options.onError ?? (() => {})
  }

  /** Start following local wall-clock time; a missed today run is caught up immediately. */
  start(): void {
    if (this.started || !this.enabled) return
    this.started = true
    const now = this.now()
    const { hour, minute } = parseNightlyAt(this.at)
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
    if (now.getTime() >= today.getTime() && !nightlyRunDates(this.stateDir).has(localDate(now))) void this.trigger('catch-up')
    else this.scheduleNext()
  }

  stop(): void { this.started = false; this.cancelTimer?.(); this.cancelTimer = undefined }

  private scheduleNext(): void {
    this.cancelTimer?.()
    const delay = Math.max(1000, nextNightlyAt(this.now(), this.at).getTime() - this.now().getTime())
    this.cancelTimer = this.setTimer(() => { this.cancelTimer = undefined; void this.trigger('scheduled') }, delay)
  }

  private async trigger(reason: NightlyTrigger['reason']): Promise<void> {
    if (!this.started || this.running) return
    this.running = true
    try { await this.run({ reason }) } catch (error) { this.onError(error) } finally {
      this.running = false
      if (this.started) this.scheduleNext()
    }
  }
}

export function resolveCodexBinary(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (env.NIGHTLY_AGENT_BIN) return env.NIGHTLY_AGENT_BIN
  const versions = join(home, '.nvm', 'versions', 'node')
  try {
    for (const version of readdirSync(versions).sort().reverse()) {
      const candidate = join(versions, version, 'bin', 'codex')
      if (existsSync(candidate)) return candidate
    }
  } catch { /* no nvm installation */ }
  for (const candidate of [join(home, '.local', 'bin', 'codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex']) if (existsSync(candidate)) return candidate
  return 'codex'
}

/** Locate the repository/file root containing the nightly runner from either src/ or bundled lib/. */
export function packageRoot(start = dirname(fileURLToPath(import.meta.url))): string {
  let current = start
  for (;;) {
    if (existsSync(join(current, 'scripts', 'nightly-run.mjs'))) return current
    const parent = dirname(current)
    if (parent === current) throw new Error('nightly-run.mjs not found from plugin bundle')
    current = parent
  }
}

/** Run the existing deterministic nightly wrapper in the background from the plugin-owned scheduler. */
export function runNightlyTask(input: { stateDir: string; repo: string; reason: NightlyTrigger['reason']; env?: NodeJS.ProcessEnv }): Promise<{ exitCode: number | null }> {
  const env = input.env ?? process.env
  const root = packageRoot()
  return new Promise(resolve => {
    const child = spawn(process.execPath, [join(root, 'scripts', 'nightly-run.mjs'), '--repo', input.repo,
      '--db', join(input.stateDir, 'orchestrator.sqlite'), '--out-dir', join(input.stateDir, 'nightly')], {
      cwd: root,
      env: {
        ...env,
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        NIGHTLY_AGENT_BIN: resolveCodexBinary(env),
        CODING_LANE_GH_CONFIG: env.CODING_LANE_GH_CONFIG || join(env.HOME || homedir(), '.config', 'gh'),
        NIGHTLY_TRIGGER: `superagent-plugin:${input.reason}`,
      },
      stdio: 'ignore',
    })
    child.once('error', () => resolve({ exitCode: null }))
    child.once('exit', exitCode => resolve({ exitCode }))
  })
}
