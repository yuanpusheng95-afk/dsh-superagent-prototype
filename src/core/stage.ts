/** Ticket stage classification and retry eligibility (docs/003). */
import { latestAssignment, waitsForPerson, type Ticket } from './model.ts'

/** High-level execution stage of a ticket: waiting on a person, waiting for the superagent's review, working or queued, idle, or ended. */
export type TicketStage = { stage: 'person'; action: 'delivery' | 'answer' | 'blocked' | 'failed' }
  | { stage: 'review' } | { stage: 'working'; action?: 'queued' } | { stage: 'idle' } | { stage: 'ended' }

/** Classifies a ticket's stage; the rules follow the table in docs/003 in order, where the first matching row wins. */
export function ticketStage(ticket: Ticket): TicketStage {
  if (ticket.ended) return { stage: 'ended' }
  if (ticket.delivery) return { stage: 'person', action: 'delivery' }
  if (ticket.attention) return { stage: 'person', action: 'answer' }
  const assignment = latestAssignment(ticket)
  const report = assignment?.report
  // A ready report hands the ticket to the superagent's review and merge, not to a person.
  if (report?.state === 'ready') return { stage: 'review' }
  // A human follow-up after a blocked or failed report returns the ticket to the executor.
  if ((report?.state === 'blocked' || report?.state === 'failed') && waitsForPerson(ticket)) return { stage: 'person', action: report.state }
  if (!assignment || assignment.state === 'pending') return { stage: 'working', action: 'queued' }
  // A waiting report goes stale once Inputs reach its still-running worker: it is working them, not idle.
  const woken = assignment.state === 'running' && !!assignment.deliveredAt && !!report?.at && assignment.deliveredAt >= report.at
  if ((report?.state === 'waiting' && !woken) || assignment.state === 'ended') return { stage: 'idle' }
  return { stage: 'working' }
}

/** True when an open ticket is stalled on a blocked/failed report without a newer human follow-up, or has a failed input delivery. */
export function canRetry(ticket: Ticket): boolean {
  return !ticket.ended && (waitsForPerson(ticket) || !!ticket.delivery)
}
