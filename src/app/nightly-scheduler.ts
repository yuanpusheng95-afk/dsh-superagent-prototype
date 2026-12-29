/** In-process Magpie nightly scheduler: it lives with the superagent plugin, not in macOS LaunchAgent. */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import { KV } from '../kv.ts'
import { applyNightlyTestProposalWithVerification } from './views/nightly.ts'
import { publishNightlyBranch, type NightlyPublication } from './nightly-publication.ts'

export interface NightlyTrigger { reason: 'scheduled' | 'catch-up' | 'manual' }
export interface NightlySchedulerOptions {
  stateDir: string
  repo: string
  at?: string
  enabled?: boolean
  now?: () => Date
  setTimer?: (callback: () => void, delayMs: number) => () => void
  run?: (trigger: NightlyTrigger) => Promise<unknown>
  onError?: (error: unknown) => void
  /** Wall-clock reconciliation interval while idle (default 60s); catches runs missed while the machine slept. */
  reconcileMs?: number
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
  private readonly reconcileMs: number
  private attemptedDate: string | undefined
  private started = false
  private running = false
  private cancelTimer?: () => void

  constructor(options: NightlySchedulerOptions) {
    this.stateDir = options.stateDir
    this.reconcileMs = Math.max(1000, options.reconcileMs ?? 60_000)
    this.at = options.at ?? DEFAULT_NIGHTLY_AT
    parseNightlyAt(this.at)
    this.enabled = options.enabled !== false
    this.now = options.now ?? (() => new Date())
    this.setTimer = options.setTimer ?? ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs)
      timer.unref?.()
      return () => clearTimeout(timer)
    })
    this.run = options.run ?? (async () => { throw new Error('nightly scheduler requires a run callback') })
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

  /** Start one manual run without adding another timer; false when disabled, stopped, or already running. */
  runNow(): boolean {
    if (!this.started || this.running) return false
    void this.trigger('manual')
    return true
  }

  private scheduleNext(): void {
    this.cancelTimer?.()
    const now = this.now()
    const remaining = nextNightlyAt(now, this.at).getTime() - now.getTime()
    const onTime = remaining <= this.reconcileMs
    const delay = Math.max(1000, Math.min(remaining, this.reconcileMs))
    this.cancelTimer = this.setTimer(() => { this.cancelTimer = undefined; this.reconcile(onTime) }, delay)
  }

  /** Wall-clock reconciliation after wake: run today if the schedule passed and no run/manual attempt exists. */
  private reconcile(onTime: boolean): void {
    if (!this.started) return
    const now = this.now()
    const { hour, minute } = parseNightlyAt(this.at)
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
    const date = localDate(now)
    if (now.getTime() >= target.getTime() && this.attemptedDate !== date && !nightlyRunDates(this.stateDir).has(date)) {
      void this.trigger(onTime ? 'scheduled' : 'catch-up')
      return
    }
    this.scheduleNext()
  }

  private async trigger(reason: NightlyTrigger['reason']): Promise<void> {
    if (!this.started || this.running) return
    this.running = true
    this.attemptedDate = localDate(this.now())
    try { await this.run({ reason }) } catch (error) { this.onError(error) } finally {
      this.running = false
      if (this.started) this.scheduleNext()
    }
  }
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

/** Read the last durable assistant text from a DSH Session event log. */
export function lastAssistantText(events: readonly unknown[]): string {
  let text = ''
  for (const item of events) {
    if (!item || typeof item !== 'object' || (item as { type?: unknown }).type !== 'assistant/message') continue
    const content = (item as { data?: { message?: { content?: unknown[] } } }).data?.message?.content
    if (!Array.isArray(content)) continue
    const current = content.filter((block): block is { type: 'text'; text: string } => !!block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string').map(block => block.text).join('\n').trim()
    if (current) text = current
  }
  return text
}

interface SpawnResult { exitCode: number | null; stdout: string; stderr: string; error?: string }
function spawnCapture(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<SpawnResult> {
  return new Promise(resolve => {
    let stdout = ''; let stderr = ''
    const child = spawn(process.execPath, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...(options.env ?? process.env), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } })
    child.stdout?.on('data', chunk => { if (stdout.length < 1_000_000) stdout += String(chunk) })
    child.stderr?.on('data', chunk => { if (stderr.length < 1_000_000) stderr += String(chunk) })
    child.once('error', error => resolve({ exitCode: null, stdout, stderr, error: error.message }))
    child.once('exit', exitCode => resolve({ exitCode, stdout, stderr }))
  })
}

