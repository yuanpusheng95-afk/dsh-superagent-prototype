/** Ticket stage classification and retry eligibility (docs/003). */
import { latestAssignment, pullMergeState, unresolvedDependencies, waitsForPerson, type Ticket } from './model.ts'

/** What a ready Ticket with a `review` stage is waiting for, refined from the persisted acceptance, tester-run, tester-evidence and review records. */
export type ReviewPhase = 'acceptance-queued' | 'acceptance-running' | 'acceptance-timeout' | 'acceptance-failed' | 'acceptance-result'
  | 'review' | 'revision' | 'confirm'
/** High-level execution stage of a ticket: waiting on a person, waiting in the review pipeline, working (queued or integrating), idle, or ended. */
export type TicketStage = { stage: 'person'; action: 'delivery' | 'answer' | 'blocked' | 'failed' }
  | { stage: 'review'; action?: ReviewPhase }
  | { stage: 'working'; action?: 'queued' | 'dependency' | 'conflict' | 'sync' }
  | { stage: 'idle' } | { stage: 'ended' }

/** Classifies a ticket's stage; the rules follow the table in docs/003 in order, where the first matching row wins. */
export function ticketStage(ticket: Ticket): TicketStage {
  if (ticket.ended) return { stage: 'ended' }
  if (ticket.delivery) return { stage: 'person', action: 'delivery' }
  if (ticket.attention) return { stage: 'person', action: 'answer' }
  const assignment = latestAssignment(ticket)
  const report = assignment?.report
  // A waiting report goes stale once Inputs reach its still-running worker: it is working them, not idle.
  const woken = assignment?.state === 'running' && !!assignment.deliveredAt && !!report?.at && assignment.deliveredAt >= report.at
  // A human follow-up after a blocked or failed report returns the ticket to the executor.
  if ((report?.state === 'blocked' || report?.state === 'failed') && waitsForPerson(ticket)) return { stage: 'person', action: report.state }
  // A ticket whose worker is not actively working on integration waits for its PR dependencies, conflict resolution, or main sync
  // before review; a running progress report or a woken waiting report already shows working.
  const activelyWorking = !!assignment && assignment.state === 'running'
    && (!report || report.state === 'progress' || (report.state === 'waiting' && woken))
  if (!activelyWorking) {
    const merge = pullMergeState(ticket)
    if (merge) {
      if (merge.conflict) return { stage: 'working', action: 'conflict' }
      if (merge.sync) return { stage: 'working', action: 'sync' }
      if (unresolvedDependencies(merge).length) return { stage: 'working', action: 'dependency' }
    }
  }
  // A ready report hands the ticket to the superagent's review and merge, not to a person.
  if (report?.state === 'ready') return { stage: 'review' }
  if (!assignment || assignment.state === 'pending') return { stage: 'working', action: 'queued' }
  if ((report?.state === 'waiting' && !woken) || assignment.state === 'ended') return { stage: 'idle' }
  return { stage: 'working' }
}

/** True when an open ticket is stalled on a blocked/failed report without a newer human follow-up, or has a failed input delivery. */
export function canRetry(ticket: Ticket): boolean {
  return !ticket.ended && (waitsForPerson(ticket) || !!ticket.delivery)
}
