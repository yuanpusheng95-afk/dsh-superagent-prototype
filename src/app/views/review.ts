/** Refined review stage of a ready Ticket, derived from persisted acceptance, tester and superagent-review records. */
import { latestReport, type ReviewPhase, type Ticket } from '../../core/index.ts'
import { KV } from '../../kv.ts'
import { reviewsForTicket } from '../../reviews.ts'
import type { Store } from '../store.ts'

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
}
const testerTimedOut = (evidence: { error?: string; summary: string }): boolean =>
  /did not finish within \d+/i.test(evidence.error ?? '') || /tester Session did not finish within \d+/i.test(evidence.summary)

/** Classify a ready Ticket's review phase from its latest ready report, host acceptance, tester evidence and review records. */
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
    const tester = (view.store.get(KV.tester.records(ticket.id)) ?? []).slice().reverse().find(item => item.head === head)
    if (!tester) return { phase: 'acceptance', ...base }
    if (tester.verdict === 'fail') return { phase: testerTimedOut(tester) ? 'acceptance-timeout' : 'acceptance-failed', ...base }
  }
  return { phase: 'review', ...base }
}
