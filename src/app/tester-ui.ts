/** Real-browser acceptance evidence for the independent tester, bound to the exact head under review. */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { captureAsWorker } from '../infra/environment.ts'
import { loadProjectPack, projectPackDir, runProjectRecipe, type ProjectPack, type RecipeRunResult } from './project-pack.ts'
import { selectVerificationLayers, VerificationPlanSchema, type VerificationPlan } from '../verification/plan.ts'

export interface TesterUiEvidence {
  required: boolean
  ran: boolean
  ok: boolean
  head: string
  base?: string
  runner?: string
  changedPaths?: string[]
  evidencePath?: string
  screenshots?: string[]
  summary?: string
  error?: string
}

export interface TesterUiInput {
  ticketId: string
  directory: string
  head: string
  subprocess: SubprocessRuntime
  env?: Record<string, string>
  stateDir: string
  signal?: AbortSignal
  timeoutMs?: number
  changeSet?: TesterChangeSet
}

/** Head-bound change context for pre-merge browser acceptance. */
export interface TesterChangeSet {
  ok: boolean
  head: string
  base?: string
  changedPaths: string[]
  plan?: VerificationPlan
  /** Host-owned pack when the project is configured outside the target repository. */
  projectPack?: ProjectPack
  uiRequired: boolean
  summary?: string
  error?: string
}

/** True when the active verification plan selects any active real-browser layer for these changed paths. */
export function webUiSmokeRequired(plan: VerificationPlan, changedPaths: readonly string[]): boolean {
  return selectVerificationLayers(plan, { phase: 'ready', changedPaths: [...changedPaths] })
    .some(layer => layer.kind === 'browser-e2e' && layer.status === 'active')
}

/** Desktop release acceptance selects its layer from the same Verification Plan at the release phase. */
export { desktopSmokeRequired } from './tester-desktop.ts'