function kvJson(db: DatabaseSync, key: string): unknown {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
  return row ? JSON.parse(row.value) : undefined
}

interface DshNightlyAgent {
  whenIdle(): Promise<void>
  session: { snapshotEvents(): readonly unknown[] }
  cancel?(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): void
}

export interface NightlyGateCandidate {
  id: string; title: string; command: string; timeoutSeconds: number; rationale: string; caseIds: string[]
}
export interface NightlyGateEnvironment {
  createCandidate(input: unknown): { id: string }
  replayCandidate(id: string): Promise<{ status: string; replay?: { summary?: string } }>
  approveCandidate(id: string, by?: string, note?: string): unknown
  rejectCandidate?(id: string, by?: string, note?: string): unknown
}
export interface NightlyGateDecision { id: string; status: 'approved' | 'rejected' | 'skipped'; candidateId?: string; reason?: string }
export interface NightlyTestCandidate { id: string; title: string; path: string; content: string; rationale: string; caseIds: string[] }
export interface NightlyTestDecision { id: string; title: string; path: string; status: 'proposed' | 'skipped' | 'applied'; artifact?: string; reason?: string }

/** Stage and deterministically replay nightly gate proposals; only replay_passed gates are approved. */
export async function promoteNightlyGateCandidates(environment: NightlyGateEnvironment, candidates: NightlyGateCandidate[], options: { by?: string; note?: string } = {}): Promise<NightlyGateDecision[]> {
  const decisions: NightlyGateDecision[] = []
  for (const gate of candidates) {
    try {
      const created = environment.createCandidate({ title: gate.title, rationale: gate.rationale, proposal: { kind: 'gate',
        gate: { id: gate.id, name: gate.title, command: gate.command, timeoutSeconds: gate.timeoutSeconds } }, caseIds: gate.caseIds })
      const replayed = await environment.replayCandidate(created.id)
      if (replayed.status === 'replay_passed') {
        environment.approveCandidate(created.id, options.by ?? 'nightly-reflection', options.note ?? 'Approved after deterministic nightly replay')
        decisions.push({ id: gate.id, candidateId: created.id, status: 'approved' })
      } else {
        try { environment.rejectCandidate?.(created.id, options.by ?? 'nightly-reflection', `Nightly gate replay did not pass: ${replayed.replay?.summary ?? replayed.status}`) } catch { /* leave visible if rejection is unavailable */ }
        decisions.push({ id: gate.id, candidateId: created.id, status: 'rejected', reason: replayed.replay?.summary ?? replayed.status })
      }
    } catch (error) {
      decisions.push({ id: gate.id, status: 'skipped', reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return decisions
}

/** Create a dedicated DSH Session and prompt its Agent so the nightly run has an openable transcript. */
export async function runDshNightlySession(ctx: Context, prompt: string, input: { root: string; date: string; onSession?: (sessionId: string) => void }): Promise<{ raw: string; sessionId: string }> {
  const controller = (ctx as unknown as { sessionController: {
    create(input: { sessionId: string; cwd: string }): Promise<{ sessionId: string; agentPreset?: string }>
    resolveAgent(id: string): Promise<{ agent?: DshNightlyAgent; error?: unknown }>
    prompt(input: { requestId: string; sessionId: string; mode: 'queue'; content: { type: 'text'; text: string }[] }, signal: AbortSignal): Promise<{ accepted: true }>
    rename(input: { sessionId: string; title: string }): Promise<unknown>
  } }).sessionController
  const presetService = ctx.get('agentPresets') as { list?: () => Promise<{ id: string; broken?: string }[]> } | undefined
  const available = presetService?.list ? await presetService.list() : []
  const preferred = available.find(preset => preset.id === 'chat' && !preset.broken)?.id
    ?? available.find(preset => preset.id === 'minimal' && !preset.broken)?.id
  const created = await controller.create({ sessionId: `nightly-${input.date}-${Date.now().toString(36)}`, cwd: input.root,
    ...(preferred ? { agentPreset: preferred } : {}) })
  const sessionId = created.sessionId
  input.onSession?.(sessionId)
  const resolved = await controller.resolveAgent(sessionId)
  if (!resolved.agent) throw new Error(`DSH nightly Session could not be resolved: ${JSON.stringify(resolved.error ?? resolved)}`)
  const agent = resolved.agent
  // Prefer a tool-free preset; if the deployment has none, still force a read-only sandbox where configured.
  const permissions = ctx.get('permissionPresets') as { catalog?: () => { options: { value: string }[] }; resolve?: (name: string) => { sandbox?: string }; set?: (session: unknown, name: string) => void } | undefined
  try {
    const readOnly = permissions?.catalog?.().options.find(option => permissions.resolve?.(option.value).sandbox === 'read-only')
    if (readOnly) permissions?.set?.(agent.session, readOnly.value)
  } catch { /* A deployment without a read-only preset keeps its configured default; the prompt still demands no tools. */ }
  await controller.rename({ sessionId, title: `Nightly reflection — ${input.date}` })
  await controller.prompt({ requestId: `nightly:${input.date}:${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, AbortSignal.timeout(180_000))
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([agent.whenIdle(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('DSH nightly Session did not finish within 180s')), 180_000); timer.unref?.()
    })])
  } catch (error) {
    try { agent.cancel?.({ kind: 'user' }, { keepInbox: false }) } catch { /* best effort */ }
    throw error
  } finally { if (timer) clearTimeout(timer) }
  const raw = lastAssistantText(agent.session.snapshotEvents())
  if (!raw) throw new Error('DSH nightly Session ended without an assistant reflection')
  return { raw, sessionId }
}

/**
 * Run the nightly review and reflection using DSH's own configured model. The model receives only the deterministic
 * digest/LESSONS/candidate context in one isolated one-shot call; it has no tools and cannot merge, review or mutate state.
 * The existing deterministic scripts still render reports and stage/auto-promote validated rule candidates.
 */
export async function runNightlyWithDsh(ctx: Context, input: { stateDir: string; repo: string; reason: NightlyTrigger['reason']; now?: () => Date; environment?: NightlyGateEnvironment; autoApplyTests?: boolean; publishBranch?: boolean; agentLogin?: string }): Promise<{ exitCode: number | null }> {
  const now = input.now ?? (() => new Date())
  const root = packageRoot()
  const outDir = join(input.stateDir, 'nightly'); const dbPath = join(input.stateDir, 'orchestrator.sqlite')
  const date = localDate(now()); const digestPath = join(outDir, `nightly-${date}.md`)
  mkdirSync(outDir, { recursive: true })
  const startedAt = now().toISOString(); const stages: { name: string; exitCode: number | null; durationMs: number; error?: string; signal?: string | null; timedOut?: boolean }[] = []
  const env = { ...process.env, CODING_LANE_GH_CONFIG: process.env.CODING_LANE_GH_CONFIG || join(process.env.HOME || homedir(), '.config', 'gh') }
  let ok = false; let failure: unknown
  let model: string | undefined; let temp: string | undefined; let sessionId: string | undefined
  let lessonsAppended: string[] = []; let gateDecisions: NightlyGateDecision[] = []; let testDecisions: NightlyTestDecision[] = []; let publication: NightlyPublication | undefined
  try {
    let stageStart = Date.now()
    const review = await spawnCapture([join(root, 'scripts', 'nightly-review.mjs'), '--repo', input.repo, '--db', dbPath, '--out', digestPath], { cwd: root, env })
    stages.push({ name: 'review', exitCode: review.exitCode, durationMs: Date.now() - stageStart, ...(review.error ? { error: review.error } : {}), ...(review.stderr ? { error: review.stderr.slice(-1000) } : {}) })
    if (review.exitCode !== 0 || review.error) throw new Error(`nightly review failed: ${review.error ?? review.stderr.slice(-1000)}`)

    const digest = readFileSync(digestPath, 'utf8'); const lessons = readFileSync(join(root, 'LESSONS.md'), 'utf8')
    const db = new DatabaseSync(dbPath, { readOnly: true }); let pack: { revision: number; rules: { id: string; title: string; text: string }[]; gates: { id: string; name: string; command: string }[] }; let caseIds: string[]; let priorRules: unknown[] = []; let priorGateCandidates: unknown[] = []
    try {
      pack = kvJson(db, KV.environment.packVersion(Number(kvJson(db, KV.environment.packRevision)))) as typeof pack
      caseIds = (kvJson(db, KV.environment.cases) as string[] | undefined) ?? []
      priorRules = ((kvJson(db, KV.environment.candidates) as string[] | undefined) ?? []).map(id => kvJson(db, KV.environment.candidate(id)) as Record<string, any> | undefined)
        .filter(candidate => candidate?.proposal?.kind === 'rule' && candidate.status !== 'approved')
        .map(candidate => ({ id: candidate!.proposal.rule.id, title: candidate!.title, text: candidate!.proposal.rule.text, status: candidate!.status, ...(candidate!.decision?.note ? { operatorNote: candidate!.decision.note } : {}) }))
      priorGateCandidates = ((kvJson(db, KV.environment.candidates) as string[] | undefined) ?? []).map(id => kvJson(db, KV.environment.candidate(id)) as Record<string, any> | undefined)
        .filter(candidate => candidate?.proposal?.kind === 'gate' && candidate.status !== 'approved')
        .map(candidate => ({ id: candidate!.proposal.gate.id, title: candidate!.title, command: candidate!.proposal.gate.command, status: candidate!.status, ...(candidate!.decision?.note ? { operatorNote: candidate!.decision.note } : {}) }))
    } finally { db.close() }
    if (!pack) throw new Error('active environment pack not found')
    const cases = caseIds.slice(-40).map(id => { const db2 = new DatabaseSync(dbPath, { readOnly: true }); try { const item = kvJson(db2, KV.environment.case(id)) as { kind: string; title: string } | undefined; return item ? { id, kind: item.kind, title: item.title } : undefined } finally { db2.close() } }).filter(Boolean)
    const mod = await import(pathToFileURL(join(root, 'scripts', 'nightly-reflect.mjs')).href) as {
      buildReflectionPrompt(input: { digest: string; lessons: string; activeRules: unknown; activeGates: unknown; priorRules: unknown; priorGateCandidates: unknown; recurringLessons: unknown; cases: unknown }): string
      parseLessonLedger(markdown: string): { title: string; dates: string[]; seen: number }[]
      mergeNightlyLessons(markdown: string, date: string, lessons: { title?: string; text?: string; evidence?: string }[]): { markdown: string; added: string[] }
    }
    const prompt = mod.buildReflectionPrompt({ digest, lessons, activeRules: pack.rules.map(rule => ({ id: rule.id, title: rule.title, text: rule.text })),
      activeGates: pack.gates.map(gate => ({ id: gate.id, name: gate.name, command: gate.command })), priorRules, priorGateCandidates,
      recurringLessons: mod.parseLessonLedger(lessons).filter(item => item.seen >= 3), cases })

    const reflectionRun = await runDshNightlySession(ctx, prompt, { root, date, onSession: id => { sessionId = id } })
    sessionId = reflectionRun.sessionId
    const raw = reflectionRun.raw
    const selection = (ctx.get('agentDefaultModel') as { currentSelection(): { provider?: string; model?: string } } | undefined)?.currentSelection()
    if (selection?.provider && selection.model) model = `${selection.provider}/${selection.model}`
    stageStart = Date.now()
    temp = mkdtempSync(join(tmpdir(), 'dsh-nightly-reflect-'))
    const reflectionFile = join(temp, 'reflection.txt'); writeFileSync(reflectionFile, raw)
    const reflection = await spawnCapture([join(root, 'scripts', 'nightly-reflect.mjs'), '--digest', digestPath, '--reflection', reflectionFile,
      '--out-dir', outDir, '--date', date, '--stage-candidates', '--auto-promote'], { cwd: root, env })
    stages.push({ name: 'reflection', exitCode: reflection.exitCode, durationMs: Date.now() - stageStart, ...(reflection.error ? { error: reflection.error } : {}), ...(reflection.stderr ? { error: reflection.stderr.slice(-1000) } : {}) })
    if (reflection.exitCode !== 0 || reflection.error) throw new Error(`nightly reflection failed: ${reflection.error ?? reflection.stderr.slice(-1000)}`)
    const report = JSON.parse(readFileSync(join(outDir, `nightly-reflect-${date}.json`), 'utf8')) as { lessons?: { title?: string; text?: string; evidence?: string }[]; gateCandidates?: NightlyGateCandidate[]; testCandidates?: NightlyTestCandidate[] }
    const lessonsPath = join(root, 'LESSONS.md')
    const merged = mod.mergeNightlyLessons(readFileSync(lessonsPath, 'utf8'), date, report.lessons ?? [])
    lessonsAppended = merged.added
    if (lessonsAppended.length) writeFileSync(lessonsPath, merged.markdown)
    if (report.gateCandidates?.length) {
      if (input.environment) gateDecisions = await promoteNightlyGateCandidates(input.environment, report.gateCandidates, { note: `Nightly gate promotion ${date}: deterministic replay` })
      else gateDecisions = report.gateCandidates.map(gate => ({ id: gate.id, status: 'skipped' as const, reason: 'no EnvironmentPack available' }))
    }
    for (const test of report.testCandidates ?? []) {
      // Stored outside tests/ as a .txt artifact: a model-generated test is never auto-applied or auto-executed.
      if (!/^tests\/[a-z0-9][a-z0-9._-]*\.(spec|test)\.(ts|tsx|mjs)$/.test(test.path)) {
        testDecisions.push({ id: test.id, title: test.title, path: test.path, status: 'skipped', reason: 'test candidate path is not a new tests/ file' })
        continue
      }
      const dir = join(outDir, 'test-proposals'); mkdirSync(dir, { recursive: true })
      const artifact = join(dir, `${date}-${test.id}.proposal.txt`)
      writeFileSync(artifact, test.content)
      testDecisions.push({ id: test.id, title: test.title, path: test.path, status: 'proposed', artifact })
    }
    if (input.autoApplyTests !== false && testDecisions.some(test => test.status === 'proposed')) {
      const manifestPath = join(outDir, `nightly-run-${date}.json`)
      // applyNightlyTestProposalWithVerification validates against the manifest and updates its status on success.
      writeFileSync(manifestPath, JSON.stringify({ startedAt, finishedAt: now().toISOString(), ok: false, date, testCandidates: testDecisions }, null, 2) + '\n')
      for (const decision of testDecisions) if (decision.status === 'proposed') {
        try { await applyNightlyTestProposalWithVerification(input.stateDir, root, { date, id: decision.id }) }
        catch (error) { decision.reason = error instanceof Error ? error.message : String(error) }
      }
      const updated = JSON.parse(readFileSync(manifestPath, 'utf8')) as { testCandidates?: NightlyTestDecision[] }
      if (Array.isArray(updated.testCandidates)) testDecisions = updated.testCandidates
    }
    const changedFiles = [...(lessonsAppended.length ? ['LESSONS.md'] : []), ...testDecisions.filter(test => test.status === 'applied').map(test => test.path)]
    if (input.publishBranch !== false && changedFiles.length) {
      try {
        publication = await publishNightlyBranch({ root, stateDir: input.stateDir, date, files: changedFiles, repo: input.repo,
          ...(input.agentLogin ? { agentLogin: input.agentLogin } : {}), ...(sessionId ? { sessionId } : {}), env: process.env })
      } catch (error) { publication = { ok: false, error: error instanceof Error ? error.message : String(error) } }
    }
    ok = true
  } catch (error) { failure = error } finally {
    if (temp) rmSync(temp, { recursive: true, force: true })
    const finishedAt = now().toISOString()
    const manifest = { startedAt, finishedAt, ok, date, repo: input.repo, db: dbPath, trigger: `superagent-plugin:${input.reason}`, ...(sessionId ? { sessionId } : {}), ...(model ? { model } : {}), lessonsAppended, gateCandidates: gateDecisions, testCandidates: testDecisions, ...(publication ? { publication } : {}), stages,
      ...(failure ? { error: failure instanceof Error ? failure.message : String(failure) } : {}) }
    writeFileSync(join(outDir, `nightly-run-${date}.json`), JSON.stringify(manifest, null, 2) + '\n')
    appendFileSync(join(outDir, 'nightly-runs.jsonl'), JSON.stringify(manifest) + '\n')
  }
  if (!ok) throw failure instanceof Error ? failure : new Error(String(failure))
  return { exitCode: 0 }
}
