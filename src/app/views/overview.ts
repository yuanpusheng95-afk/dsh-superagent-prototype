/** Overview view: active system problems, tickets awaiting human action, executor load, 24-hour trigger flow, and Briefing runtime health / effectiveness. */
import { latestReport, liveTicket, reasonText, ticketStage, type Decision, type Thread } from '../../core/index.ts'
import type { AcceptanceEvidence, AcceptanceReason } from '../../environment/model.ts'
import { KV, type Key } from '../../kv.ts'
import type { Health } from '../../sources/host.ts'
import type { Localized } from '../../sources/kind.ts'
import type { SetupProblem } from '../../setup.ts'
import { anyoneAllowed } from '../../policy.ts'
import type { SuperagentReview } from '../../reviews.ts'
import type { Store } from '../store.ts'
import { awaitingEval, newestFirst, ownersOf, snapshot, threadSummary, type Snapshot, type ViewHost } from './records.ts'
import { reviewView, type TicketReview } from './review.ts'
import { sourceHealth, sourcesStatus, type HealthMap, type SetupState } from './sources.ts'
import { ticketRow, type ExecutorLoad } from './tickets.ts'
import { preview } from './text.ts'
import { readNightlyView, type NightlyView } from './nightly.ts'

/** Number of days covered by the Briefing's effectiveness metrics. */
export const EFFECTIVENESS_WINDOW_DAYS = 7
const DAY_MS = 86_400_000

/** One real runtime problem surfaced by the Briefing, derived from persisted records, Source health, or Nightly files. */
export type RuntimeHealthItem =
  | { kind: 'ticket-stalled'; tone: 'error' | 'warning'; action: 'blocked' | 'failed' | 'delivery'; ticket: { id: string; title: string }; detail?: string }
  | { kind: 'ticket-review'; tone: 'warning'; ticket: { id: string; title: string }; review?: TicketReview }
  | { kind: 'gate-rejected'; tone: 'error'; ticket: { id: string; title: string }; reason?: AcceptanceReason; gates: { total: number; failed: number } }
  | { kind: 'source-error'; tone: 'error'; source: { id: string; title: Localized; health: (Health & { name: string })[]; problem?: SetupProblem } }
  | { kind: 'nightly-failed'; tone: 'error'; run: { startedAt: string; date?: string; error?: string } }
  | { kind: 'nightly-unpublished'; tone: 'warning'; run: { startedAt: string; date?: string; error?: string } }

/** Persisted quality-loop counts for the recent window, plus current open Tickets. */
export interface EffectivenessView {
  windowDays: number
  tickets: { opened: number; merged: number; openNow: number }
  assignments: { total: number; rework: number }
  gates: { verified: number; rejected: number; passed: number; failed: number; skipped: number }
  reviews: { approved: number; changesRequested: number }
  nightly: { reports: number; lessons: number; ruleCandidates: number; gateCandidates: number; testCandidates: number }
}

export interface OverviewExtras {
  /** State directory holding Nightly runs and reports; when omitted, Nightly health and counts are reported as empty. */
  stateDir?: string
  /** Both setup problems for Source status classification; when omitted, `setup` is used. */
  setup?: SetupState
  /** Injectable clock for deterministic tests. */
  now?: () => number
}

