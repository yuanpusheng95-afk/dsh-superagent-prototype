/** Pure mappers from domain states (Tickets, Threads, Sources, Decisions) to UI status indicators. */
import type { DecisionRow, ReviewPhase, SourceStatusRow, ThreadRow, TicketReview, TicketStage, TicketSummary } from './api.ts'
import type { DshSuperagentKey } from './locales.ts'
import { valueLabel, type T } from './text.ts'
import type { DotState, IconName, TagTone } from './controls.tsx'

export interface Mark { label: string; tone: TagTone; dot: DotState; icon: IconName }

function reviewMark(t: T, phase: ReviewPhase | undefined): Mark {
  switch (phase) {
    case 'acceptance-queued': return { label: t('review.acceptanceQueued'), tone: 'neutral', dot: 'idle', icon: 'queue' }
    case 'acceptance-running': return { label: t('review.acceptanceRunning'), tone: 'info', dot: 'ongoing', icon: 'shield' }
    case 'acceptance-timeout': return { label: t('review.acceptanceTimeout'), tone: 'warning', dot: 'warning', icon: 'clock' }
    case 'acceptance-failed': return { label: t('review.acceptanceFailed'), tone: 'warning', dot: 'warning', icon: 'alert' }
    case 'acceptance-result': return { label: t('review.acceptanceResult'), tone: 'info', dot: 'ongoing', icon: 'review' }
    case 'revision': return { label: t('review.revision'), tone: 'info', dot: 'ongoing', icon: 'refresh' }
    case 'confirm': return { label: t('review.confirm'), tone: 'warning', dot: 'warning', icon: 'ask' }
    default: return { label: t('stage.review'), tone: 'info', dot: 'ongoing', icon: 'review' }
  }
}
const shortHead = (head: string | undefined): string => head ? ` · ${head.slice(0, 12)}` : ''
/** One sentence naming whom or what a ready Ticket's refined review phase waits for. */
export function reviewWaitText(t: T, review: Pick<TicketReview, 'phase' | 'head' | 'prNumber'> | undefined): string {
  if (!review) return ''
  switch (review.phase) {
    case 'acceptance-queued': return t('reviewWait.acceptanceQueued', { head: shortHead(review.head) })
    case 'acceptance-running': return t('reviewWait.acceptanceRunning', { head: shortHead(review.head) })
    case 'acceptance-timeout': return t('reviewWait.acceptanceTimeout')
    case 'acceptance-failed': return t('reviewWait.acceptanceFailed')
    case 'acceptance-result': return t('reviewWait.acceptanceResult', { head: shortHead(review.head) })
    case 'revision': return t('reviewWait.revision')
    case 'confirm': return t('reviewWait.confirm')
    default: return t('reviewWait.review', { head: shortHead(review.head) })
  }
}
export function ticketMark(t: T, ticket: TicketStage & Pick<TicketSummary, 'ended'>): Mark {
  switch (ticket.stage) {
    case 'ended': return { label: valueLabel(t, 'outcome', ticket.ended?.outcome), tone: 'neutral', dot: 'idle', icon: 'stop' }
    case 'person': {
      const action = ticket.action
      const icon: IconName = action === 'failed' ? 'alert' : action === 'blocked' ? 'blocked'
        : action === 'delivery' ? 'inbox' : 'ask'
      return { label: t(`stage.${action}`), tone: action === 'failed' ? 'danger' : 'warning', dot: action === 'failed' ? 'error'
        : 'warning', icon }
    }
    case 'review': return reviewMark(t, ticket.action)
    case 'working':
      if (ticket.action === 'queued') return { label: t('stage.queued'), tone: 'neutral', dot: 'idle', icon: 'queue' }
      if (ticket.action === 'dependency') return { label: t('stage.dependency'), tone: 'warning', dot: 'warning', icon: 'queue' }
      if (ticket.action === 'conflict') return { label: t('stage.conflict'), tone: 'warning', dot: 'warning', icon: 'alert' }
      if (ticket.action === 'sync') return { label: t('stage.sync'), tone: 'warning', dot: 'warning', icon: 'refresh' }
      return { label: t('stage.working'), tone: 'info', dot: 'ongoing', icon: 'running' }
    default: return { label: t('stage.idle'), tone: 'neutral', dot: 'idle', icon: 'clock' }
  }
}
export const reportDot = (report: string | undefined): DotState => report === 'failed' ? 'error'
  : report === 'blocked' || report === 'waiting' ? 'warning' : report === 'ready' ? 'done' : 'ongoing'

const THREAD_MARKS: Record<ThreadRow['stage'], Omit<Mark, 'label' | 'tone'> & { label: DshSuperagentKey }> = {
  error: { dot: 'error', icon: 'alert', label: 'threadPollFailed' },
  evaluating: { dot: 'ongoing', icon: 'running', label: 'threadEvaluating' },
  queued: { dot: 'warning', icon: 'queue', label: 'threadQueued' },
  subscribed: { dot: 'done', icon: 'inbox', label: 'threadSubscribed' },
  dormant: { dot: 'idle', icon: 'clock', label: 'threadDormantShort' },
  unsubscribed: { dot: 'idle', icon: 'hash', label: 'threadUnsubscribed' },
}
export function threadMark(t: T, thread: Pick<ThreadRow, 'stage' | 'pending'>): Omit<Mark, 'tone'> {
  const { dot, icon, label } = THREAD_MARKS[thread.stage]
  return { dot, icon, label: t(label, { count: thread.pending }) }
}

const SOURCE_MARKS: Record<SourceStatusRow['state'], { dot: DotState; label: DshSuperagentKey }> = {
  missing: { dot: 'idle', label: 'sourceNotInstalled' }, off: { dot: 'idle', label: 'sourceOff' },
  error: { dot: 'error', label: 'sourceState.error' }, setup: { dot: 'idle', label: 'sourceState.setup' },
  starting: { dot: 'ongoing', label: 'sourceState.ongoing' }, paused: { dot: 'warning', label: 'sourceState.warning' },
  ready: { dot: 'done', label: 'sourceState.done' },
}
export const sourceMark = (t: T, state: SourceStatusRow['state']) => ({ dot: SOURCE_MARKS[state].dot, label: t(SOURCE_MARKS[state].label) })

type Outcome = DecisionRow['outcome']
const DECISION_MARKS: Record<Outcome, Omit<Mark, 'label'>> = {
  accept: { dot: 'done', icon: 'decision', tone: 'success' }, reopen: { dot: 'done', icon: 'refresh', tone: 'success' },
  stop: { dot: 'idle', icon: 'stop', tone: 'danger' }, ignore: { dot: 'idle', icon: 'dismiss', tone: 'neutral' },
  unavailable: { dot: 'warning', icon: 'alert', tone: 'warning' }, wouldAccept: { dot: 'idle', icon: 'dismiss', tone: 'warning' },
}
/** Maps a Decision outcome to its visual mark, distinguishing `wouldAccept` (an ignore that observe mode would have accepted). */
export function decisionMark(t: T, outcome: Outcome): Mark {
  return { ...DECISION_MARKS[outcome], label: outcome === 'wouldAccept' ? t('wouldAccept') : valueLabel(t, 'decision', outcome) }
}
