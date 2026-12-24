/** Read-only nightly run view plus the operator-confirmed application of a proposed regression test. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  stages: NightlyStage[]
  source: 'history' | 'manifest'
}
export interface NightlyReflection {
  lessons: { title?: string; text?: string; evidence?: string }[]
  ruleCandidates: { id?: string; title?: string; text?: string; rationale?: string; caseIds?: string[] }[]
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
  return {
    startedAt: raw.startedAt, finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null, ok: raw.ok,
    ...(typeof raw.date === 'string' ? { date: raw.date } : {}), ...(typeof raw.repo === 'string' ? { repo: raw.repo } : {}),
    ...(typeof raw.db === 'string' ? { db: raw.db } : {}), ...(typeof raw.trigger === 'string' ? { trigger: raw.trigger } : {}),
    ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}), stages, source,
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
