/** Read-only nightly run view plus the operator-confirmed application of a proposed regression test. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export interface NightlyStage {
  name: string
  exitCode: number | null
  signal?: string | null
  error?: string
  durationMs?: number
  timedOut?: boolean
}
export interface NightlyRun {
  startedAt: string
  finishedAt: string | null
  ok: boolean
  date?: string
  repo?: string
  db?: string
  trigger?: string
  sessionId?: string
  /** Why the run failed, as recorded in the manifest when the failure happened outside a stage. */
  error?: string
  publication?: NightlyPublicationView
  stages: NightlyStage[]
  source: 'history' | 'manifest'
}
export interface NightlyPublicationView { ok: boolean; branch?: string; commit?: string; prUrl?: string; prNumber?: number; error?: string }
export interface NightlyGateCandidate { id?: string; title?: string; command?: string; timeoutSeconds?: number; rationale?: string; caseIds?: string[] }
export interface NightlyReflection {
  lessons: { title?: string; text?: string; evidence?: string }[]
  ruleCandidates: { id?: string; title?: string; text?: string; rationale?: string; caseIds?: string[] }[]
  gateCandidates?: NightlyGateCandidate[]
  testCandidates?: NightlyTestCandidate[]
}
export interface NightlyTestCandidate {
  id: string
  title: string
  path: string
  content?: string
  rationale?: string
  caseIds?: string[]
}
export interface NightlyTestDecision {
  id: string
  title: string
  path: string
  status: string
  artifact?: string
  reason?: string
  appliedAt?: string
}
export interface NightlyReport {
  date: string
  sessionId?: string
  digestMarkdown: string
  reflectionMarkdown: string | null
  reflection: NightlyReflection | null
  testCandidates?: NightlyTestDecision[]
}
export interface NightlyView {
  directory: string
  runs: NightlyRun[]
  reports: NightlyReport[]
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const parseJson = (text: string): unknown => { try { return JSON.parse(text) } catch { return undefined } }
const textOf = (file: string): string => { try { return readFileSync(file, 'utf8') } catch { return '' } }

function normalizeRun(value: unknown, source: NightlyRun['source']): NightlyRun | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.startedAt !== 'string' || typeof raw.ok !== 'boolean') return undefined
  const stages = Array.isArray(raw.stages) ? raw.stages.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const stage = item as Record<string, unknown>
    return typeof stage.name === 'string' ? [{
      name: stage.name, exitCode: typeof stage.exitCode === 'number' ? stage.exitCode : null,
      ...(typeof stage.signal === 'string' ? { signal: stage.signal } : {}),
      ...(typeof stage.error === 'string' ? { error: stage.error } : {}),
      ...(typeof stage.durationMs === 'number' ? { durationMs: stage.durationMs } : {}),
      ...(typeof stage.timedOut === 'boolean' ? { timedOut: stage.timedOut } : {}),
    }] : []
  }) : []
  const publicationRaw = raw.publication && typeof raw.publication === 'object' ? raw.publication as Record<string, unknown> : undefined
  const publication: NightlyPublicationView | undefined = publicationRaw && typeof publicationRaw.ok === 'boolean' ? {
    ok: publicationRaw.ok,
    ...(typeof publicationRaw.branch === 'string' ? { branch: publicationRaw.branch } : {}),
    ...(typeof publicationRaw.commit === 'string' ? { commit: publicationRaw.commit } : {}),
    ...(typeof publicationRaw.prUrl === 'string' ? { prUrl: publicationRaw.prUrl } : {}),
    ...(typeof publicationRaw.prNumber === 'number' ? { prNumber: publicationRaw.prNumber } : {}),
    ...(typeof publicationRaw.error === 'string' ? { error: publicationRaw.error } : {}),
  } : undefined
  return {
    startedAt: raw.startedAt, finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null, ok: raw.ok,
    ...(typeof raw.date === 'string' ? { date: raw.date } : {}), ...(typeof raw.repo === 'string' ? { repo: raw.repo } : {}),
    ...(typeof raw.db === 'string' ? { db: raw.db } : {}), ...(typeof raw.trigger === 'string' ? { trigger: raw.trigger } : {}),
    ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}), ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
    ...(publication ? { publication } : {}), stages, source,
  }
}

