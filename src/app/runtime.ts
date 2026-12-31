/** Application composition root and lifecycle manager for dsh-superagent. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subprocess'
import { existsSync, mkdirSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lockSync } from 'proper-lockfile'
import { Engine, key, reasonText, UserError, type EngineForSettings, type ReceiveResult, type Ticket, type Trigger } from '../core/index.ts'
import { allowedSender, settingsPolicy } from '../policy.ts'
import { SourceRegistry } from '../sources/registry.ts'
import { Commands } from '../infra/commands.ts'
import type { Deployment, Machine } from '../deployment.ts'
import { environmentOf, ticketEnvironment, type Variable } from './execution-environment.ts'
import { captureAsWorker } from '../infra/environment.ts'
import { packageRoot } from '../infra/paths.ts'
import type { SetupProblem } from '../setup.ts'
import { DshExecutor, sourceTrigger, triggerMessage, workerSessionId } from '../executor/dsh.ts'
import { ticketCard } from './cards.ts'
import { MasterAssessor } from './assessment.ts'
import { KV, type Key } from '../kv.ts'
import { Store } from './store.ts'
import { evalsHealth } from './views/overview.ts'
import { TextCache } from './cache.ts'
import { Effects } from './effects.ts'

import { Prompts } from './prompts.ts'
import { registerHttp, type HttpHost } from './http.ts'
import { buildModelCatalog } from './model-catalog.ts'
import { EnvironmentPack } from '../environment/engine.ts'
import type { LinkTarget } from './views/records.ts'
import { candidateCard, repliedTo, sourceLink, type LinkHost } from './links.ts'
import { eventNotice, followupNotice } from './notices.ts'
import { pullEndNotices } from '../sources/github-pull.ts'

/** DSH installation paths for host E2E recipes; the desktop host does not export these as environment variables. */
function dshHostPaths(): Record<string, string> {
  const paths: Record<string, string> = {}
  let install = process.env.DSH_INSTALL_DIR
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (!install && resources) {
    const candidate = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
    if (existsSync(join(candidate, 'lib', 'bin.js'))) install = candidate
  }
  if (!install) {
    for (const arg of process.argv.slice(1)) {
      const candidate = join(arg, 'node_modules', '@deepseek-ai', 'dsh')
      if (existsSync(join(candidate, 'lib', 'bin.js'))) { install = candidate; break }
    }
  }
  if (install) paths.DSH_INSTALL_DIR = install
  if (process.env.DSH_NODE_EXECUTABLE) paths.DSH_NODE_EXECUTABLE = process.env.DSH_NODE_EXECUTABLE
  else if (resources) paths.DSH_NODE_EXECUTABLE = process.execPath
  if (process.env.DSH_PROFILE_DIR) paths.DSH_PROFILE_DIR = process.env.DSH_PROFILE_DIR
  return paths
}
import { HealthBoard, type HealthEntry } from '../infra/health.ts'
import { Outbox } from './outbox.ts'
import { Passes } from './passes.ts'
import { Setup } from './setup.ts'
import { feishuKind, feishuSettings, startFeishuWatch } from '../sources/feishu.ts'
import { giteeKind, startGiteeWatch } from '../sources/gitee.ts'
import { githubKind, startGithubWatch } from '../sources/github.ts'
import { gitlabKind, startGitlabWatch } from '../sources/gitlab.ts'
import { health, type Health, type SourceContext, type SourceHost } from '../sources/host.ts'
import { Sessions } from './sessions.ts'
import { WorkerWorkspace } from './worker-workspace.ts'
import { runMechanicalMerge } from './merge-cli.ts'
import { NightlyScheduler, runNightlyWithDsh } from './nightly-scheduler.ts'
import { GitHubPrWatcher } from './github-pr-watcher.ts'
import { appendTesterEvidence, latestTesterEvidence, pendingTesterWork, runTesterSession, testerFailureRetryable, testerRecords,
  TESTER_MAX_INFRA_RETRIES, type TesterEvidence } from './tester.ts'
import { saveTesterRun, testerFailureTimedOut, TESTER_RUN_DEADLINE_MS, type TesterRun } from './tester-run.ts'
import { inspectTesterChangeSet, runTesterUiSmoke } from './tester-ui.ts'
import { cleanupEndedWorktrees } from './worktree-cleanup.ts'
import { checkDesktopReleaseAcceptance, recordMergedRelease, runDesktopReleaseSession, type ReleaseAcceptanceRecord, type ReleaseAcceptanceTrigger, type ReleaseGit, type ReleaseSessionRunner } from './release-acceptance.ts'
import { Settings } from './settings.ts'
import { sourceContextOf, type SourceContextDeps } from './source-context.ts'
import type { ResourceHost } from './resources.ts'
import { mainTools, type MainToolsHost } from './tools/main.ts'
import { executorTools, type ExecutorToolsHost } from './tools/executor.ts'

// Source plugins interact with dsh-superagent exclusively through the `SourceHost` service interface.
declare module '@deepseek-ai/cordis' { interface Context { orchestrator: SourceHost } }
const now = (): string => new Date().toISOString()

/** Optional overrides for post-deploy desktop release acceptance; tests inject a temporary deployed checkout and session runner. */
export interface ReleaseAcceptanceOptions {
  enabled?: boolean
  root?: string
  git?: ReleaseGit
  runSession?: ReleaseSessionRunner
  planPath?: string
  stagingRoot?: string
  timeoutMs?: number
}
/**
 * Composition root of dsh-superagent that connects `Store`, `Setup`, `Engine`, `SourceRegistry`, `Effects`, `Outbox`, `Passes`, `Sessions`, `Settings`, `Prompts`, `DshExecutor`, and `MasterAssessor`.
 * Exposes the `SourceHost` service on the Cordis context for source plugins and coordinates startup, setup checks, HTTP route registration, and graceful shutdown.
 * Locks the state directory before opening SQLite so concurrent processes cannot corrupt or double-migrate state.
 */