/** Threads whose latest decision since `since` is an undismissed `unavailable` eval and that are neither evaluating nor queued. */
function unjudged(store: Store, since: string): { thread: Thread; decision: Decision }[] {
  const seen = new Set<string>()
  const queue = { store, owners: ownersOf(store) }
  return store.read.decisionsOfKinds(['unavailable'], 200).filter(decision => decision.at >= since).flatMap(decision => {
    if (seen.has(decision.threadKey)) return []
    seen.add(decision.threadKey)
    const thread = store.threads.get(decision.threadKey)
    if (!thread || thread.evaluating || awaitingEval(queue, thread).length || decision.dismissed) return []
    if (store.decisions.byThread(thread.key).at(-1)?.id !== decision.id) return []
    return [{ thread, decision }]
  })
}
/** Reports error health when any thread has an undismissed `unavailable` eval from the last hour without a newer decision or active eval. */
export function evalsHealth(store: Store, now = Date.now()): Health {
  const since = new Date(now - 3_600_000).toISOString()
  const open = unjudged(store, since)
  if (!open.length) return { state: 'ready', detail: 'No unavailable Eval in the last hour' }
  const latest = open[0]!.decision
  return { state: 'error', at: latest.at, detail: `${open.length} Eval(s) unavailable in the last hour without a later judgement; `
    + `the latest on ${latest.threadKey}: ${reasonText(latest.reason)}` }
}

/** Every persisted acceptance history, keyed by Ticket id, newest record last. */
function acceptanceHistories(store: Store): { ticketId: string; records: AcceptanceEvidence[] }[] {
  return store.keys(KV.environment.acceptance.prefix).map(key => ({ ticketId: key.slice(KV.environment.acceptance.prefix.length),
    records: store.get(key as Key<AcceptanceEvidence[]>) ?? [] }))
}
/** Every recorded superagent review across Tickets. */
function recordedReviews(store: Store): SuperagentReview[] {
  return store.keys(KV.reviews.ticket.prefix).flatMap(key => store.get(key as Key<SuperagentReview[]>) ?? [])
}

const HEALTH_ORDER: Record<RuntimeHealthItem['kind'], number> = { 'ticket-stalled': 0, 'gate-rejected': 1, 'ticket-review': 2,
  'source-error': 3, 'nightly-failed': 4, 'nightly-unpublished': 5 }
/** Problems for the Briefing: stalled Tickets, review waits, rejected gates, failing Sources and failed/unpublished Nightly runs. */
function runtimeHealth(view: Snapshot, health: HealthMap, setup: SetupState, acceptance: ReturnType<typeof acceptanceHistories>,
  nightly: NightlyView | undefined, since: string): RuntimeHealthItem[] {
  const { store } = view
  const items: RuntimeHealthItem[] = []
  for (const ticket of store.tickets.open().sort(newestFirst)) {
    const stage = ticketStage(ticket)
    // Stalled is the domain's retryable state: blocked/failed reports with no newer person reply, or a failed Input delivery.
    if (stage.stage === 'person' && stage.action !== 'answer') {
      const detail = stage.action === 'delivery' ? ticket.delivery?.error : latestReport(ticket)?.summary.split('\n')[0]
      items.push({ kind: 'ticket-stalled', tone: stage.action === 'blocked' ? 'warning' : 'error', action: stage.action,
        ticket: { id: ticket.id, title: ticket.title }, ...detail ? { detail: preview(detail, 140) } : {} })
    } else if (stage.stage === 'review') {
      items.push({ kind: 'ticket-review', tone: 'warning', ticket: { id: ticket.id, title: ticket.title }, review: reviewView(view, ticket) })
    }
  }
  for (const { ticketId, records } of acceptance) {
    const latest = records.at(-1), ticket = store.tickets.get(ticketId)
    // Only the latest host decision matters: an earlier rejection fixed by a later verified acceptance is quiet.
    if (!ticket || !liveTicket(ticket) || latest?.status !== 'rejected') continue
    items.push({ kind: 'gate-rejected', tone: 'error', ticket: { id: ticket.id, title: ticket.title }, ...latest.reason ? { reason: latest.reason } : {},
      gates: { total: latest.gates.length, failed: latest.gates.filter(gate => gate.status !== 'passed' && gate.status !== 'skipped').length } })
  }
  for (const source of sourcesStatus(view, health, setup)) {
    if (source.state !== 'error') continue
    items.push({ kind: 'source-error', tone: 'error', source: { id: source.id, title: source.title,
      health: source.health.filter(part => part.state === 'error'), ...source.problem ? { problem: source.problem } : {} } })
  }
  // `readNightlyView` returns runs newest first: only the latest run is current state, so a later success clears earlier
  // failure/unpublished alerts while a still-failing latest run stays visible.
  const latestNightly = nightly?.runs[0]
  if (latestNightly && latestNightly.startedAt >= since) {
    const base = { startedAt: latestNightly.startedAt, ...latestNightly.date ? { date: latestNightly.date } : {} }
    if (!latestNightly.ok) items.push({ kind: 'nightly-failed', tone: 'error', run: { ...base, ...latestNightly.error ? { error: latestNightly.error } : {} } })
    else if (latestNightly.publication && !latestNightly.publication.ok) items.push({ kind: 'nightly-unpublished', tone: 'warning',
      run: { ...base, ...latestNightly.publication.error ? { error: latestNightly.publication.error } : {} } })
  }
  // Errors before warnings; a stable sort keeps Ticket order (newest first) within a kind.
  return items.sort((a, b) => a.tone === b.tone ? HEALTH_ORDER[a.kind] - HEALTH_ORDER[b.kind] : a.tone === 'error' ? -1 : 1)
}

