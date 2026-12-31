/** Deterministic execution trail for a Ticket dossier, derived from persisted assignments, acceptance, tester and review records. */
import type { TicketPageView } from './api.ts'
import type { IconName } from './controls.tsx'
import { acceptanceSummary, gateStatusLabel, valueLabel, type T } from './text.ts'

export interface TrailEvent {
  at: string
  title: string
  meta?: string
  detail?: string
  tone?: string
  icon: IconName
}

const short = (value: string | undefined, size = 12): string => !value ? '' : value.length > size ? value.slice(0, size) : value
const oneLine = (value: string | undefined, max = 160): string => {
  const line = (value ?? '').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
const pullName = (thread: string | undefined): string => thread?.replace(/^github:/, '#') ?? ''

function mergeSyncReason(t: T, input: Extract<TicketPageView['inputs'][number], { kind: 'merge-sync' }>): string {
  if (input.reason === 'conflict') return t('mergeSync.conflict')
  const dependency = pullName(input.dependency) || 'PR'
  return input.reason === 'dependency-merged'
    ? t('mergeSync.dependency-merged', { dependency })
    : t('mergeSync.dependency-closed', { dependency })
}

function gateSummary(t: T, item: TicketPageView['acceptance'][number]): string | undefined {
  if (item.gates.length === 0) return undefined
  const counts = new Map<string, number>()
  for (const gate of item.gates) counts.set(gate.status, (counts.get(gate.status) ?? 0) + 1)
  const breakdown = [...counts.entries()].map(([status, count]) => `${gateStatusLabel(t, status)} ${count}`).join(' · ')
  return t('duty.trailGatesDetail', { count: String(item.gates.length), breakdown })
}

function testerRunTitle(t: T, run: TicketPageView['testerRuns'][number]): string {
  switch (run.state) {
    case 'passed': return t('duty.trailTesterPass')
    case 'failed': return t('duty.trailTesterFail')
    case 'queued': return t('review.acceptanceQueued')
    case 'running': return t('review.acceptanceRunning')
    default: return t('review.acceptanceTimeout')
  }
}

export function executionTrail(t: T, detail: TicketPageView): TrailEvent[] {
  const events: (TrailEvent & { order: number })[] = []
  const push = (order: number, event: TrailEvent) => events.push({ ...event, order })

  push(0, { at: detail.createdAt, title: t('duty.trailCreated'), tone: 'mint', icon: 'inbox' })

  detail.assignments.forEach((assignment, index) => {
    const number = String(index + 1)
    push(10, {
      at: assignment.startedAt ?? assignment.createdAt,
      title: t('duty.trailAssignmentStarted', { number }),
      tone: assignment.state === 'running' ? 'mint' : '',
      icon: assignment.state === 'running' ? 'running' : 'terminal',
    })
    if (assignment.report) {
      push(40, {
        at: assignment.report.at,
        title: t('duty.trailReport', { state: valueLabel(t, 'report', assignment.report.state) }),
        detail: oneLine(assignment.report.summary),
        tone: assignment.report.state === 'failed' || assignment.report.state === 'dropped' ? 'red'
          : assignment.report.state === 'blocked' ? 'amber' : '',
        icon: assignment.report.state === 'ready' ? 'check' : assignment.report.state === 'failed' ? 'alert' : 'terminal',
      })
    }
    if (assignment.endedAt) {
      push(70, {
        at: assignment.endedAt,
        title: t('duty.trailAssignmentEnded', { number }),
        icon: 'terminal',
      })
    }
  })

  for (const input of detail.inputs) {
    if (input.kind !== 'merge-sync') continue
    push(20, {
      at: input.at,
      title: t('duty.trailMergeSync', { reason: mergeSyncReason(t, input) }),
      meta: [pullName(input.thread), short(input.head)].filter(Boolean).join(' · ') || undefined,
      detail: oneLine('text' in input && typeof input.text === 'string' ? input.text : undefined),
      tone: 'amber',
      icon: 'refresh',
    })
  }

  for (const item of detail.acceptance) {
    push(30, {
      at: item.createdAt,
      title: t('duty.trailAcceptance', { state: t(`duty.acceptance.${item.status}`) }),
      meta: [short(item.commit), gateSummary(t, item)].filter(Boolean).join(' · ') || undefined,
      detail: item.status === 'verified' ? undefined : oneLine(acceptanceSummary(t, item), 180),
      tone: item.status === 'verified' ? 'mint' : item.status === 'rejected' ? 'red' : 'amber',
      icon: 'shield',
    })
  }

  for (const evidence of detail.tester) {
    const ui = evidence.ui?.required ? t(evidence.ui.ok ? 'duty.trailUiPass' : 'duty.trailUiFail') : undefined
    push(50, {
      at: evidence.at,
      title: evidence.verdict === 'pass' ? t('duty.trailTesterPass') : t('duty.trailTesterFail'),
      meta: [short(evidence.head), ui].filter(Boolean).join(' · ') || undefined,
      detail: oneLine(evidence.verdict === 'fail' ? evidence.failures[0] ?? evidence.error ?? evidence.summary : evidence.summary),
      tone: evidence.verdict === 'pass' ? 'mint' : 'red',
      icon: evidence.verdict === 'pass' ? 'shield' : 'alert',
    })
  }

  const evidencedHeads = new Set(detail.tester.map(item => item.head))
  for (const run of detail.testerRuns) {
    if (evidencedHeads.has(run.head)) continue
    const at = run.state === 'queued' ? run.queuedAt : run.state === 'running' ? run.startedAt ?? run.updatedAt : run.finishedAt ?? run.updatedAt
    push(50, {
      at,
      title: testerRunTitle(t, run),
      meta: short(run.head) || undefined,
      detail: oneLine(run.error),
      tone: run.state === 'passed' || run.state === 'running' ? 'mint' : run.state === 'queued' ? '' : run.state === 'failed' ? 'red' : 'amber',
      icon: run.state === 'passed' ? 'shield' : run.state === 'running' ? 'running' : run.state === 'queued' ? 'queue'
        : run.state === 'failed' ? 'alert' : 'clock',
    })
  }

  for (const review of detail.reviews) {
    push(60, {
      at: review.createdAt,
      title: t('duty.trailReview', { verdict: review.verdict === 'approve' ? t('duty.reviewApprove') : t('duty.reviewRequestChanges') }),
      meta: short(review.head) || undefined,
      detail: oneLine(review.summary, 170),
      tone: review.verdict === 'approve' ? 'mint' : 'amber',
      icon: review.verdict === 'approve' ? 'review' : 'alert',
    })
  }

  if (detail.ended) {
    push(80, {
      at: detail.ended.at,
      title: t('duty.trailEnded', { outcome: valueLabel(t, 'outcome', detail.ended.outcome) }),
      icon: 'stop',
    })
  }

  events.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order)
  return events.map(({ order: _order, ...event }) => event)
}