/** Resolve the exact head, change base, changed paths and selected verification layers once for one tester run. */
export async function inspectTesterChangeSet(input: Pick<TesterUiInput, 'directory' | 'head' | 'subprocess' | 'env' | 'signal' | 'stateDir'>): Promise<TesterChangeSet> {
  const scoped = (ms: number) => input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
  const git = (args: string[]) => captureAsWorker(input.subprocess, ['git', '-C', input.directory, ...args], input.directory,
    scoped(30_000), input.env, { stdout: 1 << 16, stderr: 1 << 16 })
  let projectPack: ProjectPack | undefined
  try { projectPack = loadProjectPack(input.stateDir) } catch (error) {
    return { ok: false, head: input.head, changedPaths: [], uiRequired: false,
      summary: 'Could not read the host project pack for UI test applicability',
      error: `Acceptance could not read the host project pack: ${error instanceof Error ? error.message : String(error)}` }
  }
  const headResult = await git(['rev-parse', 'HEAD'])
  const actualHead = headResult.stdout.trim()
  if (headResult.exitCode !== 0 || actualHead !== input.head) {
    const error = `Acceptance could not confirm the checked-out head ${input.head}: ${headResult.error ?? ((headResult.stderr || headResult.stdout).trim() || `HEAD is ${actualHead || 'unknown'}`)}`
    return { ok: false, head: input.head, changedPaths: [], uiRequired: false,
      summary: 'Could not determine UI test applicability', error }
  }
  const baseBranch = projectPack?.repository.baseBranch ?? 'main'
  const baseResult = await git(['merge-base', 'HEAD', `origin/${baseBranch}`])
  if (baseResult.exitCode !== 0) {
    const error = `Acceptance could not resolve the change base against origin/${baseBranch}: ${baseResult.error ?? ((baseResult.stderr || baseResult.stdout).trim() || 'git merge-base failed')}`
    return { ok: false, head: input.head, changedPaths: [], uiRequired: false,
      summary: 'Could not determine UI test applicability', error }
  }
  const base = baseResult.stdout.trim()
  const changedResult = await git(['diff', '--name-only', `${base}...${input.head}`])
  if (changedResult.exitCode !== 0) {
    const error = `Acceptance could not list changed paths: ${changedResult.error ?? ((changedResult.stderr || changedResult.stdout).trim() || 'git diff failed')}`
    return { ok: false, head: input.head, base, changedPaths: [], uiRequired: false,
      summary: 'Could not determine UI test applicability', error }
  }
  const changedPaths = changedResult.stdout.split('\n').map(path => path.trim()).filter(Boolean)
  if (projectPack) {
    return { ok: true, head: input.head, base, changedPaths, plan: projectPack.verification,
      uiRequired: webUiSmokeRequired(projectPack.verification, changedPaths), projectPack }
  }
  const planPath = join(input.directory, 'deployments', 'superagent-prototype-coding-lane', 'verification-plan.json')
  try {
    const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')))
    return { ok: true, head: input.head, base, changedPaths, plan,
      uiRequired: webUiSmokeRequired(plan, changedPaths) }
  } catch (error) {
    return { ok: false, head: input.head, base, changedPaths, uiRequired: false,
      summary: 'Could not read the verification plan for UI test applicability',
      error: `Acceptance could not read ${planPath}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * Inspect the head's change set. When the verification plan selects web-ui-smoke, run the isolated
 * DSH Web + ego-browser smoke from this checkout and retain its result and screenshots as tester evidence.
 */
export async function runTesterUiSmoke(input: TesterUiInput): Promise<TesterUiEvidence> {
  const scoped = (ms: number) => input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
  const change = input.changeSet ?? await inspectTesterChangeSet(input)
  const base = change.base
  const changedPaths = change.changedPaths
  if (!change.ok || !base) {
    return { required: false, ran: false, ok: false, head: input.head, ...(base ? { base } : {}), changedPaths: changedPaths.slice(0, 200),
      summary: change.summary ?? 'Could not determine UI test applicability', error: change.error ?? 'Acceptance change set could not be determined' }
  }
  if (change.projectPack) return runProjectPackSmoke(input, change, change.projectPack, base, changedPaths)
  const required = change.uiRequired
  if (!required) {
    return { required: false, ran: false, ok: true, head: input.head, base, changedPaths: changedPaths.slice(0, 200),
      summary: 'web-ui-smoke is not selected by the verification plan for this change set' }
  }
  const outDir = join(input.stateDir, 'tester-ui', input.ticketId.slice(0, 16), input.head.slice(0, 12))
  mkdirSync(outDir, { recursive: true })
  const resultPath = join(outDir, 'dsh-web-smoke-result.json')
  rmSync(resultPath, { force: true })
  const script = join(input.directory, 'scripts', 'dsh-web-smoke.mjs')
  const seedDb = join(input.directory, 'deployments', 'superagent-prototype-coding-lane', 'ui-smoke-seed.sqlite')
  if (!existsSync(script)) {
    return { required: true, ran: false, ok: false, head: input.head, base, changedPaths,
      summary: 'Real browser UI smoke runner is missing from this checkout', error: `Missing UI smoke runner: ${script}` }
  }
  const timeoutMs = input.timeoutMs ?? 240_000
  const run = await captureAsWorker(input.subprocess, ['node', script, '--out-dir', outDir, '--expected-head', input.head,
    '--base', base, '--phase', 'ready', '--seed-db', seedDb], input.directory, scoped(timeoutMs), input.env,
  { stdout: 1 << 20, stderr: 1 << 18 })
  if (!existsSync(resultPath)) {
    const detail = run.error ?? (run.stderr || run.stdout).trim().slice(-1600) ?? ''
    return { required: true, ran: false, ok: false, head: input.head, base, runner: 'ego-browser', changedPaths, evidencePath: resultPath,
      summary: `Real browser UI smoke did not produce a result (exit ${run.exitCode ?? 'none'})`,
      error: detail || `Real browser UI smoke failed before writing ${resultPath}` }
  }
  try {
    const result = JSON.parse(readFileSync(resultPath, 'utf8')) as {
      ok?: unknown; labels?: unknown; tabs?: unknown; error?: unknown
      evidence?: { head?: unknown; expectedHead?: unknown; runner?: unknown; screenshots?: unknown }
    }
    const evidence = result.evidence ?? {}
    const ok = result.ok === true && evidence.head === input.head && evidence.expectedHead === input.head && !result.error
    const tabs = Array.isArray(result.tabs) ? result.tabs.filter((tab): tab is { label?: unknown; ok?: unknown } => !!tab && typeof tab === 'object') : []
    const labels = Array.isArray(result.labels) ? result.labels.filter((label): label is string => typeof label === 'string') : []
    const screenshots = Array.isArray(evidence.screenshots) ? evidence.screenshots.filter((path): path is string => typeof path === 'string') : []
    const summary = [
      labels.length ? `screens: ${labels.join(', ')}` : '',
      tabs.length ? `flows: ${tabs.map(tab => `${String(tab.label ?? '?')}${tab.ok === true ? '✓' : '✗'}`).join(', ')}` : '',
    ].filter(Boolean).join('; ') || 'Real browser UI smoke completed'
    return { required: true, ran: true, ok, head: input.head, base, runner: typeof evidence.runner === 'string' ? evidence.runner : 'ego-browser',
      changedPaths: changedPaths.slice(0, 200), evidencePath: resultPath, screenshots, summary,
      ...(ok ? {} : { error: typeof result.error === 'string' && result.error ? result.error : `Real browser UI smoke failed against ${input.head}` }) }
  } catch (error) {
    return { required: true, ran: true, ok: false, head: input.head, base, runner: 'ego-browser', changedPaths, evidencePath: resultPath,
      summary: 'Real browser UI smoke result could not be parsed', error: `Could not parse ${resultPath}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** Run every active browser-e2e recipe selected by the host project pack for the ready phase. */
async function runProjectPackSmoke(input: TesterUiInput, change: TesterChangeSet, pack: ProjectPack,
  base: string, changedPaths: string[]): Promise<TesterUiEvidence> {
  const layers = selectVerificationLayers(pack.verification, { phase: 'ready', changedPaths: [...changedPaths] })
    .filter(layer => layer.kind === 'browser-e2e' && layer.status === 'active')
  if (layers.length === 0) return { required: false, ran: false, ok: true, head: input.head, base, changedPaths: changedPaths.slice(0, 200),
    summary: 'No browser-e2e layer is selected by the project verification plan for this change set' }
  const baseOut = join(input.stateDir, 'tester-ui', input.ticketId.slice(0, 16), input.head.slice(0, 12))
  const results: RecipeRunResult[] = []
  for (const layer of layers) {
    const recipeId = layer.recipe
    const recipe = recipeId ? pack.recipes[recipeId] : undefined
    const outDir = join(baseOut, layer.id)
    if (!recipe || !recipeId) {
      results.push({ ok: false, ran: false, runner: recipeId ?? layer.id, summary: `Recipe ${recipeId ?? '(missing)'} is missing`,
        evidencePath: join(outDir, 'result.json'), screenshots: [],
        error: `Verification layer ${layer.id} references missing project-pack recipe ${recipeId ?? '(none)'}` })
      continue
    }
    results.push(await runProjectRecipe({
      recipeId, head: input.head, base, changedPaths, workspace: input.directory,
      packDir: projectPackDir(input.stateDir), outDir, subprocess: input.subprocess,
      ...(input.env ? { env: input.env } : {}), ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    }, recipe))
  }
  const firstFailure = results.find(result => !result.ok)
  const ok = results.every(result => result.ok)
  const screenshots = [...new Set(results.flatMap(result => result.screenshots))]
  const runners = [...new Set(results.map(result => result.runner))].filter(Boolean).join(', ')
  const summary = results.map(result => result.summary).filter(Boolean).join('; ') || 'Project verification completed'
  return { required: true, ran: results.some(result => result.ran), ok, head: input.head, base,
    runner: runners || pack.id, changedPaths: changedPaths.slice(0, 200),
    evidencePath: results[0]?.evidencePath ?? join(baseOut, 'result.json'), screenshots, summary,
    ...(ok ? {} : { error: firstFailure?.error ?? 'Project browser verification failed' }) }
}