/** Persisted counts for the last seven days, computed only from stored Tickets, Assignments, acceptance evidence, reviews and Nightly reports. */
function effectivenessOf(store: Store, acceptance: ReturnType<typeof acceptanceHistories>, nightly: NightlyView | undefined,
  since: string): EffectivenessView {
  let opened = 0, merged = 0, openNow = 0, assignments = 0, rework = 0
  for (const ticket of store.tickets.list()) {
    if (!ticket.ended) openNow++
    if (ticket.createdAt >= since) opened++
    if (ticket.ended && ticket.ended.at >= since && ticket.ended.outcome === 'merged') merged++
    ticket.assignments.forEach((assignment, index) => {
      if (assignment.createdAt < since) return
      assignments++
      // The first Assignment starts the work; every later Assignment on the same Ticket is a rework pass.
      if (index > 0) rework++
    })
  }
  let verified = 0, rejected = 0, passed = 0, failed = 0, skipped = 0
  for (const { records } of acceptance) for (const record of records) {
    if (record.createdAt < since) continue
    if (record.status === 'verified') verified++
    else if (record.status === 'rejected') rejected++
    for (const gate of record.gates) {
      if (gate.status === 'passed') passed++
      else if (gate.status === 'skipped') skipped++
      else failed++
    }
  }
  let approved = 0, changesRequested = 0
  for (const review of recordedReviews(store)) {
    if (review.createdAt < since) continue
    if (review.verdict === 'approve') approved++
    else changesRequested++
  }
  const sinceDate = since.slice(0, 10)
  const reports = (nightly?.reports ?? []).filter(report => report.date >= sinceDate)
  let lessons = 0, ruleCandidates = 0, gateCandidates = 0, testCandidates = 0
  for (const report of reports) {
    lessons += report.reflection?.lessons.length ?? 0
    ruleCandidates += report.reflection?.ruleCandidates.length ?? 0
    gateCandidates += report.reflection?.gateCandidates?.length ?? 0
    testCandidates += report.reflection?.testCandidates?.length ?? report.testCandidates?.length ?? 0
  }
  return { windowDays: EFFECTIVENESS_WINDOW_DAYS, tickets: { opened, merged, openNow }, assignments: { total: assignments, rework },
    gates: { verified, rejected, passed, failed, skipped }, reviews: { approved, changesRequested },
    nightly: { reports: reports.length, lessons, ruleCandidates, gateCandidates, testCandidates } }
}

/**
 * Builds the operator overview: active system problems, tickets awaiting human action, executor load, 24-hour trigger flow,
 * and the Briefing's read-only runtime health and effectiveness summary.
 * @param setup - Setup problem to surface first (where setup stopped, or a Source paused by setup).
 * @param extras - Optional state directory for Nightly records, both setup problems, and an injectable clock.
 */