/** Read the append-only trigger history plus the per-date manifest fallback and human-readable reports. */
export function readNightlyView(stateDir: string): NightlyView {
  const directory = join(stateDir, 'nightly')
  const files = existsSync(directory) ? readdirSync(directory) : []
  const runs = new Map<string, NightlyRun>()
  const historyFile = join(directory, 'nightly-runs.jsonl')
  for (const line of textOf(historyFile).split('\n')) {
    const run = normalizeRun(parseJson(line), 'history')
    if (run) runs.set(run.startedAt, run)
  }
  for (const file of files) {
    const match = /^nightly-run-(\d{4}-\d{2}-\d{2})\.json$/.exec(file)
    if (!match) continue
    const run = normalizeRun(parseJson(textOf(join(directory, file))), 'manifest')
    if (run && !runs.has(run.startedAt)) runs.set(run.startedAt, run)
  }
  const dates = [...new Set(files.flatMap(file => {
    const match = /^nightly-(?:reflect-)?(\d{4}-\d{2}-\d{2})\.(?:md|json)$/.exec(file)
    return match?.[1] ? [match[1]] : []
  }))].filter(date => DAY.test(date)).sort().reverse().slice(0, 20)
  const reports = dates.map(date => {
    const reflectionPath = join(directory, `nightly-reflect-${date}.json`)
    const raw = existsSync(reflectionPath) ? parseJson(textOf(reflectionPath)) as Record<string, unknown> | undefined : undefined
    const linked = [...runs.values()].filter(run => run.date === date && run.sessionId).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
    const manifest = parseJson(textOf(join(directory, `nightly-run-${date}.json`))) as { testCandidates?: unknown } | undefined
    const testCandidates = Array.isArray(manifest?.testCandidates) ? manifest.testCandidates.filter((item): item is NightlyTestDecision => !!item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') : []
    return {
      date,
      ...(linked?.sessionId ? { sessionId: linked.sessionId } : {}),
      digestMarkdown: textOf(join(directory, `nightly-${date}.md`)),
      reflectionMarkdown: existsSync(join(directory, `nightly-reflect-${date}.md`)) ? textOf(join(directory, `nightly-reflect-${date}.md`)) : null,
      reflection: raw ? {
        lessons: Array.isArray(raw.lessons) ? raw.lessons as NightlyReflection['lessons'] : [],
        ruleCandidates: Array.isArray(raw.ruleCandidates) ? raw.ruleCandidates as NightlyReflection['ruleCandidates'] : [],
        ...(Array.isArray(raw.gateCandidates) ? { gateCandidates: raw.gateCandidates as NightlyGateCandidate[] } : {}),
        ...(Array.isArray(raw.testCandidates) ? { testCandidates: raw.testCandidates as NightlyTestCandidate[] } : {}),
      } : null,
      ...(testCandidates.length ? { testCandidates } : {}),
    }
  })
  return { directory, runs: [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)), reports }
}

/** Apply one operator-confirmed test proposal; only new tests/* files and stored artifacts are accepted. */
export function applyNightlyTestProposal(stateDir: string, root: string, input: { date: string; id: string }): { applied: true; path: string } {
  if (!DAY.test(input.date) || !/^[a-z][a-z0-9-]*$/.test(input.id)) throw new Error('invalid nightly test candidate')
  const directory = join(stateDir, 'nightly')
  const manifestPath = join(directory, `nightly-run-${input.date}.json`)
  const manifest = existsSync(manifestPath) ? parseJson(textOf(manifestPath)) as { testCandidates?: NightlyTestDecision[] } | undefined : undefined
  const candidate = manifest?.testCandidates?.find(item => item.id === input.id)
  if (!candidate) throw new Error('nightly test candidate not found')
  if (candidate.status === 'applied') throw new Error('nightly test candidate is already applied')
  if (candidate.status !== 'proposed') throw new Error(`nightly test candidate is ${candidate.status}`)
  if (!/^tests\/[a-z0-9][a-z0-9._-]*\.(spec|test)\.(ts|tsx|mjs)$/.test(candidate.path)) throw new Error('invalid test candidate path')
  const proposals = resolve(directory, 'test-proposals')
  const artifact = resolve(candidate.artifact ?? '')
  if (!candidate.artifact || !artifact.startsWith(proposals + sep) || !existsSync(artifact)) throw new Error('nightly test artifact is missing')
  const target = resolve(root, candidate.path)
  if (!target.startsWith(resolve(root, 'tests') + sep)) throw new Error('invalid test candidate path')
  if (existsSync(target)) throw new Error('target test file already exists')
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, readFileSync(artifact, 'utf8'))
  candidate.status = 'applied'
  candidate.appliedAt = new Date().toISOString()
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  return { applied: true, path: candidate.path }
}