export class Runtime extends Service implements SourceHost {
  readonly store: Store
  readonly setup: Setup
  readonly prompts: Prompts
  readonly effects: Effects
  readonly sources: SourceRegistry
  readonly commands: Commands
  readonly sessions: Sessions
  readonly settings: Settings
  readonly executor: DshExecutor
  readonly assessor: MasterAssessor
  readonly outbox: Outbox
  readonly engine: Engine
  readonly passes: Passes
  readonly environment: EnvironmentPack
  /** The DSH Workspace that groups Worker Sessions below the state-directory Workspace. */
  readonly workerWorkspace: WorkerWorkspace
  readonly ready: Promise<void>
  private nightlyScheduler?: NightlyScheduler
  private githubPrWatcher?: GitHubPrWatcher
  private readonly board = new HealthBoard()
  private readonly runtimeHealth = this.board.claim('runtime', { state: 'starting', detail: '' })
  readonly masterId: string
  private readonly sourceLinks = new TextCache(200_000)
  private readonly stopped = new AbortController()
  private readonly disposers: (() => void)[] = []
  private releaseLock?: () => Promise<void>
  private closingFlag = false
  private stopping?: Promise<void>
  private readonly sourceDeps: SourceContextDeps
  private readonly toolHost: MainToolsHost & ExecutorToolsHost
  /** Non-zero while a main-Session tool is executing an Engine command, suppressing self-triggered domain event notices. */
  private quiet = 0
  private reviewToolCount = 0
  private mergeToolCount = 0
  private workerWorkspaceCount = 0
  private testerCount = 0
  private readonly testerRuns = new Map<string, Promise<void>>()
  private releaseHealth!: HealthEntry
  private readonly releaseOptions: ReleaseAcceptanceOptions
  private releaseCheck?: Promise<ReleaseAcceptanceRecord | undefined>
  private worktreeCleanupTimer?: NodeJS.Timeout
  private cleaningWorktrees = false
  constructor(ctx: Context, readonly machine: Machine, restart: () => void, releaseOptions: ReleaseAcceptanceOptions = {}) {
    super(ctx, 'orchestrator')
    this.releaseOptions = releaseOptions
    const runtime = this
    // Lock the state directory before opening the database so another process cannot migrate or write concurrently.
    mkdirSync(machine.stateDir, { recursive: true, mode: 0o700 })
    const compromised = (error: Error) => { this.runtimeHealth.set({ state: 'error', detail: error.message }); this.stopped.abort() }
    const release = lockSync(machine.stateDir, { stale: 30_000, onCompromised: compromised })
    this.releaseLock = async () => { release() }
    let opened: Store | undefined
    try {
      const report = (error: unknown) => { ctx.logger.warn('dsh-superagent: %s', String(error)) }
      const store = opened = this.store = new Store(join(machine.stateDir, 'orchestrator.sqlite'), report)
      const pack = this.environment = new EnvironmentPack({ store, subprocess: ctx.subprocess, lifetime: this.lifetime,
        environment: ticket => {
          const variables = Object.fromEntries(this.ticketEnvironment(ticket).map(variable => [variable.key, variable.value]))
          // Host gates may run isolated UI/desktop recipes that need the running DSH installation paths; these are not credentials.
          Object.assign(variables, dshHostPaths())
          return variables
        } })
      const setup = this.setup = new Setup({ context: ctx, machine, lifetime: this.lifetime, restart })
      const deployed = () => setup.configured()
        ? environmentOf({ deployment: setup.deployment, sources: this.sources, settings: store.settings() }) : undefined
      const feishu = () => setup.configured() && !!setup.deployment.feishu
      const prompts = this.prompts = new Prompts(store, () => machine.promptMaxChars.get(), deployed, feishu)
      const masterId = this.masterId = store.get(KV.runtime.masterId) ?? `orchestrator-${key(machine.stateDir)}`
      store.set(KV.runtime.masterId, masterId)
      this.workerWorkspace = new WorkerWorkspace(ctx, machine.stateDir)
      const commands = this.commands = new Commands(() => setup.deployment, setup.commandEnvironment, this.lifetime)
      const board = this.board
      this.releaseHealth = board.claim('release', { state: 'ready', detail: 'No deployed-main desktop release acceptance recorded yet' })
      const effects = this.effects = new Effects(store, board)
      const sources = this.sources = new SourceRegistry(() => store.settings(), board, kind => {
        // Sync source member lists once startup completes when a source plugin loads dynamically.
        if (kind.policy?.sync) void this.ready?.then(() => this.settings.syncable().includes(kind.kind) ? this.settings.sync(kind.kind) : undefined)
          .catch(() => { /* sync() records its failure in health. */ })
        return () => {}
      })
      const links: LinkHost = { store, links: this.sourceLinks, commands, sources, lifetime: this.lifetime }
      const link = (trigger: Trigger, signal?: AbortSignal) => sourceLink(links, trigger, signal)
      const environment = (ticket: Ticket) => this.ticketEnvironment(ticket)
      const resources: ResourceHost = { store, pages: new TextCache(4_000_000), prompts, commands, masterId, context: ctx,
        promptVersion: id => this.sessions.promptVersion(id), mayRead: (id, revision) => this.sessions.mayRead(id, revision),
        feishuPageSize: () => feishuSettings(sources).readPageSize, sourceLink: link }
      const sessions = this.sessions = new Sessions({ context: ctx, store, prompts, effects, health: board.claim('models'), masterId,
        lifetime: this.lifetime,
        closing: () => this.closing(), environment,
        environmentRules: () => pack.rulePrompt(),
        assignWorkerWorkspace: sessionId => this.workerWorkspaceCount > 0 ? this.workerWorkspace.attach(sessionId) : Promise.resolve(),
        tools: (agent, ticket) => ticket ? executorTools(this.toolHost, ticket) : mainTools(this.toolHost, agent) })
      const policyChanged: EngineForSettings['policyChanged'] = (from, to, effects) => { this.engine.policyChanged(from, to, effects) }
      this.settings = new Settings({ store, sources, engine: { policyChanged }, health: board, context: ctx, lifetime: this.lifetime, sessions,
        sourceHost: this, setup, requestPass: () => { this.passes.request() } })
      this.executor = new DshExecutor({ context: ctx, get engine() { return runtime.engine }, store, effects, health: board.claim('worker'), machine,
        lifetime: this.lifetime, sessions, closing: () => this.closing(), paused: () => this.paused(), environment, sourceLink: link,
        repliedTo: trigger => repliedTo({ store, sources }, trigger) })
      this.assessor = new MasterAssessor({ get engine() { return runtime.engine }, commands, get deployment() { return setup.deployment }, effects,
        settings: () => store.settings(), paused: () => this.paused(), threadContext: trigger => sources.threadContext(trigger),
        deliver: (id, text) => sessions.prompt(masterId, id, text, 'steer'), candidateCard: candidate => candidateCard(links, candidate) })
      const outbox = this.outbox = new Outbox({ store, effects, sources, commands, paused: () => this.paused() })
      const { assessor, executor } = this
      const policy = () => settingsPolicy(store.settings(), sources)
      const engine = this.engine = new Engine({ repo: store, scope: sources, policy, assessor, executor,
        outbox, prepareTicket: (ticket, outcome) => executor.prepare(ticket, outcome), emit: event => {
          // Notify the main Session only about domain events it did not initiate itself.
          const notice = this.quiet ? undefined : eventNotice(event, id => store.tickets.get(id))
          if (notice) sessions.notify(...notice)
          // A person's message that reached an open ticket is the ticket's; the main Session hears of it in the same transaction,
          // and of one for an ended ticket once it resumes, unless it routed the message there itself.
          const followed = !this.quiet && (event.type === 'trigger.received' || event.type === 'ticket.resumed' || event.type === 'trigger.followup')
          const followup = followed ? followupNotice(store, sources, event.data.triggerId) : undefined
          if (followup) sessions.relay(followup.id, followup.text)
          // Notify the ticket's conversations whenever it ends via a pull request.
          const ended = event.type === 'ticket.ended' ? store.tickets.get(event.data.ticketId) : undefined
          if (ended && setup.configured()) {
            const request = store.triggers.get(ended.origin.triggerId)?.text ?? ''
            for (const message of pullEndNotices(ended, request, setup.deployment.repository)) outbox.send(message)
          }
        } })
      // Update the `evals` health entry on every pass if an evaluation failed as unavailable within the last hour.
      const evals = board.claim('evals', { state: 'ready', detail: 'No unavailable Eval in the last hour' })
      const evaluateDue = () => { engine.evaluateDue(); evals.set(evalsHealth(store)) }
      const passes = this.passes = new Passes({ engine: { receive: trigger => engine.receive(trigger), evaluateDue }, effects,
        health: this.runtimeHealth, lifetime: this.lifetime, configured: () => setup.configured(), closing: () => this.closing() })
      this.sourceDeps = { store, engine, outbox, commands, sources, get ready() { return runtime.ready },
        get deployment() { return setup.deployment }, configured: () => setup.configured(),
        get setupProblem() { return setup.problem }, get feishuProblem() { return setup.feishuProblem }, receive: trigger => passes.receive(trigger) }
      this.toolHost = { context: ctx, engine, store, prompts, sessions, settings: this.settings, assessor, resources, commands,
        acceptance: pack, reviewToolEnabled: () => runtime.reviewToolCount > 0, mergeToolEnabled: () => runtime.mergeToolCount > 0,
        testerEnabled: () => runtime.testerCount > 0, beginTesterTask: input => runtime.beginTesterTask(input),
        retryAcceptance: input => runtime.retryTesterTask(input),
        mergePull: async input => {
          const result = await runMechanicalMerge({ ...input, repo: setup.deployment.repository, stateDb: join(machine.stateDir, 'orchestrator.sqlite'),
            ...(process.env.DSH_SUPERAGENT_MERGE_CLI ? { cli: process.env.DSH_SUPERAGENT_MERGE_CLI } : {}) })
          if (result.merged) await runtime.noteMergedRelease(input.prNumber, input.head, result.output)
            .catch(error => runtime.ctx.logger.warn('dsh-superagent could not record pending desktop release acceptance: %s', String(error)))
          return result
        },
        get github() { return runtime.context({ kind: 'github', health: ['github'] }) },
        requestPass: () => { passes.request() }, sendReplies: () => outbox.sent(),
        quietly: run => { this.quiet++; try { return run() } finally { this.quiet-- } } }
      this.ready = this.initialize()
    } catch (error) {
      // Release the database and state lock if initialization fails so an in-process restart can reacquire them.
      try { opened?.close() } finally { release() }
      throw error
    }
  }
  get health(): Readonly<Record<string, Health>> { return this.board.all }
  /** Aborted when dsh-superagent stops or loses its state directory lock, cancelling running reads and subprocesses. */
  get lifetime(): AbortSignal { return this.stopped.signal }
  context(kind: { kind: string; health: readonly string[] }): SourceContext { return sourceContextOf(this.sourceDeps, kind) }
  /** Resolved deployment; throws while waiting for setup (`!configured()`). */
  get deployment(): Deployment { return this.setup.deployment }
  configured(): boolean { return this.setup.configured() }
  get setupProblem(): SetupProblem | undefined { return this.setup.problem }
  /** Why the Feishu bot is unavailable even though the Feishu Source configures a CLI. */
  get feishuProblem(): SetupProblem | undefined { return this.setup.feishuProblem }
  links(): LinkTarget {
    const resolved = this.setup.configured() ? this.setup.deployment : undefined
    const links = resolved ? { repository: resolved.repository, ...(resolved.feishu ? { feishu: resolved.feishu } : {}) } : {}
    return channel => this.sources.link(channel, links)
  }
  ticketEnvironment(ticket: Ticket): Variable[] {
    const trigger = sourceTrigger(this, ticket)
    const { setup: { deployment }, sources } = this
    return ticketEnvironment({ deployment, sources, settings: this.store.settings(), ticket, ...trigger ? { trigger } : {} })
  }
  checkSetup(): void { this.setup.check() }
  receive(trigger: Trigger): ReceiveResult { return this.passes.receive(trigger) }
  idle(): Promise<void> { return this.passes.idle() }
  pump(): Promise<void> { return this.passes.pump() }
  sendReplies(): Promise<void> { return this.outbox.sent() }
  private closing(): boolean { return this.closingFlag }
  /** Hold evaluation, dispatch, and outbound delivery while paused or awaiting setup; sources still record incoming triggers. */
  private paused(): boolean { return !this.setup.configured() || this.store.settings().paused }
  /**
   * Removes the DSH Workspace registrations that older versions created for ticket worktrees: one Workspace per
   * ticket directory. Deleting a registration keeps the directory, its files and the worker Session's log; the
   * Session becomes ungrouped. Worker Sessions now start without a Workspace, so this finds nothing new.
   */
  private async releaseTicketWorkspaces(): Promise<void> {
    const directories = new Set<string>()
    for (const ticket of this.store.tickets.list()) {
      const directory = ticket.execution?.directory
      if (!directory) continue
      directories.add(directory)
      directories.add(await realpath(directory).catch(() => directory))
    }
    if (directories.size === 0) return
    for (const workspace of this.ctx.workspaceRegistry.list()) {
      const directory = this.ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
      if (directories.has(directory)) await this.ctx.workspaceRegistry.delete(workspace.id)
    }
  }
  private async initialize(): Promise<void> {
    // Register management HTTP routes before setup completes so operators can fix setup problems in the UI.
    this.disposers.push(registerHttp(this.ctx, this.httpHost()))
    // Any tester run still marked queued/running belonged to a previous process; mark it stalled so recovery can restart it.
    this.reconcileTesterRuns()
    if (!await this.setup.run(this.store.settings())) {
      this.runtimeHealth.set({ ...health('paused', 'setupPending'), at: now() })
      return
    }
    this.sessions.install()
    this.executor.install()
    await this.releaseTicketWorkspaces().catch(error => {
      this.ctx.logger.warn('dsh-superagent could not release ticket Workspace registrations: %s', String(error))
    })
    await this.sessions.ensure(this.masterId, this.machine.stateDir, 'dsh-superagent orchestrator', 'orchestrator')
    for (const id of this.settings.syncable()) await this.settings.sync(id).catch(() => { /* sync() records its failure in health. */ })
    // If stop() was called while awaiting setup, session creation, or policy sync, do not start background loops.
    if (this.closing()) return
    // A close reported while resumed work ran deferred ending its Ticket; settle what finished before interrupted assignments start again.
    this.engine.settleClosed()
    this.executor.resume()
    this.passes.start()
    this.effects.start()
    this.scheduleWorktreeCleanup()
    this.resumeTesterTasks()
    this.runtimeHealth.set({ state: 'ready', detail: 'Orchestrator is ready', at: now() })
    void this.checkReleaseAcceptance('deploy')
  }