export function overview(host: ViewHost, health: HealthMap, policyVersionValue: string, load: ExecutorLoad, setup?: SetupProblem,
  extras?: OverviewExtras) {
  const { store, sources } = host
  const view = snapshot(host)
  const settings = store.settings()
  const nowMs = extras?.now?.() ?? Date.now()
  const now = new Date(nowMs).toISOString(), since = new Date(nowMs - DAY_MS).toISOString()
  const evaluating = store.threads.active().filter(thread => thread.evaluating)
  const instances = sources.instances()
  const running = instances.filter(instance => instance.enabled && instance.installed).map(instance => sourceHealth(sources, instance, health))
  // Exclude source-owned and policy-sync health entries so only core runtime errors surface as `runtime-error`.
  const sourceParts = new Set(instances.flatMap(instance => sources.kind(instance.kind)?.health ?? []))
  const problems = [
    ...(setup ? [{ kind: 'setup' as const, ...setup }] : []),
    ...(running.length ? [] : [{ kind: 'no-source' as const }]),
    // Only allowed senders can originate work, so empty allowlists mean no request can ever become a ticket.
    ...(anyoneAllowed(settings) ? [] : [{ kind: 'no-allowed' as const }]),
    ...running.flatMap(source => source.health.filter(item => item.state === 'error').map(item => ({ kind: 'source-error' as const, source: { id: source.id, title: source.title, health: item } }))),
    ...(settings.paused ? [{ kind: 'executor-paused' as const }] : []),
    // Unavailable Evals behind the `evals` health entry are listed individually as `eval-unavailable` below.
    ...Object.entries(health).filter(([name, item]) => item.state === 'error' && !sourceParts.has(name) && !name.startsWith('sync:')
      && name !== 'evals')
      .map(([name, item]) => ({ kind: 'runtime-error' as const, name, detail: item.detail })),
    ...evaluating.filter(thread => thread.evaluating!.deadline < now)
      .map(thread => ({ kind: 'eval-overdue' as const, thread: threadSummary(view, thread) })),
    ...unjudged(store, since).map(({ thread, decision }) => ({ kind: 'eval-unavailable' as const, decisionId: decision.id,
      thread: threadSummary(view, thread), reason: decision.reason, triggerId: decision.triggerIds[0] ?? '' })),
    ...store.read.failingReplies().map(item => ({ kind: 'outgoing' as const, outgoing: { id: item.id, channel: item.channel,
      text: preview(item.text),
      attempts: item.attempts, error: item.error } })),
  ]
  const open = store.tickets.open().sort(newestFirst)
  const stats = Object.values(store.read.triggerStats(since))
  const received = stats.reduce((sum, item) => sum + item.received, 0), filtered = stats.reduce((sum, item) => sum + item.filtered, 0)
  const judgement = store.read.flow(since)
  const acceptance = acceptanceHistories(store)
  const nightly = extras?.stateDir ? readNightlyView(extras.stateDir) : undefined
  const healthSince = new Date(nowMs - EFFECTIVENESS_WINDOW_DAYS * DAY_MS).toISOString()
  const setupState = extras?.setup ?? (setup ? (setup.place === 'feishu' ? { feishuProblem: setup } : { problem: setup }) : {})
  return {
    problems,
    person: open.filter(ticket => ticketStage(ticket).stage === 'person').map(ticket => ticketRow(view, ticket)),
    executor: { ...load, maxWorkers: settings.executor.maxWorkers, idle: open.filter(ticket => ticketStage(ticket).stage === 'idle').length },
    flow: { received, filtered, triggers: received - filtered, judged: judgement.judged, accepted: judgement.accepted,
      evaluating: evaluating.length, dropped: store.read.droppedSince(since) },
    policyVersion: policyVersionValue,
    health: runtimeHealth(view, health, setupState, acceptance, nightly, healthSince),
    effectiveness: effectivenessOf(store, acceptance, nightly, healthSince),
  }
}
export type OverviewView = ReturnType<typeof overview>
