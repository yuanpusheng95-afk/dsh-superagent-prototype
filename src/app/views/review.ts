/** Refined review stage of a ready Ticket, derived from persisted acceptance, tester run and evidence, and review records. */
import { latestReport, type ReviewPhase, type Ticket } from '../../core/index.ts'
import { KV } from '../../kv.ts'
import { reviewsForTicket } from '../../reviews.ts'
import type { Store } from '../store.ts'
import { latestTesterRun, testerFailureTimedOut, testerRunFinished, testerRunStale, TESTER_QUEUE_STALL_MS } from '../tester-run.ts'

/** The part of a ready Ticket's stage the Work page and Briefing show instead of one coarse `review` wait. */
export interface TicketReview {
  phase: ReviewPhase
  /** The exact commit of the latest verified host acceptance for the current ready report, when known. */
  head?: string
  /** The pull request tied to the Ticket, when a host acceptance or review recorded it. */
  prNumber?: number
}
export interface ReviewHost {
  store: Pick<Store, 'get'>
  /** Whether the independent acceptance tester component is active. */
  testerEnabled?: () => boolean
  /** Whether this process is actually executing the tester for the exact Ticket head right now. */
  testerActive?: (ticketId: string, head: string) => boolean
}

/** Map a persisted tester run that has no evidence record (or finished without writing one) to its visible phase. */
function runOnlyPhase(run: { state: 'queued' | 'running' | 'passed' | 'failed' | 'timed-out' | 'stalled'; queuedAt: string; deadlineAt?: string },
  active: boolean, nowMs: number): ReviewPhase {
  if (run.state === 'passed') return 'acceptance-result'
  if (run.state === 'timed-out' || run.state === 'stalled') return 'acceptance-timeout'
  if (run.state === 'failed') return 'acceptance-failed'
  if (run.state === 'running') return active && !testerRunStale(run, nowMs) ? 'acceptance-running' : 'acceptance-timeout'
  if (run.state === 'queued') return active ? 'acceptance-running' : testerRunStale(run, nowMs) ? 'acceptance-timeout' : 'acceptance-queued'
  return 'acceptance-queued'
}

/** Classify a ready Ticket's review phase from its latest ready report, host acceptance, tester evidence/run and review records. */
export function reviewView(view: ReviewHost, ticket: Ticket): TicketReview {
  const acceptances = view.store.get(KV.environment.acceptance(ticket.id)) ?? []
  // A rejected ready claim is not recorded as the report; the latest accepted ready report keeps the previous verified head.
  const acceptance = acceptances.slice().reverse().find(item => item.status !== 'rejected')
  const head = acceptance?.commit
  const reviews = reviewsForTicket(view.store, ticket.id)
  const lastReview = reviews.at(-1)
  const report = latestReport(ticket)
  const afterReport = !!lastReview && (!report?.at || lastReview.createdAt >= report.at)
  const currentReview = afterReport && (!head || lastReview.head === head)
  const prNumber = acceptance?.pullRequest?.number ?? lastReview?.prNumber
  const base = { ...(head ? { head } : {}), ...(prNumber ? { prNumber } : {}) }

  if (currentReview) {
    if (lastReview.verdict === 'request_changes') return { phase: 'revision', ...base }
    if (lastReview.verdict === 'approve') return { phase: 'confirm', ...base }
  }
  if (view.testerEnabled?.() && acceptance?.status === 'verified' && head) {
    const nowMs = Date.now()
    const tester = (view.store.get(KV.tester.records(ticket.id)) ?? []).slice().reverse().find(item => item.head === head)
    const run = latestTesterRun(view.store.get(KV.tester.runs(ticket.id)) ?? [], head)
    const active = view.testerActive?.(ticket.id, head) === true
    // A retry queued after the latest evidence is a fresh active attempt; do not keep showing the previous fail/pass while it runs.
    if (run && !testerRunFinished(run.state) && (!tester || run.queuedAt >= tester.at)) {
      return { phase: runOnlyPhase(run, active, nowMs), ...base }
    }
    if (tester) {
      if (tester.verdict === 'fail') return { phase: testerFailureTimedOut(tester) ? 'acceptance-timeout' : 'acceptance-failed', ...base }
      if (tester.verdict === 'pass') return { phase: 'acceptance-result', ...base }
    }
    if (run) return { phase: runOnlyPhase(run, active, nowMs), ...base }
    if (active) return { phase: 'acceptance-running', ...base }
    const reportAt = report?.at ? Date.parse(report.at) : NaN
    const overdue = Number.isFinite(reportAt) && nowMs - reportAt > TESTER_QUEUE_STALL_MS
    return { phase: overdue ? 'acceptance-timeout' : 'acceptance-queued', ...base }
  }
  return { phase: 'review', ...base }
}