  /** Whether post-deploy desktop release acceptance runs automatically; disabled in unit tests unless explicitly enabled. */
  private releaseAcceptanceEnabled(): boolean {
    if (this.releaseOptions.enabled !== undefined) return this.releaseOptions.enabled
    return process.env.NODE_ENV !== 'test' && !process.env.VITEST
  }
  private releaseGit(root: string): ReleaseGit {
    if (this.releaseOptions.git) return this.releaseOptions.git
    return async args => {
      const result = await captureAsWorker(this.ctx.subprocess, ['git', '-C', root, ...args], root,
        AbortSignal.any([this.lifetime, AbortSignal.timeout(30_000)]), undefined, { stdout: 1 << 20, stderr: 1 << 18 })
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, ...(result.error ? { error: result.error } : {}) }
    }
  }
  /** Run or retry post-merge desktop release acceptance for the deployed main checkout. */
  checkReleaseAcceptance(trigger: ReleaseAcceptanceTrigger = 'manual'): Promise<ReleaseAcceptanceRecord | undefined> {
    if (!this.releaseAcceptanceEnabled()) return Promise.resolve(undefined)
    if (this.releaseCheck) return this.releaseCheck
    let root: string
    try { root = this.releaseOptions.root ?? packageRoot() }
    catch (error) { this.ctx.logger.warn('dsh-superagent could not resolve its deployed checkout for desktop release acceptance: %s', String(error)); return Promise.resolve(undefined) }
    const run = checkDesktopReleaseAcceptance({
      store: this.store, root, stateDir: this.machine.stateDir,
      ...(this.setup.configured() ? { repository: this.setup.deployment.repository } : {}),
      ...(this.releaseOptions.planPath ? { planPath: this.releaseOptions.planPath } : {}),
      ...(this.releaseOptions.stagingRoot ? { stagingRoot: this.releaseOptions.stagingRoot } : {}),
      ...(this.releaseOptions.timeoutMs ? { timeoutMs: this.releaseOptions.timeoutMs } : {}),
      git: this.releaseGit(root),
      runSession: this.releaseOptions.runSession ?? (input => runDesktopReleaseSession(this.ctx, { ...input, root })),
      relay: (id, text) => this.sessions.relay(id, text),
      health: this.releaseHealth,
      signal: this.lifetime,
    }, { trigger }).catch(error => {
      this.ctx.logger.warn('dsh-superagent desktop release acceptance could not run: %s', String(error))
      return undefined
    }).finally(() => { if (this.releaseCheck === run) this.releaseCheck = undefined })
    this.releaseCheck = run
    return run
  }
  /** Wait for the in-flight automatic post-deploy desktop release acceptance check, if any. */
  releaseAcceptanceIdle(): Promise<void> { return this.releaseCheck ? this.releaseCheck.then(() => undefined) : Promise.resolve() }
  /** After a verified merge, record the merged main revision so the next deployment of main runs release acceptance. */
  private async noteMergedRelease(prNumber: number, head: string, output: string): Promise<void> {
    const match = /merged as ([0-9a-f]{40})\b/.exec(output)
    let mainSha = match?.[1]
    if (!mainSha && this.setup.configured()) {
      const response = await this.commands.api(z.object({ object: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }) }), 'git/ref/heads/main')
      mainSha = response.object.sha
    }
    if (!mainSha) throw new Error('the mechanical merge output and GitHub main ref did not name the merged main commit')
    recordMergedRelease(this.store, { prNumber, mergedHead: head, mainSha })
  }

  /** Periodically remove only clean worktrees of merged Tickets past the retention window; live or dirty work is kept. */
  private scheduleWorktreeCleanup(): void {
    const run = () => {
      if (this.cleaningWorktrees || this.closing()) return
      this.cleaningWorktrees = true
      void cleanupEndedWorktrees(this.store.tickets.list(), { stateDir: this.machine.stateDir, subprocess: this.ctx.subprocess, lifetime: this.lifetime })
        .catch(error => this.ctx.logger.warn('dsh-superagent worktree cleanup failed: %s', String(error)))
        .finally(() => { this.cleaningWorktrees = false })
    }
    run()
    this.worktreeCleanupTimer = setInterval(run, 6 * 60 * 60_000)
    this.worktreeCleanupTimer.unref?.()
  }

  /** Enable orchestrator_review for the standalone dsh-superagent-review package. */
  startReviewTool(): () => void {
    this.reviewToolCount++
    this.sessions.refreshMainTools()
    return () => { this.reviewToolCount = Math.max(0, this.reviewToolCount - 1); this.sessions.refreshMainTools() }
  }
  /** Enable orchestrator_merge_pr for the standalone dsh-superagent-merge package. */
  startMergeTool(): () => void {
    this.mergeToolCount++
    this.sessions.refreshMainTools()
    return () => { this.mergeToolCount = Math.max(0, this.mergeToolCount - 1); this.sessions.refreshMainTools() }
  }

  /** Enable the independent acceptance tester component. */
  startTester(): () => void {
    this.testerCount++
    if (this.testerCount === 1) void this.ready.then(() => this.resumeTesterTasks()).catch(error => {
      this.ctx.logger.warn('dsh-superagent could not resume acceptance tester tasks: %s', String(error))
    })
    return () => { this.testerCount = Math.max(0, this.testerCount - 1) }
  }

  /** True while this process is actually executing the independent tester for the exact Ticket head. */
  testerActive(ticketId: string, head: string): boolean {
    return !this.closingFlag && this.testerRuns.has(`${ticketId}:${head}`)
  }

  /** Persist unfinished runs as stalled with the given reason, so a stopped process never leaves false progress. */
  private stallTesterRuns(error: string): void {
    const at = now()
    for (const key of this.store.keys(KV.tester.runs.prefix)) {
      const runs = this.store.get(key as Key<TesterRun[]>) ?? []
      let changed = false
      const updated = runs.map(run => {
        if (run.state !== 'queued' && run.state !== 'running') return run
        changed = true
        return { ...run, state: 'stalled' as const, step: 'done' as const, updatedAt: at, finishedAt: at, error }
      })
      if (changed) this.store.set(key as Key<TesterRun[]>, updated)
    }
  }

  /** Persist queued/running runs left by a previous process as stalled, so a restart never shows false progress. */
  private reconcileTesterRuns(): void {
    this.stallTesterRuns('Tester run was interrupted before it finished')
  }

  /** Mark unfinished persisted tester runs as stalled before the store closes so the next process recovers them. */
  private stallUnfinishedTesterRuns(): void {
    this.stallTesterRuns('Tester run was interrupted by host shutdown')
  }

  /** Retry ready heads whose Tester task was lost during a Runtime reload/restart. */
  private resumeTesterTasks(): void {
    if (this.testerCount === 0 || this.closing()) return
    for (const task of pendingTesterWork(this.store.tickets.list(), id => this.environment.latestAcceptance(id),
      id => testerRecords(this.store, id))) this.beginTesterTask(task)
  }

  /** Start one independent tester Session for a verified ready head, at most once per ticket/head. */
  beginTesterTask(input: { ticketId: string; head: string; prNumber?: number; directory?: string }, options: { retry?: boolean } = {}): boolean {
    if (this.testerCount === 0 || this.closing()) return false
    const ticket = this.store.tickets.get(input.ticketId)
    if (!ticket || ticket.ended || !input.directory) return false
    if (!options.retry && latestTesterEvidence(testerRecords(this.store, input.ticketId), input.head)) return false
    const key = `${input.ticketId}:${input.head}`; if (this.testerRuns.has(key)) return false
    const queued: TesterRun = { ticketId: input.ticketId, head: input.head, state: 'queued', step: 'queued',
      queuedAt: now(), updatedAt: now(), ...(input.prNumber ? { prNumber: input.prNumber } : {}) }
    saveTesterRun(this.store, queued)
    const task = this.runTesterTask(ticket, input, queued)
      .catch(error => this.ctx.logger.warn('dsh-superagent acceptance tester failed: %s', String(error)))
      .finally(() => { this.testerRuns.delete(key) })
    this.testerRuns.set(key, task)
    return true
  }

  /** Requeue independent acceptance for the exact ready head after an interrupted/timed-out/infrastructure failure; never bypasses a substantive verdict. */
  retryTesterTask(input: { ticketId: string; head: string }): { retry: number; limit: number } {
    const ticket = this.store.tickets.get(input.ticketId)
    if (!ticket || ticket.ended) throw new UserError('ticketEnded')
    if (this.testerCount === 0 || this.closing()) throw new UserError('retryNeedsTester')
    const assignment = ticket.assignments.at(-1)
    const acceptance = this.environment.latestAcceptance(ticket.id)
    if (!assignment || assignment.state !== 'running' || assignment.report?.state !== 'ready' || !ticket.execution?.directory
      || !acceptance || acceptance.status !== 'verified' || acceptance.commit !== input.head) throw new UserError('retryNeedsTester')
    const records = testerRecords(this.store, ticket.id)
    const latest = latestTesterEvidence(records, input.head)
    if (latest?.verdict === 'pass') throw new UserError('retryTesterPassed')
    if (this.testerRuns.has(`${ticket.id}:${input.head}`)) throw new UserError('retryTesterBusy')
    if (latest && !testerFailureRetryable(latest)) throw new UserError('retryTesterSubstantive')
    const failures = records.filter(item => item.head === input.head && item.verdict === 'fail').length
    if (failures > TESTER_MAX_INFRA_RETRIES) throw new UserError('retryLimit', { limit: String(TESTER_MAX_INFRA_RETRIES) })
    const started = this.beginTesterTask({ ticketId: ticket.id, head: input.head, directory: ticket.execution.directory,
      ...(acceptance.pullRequest ? { prNumber: acceptance.pullRequest.number } : {}) }, { retry: true })
    if (!started) throw new UserError('retryTesterBusy')
    return { retry: failures, limit: TESTER_MAX_INFRA_RETRIES }
  }
  private async runTesterTask(ticket: import('../core/index.ts').Ticket,
    input: { ticketId: string; head: string; prNumber?: number; directory?: string }, queued: TesterRun): Promise<void> {
    const run: TesterRun = { ...queued }
    // Persist only while the runtime owns the open Store; shutdown already marked live runs stalled.
    const update = (patch: Partial<TesterRun>): void => {
      if (this.closing()) return
      Object.assign(run, patch, { updatedAt: now() })
      saveTesterRun(this.store, { ...run })
    }
      const relay = (evidence: TesterEvidence): void => {
      const passed = evidence.verdict === 'pass'
      const retryable = !passed && testerFailureRetryable(evidence)
      const lines = [`Independent acceptance tester for ticket ${ticket.id} at head ${input.head}: ${passed ? 'PASS' : 'FAIL'}.`, evidence.summary,
        ...(evidence.ui?.required ? [`- real browser UI (${evidence.ui.runner ?? 'ego-browser'}): ${evidence.ui.ok ? 'passed' : 'failed'}${evidence.ui.evidencePath ? ` — ${evidence.ui.evidencePath}` : ''}`]
          : evidence.ui ? ['- real browser UI: not selected for this change set'] : []),
        ...evidence.checks.map(check => `- checked: ${check}`), ...evidence.failures.map(failure => `- failure: ${failure}`),
        passed ? 'You may now call orchestrator_review approve for this exact head (if your own review finds no blocker).'
          : retryable ? `This was an interrupted or infrastructure acceptance failure, not a substantive verdict. You may call orchestrator_retry_acceptance for this exact head (up to ${TESTER_MAX_INFRA_RETRIES} host retries); never approve until a fresh tester PASS is recorded.`
            : 'Do not approve. Call orchestrator_review with verdict request_changes and these tester findings so the Worker can revise this head.']
      this.sessions.relay(`tester-result:${ticket.id}:${input.head}`, lines.join('\n'))
    }
    const startedAt = Date.now()
    update({ state: 'running', step: 'preflight', startedAt: new Date(startedAt).toISOString(),
      deadlineAt: new Date(startedAt + TESTER_RUN_DEADLINE_MS).toISOString() })
    try {
      const triggers = ticket.inputs.flatMap(item => item.kind === 'trigger' && item.triggerId ? [this.store.triggers.get(item.triggerId)?.text ?? ''] : []).filter(Boolean)
      const request = [ticket.title, ...triggers].join('\n\n')
      const testerPath = [process.env.PATH, '/usr/local/bin', '/usr/bin', '/bin', join(homedir(), 'Library', 'pnpm'), join(homedir(), '.local', 'bin')]
        .filter(Boolean).join(':')
      const env = { ...Object.fromEntries(this.ticketEnvironment(ticket).map(variable => [variable.key, variable.value])), ...dshHostPaths(),
        PATH: testerPath, ...(process.env.DSH_HOME ? { DSH_HOME: process.env.DSH_HOME } : {}) }
      const change = await inspectTesterChangeSet({ directory: input.directory!, head: input.head, stateDir: this.machine.stateDir,
        subprocess: this.ctx.subprocess, env, signal: this.lifetime })
      if (this.closing()) return
      update({ step: 'ui-smoke' })
      const ui = await runTesterUiSmoke({ ticketId: ticket.id, directory: input.directory!, head: input.head,
        subprocess: this.ctx.subprocess, env, stateDir: this.machine.stateDir, signal: this.lifetime, changeSet: change })
      if (this.closing()) return
      let evidence: TesterEvidence
      if (!ui.ok) {
        const message = ui.error ?? ui.summary ?? 'Real UI acceptance did not complete'
        evidence = { ticketId: ticket.id, head: input.head, verdict: 'fail',
          summary: ui.required ? 'Real browser UI acceptance failed for this head' : 'Acceptance tester could not determine UI test applicability',
          checks: ui.required ? [`real browser UI smoke: ${ui.summary ?? 'failed'}`] : ['UI test applicability check'], failures: [message],
          at: new Date().toISOString(), error: message, ui }
      } else {
        update({ step: 'session' })
        try {
          const result = await runTesterSession(this.ctx, { ticketId: ticket.id, head: input.head, title: ticket.title, request, directory: input.directory!,
            ...(input.prNumber ? { prNumber: input.prNumber } : {}), ui, signal: this.lifetime, onSession: sessionId => update({ sessionId }) })
          evidence = { ticketId: ticket.id, head: input.head, ...result.evidence, ui }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          evidence = { ticketId: ticket.id, head: input.head, verdict: 'fail', summary: `Acceptance tester failed: ${message}`,
            checks: [], failures: [message], at: new Date().toISOString(), error: message, ui }
        }
      }
      if (this.closing()) return
      update({ step: 'finalize' })
      appendTesterEvidence(this.store, evidence)
      const timedOut = evidence.verdict === 'fail' && testerFailureTimedOut(evidence)
      update({ state: evidence.verdict === 'pass' ? 'passed' : timedOut ? 'timed-out' : 'failed', step: 'done', finishedAt: now(),
        ...(evidence.error ? { error: evidence.error } : {}), ...(evidence.sessionId ? { sessionId: evidence.sessionId } : {}) })
      relay(evidence)
    } catch (error) {
      if (this.closing()) return
      const message = error instanceof Error ? error.message : String(error)
      const evidence: TesterEvidence = { ticketId: ticket.id, head: input.head, verdict: 'fail', summary: `Acceptance tester failed: ${message}`,
        checks: [], failures: [message], at: now(), error: message }
      appendTesterEvidence(this.store, evidence)
      update({ state: testerFailureTimedOut(evidence) ? 'timed-out' : 'failed', step: 'done', finishedAt: now(), error: message })
      relay(evidence)
    }
  }

  /** Start the Worker Workspace grouping component; while active, new and existing Worker Sessions are accounted to the group Workspace. */
  async startWorkerWorkspace(): Promise<() => void> {
    await this.ready
    if (this.closing() || !this.setup.configured()) return () => {}
    this.workerWorkspaceCount++
    // A DSH without Workspace accounting leaves Worker Sessions ungrouped.
    await this.workerWorkspace.install(this.store.tickets.list()).catch(error => {
      this.ctx.logger.warn('dsh-superagent could not group Worker Sessions in the DSH sidebar: %s', String(error))
    })
    return () => { this.workerWorkspaceCount = Math.max(0, this.workerWorkspaceCount - 1) }
  }

  /** Start the GitHub Source watch loop for the standalone dsh-superagent-github-watch package. */
  async startGithubSource(): Promise<() => void> {
    await this.ready
    if (this.closing()) return () => {}
    const unregister = this.sources.register(githubKind)
    const controller = new AbortController()
    const running = startGithubWatch(this, controller.signal)
    return () => { controller.abort(); unregister(); void running }
  }

  /** Start the Feishu Source watch loop for the standalone dsh-superagent-feishu-watch package. */
  async startFeishuSource(): Promise<() => void> {
    await this.ready
    if (this.closing()) return () => {}
    const unregister = this.sources.register(feishuKind)
    const controller = new AbortController()
    const running = startFeishuWatch(this, controller.signal)
    return () => { controller.abort(); unregister(); void running }
  }

  /** Start the Gitee Source watch loop for the standalone dsh-superagent-gitee-watch package. */
  async startGiteeSource(): Promise<() => void> {
    await this.ready
    if (this.closing()) return () => {}
    const unregister = this.sources.register(giteeKind)
    const controller = new AbortController()
    const running = startGiteeWatch(this, controller.signal)
    return () => { controller.abort(); unregister(); void running }
  }

  /** Start the GitLab Source watch loop for the standalone dsh-superagent-gitlab-watch package. */
  async startGitlabSource(): Promise<() => void> {
    await this.ready
    if (this.closing()) return () => {}
    const unregister = this.sources.register(gitlabKind)
    const controller = new AbortController()
    const running = startGitlabWatch(this, controller.signal)
    return () => { controller.abort(); unregister(); void running }
  }

  /** Start the Nightly scheduler as its own Cordis component; it shares this Runtime's store, commands and setup. */
  async startNightly(): Promise<() => void> {
    await this.ready
    if (this.closing()) return () => {}
    const scheduler = new NightlyScheduler({
      stateDir: this.machine.stateDir,
      repo: this.setup.deployment.repository,
      ...(process.env.DSH_SUPERAGENT_NIGHTLY_AT ? { at: process.env.DSH_SUPERAGENT_NIGHTLY_AT } : {}),
      enabled: process.env.NODE_ENV !== 'test' && !process.env.VITEST && process.env.DSH_SUPERAGENT_NIGHTLY !== '0',
      run: trigger => {
        void this.checkReleaseAcceptance('nightly')
        return runNightlyWithDsh(this.ctx, { stateDir: this.machine.stateDir, repo: this.setup.deployment.repository, reason: trigger.reason, environment: this.environment,
          autoApplyTests: process.env.DSH_SUPERAGENT_NIGHTLY_AUTO_APPLY_TESTS !== '0',
          publishBranch: process.env.DSH_SUPERAGENT_NIGHTLY_AUTO_PUBLISH !== '0', agentLogin: this.setup.deployment.github.login })
      },
      onError: error => this.ctx.logger.warn('dsh-superagent nightly scheduler: %s', String(error)),
    })
    this.nightlyScheduler = scheduler
    scheduler.start()
    return () => { scheduler.stop(); if (this.nightlyScheduler === scheduler) this.nightlyScheduler = undefined }
  }

  /** Start the GitHub PR watcher as its own Cordis component; it feeds nightly/* PRs into this Runtime's receive lane. */
  async startGithubPrWatcher(): Promise<() => void> {
    await this.ready
    if (this.closing()) return () => {}
    const seconds = Number(process.env.DSH_SUPERAGENT_GITHUB_WATCHER_POLL_SECONDS ?? 60)
    const watcher = new GitHubPrWatcher({
      repo: this.setup.deployment.repository,
      seenFile: join(this.machine.stateDir, 'nightly', 'watcher-seen.json'),
      agentLogin: this.setup.deployment.github.login,
      receive: trigger => this.receive(trigger),
      pollSeconds: seconds,
      enabled: process.env.NODE_ENV !== 'test' && !process.env.VITEST && Number.isFinite(seconds) && seconds > 0,
      onError: error => this.ctx.logger.warn('dsh-superagent GitHub PR watcher: %s', String(error)),
    })
    this.githubPrWatcher = watcher
    watcher.start()
    return () => { watcher.stop(); if (this.githubPrWatcher === watcher) this.githubPrWatcher = undefined }
  }
  private httpHost(): HttpHost {
    const runtime = this
    const { store, sources, prompts, sessions, settings, engine, executor, health, machine, masterId, ready, sourceLinks, setup, passes, environment } = this
    return { store, sources, prompts, sessions, settings, engine, executor, health, machine, masterId, ready, sourceLinks, environment,
      get deployment() { return setup.deployment },
      get setupProblem() { return setup.problem }, get feishuProblem() { return setup.feishuProblem },
      configured: () => setup.configured(), links: () => runtime.links(), ticketEnvironment: ticket => runtime.ticketEnvironment(ticket),
      checkSetup: () => { setup.check() }, requestPass: () => { passes.request() }, models: () => buildModelCatalog(this.ctx),
      runNightlyNow: () => this.nightlyScheduler?.runNow() ?? false, testerEnabled: () => this.testerCount > 0,
      testerActive: (ticketId, head) => this.testerActive(ticketId, head) }
  }
  /** Idempotent stop; concurrent or repeated calls share the same shutdown promise. */
  stop(): Promise<void> { return this.stopping ??= this.shutdown() }
  private async shutdown(): Promise<void> {
    this.closingFlag = true; const passes = this.passes.stop(); this.stopped.abort()
    if (this.worktreeCleanupTimer) clearInterval(this.worktreeCleanupTimer)
    this.nightlyScheduler?.stop(); this.githubPrWatcher?.stop()
    this.stallUnfinishedTesterRuns()
    const testerTasks = [...this.testerRuns.values()]
    try {
      this.assessor.stop()
      const ids = [this.masterId, ...this.store.tickets.list().map(ticket => workerSessionId(ticket.id))]
      const agents = ids.map(id => this.ctx.agents.get(id as SessionId)).filter((agent): agent is Agent => agent !== undefined)
      for (const agent of agents) agent.cancel({ kind: 'user' }, { keepInbox: true })
      await Promise.allSettled([passes, this.effects.drain(), ...testerTasks, ...agents.map(agent => agent.whenIdle()), ...(this.releaseCheck ? [this.releaseCheck.catch(() => undefined)] : [])])
      // The workers' jobs and subagents stop too: their ends would start worker turns without the tool limits released below.
      await this.executor.shutdown()
      this.executor.dispose()
      this.sessions.dispose()
      for (const dispose of this.disposers.reverse()) dispose()
      await this.ctx.sessionPersistence.flush()
    } finally {
      // Close the database before releasing the directory lock so another process cannot open the database mid-write; a compromised lock may already be released.
      this.setup.restore()
      try { this.store.close() } finally {
        const unreleased = (error: unknown) => { this.ctx.logger.warn('dsh-superagent could not release its state directory lock: %s',
          String(error)) }
        await this.releaseLock?.().catch(unreleased)
      }
    }
  }
}