function runVerificationCommand(root: string, args: string[], options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<{ ok: boolean; output: string }> {
  return new Promise(resolve => {
    let output = ''; let settled = false
    const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...(options.env ?? process.env), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } })
    const finish = (result: { ok: boolean; output: string }) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result) } }
    const add = (chunk: unknown) => { if (output.length < 20_000) output += String(chunk) }
    child.stdout?.on('data', add); child.stderr?.on('data', add)
    child.once('error', error => finish({ ok: false, output: `${output}\n${error.message}`.trim() }))
    // `close` fires after stdout/stderr are drained; `exit` can arrive before the parent receives buffered output.
    child.once('close', (code, signal) => finish({ ok: code === 0, output: `${output}${signal ? `\n[signal ${signal}]` : ''}`.trim() }))
    const timer = setTimeout(() => { try { child.kill('SIGTERM') } catch { /* already gone */ } finish({ ok: false, output: `${output}\n[verification timed out]`.trim() }) }, options.timeoutMs ?? 120_000)
    timer.unref?.()
  })
}

/** Run only the newly applied test with Vitest, then verify the repository still passes TypeScript. */
export async function verifyNightlyTestFile(root: string, relativePath: string, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv; vitestEntry?: string; tscEntry?: string } = {}): Promise<{ ok: boolean; output: string }> {
  const entry = options.vitestEntry ?? join(root, 'node_modules', 'vitest', 'vitest.mjs')
  if (!existsSync(entry)) return { ok: false, output: `vitest entry not found: ${entry}` }
  const test = await runVerificationCommand(root, [entry, 'run', relativePath, '--reporter=dot'], options)
  if (!test.ok) return test
  const tsc = options.tscEntry ?? join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  if (!existsSync(tsc)) return { ok: false, output: `${test.output}\nTypeScript entry not found: ${tsc}`.trim() }
  const types = await runVerificationCommand(root, [tsc, '--noEmit', '--pretty', 'false'], options)
  return { ok: types.ok, output: `${test.output}\n${types.output}`.trim() }
}

/**
 * Apply a proposed test and run that test plus the repository typecheck. A failing/timed-out verification is rolled back so the
 * repository and manifest remain exactly as before the click.
 */
export async function applyNightlyTestProposalWithVerification(stateDir: string, root: string, input: { date: string; id: string },
  options: { verify?: (relativePath: string) => Promise<{ ok: boolean; output: string }> } = {}): Promise<{ applied: true; path: string; verification: { ok: true; output: string } }> {
  const applied = applyNightlyTestProposal(stateDir, root, input)
  const target = resolve(root, applied.path)
  let verification: { ok: boolean; output: string }
  try { verification = await (options.verify ?? (relativePath => verifyNightlyTestFile(root, relativePath)))(applied.path) }
  catch (error) { verification = { ok: false, output: error instanceof Error ? error.message : String(error) } }
  if (verification.ok) return { ...applied, verification: { ok: true, output: verification.output } }
  rmSync(target, { force: true })
  const manifestPath = join(stateDir, 'nightly', `nightly-run-${input.date}.json`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { testCandidates?: NightlyTestDecision[] }
  const candidate = manifest.testCandidates?.find(item => item.id === input.id)
  if (candidate) { candidate.status = 'proposed'; delete candidate.appliedAt }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  throw new Error(`nightly test verification failed; proposal restored: ${verification.output.slice(-2000)}`)
}
