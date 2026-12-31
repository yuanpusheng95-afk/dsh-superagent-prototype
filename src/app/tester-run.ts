/** Persisted lifecycle of one independent acceptance-tester run, bound to a Ticket and exact head. */
import { KV, type Key } from '../kv.ts'

/** Lifecycle of one tester run: waiting for scheduling, actually running, or its terminal outcome. */
export type TesterRunState = 'queued' | 'running' | 'passed' | 'failed' | 'timed-out' | 'stalled'
/** The step the runtime is currently executing inside an active tester run. */
export type TesterRunStep = 'queued' | 'preflight' | 'ui-smoke' | 'desktop-plan' | 'session' | 'finalize' | 'done'

export interface TesterRun {
  ticketId: string
  head: string
  state: TesterRunState
  step: TesterRunStep
  queuedAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  /** Latest time by which the active run must finish; older runs are exposed as timed out or stalled. */
  deadlineAt?: string
  sessionId?: string
  prNumber?: number
  timeoutMs?: number
  error?: string
}

/** How long a run may wait in `queued` for the runtime to start it before the view exposes it as stalled. */
export const TESTER_QUEUE_STALL_MS = 60_000
/** Upper bound for one tester run (git preflight, UI smoke, one tester Session and finalization). */
export const TESTER_RUN_DEADLINE_MS = 20 * 60_000
/** Maximum run records kept per Ticket (newest last). */
const MAX_RUNS = 30

type TesterRunStore = { get<V>(key: Key<V>): V | undefined; set<V>(key: Key<V>, value: V): void; atomic<T>(run: () => T): T }

export function testerRunRecords(store: TesterRunStore, ticketId: string): TesterRun[] {
  return store.get(KV.tester.runs(ticketId)) ?? []
}
export function latestTesterRun(runs: readonly TesterRun[], head: string): TesterRun | undefined {
  return [...runs].reverse().find(run => run.head === head)
}
/** Replace the latest run record for the same Ticket and head so one head never accumulates duplicate lifecycle rows. */
export function saveTesterRun(store: TesterRunStore, run: TesterRun): void {
  store.atomic(() => {
    const runs = testerRunRecords(store, run.ticketId).filter(item => item.head !== run.head)
    runs.push(run)
    store.set(KV.tester.runs(run.ticketId), runs.slice(-MAX_RUNS))
  })
}
/** True once a run has reached a terminal state and can no longer be reported as running. */
export const testerRunFinished = (state: TesterRunState): boolean =>
  state === 'passed' || state === 'failed' || state === 'timed-out' || state === 'stalled'
/** True when a queued run waited too long for scheduling, or a running run passed its persisted deadline. */
export function testerRunStale(run: Pick<TesterRun, 'state' | 'queuedAt' | 'deadlineAt'>, nowMs: number): boolean {
  if (run.state === 'running' && run.deadlineAt) return nowMs > Date.parse(run.deadlineAt)
  if (run.state === 'queued') {
    const queued = Date.parse(run.queuedAt)
    return Number.isFinite(queued) && nowMs - queued > TESTER_QUEUE_STALL_MS
  }
  return false
}
/** True when a failed tester result was a timeout, a stall or an aborted run rather than an unmet requirement. */
export function testerFailureTimedOut(evidence: { error?: string; summary: string }): boolean {
  const text = `${evidence.error ?? ''}\n${evidence.summary}`
  return /did not finish within \d+/i.test(text) || /timed out|timeout|aborted due to timeout|TimeoutError/i.test(text)
}
