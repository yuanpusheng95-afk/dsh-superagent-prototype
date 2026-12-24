/** Read-only view of nightly runs and reports for the Superagent Nightly page. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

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
}
export interface NightlyReport {
  date: string
  sessionId?: string
  digestMarkdown: string
  reflectionMarkdown: string | null
  reflection: NightlyReflection | null
}
export interface NightlyView {
  directory: string
  runs: NightlyRun[]
  reports: NightlyReport[]
}

const DAY = /\d{4}-\d{2}-\d{2}/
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
    return {
      date,
      ...(linked?.sessionId ? { sessionId: linked.sessionId } : {}),
      digestMarkdown: textOf(join(directory, `nightly-${date}.md`)),
      reflectionMarkdown: existsSync(join(directory, `nightly-reflect-${date}.md`)) ? textOf(join(directory, `nightly-reflect-${date}.md`)) : null,
      reflection: raw ? {
        lessons: Array.isArray(raw.lessons) ? raw.lessons as NightlyReflection['lessons'] : [],
        ruleCandidates: Array.isArray(raw.ruleCandidates) ? raw.ruleCandidates as NightlyReflection['ruleCandidates'] : [],
      } : null,
    }
  })
  return { directory, runs: [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)), reports }
}
