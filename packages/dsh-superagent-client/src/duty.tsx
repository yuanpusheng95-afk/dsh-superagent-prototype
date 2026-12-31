/** Duty Desk: the attention-first daily surface over the existing Source → Eval → Ticket → Assignment model. */
import { useEffect, useState, type ReactNode } from 'react'
import type { ApiResponse } from '../../../src/app/api.ts'
import type { AcceptanceEvidence, EnvironmentCase } from '../../../src/environment/model.ts'
import type { EffectivenessView, Problem, ReviewPhase, RuntimeHealthItem, SourceStatusRow, TicketPageView, TicketRow } from './api.ts'
import { usePoll } from './api.ts'
import { Icon, type IconName, type TagTone } from './controls.tsx'
import type { DeploymentForm } from './deployment.tsx'
import type { DshSuperagentKey } from './locales.ts'
import { inlines } from './markdown.ts'
import { reviewWaitText, ticketMark } from './marks.ts'
import { useAction, usePanel, usePanelData } from './provider.tsx'
import { DUTY_TABS, preferencesRoute, type DutyRoute, type DutyTab } from './route.ts'
import { SettingsPage } from './settings.tsx'
import { acceptanceSummary, actorName, errorText, gateLabel, gateMeta, healthText, localized, readableMarkers, reasonLabel,
  setupText, skipReasonLabel, valueLabel, when, type T } from './text.ts'
import { ConfirmButton } from './widgets.tsx'

const short = (value: string | undefined, size = 12): string => !value ? '—' : value.length > size ? value.slice(0, size) : value
const pillTone = (tone: TagTone): string => tone === 'warning' ? 'wait' : tone === 'danger' ? 'error' : tone === 'success' ? 'ok'
  : tone === 'info' ? 'info' : 'plain'
const markerTone = (tone: TagTone): string => tone === 'danger' ? 'red' : tone === 'warning' ? 'amber' : tone === 'info' || tone === 'success' ? 'mint' : ''
const sourceIcon = (id: string): IconName => id === 'github' ? 'pull' : id === 'feishu' ? 'message' : 'hash'
const sourceName = (t: T, id: string): string => valueLabel(t, 'source', id) || id
const LANG = (t: T) => t('lang')
const LABEL: Record<DutyTab, DshSuperagentKey> = { duty: 'duty.nav.duty', work: 'duty.nav.work', sources: 'duty.nav.sources', standards: 'duty.nav.standards', nightly: 'duty.nav.nightly' }

function useDutyPoll<T>(load: () => Promise<T>) {
  const { restarts } = usePanelData()
  return usePoll(load, [restarts])
}

function StateNotice({ error, onRetry }: { error?: Error; onRetry?: () => Promise<void> }) {
  const { t } = usePanel()
  return <div className="d-empty d-state"><span className="d-empty-mark"><Icon name={error ? 'alert' : 'clock'} size={16} /></span><div>
    <strong>{error ? t('duty.loadFailed') : t('loading')}</strong>
    {error && <p className="dt-error">{error.message}</p>}
    {error && onRetry && <button type="button" className="d-btn d-btn-outline d-btn-sm" onClick={() => { void onRetry() }}>{t('duty.retry')}</button>}
  </div></div>
}

function EmptyBlock({ icon: iconName = 'inbox', title, text, action }: { icon?: IconName; title: string; text: string; action?: ReactNode }) {
  return <div className="d-empty"><span className="d-empty-mark"><Icon name={iconName} size={15} /></span><div><strong>{title}</strong><p>{text}</p>{action}</div></div>
}

const NAV_ICON: Record<DutyTab, IconName> = { duty: 'spark', work: 'inbox', sources: 'pull', standards: 'book', nightly: 'clock' }

function DutyShell({ route, children }: { route: DutyRoute; children: ReactNode }) {
  const { t, navigate, openSession, notify } = usePanel()
  const { state } = usePanelData()
  const active = route.page === 'dossier' ? 'work' : route.page
  const language = LANG(t)
  const repository = state?.setup.accounts?.repository
  const masterId = state?.masterId
  const openMaster = () => {
    if (!masterId) return
    void openSession(masterId).catch(failure => { notify(errorText(failure)) })
  }
  return <div className="d-app">
    <aside className="d-sidebar">
      <div className="d-brand"><span className="d-brand-mark"><Icon name="spark" size={15} /></span><span className="d-brand-name">{t('title')}</span></div>
      {repository && <div className="d-repository" title={repository}>{repository}</div>}
      <nav className="d-nav" aria-label={t('title')}>
        {DUTY_TABS.map(value => <button key={value} type="button" className="d-nav-btn" aria-current={active === value ? 'page' : undefined} onClick={() => navigate({ page: value })}>
          <Icon name={NAV_ICON[value]} size={15} /><span>{t(LABEL[value])}</span></button>)}
        <div className="d-nav-sep" />
        <button type="button" className="d-nav-btn" aria-current={route.page === 'preferences' ? 'page' : undefined} onClick={() => navigate(preferencesRoute('source'))}>
          <Icon name="settings" size={15} /><span>{t('tab.settings')}</span></button>
      </nav>
      <div className="d-sidebar-foot">
        <span className="d-on-duty" data-tone={state?.paused ? 'paused' : undefined}><i className="d-live-dot" />{state?.paused ? t('duty.paused') : t('duty.onDutyQuiet')}</span>
      </div>
    </aside>
    <div className="d-workspace">
      <header className="d-top">
        <div className="d-top-context"><span className="d-top-label">{t('title')}</span><span className="d-context">{repository ?? masterId ?? ''}</span></div>
        <div className="d-top-right">
          <button type="button" className="d-sup-trigger" disabled={!masterId} onClick={openMaster}><Icon name="spark" size={13} />{t('duty.supervisor')}</button>
        </div>
      </header>
      <main className="d-main"><div className="d-shell" lang={language}>{children}</div></main>
    </div>
  </div>
}

function latestAcceptance(detail: TicketPageView | undefined): AcceptanceEvidence | undefined {
  return detail?.acceptance.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
}
/** Card copy is inline plain text: unwrap Markdown markers while keeping the whole message. */
function inlineText(text: string): string {
  return inlines(text).map(part => part.text).join('').replace(/\s+/g, ' ').trim()
}
function whyText(t: T, ticket: TicketRow): { lead: string; rest: string } {
  const note = ticket.note?.text
  const byAction: Record<string, string> = { answer: t('duty.whyAnswer'), blocked: t('duty.whyBlocked'),
    failed: t('duty.whyFailed'), delivery: t('duty.whyDelivery') }
  const fallback = (ticket.stage === 'person' && byAction[ticket.action]) || t('duty.whyDefault')
  // An attention question is the decision the card asks for, so show it whole instead of the cut one-line note.
  if (ticket.stage === 'person' && ticket.action === 'answer' && ticket.attention) {
    const question = inlineText(ticket.attention.question)
    if (question) return { lead: question, rest: fallback }
  }
  return note ? { lead: note, rest: fallback } : { lead: fallback, rest: '' }
}
/** One-line reason for a secondary waiting Ticket whose detail has not been loaded. */
function waitingReason(t: T, ticket: TicketRow): string {
  if (ticket.note?.text) return ticket.note.text
  return whyText(t, ticket).lead
}
function problemText(t: T, problem: Problem): string {
  switch (problem.kind) {
    case 'setup': return t(problem.place === 'feishu' ? 'problemSetupFeishu' : 'problemSetup')
    case 'no-source': return t('problemNoSource')
    case 'no-allowed': return t('problemNoAllowed')
    case 'executor-paused': return t('problemPaused')
    case 'runtime-error': return `${t('problemRuntime', { name: valueLabel(t, 'health', problem.name) })}${problem.detail ? ` · ${problem.detail}` : ''}`
    case 'source-error': {
      const health = problem.source.health
      return `${t('sourceError', { source: localized(t, problem.source.title) })} · ${health.code ? healthText(t, health) : health.detail}`
    }
    case 'eval-overdue': return t('problemEvalOverdue', { thread: readableMarkers(t, problem.thread.title) })
    case 'eval-unavailable': return `${t('problemEvalUnavailable', { thread: readableMarkers(t, problem.thread.title) })}${reasonLabel(t, problem.reason) ? ` · ${reasonLabel(t, problem.reason)}` : ''}`
    case 'outgoing': return `${t('problemReply', { source: valueLabel(t, 'source', problem.outgoing.channel.source), attempts: problem.outgoing.attempts })}${problem.outgoing.error ? ` · ${problem.outgoing.error}` : ''}`
  }
}
function healthRow(t: T, item: RuntimeHealthItem): { title: string; detail: string; icon: IconName } {
  switch (item.kind) {
    case 'ticket-stalled': return { title: item.ticket.title, icon: item.action === 'failed' ? 'alert' : item.action === 'blocked' ? 'blocked' : 'inbox',
      detail: `${t(`duty.healthStalled.${item.action}`)}${item.detail ? ` · ${item.detail}` : ''}` }
    case 'ticket-review': {
      const mark = ticketMark(t, { stage: 'review', action: item.review?.phase, ended: undefined })
      return { title: item.ticket.title, detail: item.review ? `${mark.label} · ${reviewWaitText(t, item.review)}` : t('duty.healthReview'), icon: mark.icon }
    }
    case 'gate-rejected': {
      const reason = item.reason && !(item.reason === 'gates-failed' && item.gates.failed > 0)
        ? valueLabel(t, 'duty.acceptanceReason', item.reason) : ''
      return { title: item.ticket.title, icon: 'shield', detail: `${t('duty.healthGateRejected', { failed: String(item.gates.failed),
        total: String(item.gates.total) })}${reason ? ` · ${reason}` : ''}` }
    }
    case 'source-error': return { title: localized(t, item.source.title), icon: 'alert',
      detail: item.source.problem ? setupText(t, item.source.problem)
        : item.source.health.map(part => healthText(t, part)).filter(Boolean).join(' · ') || t('duty.healthSourceError') }
    case 'nightly-failed': return { title: t('duty.healthNightlyFailed', { date: item.run.date || when(item.run.startedAt, LANG(t)) }),
      detail: item.run.error || t('duty.healthNightlyFailedDetail'), icon: 'alert' }
    case 'nightly-unpublished': return { title: t('duty.healthNightlyUnpublished', { date: item.run.date || when(item.run.startedAt, LANG(t)) }),
      detail: item.run.error || t('duty.healthNightlyUnpublishedDetail'), icon: 'alert' }
  }
}
function healthAction(t: T, item: RuntimeHealthItem): { label: string; route: DutyRoute } {
  switch (item.kind) {
    case 'ticket-stalled': case 'ticket-review': case 'gate-rejected':
      return { label: t('duty.healthOpenTicket'), route: { page: 'dossier', id: item.ticket.id } }
    case 'source-error': return { label: t('duty.healthOpenSources'), route: { page: 'sources' } }
    case 'nightly-failed': case 'nightly-unpublished': return { label: t('duty.healthOpenNightly'), route: { page: 'nightly' } }
  }
}
/** Runtime health and recent effectiveness: persisted problems with direct routes, plus counts that never estimate unrecorded data. */
function BriefingHealthOverview({ health, effectiveness }: { health: RuntimeHealthItem[]; effectiveness: EffectivenessView }) {
  const { t, navigate } = usePanel()
  const nightlyCandidates = effectiveness.nightly.ruleCandidates + effectiveness.nightly.gateCandidates
  const worst = health.some(item => item.tone === 'error') ? 'error' : health.length ? 'alert' : 'ok'
  return <section className="d-health" aria-label={t('duty.healthTitle')}>
    <div className="d-section-head"><h2 className="d-section-title">{t('duty.healthTitle')}</h2>
      <span className="d-health-links"><span className="d-section-meta">{t('duty.healthMeta', { days: String(effectiveness.windowDays) })}</span>
        <button type="button" className="d-status-link" onClick={() => navigate({ page: 'work' })}>{t('duty.viewWork')}</button></span></div>
    <p className="d-health-note">{t('duty.healthAcceptanceNote')}</p>
    <div className="d-health-grid">
      <article className="d-panel d-health-panel">
        <div className="d-panel-head"><h2>{t('duty.healthRuntimeTitle')}</h2>
          <span className="d-count" data-tone={worst}>{health.length
            ? t('duty.healthIssueCount', { count: String(health.length) }) : t('duty.healthAllClear')}</span></div>
        {health.length === 0
          ? <div className="d-health-clear"><span className="d-health-clear-mark"><Icon name="check" size={12} /></span>
            <div><strong>{t('duty.healthClearTitle')}</strong><p>{t('duty.healthClearHint')}</p></div></div>
          : <ul className="d-health-list">{health.map((item, index) => { const row = healthRow(t, item), action = healthAction(t, item)
            return <li className="d-health-row" data-tone={item.tone} data-kind={item.kind} key={`${item.kind}-${index}`}>
              <span className="d-health-mark"><Icon name={row.icon} size={12} /></span>
              <span className="d-health-body"><strong className="d-health-title">{row.title}</strong><span className="d-health-detail">{row.detail}</span></span>
              <button type="button" className="d-btn d-btn-outline d-btn-sm d-health-action" onClick={() => navigate(action.route)}>{action.label}<Icon name="chevron-right" size={12} /></button>
            </li> })}</ul>}
      </article>
      <article className="d-panel d-effectiveness-panel">
        <div className="d-panel-head"><h2>{t('duty.effectivenessTitle')}</h2>
          <span className="d-count">{t('duty.effectivenessWindow', { days: String(effectiveness.windowDays) })}</span></div>
        <dl className="d-metrics">
          <div className="d-metric"><dt>{t('duty.metricTickets')}</dt><dd><b>{effectiveness.tickets.opened}</b> {t('duty.metricOpened')} · <b>{effectiveness.tickets.merged}</b> {t('duty.metricMerged')} · <b>{effectiveness.tickets.openNow}</b> {t('duty.metricOpenNow')}</dd></div>
          <div className="d-metric"><dt>{t('duty.metricAssignments')}</dt><dd><b>{effectiveness.assignments.total}</b> {t('duty.metricAssignmentsUnit')} · <b>{effectiveness.assignments.rework}</b> {t('duty.metricRework')}</dd></div>
          <div className="d-metric"><dt>{t('duty.metricAcceptance')}</dt><dd><b>{effectiveness.gates.verified}</b> {t('duty.metricVerified')} · <b>{effectiveness.gates.rejected}</b> {t('duty.metricRejected')}</dd></div>
          <div className="d-metric"><dt>{t('duty.metricGates')}</dt><dd><b>{effectiveness.gates.passed}</b> {t('duty.metricGatePassed')} · <b>{effectiveness.gates.failed}</b> {t('duty.metricGateFailed')} · <b>{effectiveness.gates.skipped}</b> {t('duty.metricGateSkipped')}</dd></div>
          <div className="d-metric"><dt>{t('duty.metricReviews')}</dt><dd><b>{effectiveness.reviews.approved}</b> {t('duty.metricApproved')} · <b>{effectiveness.reviews.changesRequested}</b> {t('duty.metricChangesRequested')}</dd></div>
          <div className="d-metric"><dt>{t('duty.metricNightly')}</dt><dd><b>{effectiveness.nightly.lessons}</b> {t('duty.metricLessons')} · <b>{nightlyCandidates}</b> {t('duty.metricCandidates')}{effectiveness.nightly.testCandidates > 0 ? ` · ${effectiveness.nightly.testCandidates} ${t('duty.metricTestCandidates')}` : ''}</dd></div>
        </dl>
        <p className="d-metric-note">{t('duty.effectivenessNote')}</p>
      </article>
    </div>
  </section>
}

function DutyHome() {
  const { t, call, navigate, openSession, notify } = usePanel()
  const { state, restarts } = usePanelData()
  const overview = usePoll(() => call('GET overview'), [call, restarts])
  const openTickets = usePoll(() => call('GET tickets', { query: { state: 'open', limit: 100 } }), [call, restarts])
  const sources = usePoll(() => call('GET sources'), [call, restarts])
  const environment = usePoll(() => call('GET environment'), [call, restarts])
  const focus = overview.data?.person[0]
  const detail = usePoll(() => focus ? call('GET tickets/:id', { id: focus.id }) : Promise.resolve(undefined), [call, restarts, focus?.id])
  if (!overview.data) return <StateNotice error={overview.error} onRetry={overview.reload} />
  const data = overview.data
  const language = LANG(t)
  const pending = data.person.length
  const running = data.executor.running
  const queued = data.executor.queued
  const flow = data.flow
  const now = new Date().toLocaleTimeString(language === 'en' ? 'en' : 'zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const masterId = state?.masterId
  const openMaster = () => { if (masterId) void openSession(masterId).catch(failure => { notify(errorText(failure)) }) }
  const focusDetail = detail.data
  const latest = latestAcceptance(focusDetail)
  const why = focus ? whyText(t, focus) : undefined
  const recent = (openTickets.data?.items ?? []).slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3)
  const env = environment.data
  const pendingCandidates = env?.candidates.filter(item => item.status !== 'approved' && item.status !== 'rejected').length ?? 0
  const pack = env?.pack
  const pr = focusDetail?.acceptance.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .flatMap(item => item.pullRequest ? [item.pullRequest] : [])[0]
  const githubChannel = focusDetail?.channels.find(item => item.source === 'github')?.url
  const githubUrl = pr?.url ?? githubChannel ?? focus?.threads.find(item => item.source === 'github')?.url
  const latestPassed = latest?.gates.filter(gate => gate.status === 'passed').length ?? 0
  const latestSkipped = latest?.gates.filter(gate => gate.status === 'skipped').length ?? 0
  const sourceId = focus?.threads[0]?.source
  const focusSource = sourceId ? sourceName(t, sourceId) : undefined
  const verifiedLabel = latest
    ? latest.gates.length > 0
      ? `${t(`duty.acceptance.${latest.status}`)} · ${t(latest.status === 'verified' ? 'duty.gatesPassed' : 'duty.gatesRejected',
        { count: String(latest.status === 'verified' ? latestPassed : latest.gates.length - latestPassed - latestSkipped) })}`
        + (latest.status === 'verified' && latestSkipped > 0 ? ` · ${t('duty.gatesSkipped', { count: String(latestSkipped) })}` : '')
      : t(`duty.acceptance.${latest.status}`)
    : t('duty.noHostEvidence')
  const aside = latest?.status === 'verified'
    ? t('duty.asideVerified', { commit: short(latest.commit, 10), gates: String(latestPassed) })
    : latest?.status === 'rejected'
      ? t('duty.asideRejected', { reason: acceptanceSummary(t, latest) })
      : t('duty.asideNone')
  const deliveredLabel = pr ? `PR #${pr.number}` : focus?.sessionId ? t('duty.workerSession') : focus ? ticketMark(t, focus).label : '—'
  const whoLabel = focusDetail?.mandate.actor
    ? `${actorName(t, focusDetail.mandate.actor)} · ${valueLabel(t, 'strength', focusDetail.mandate.strength)}`
    : focus ? valueLabel(t, 'strength', focus.strength) : '—'
  const sourcesData = sources.data ?? []
  return <div className="d-view">
    <section className="d-hero"><div><div className="d-kicker"><i className="d-live-dot" />{t('duty.kicker', { time: now })}</div>
      <h1 className="d-display">{t('duty.headlineFlow', { received: String(flow.received) })}<br /><em>{pending > 0
        ? t('duty.headlineNeed', { count: String(pending) }) : t('duty.headlineQuiet')}</em></h1>
      <p className="d-lede">{pending > 0 ? t('duty.ledeNeed', { running: String(running), queued: String(queued) }) : t('duty.ledeQuiet')}</p></div>
      <div className="d-hero-side"><button type="button" className="d-ask" disabled={!masterId} onClick={openMaster}><Icon name="spark" size={15} />{t('duty.askSupervisor')}</button>
        <span className="d-away">{t('duty.quietByDefault')}</span></div></section>
    {data.problems.length > 0 && <details className="d-problem-strip"><summary><span><Icon name="alert" size={14} />{t('duty.problemStrip', { count: String(data.problems.length) })}</span>
      <span className="d-problem-toggle">{t('duty.openProblems')}<Icon name="chevron-down" size={13} /></span></summary>
      <ul>{data.problems.map((problem, index) => <li key={`${problem.kind}-${index}`}>{problemText(t, problem)}</li>)}</ul></details>}
    <section className="d-kpis" aria-label={t('duty.nav.duty')}>
      <div className="d-kpi" data-tone={pending > 0 ? 'warn' : 'quiet'}><span className="d-kpi-label"><Icon name="inbox" size={14} />{t('duty.kpiNeed')}</span><strong>{pending}</strong></div>
      <div className="d-kpi" data-tone={running > 0 ? 'active' : 'quiet'}><span className="d-kpi-label"><Icon name="running" size={14} />{t('duty.kpiRunning')}</span><strong>{running}</strong></div>
      <div className="d-kpi" data-tone={queued > 0 ? 'warn' : 'quiet'}><span className="d-kpi-label"><Icon name="queue" size={14} />{t('duty.kpiQueued')}</span><strong>{queued}</strong></div>
      <div className="d-kpi" data-tone="neutral"><span className="d-kpi-label"><Icon name="history" size={14} />{t('duty.kpiRequests')}</span><strong>{flow.received}</strong></div>
    </section>
    {focus && why ? <article className="d-brief"><div className="d-brief-main"><div className="d-brief-top"><span className="d-signal"><i />{t('duty.needsYou', { count: String(pending) })}</span>
      {focusSource && <span className="d-source-chip"><Icon name={sourceIcon(sourceId ?? '')} size={13} />{focusSource}</span>}<span className="d-age">{when(focus.updatedAt, language)}</span></div>
      <h2 className="d-brief-title">{focus.title}</h2><p className="d-brief-why"><strong>{why.lead}</strong>{why.rest ? ` ${why.rest}` : ''}</p>
      <div className="d-facts"><div className="d-fact"><span className="d-fact-label">{t('duty.whoAsked')}</span><span className="d-fact-value">{whoLabel}</span></div>
        <div className="d-fact"><span className="d-fact-label">{t('duty.delivered')}</span><span className="d-fact-value">{deliveredLabel}</span></div>
        <div className="d-fact"><span className="d-fact-label">{t('duty.verified')}</span><span className="d-fact-value" data-tone={latest?.status === 'verified' ? 'success' : undefined}>{verifiedLabel}</span></div></div>
      <div className="d-brief-actions"><button type="button" className="d-btn d-btn-primary" onClick={() => navigate({ page: 'dossier', id: focus.id })}>{t('duty.viewDossier')}<Icon name="chevron-right" size={15} /></button>
        {githubUrl && <a className="d-btn d-btn-outline" href={githubUrl} target="_blank" rel="noreferrer"><Icon name="external" size={14} />{pr ? t('duty.openPr', { number: String(pr.number) }) : t('duty.openInGithub')}</a>}
        <button type="button" className="d-btn d-btn-quiet" onClick={openMaster} disabled={!masterId}>{t('duty.askSupervisor')}</button></div></div>
      <aside className="d-brief-aside"><div className="d-aside-label"><Icon name="spark" size={13} />{t('duty.asideLabel')}</div><p className="d-aside-quote">“{aside}”</p>
        <div className="d-aside-foot">{t('duty.asideFoot')}</div></aside></article>
      : <article className="d-brief d-brief-calm"><div className="d-brief-main"><div className="d-brief-top"><span className="d-signal" data-tone="ok"><i />0 · {t('duty.quietTitle')}</span></div>
        <h2 className="d-brief-title">{t('duty.quietTitle')}</h2><p className="d-brief-why">{t('duty.quietHint')}</p><div className="d-brief-actions"><button type="button" className="d-btn d-btn-primary" disabled={!masterId}
          onClick={openMaster}><Icon name="spark" size={15} />{t('duty.askSupervisor')}</button><button type="button" className="d-btn d-btn-outline" onClick={() => navigate({ page: 'work' })}>{t('duty.viewWork')}</button></div></div></article>}
    {data.person.length > 1 && <section className="d-queue" aria-label={t('duty.waitingQueue')}>
      <div className="d-queue-head"><h2 className="d-queue-heading">{t('duty.waitingQueue')}</h2>
        <span className="d-queue-count">{t('duty.ticketCount', { count: String(pending - 1) })}</span></div>
      <div className="d-queue-list">{data.person.slice(1).map(ticket => {
        const mark = ticketMark(t, ticket)
        const sourceId = ticket.threads[0]?.source
        return <button type="button" className="d-queue-row" key={ticket.id} onClick={() => navigate({ page: 'dossier', id: ticket.id })}>
          <span className="d-act-marker" data-tone={markerTone(mark.tone)}><Icon name={mark.icon} size={12} /></span>
          <span className="d-queue-main"><span className="d-queue-title">{ticket.title}</span>
            <span className="d-queue-reason">{waitingReason(t, ticket)}</span></span>
          <span className="d-queue-side">{sourceId && <span className="d-queue-source"><Icon name={sourceIcon(sourceId)} size={12} />{sourceName(t, sourceId)}</span>}
            <span className="d-pill" data-tone={pillTone(mark.tone)}>{mark.label}</span>
            <span className="d-queue-open"><Icon name="chevron-right" size={14} /></span></span>
        </button> })}
      </div>
    </section>}
    <BriefingHealthOverview health={data.health} effectiveness={data.effectiveness} />
    <div className="d-lower"><section><div className="d-section-head"><h2 className="d-section-title">{t('duty.activityTitle')}</h2><span className="d-section-meta">{t('duty.activityMeta')}</span></div>
      <div className="d-activity-list"><div className="d-act-row"><span className="d-act-time">24h</span><span className="d-act-marker" data-tone="mint"><Icon name="spark" size={12} /></span>
        <span className="d-act-body"><span className="d-act-title">{t('duty.flowRowTitle', { received: String(flow.received), accepted: String(flow.accepted) })}</span>
          <span className="d-act-desc" style={{ display: 'block' }}>{t('duty.flowRowDesc', { filtered: String(flow.filtered), judged: String(flow.judged), evaluating: String(flow.evaluating) })}</span></span>
        <span className="d-act-status" data-tone="mint">{t('duty.status24h')}</span></div>
        {recent.map(ticket => { const mark = ticketMark(t, ticket); return <button type="button" className="d-act-row" key={ticket.id}
          data-clickable="true" onClick={() => navigate({ page: 'dossier', id: ticket.id })}><span className="d-act-time">{when(ticket.updatedAt, language)}</span>
          <span className="d-act-marker" data-tone={markerTone(mark.tone)}><Icon name={mark.icon} size={12} /></span>
          <span className="d-act-body"><span className="d-act-title">{ticket.title}</span><span className="d-act-desc" style={{ display: 'block' }}>{ticket.review ? reviewWaitText(t, ticket.review) : ticket.note?.text
            || ticket.summary.split('\n')[0] || ticket.threads[0]?.title || t('empty')}</span></span>
          <span className="d-act-status" data-tone={mark.tone === 'warning' ? 'amber' : mark.tone === 'danger' ? 'red' : undefined}>{mark.label}</span></button> })}
        {recent.length === 0 && openTickets.data && <div className="d-empty"><span className="d-empty-mark"><Icon name="inbox" size={15} /></span><div><strong>{t('duty.noTickets')}</strong></div></div>}
      </div></section>
      <aside><div className="d-status-card"><div className="d-status-card-title"><i className="d-live-dot" />{t('duty.statusTitle')}</div>
        <div className="d-status-list">{sourcesData.slice(0, 3).map(source => { const detailText = source.state === 'ready'
          ? t('duty.sourceSummary', { received: String(source.stats.received), filtered: String(source.stats.filtered),
            time: source.stats.lastAt ? when(source.stats.lastAt, language) : t('duty.sourceNever') })
          : `${t(`duty.sourceState.${source.state}`)}${source.stats.lastAt ? ` · ${when(source.stats.lastAt, language)}` : ''}`
          return <div className="d-status-row" key={source.id}><i className="d-status-dot" data-tone={source.state === 'error' ? 'error'
            : source.state === 'off' || source.state === 'missing' ? 'off' : source.state === 'ready' ? undefined : 'amber'} />
            <div className="d-status-body"><div className="d-status-label">{localized(t, source.title)}</div><div className="d-status-detail">{detailText}</div></div></div> })}
          {sourcesData.length === 0 && <div className="d-status-row"><i className="d-status-dot" data-tone="off" /><div className="d-status-body"><div className="d-status-label">{t('duty.sources')}</div><div className="d-status-detail">{sources.error ? t('duty.loadFailed') : t('duty.noSources')}</div></div></div>}
          <div className="d-status-row"><i className="d-status-dot" data-tone={pack ? undefined : 'off'} /><div className="d-status-body"><div className="d-status-label">{pack
            ? t('duty.environmentLabel', { revision: String(pack.revision) }) : t('settingsGroup.environment')}</div><div className="d-status-detail">{pack
            ? t('duty.environmentSummary', { gates: String(pack.gates.length), rules: String(pack.rules.length), cases: String(env?.cases.length ?? 0) }) : t('duty.environmentUnavailable')}</div></div>
            <button type="button" className="d-status-link" onClick={() => navigate({ page: 'standards' })}>{t('duty.standardsShort')}</button></div></div>
        {sourcesData.length > 0 && <button type="button" className="d-status-link" onClick={() => navigate({ page: 'sources' })}>{t('duty.viewSources')}</button>}
        {env && <div className="d-learn-line"><Icon name="spark" size={14} /><span>{pendingCandidates > 0 ? t('duty.learningPending', { count: String(pendingCandidates) }) : t('duty.learningNone')}
          {' '}<button type="button" onClick={() => navigate({ page: 'standards' })}>{t('duty.takeLook')}</button></span></div>}
      </div></aside></div>
    <div className="d-bottom-line">{t('duty.quietByDefault')}</div>
  </div>
}

function GateRows({ item }: { item: AcceptanceEvidence }) {
  const { t } = usePanel()
  return <div className="d-gate-list">{item.gates.map(gate => {
    const ok = gate.status === 'passed', skipped = gate.status === 'skipped'
    const rawOutput = (gate.stderrTail || gate.stdoutTail || '').trim()
    const output = skipped ? skipReasonLabel(t, gate.skipReason)
      : rawOutput || (gate.status === 'timed_out' ? t('duty.gateTimedOut') : (gate.message ?? '').trim())
    return <div className="d-gate-row" data-ok={ok} data-skipped={skipped ? 'true' : undefined} key={`${item.id}-${gate.gateId}`}><span className="d-gate-icon">{skipped ? '–' : <Icon name={ok ? 'check' : 'close'} size={11} />}</span>
      <div><div className="d-gate-name">{gateLabel(t, gate)} <code>{gate.gateId}</code></div><div className="d-gate-command">{gate.command}</div>
        {!ok && output && <pre className="d-gate-output">{output.slice(0, 600)}</pre>}</div><span className="d-gate-status">{gateMeta(t, gate)}</span></div> })}
  </div>
}

function DutyDossier({ id }: { id: string }) {
  const { t, call, back, openSession, notify } = usePanel()
  const { restarts } = usePanelData()
  const ticket = usePoll(() => call('GET tickets/:id', { id }), [call, restarts, id])
  if (!ticket.data) return <StateNotice error={ticket.error} onRetry={ticket.reload} />
  const detail = ticket.data
  const language = LANG(t)
  const mark = ticketMark(t, detail)
  const sortedAcceptance = detail.acceptance.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const reviews = detail.reviews.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const latest = sortedAcceptance[0]
  const pr = sortedAcceptance.flatMap(item => item.pullRequest ? [item.pullRequest] : [])[0]
  const githubChannel = detail.channels.find(item => item.source === 'github')
  const githubUrl = pr?.url ?? githubChannel?.url
  const trigger = detail.inputs.find(item => item.kind === 'trigger' && item.trigger?.preview)?.trigger
  const request = detail.decision?.preview || trigger?.preview || detail.threads[0]?.title || t('duty.noRequestPreview')
  const source = detail.threads[0]?.source ?? detail.mandate.actor.source
  const waiting = detail.review ? reviewWaitText(t, detail.review) : ''
  const events: { at: string; title: string; meta?: string; tone?: string; icon: IconName }[] = [
    { at: detail.createdAt, title: t('duty.trailCreated'), tone: 'mint', icon: 'inbox' },
  ]
  detail.assignments.forEach((assignment, index) => {
    events.push({ at: assignment.startedAt ?? assignment.createdAt, title: t('duty.trailAssignment', { number: String(index + 1),
      state: valueLabel(t, 'assignment', assignment.state) }), tone: assignment.state === 'running' ? 'mint' : '', icon: assignment.state === 'running' ? 'running' : 'terminal' })
    if (assignment.report) events.push({ at: assignment.report.at, title: t('duty.trailReport', { state: valueLabel(t, 'report', assignment.report.state) }),
      tone: assignment.report.state === 'failed' || assignment.report.state === 'dropped' ? 'red' : assignment.report.state === 'blocked' ? 'amber' : '',
      icon: assignment.report.state === 'ready' ? 'check' : assignment.report.state === 'failed' ? 'alert' : 'terminal' })
  })
  sortedAcceptance.forEach(item => events.push({ at: item.createdAt, title: t('duty.trailAcceptance', { state: t(`duty.acceptance.${item.status}`) }),
    meta: item.gates.length > 0 ? t('duty.trailGateCount', { count: String(item.gates.length) }) : undefined,
    tone: item.status === 'verified' ? 'mint' : item.status === 'rejected' ? 'red' : 'amber', icon: 'shield' }))
  reviews.forEach(item => events.push({ at: item.createdAt, title: t('duty.trailReview', { verdict: item.verdict === 'approve' ? t('duty.reviewApprove') : t('duty.reviewRequestChanges') }),
    meta: short(item.head, 12), tone: item.verdict === 'approve' ? 'mint' : 'amber', icon: item.verdict === 'approve' ? 'review' : 'alert' }))
  if (detail.ended) events.push({ at: detail.ended.at, title: t('duty.trailEnded', { outcome: valueLabel(t, 'outcome', detail.ended.outcome) }),
    icon: 'stop' })
  events.sort((a, b) => a.at.localeCompare(b.at))
  const openWorker = detail.sessionId
    ? () => { void openSession(detail.sessionId).catch(failure => { notify(errorText(failure)) }) }
    : undefined
  return <div className="d-view">
    <div className="d-view-head"><button type="button" className="d-back" onClick={back}><Icon name="chevron-left" size={14} />{t('duty.backToDesk')}</button>
      <div className="d-view-eyebrow"><span>{sourceName(t, source)}</span><span>·</span><span>TICKET · {short(detail.id, 12)}</span><span>·</span><span>{t('duty.policy', { version: short(detail.mandate.policyVersion, 8) })}</span></div>
      <div className="d-title-row"><h1 className="d-h1">{detail.title}</h1><span className="d-pill" data-tone={pillTone(mark.tone)}><i />{mark.label}</span></div>
      <p className="d-sub">{detail.note?.text || waiting || t('duty.dossierIntro')}</p>
      <div className="d-meta-row"><span><Icon name={sourceIcon(source)} size={12} />{sourceName(t, source)}</span><span><Icon name="user" size={12} />{actorName(t, detail.mandate.actor)} · {valueLabel(t, 'strength', detail.strength)}</span>
        {detail.mandate.scope && <span><Icon name="shield" size={12} />{t('duty.mandateLabel', { scope: detail.mandate.scope })}</span>}<span><Icon name="clock" size={12} />{t('duty.updatedAt', { time: when(detail.updatedAt, language) })}</span></div>
      <div className="d-brief-actions"><a className="d-btn d-btn-primary" href={githubUrl ?? undefined} target="_blank" rel="noreferrer" aria-disabled={!githubUrl}
        onClick={event => { if (!githubUrl) event.preventDefault() }}><Icon name="external" size={15} />{pr ? t('duty.openPr', { number: String(pr.number) }) : t('duty.openInGithub')}</a>
        {openWorker && <button type="button" className="d-btn d-btn-outline" onClick={openWorker}><Icon name="terminal" size={14} />{t('duty.openWorkerSession')}</button>}
        {detail.actions.retry && <ConfirmButton className="d-btn d-btn-outline d-btn-sm" variant="outline" icon="refresh" label={t('retry')} title={t('retryTitle')}
          message={t('retryConfirm', { title: detail.title })} onConfirm={async () => { await call('POST tickets/:id/retry', { id: detail.id }); await ticket.reload() }} />}
        {detail.actions.stop && <ConfirmButton className="d-btn d-btn-quiet d-btn-sm" variant="ghost" label={t('stop')} title={t('stopConfirmTitle')}
          message={t('stopConfirm', { title: detail.title })} onConfirm={async () => { await call('POST tickets/:id/stop', { id: detail.id }); await ticket.reload() }} />}</div></div>
    <div className="d-dossier-grid"><main><section className="d-section"><div className="d-section-heading"><h2>{t('duty.sourceRequest')}</h2><span>{t('duty.sourceRequestMeta')}</span></div>
      <p className="d-quote-request">“{readableMarkers(t, request)}”</p><p className="d-quote-source">{t('duty.requestSource', { source: sourceName(t, source),
        actor: actorName(t, detail.mandate.actor), strength: valueLabel(t, 'strength', detail.strength), policy: short(detail.mandate.policyVersion, 8) })}</p></section>
      {detail.merge && <section className="d-section"><div className="d-section-heading"><h2>{t('mergeQueue')}</h2>
        <span>{detail.merge.thread?.replace(/^github:/, '#') ?? ''}</span></div><div className="d-evidence">
        <p className="d-evidence-summary">{detail.merge.thread?.replace(/^github:/, '#') ?? ''}{detail.merge.mergeableState ? ` · ${detail.merge.mergeableState}` : ''}</p>
        {detail.merge.sync && <p className="d-evidence-summary">{t('mergeSync')} · {t(`mergeSync.${detail.merge.sync.reason}`, {
          dependency: detail.merge.sync.dependency?.replace(/^github:/, '#') ?? '' })}</p>}
        {detail.merge.dependsOn?.length ? <p className="d-evidence-summary">{t('mergeOrder')} · {detail.merge.dependsOn.map(item =>
          `${item.thread.replace(/^github:/, '#')} (${item.resolved ? valueLabel(t, 'outcome', item.resolved.outcome) : t('mergePending')})`).join(' → ')}</p> : null}
      </div></section>}
      <section className="d-section"><div className="d-section-heading"><h2>{t('duty.hostEvidence')}</h2><span>{t('duty.evidenceCount', { count: String(sortedAcceptance.length) })}</span></div>
        {sortedAcceptance.length === 0 ? <div className="d-empty"><span className="d-empty-mark"><Icon name="shield" size={15} /></span><div><strong>{t('duty.noEvidence')}</strong></div></div>
          : sortedAcceptance.map(item => <article className="d-evidence" data-state={item.status} key={item.id}><div className="d-evidence-head">
            <span className="d-evidence-badge"><Icon name={item.status === 'verified' ? 'check' : item.status === 'rejected' ? 'close' : 'clock'} size={12} />{t(`duty.acceptance.${item.status}`)}</span>
            {item.commit && <span className="d-pill" data-tone={item.status === 'verified' ? 'ok' : item.status === 'rejected' ? 'error' : 'plain'}>{short(item.commit, 12)}</span>}
            <span className="d-evidence-time">{when(item.createdAt, language)}</span></div><p className="d-evidence-summary">{acceptanceSummary(t, item)}</p>
            {item.gates.length > 0 && <GateRows item={item} />}</article>)}</section>
      <section className="d-section"><div className="d-section-heading"><h2>{t('duty.superagentReview')}</h2><span>{t('duty.reviewCount', { count: String(reviews.length) })}</span></div>
        {reviews.length === 0 ? <div className="d-empty"><span className="d-empty-mark"><Icon name="review" size={15} /></span><div><strong>{t('duty.noReview')}</strong></div></div>
          : reviews.map(review => <article className="d-evidence" data-state={review.verdict === 'approve' ? 'verified' : 'rejected'} key={review.id}>
            <div className="d-evidence-head"><span className="d-evidence-badge"><Icon name={review.verdict === 'approve' ? 'check' : 'close'} size={12} />{review.verdict === 'approve' ? t('duty.reviewApprove') : t('duty.reviewRequestChanges')}</span>
              <span className="d-pill" data-tone={review.verdict === 'approve' ? 'ok' : 'error'}>{short(review.head, 12)}</span><span className="d-evidence-time">{when(review.createdAt, language)}</span></div>
            <p className="d-evidence-summary">{review.summary}</p>
            {review.findings.length > 0 && <ul className="d-review-findings">{review.findings.map((finding, index) => <li key={index}>
              {finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}: ` : ''}{finding.message}</li>)}</ul>}
            <button type="button" className="d-btn d-btn-quiet d-btn-sm" onClick={() => { void openSession(review.sessionId).catch(failure => { notify(errorText(failure)) }) }}>
              <Icon name="spark" size={12} />{t('duty.openReviewSession')}</button>
          </article>)}</section></main>
      <aside className="d-side-stack"><div className="d-side-block"><div className="d-side-label">{t('duty.deliverable')}</div>
        {pr || githubUrl ? <a className="d-deliverable" href={githubUrl} target="_blank" rel="noreferrer"><div className="d-deliverable-top"><Icon name="pull" size={16} />{pr ? `PR #${pr.number}` : localized(t, githubChannel?.label) || sourceName(t, 'github')}</div>
          <div className="d-deliverable-title">{detail.title}</div><div className="d-deliverable-meta"><span>{pr ? 'GitHub PR' : t('duty.openInGithub')}</span></div></a>
          : <div className="d-deliverable"><div className="d-deliverable-top"><Icon name="inbox" size={16} />{t('duty.noDeliverable')}</div><div className="d-deliverable-title">{t('duty.noDeliverableHint')}</div></div>}</div>
        <div className="d-side-block"><div className="d-side-label">{t('duty.executionTrail')}</div><div className="d-exec-list">{events.map((event, index) => <div className="d-exec-row" key={`${event.at}-${index}`} data-tone={event.tone}>
          <span className="d-exec-mark"><Icon name={event.icon} size={10} /></span><div><div className="d-exec-title">{event.title}</div><div className="d-exec-meta">{when(event.at, language)}{event.meta ? ` · ${event.meta}` : ''}</div></div></div>)}</div></div>
      </aside></div></div>
}

/** Review phases in the order the Work page shows them: decisions and failures needing a handoff first. */
const REVIEW_PHASES: readonly ReviewPhase[] = ['confirm', 'acceptance-result', 'acceptance-timeout', 'acceptance-failed',
  'revision', 'acceptance-running', 'acceptance-queued', 'review']
const reviewPhaseOf = (ticket: TicketRow): ReviewPhase => {
  if (ticket.stage !== 'review') return 'review'
  const phase = ticket.review?.phase ?? ticket.action
  return phase && (REVIEW_PHASES as readonly string[]).includes(phase) ? phase as ReviewPhase : 'review'
}
function DutyWork() {
  const { t, call, navigate } = usePanel()
  const open = useDutyPoll(() => call('GET tickets', { query: { state: 'open', limit: 100 } }))
  const ended = useDutyPoll(() => call('GET tickets', { query: { state: 'ended', limit: 100 } }))
  const [filter, setFilter] = useState<'all' | 'person' | 'review' | 'working' | 'idle' | 'ended'>('all')
  const [reviewFilter, setReviewFilter] = useState<'all' | ReviewPhase>('all')
  useEffect(() => {
    if (reviewFilter === 'all' || !open.data) return
    if (!open.data.items.some(ticket => ticket.stage === 'review' && reviewPhaseOf(ticket) === reviewFilter)) setReviewFilter('all')
  }, [open.data, reviewFilter])
  if (!open.data || !ended.data) return <StateNotice error={open.error ?? ended.error} onRetry={async () => { await Promise.all([open.reload(), ended.reload()]) }} />
  const language = LANG(t)
  const reviewTickets = open.data.items.filter(ticket => ticket.stage === 'review')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const reviewPhaseGroups = REVIEW_PHASES.map(phase => {
    const items = reviewTickets.filter(ticket => reviewPhaseOf(ticket) === phase)
    return { key: `review:${phase}`, phase, label: ticketMark(t, { stage: 'review', action: phase, ended: undefined }).label, items }
  }).filter(group => group.items.length > 0)
  const allGroups: { key: 'person' | 'review' | 'working' | 'idle' | 'ended'; label: string; items: TicketRow[] }[] = [
    { key: 'person' as const, label: t('duty.groupPerson'), items: open.data.items.filter(ticket => ticket.stage === 'person') },
    { key: 'review' as const, label: t('duty.groupReview'), items: reviewTickets },
    { key: 'working' as const, label: t('duty.groupWorking'), items: open.data.items.filter(ticket => ticket.stage === 'working') },
    { key: 'idle' as const, label: t('duty.groupIdle'), items: open.data.items.filter(ticket => ticket.stage === 'idle') },
    { key: 'ended' as const, label: t('duty.groupEnded'), items: ended.data.items },
  ]
  const total = allGroups.reduce((count, group) => count + group.items.length, 0)
  const groups: { key: string; label: string; items: TicketRow[] }[] = []
  for (const group of allGroups) {
    if (filter !== 'all' && filter !== group.key) continue
    if (group.key === 'review') {
      for (const item of reviewPhaseGroups) {
        if (reviewFilter === 'all' || item.phase === reviewFilter) groups.push({ key: item.key, label: item.label, items: item.items })
      }
    } else if (group.items.length > 0) {
      groups.push({ key: group.key, label: group.label, items: group.items })
    }
  }
  const filters = [{ key: 'all' as const, label: t('duty.filterAll'), count: total }, ...allGroups.map(group => ({ key: group.key, label: group.label, count: group.items.length }))]
  const reviewFilters = [{ key: 'all' as const, label: t('duty.reviewFilterAll'), count: reviewTickets.length },
    ...reviewPhaseGroups.map(group => ({ key: group.phase, label: group.label, count: group.items.length }))]
  return <div className="d-view"><div className="d-view-head"><div className="d-view-eyebrow"><span>WORK · ONE REPOSITORY</span></div><h1 className="d-h1">{t('duty.workTitle')}</h1>
    <p className="d-sub">{t('duty.workSub')}</p></div>
    {total > 0 && <div className="d-filter-row" role="group" aria-label={t('duty.workTitle')}>{filters.map(item => <button type="button" key={item.key} className="d-filter-chip" aria-pressed={filter === item.key} onClick={() => { setFilter(item.key); if (item.key === 'review') setReviewFilter('all') }}>{item.label}<span>{item.count}</span></button>)}</div>}
    {filter === 'review' && reviewTickets.length > 0 && <div className="d-filter-row d-filter-subrow" role="group" aria-label={t('duty.reviewFilterLabel')}>{reviewFilters.map(item => <button type="button" key={item.key} className="d-filter-chip" aria-pressed={reviewFilter === item.key} onClick={() => setReviewFilter(item.key)}>{item.label}<span>{item.count}</span></button>)}</div>}
    {groups.length === 0 ? <EmptyBlock title={t('duty.noTickets')} text={t('duty.workSub')} /> : groups.map(group => <section className="d-work-group" key={group.key}>
      <div className="d-work-group-head"><span className="d-work-group-title">{group.label}</span><span className="d-work-group-count">{t('duty.ticketCount', { count: String(group.items.length) })}</span></div>
      {group.items.map(ticket => { const mark = ticketMark(t, ticket); const waiting = ticket.review ? reviewWaitText(t, ticket.review) : ''
        const line = ticket.note?.text || ticket.summary.split('\n')[0] || ticket.threads[0]?.title || ''
        return <button type="button" className="d-ticket-row" key={ticket.id} onClick={() => navigate({ page: 'dossier', id: ticket.id })}><span className="d-act-marker" data-tone={markerTone(mark.tone)}><Icon name={mark.icon} size={12} /></span>
          <span className="d-ticket-main"><span className="d-ticket-title">{ticket.title}</span>{waiting && <span className="d-ticket-wait">{waiting}</span>}<span className="d-ticket-sub">{line.slice(0, 180)}</span></span>
          <span className="d-ticket-side"><span className="d-pill" data-tone={pillTone(mark.tone)}>{mark.label}</span><span className="d-ticket-time">{when(ticket.updatedAt, language)}</span></span></button> })}
    </section>)}</div>
}

function DutySources() {
  const { t, call, navigate } = usePanel()
  const sources = useDutyPoll(() => call('GET sources'))
  if (!sources.data) return <StateNotice error={sources.error} onRetry={sources.reload} />
  const language = LANG(t)
  const description = (source: SourceStatusRow): string => {
    if (source.problem) return setupText(t, source.problem)
    if (source.state === 'error') {
      const detail = source.health.map(part => healthText(t, part)).filter(Boolean).join(' · ')
      if (detail) return detail
    }
    if (source.id === 'github') return t('duty.sourceDesc.github')
    if (source.id === 'feishu') return t('duty.sourceDesc.feishu')
    if (source.id === 'gitee') return t('duty.sourceDesc.gitee')
    if (source.id === 'gitlab') return t('duty.sourceDesc.gitlab')
    return t('duty.sourceDesc.generic')
  }
  return <div className="d-view"><div className="d-view-head"><div className="d-view-eyebrow"><span>SOURCES</span></div>
    <div className="d-title-row"><h1 className="d-h1">{t('duty.sourcesTitle')}</h1><button type="button" className="d-btn d-btn-outline" onClick={() => navigate(preferencesRoute('source'))}><Icon name="settings" size={14} />{t('duty.sourceSettings')}</button></div>
    <p className="d-sub">{t('duty.sourcesSub')}</p></div>
    <div className="d-source-list">{sources.data.length === 0 ? <EmptyBlock title={t('duty.noSources')} text={t('duty.noSourcesHint')} action={<button type="button" className="d-btn d-btn-outline d-btn-sm" onClick={() => navigate(preferencesRoute('source'))}>{t('duty.sourceSettings')}</button>} />
      : sources.data.map(source => <div className="d-source-row" key={source.id}><span className="d-source-mark"><Icon name={sourceIcon(source.id)} size={16} /></span>
        <div><div className="d-source-name">{localized(t, source.title)}<span className="d-pill" data-tone={source.state === 'ready' ? 'ok' : source.state === 'error' ? 'error' : source.state === 'off' || source.state === 'missing' ? 'plain' : 'wait'}>{t(`duty.sourceState.${source.state}`)}</span></div>
          <p className="d-source-desc">{description(source)}</p><div className="d-meta-row"><span>{t('duty.sourceStats', { received: String(source.stats.received), filtered: String(source.stats.filtered) })}</span>
            <span>{source.stats.lastAt ? t('duty.sourceLastActivity', { time: when(source.stats.lastAt, language) }) : t('duty.sourceNever')}</span></div></div>
        <button type="button" className="d-btn d-btn-outline d-btn-sm" onClick={() => navigate(preferencesRoute('source', { source: source.id }))}>{t('duty.manage')}</button></div>)}</div>
    </div>
}

function CaseEvidenceRows({ candidate, cases }: { candidate: ApiResponse<'GET environment'>['candidates'][number]; cases: EnvironmentCase[] }) {
  const { t } = usePanel()
  const selected = candidate.caseIds.map(id => cases.find(item => item.id === id)).filter((item): item is EnvironmentCase => !!item)
  return <div className="d-replay-box"><div className="d-replay-head"><span className="d-replay-title">{t('duty.reviewEvidence')}</span><span className="d-replay-meta">{t('duty.reviewCases', { count: String(candidate.caseIds.length) })}</span></div>
    {selected.length === 0 ? <p className="d-summary-text">{t('duty.caseUnavailable')}</p> : selected.map(item => <div className="d-replay-row" key={item.id}><span className="d-replay-icon"><Icon name="check" size={11} /></span>
      <span className="d-replay-name">{item.title}</span><span className="d-replay-outcome">{t(`envCaseKind.${item.kind}`)} · {when(item.createdAt, LANG(t))}</span></div>)}</div>
}
function ReplayEvidenceRows({ candidate }: { candidate: ApiResponse<'GET environment'>['candidates'][number] }) {
  const { t } = usePanel()
  const results = candidate.replay.results
  return <div className="d-replay-box"><div className="d-replay-head"><span className="d-replay-title">{t('envReplayResults')}</span><span className="d-replay-meta">{t(`envReplayStatus.${candidate.replay.status}`)} · {t('envCandidateCases', { count: String(results.length) })}</span></div>
    {results.length === 0 ? <p className="d-summary-text">{candidate.replay.summary || t('envRuleReplayHint')}</p> : results.map(result => <div className="d-replay-row" key={result.caseId} title={result.detail || undefined}>
      <span className="d-replay-icon" data-ok={result.ok}><Icon name={result.ok ? 'check' : 'close'} size={11} /></span><span className="d-replay-name">{result.title}</span>
      <span className="d-replay-outcome">{t('envExpected')} {t(`envReplayActual.${result.expected}`)} · {t('envActual')} {t(`envReplayActual.${result.actual}`)}</span></div>)}</div>
}

function DutyStandards() {
  const { t, call, navigate } = usePanel()
  const environment = useDutyPoll(() => call('GET environment'))
  const { run: act, busy } = useAction((work: () => Promise<unknown>) => work(), { reload: environment.reload })
  if (!environment.data) return <StateNotice error={environment.error} onRetry={environment.reload} />
  const data = environment.data
  const pending = data.candidates.find(item => item.status !== 'approved' && item.status !== 'rejected')
  const pack = data.pack
  const replayReady = pending ? (pending.proposal.kind === 'rule' ? pending.replay.status !== 'not_run' : pending.status === 'replay_passed') : false
  const canReview = pending && (pending.proposal.kind === 'gate' || pending.replay.status === 'not_run')
  const history = data.history.slice().sort((a, b) => b.revision - a.revision).slice(0, 5)
  return <div className="d-view"><div className="d-view-head"><div className="d-view-eyebrow"><span>STANDARDS & LEARNING</span></div>
    <div className="d-title-row"><h1 className="d-h1">{t('duty.standardsTitle')}</h1><button type="button" className="d-btn d-btn-outline" onClick={() => navigate(preferencesRoute('environment'))}><Icon name="shield" size={14} />{t('duty.manageEnvironment')}</button></div>
    <p className="d-sub">{t('duty.standardsSub')}</p></div>
    <div className="d-learn-grid"><div>{pending ? <article className="d-proposal"><div className="d-proposal-top"><Icon name="spark" size={13} />{t('duty.pendingProposal')}
      <span className="d-pill" data-tone={pending.status === 'replay_failed' ? 'wait' : 'plain'} style={{ marginLeft: 'auto' }}>{t(`envCandidateStatus.${pending.status}`)}</span></div>
      <h2>{pending.title}</h2><p className="d-proposal-rationale">{pending.rationale}</p>
      {pending.proposal.kind === 'rule' ? <blockquote className="d-rule-quote">“{pending.proposal.rule.text}”</blockquote> : <div className="d-rule-code"><span>{t('envProposalKind.gate')} · {pending.proposal.gate.timeoutSeconds}s</span><code>{pending.proposal.gate.command}</code></div>}
      {pending.proposal.kind === 'rule' ? <CaseEvidenceRows candidate={pending} cases={data.cases} /> : <ReplayEvidenceRows candidate={pending} />}
      {pending.replay.summary && pending.proposal.kind === 'gate' && pending.replay.results.length > 0 && <p className="d-summary-text">{pending.replay.summary}</p>}
      <div className="d-proposal-actions">{canReview && <button type="button" className="d-btn d-btn-outline" disabled={busy} onClick={() => { void act(() => call('POST environment/candidates/:id/replay', { id: pending.id })) }}>
        <Icon name={pending.proposal.kind === 'rule' ? 'review' : 'refresh'} size={14} />{pending.proposal.kind === 'rule' ? t('envMarkReviewed') : t('envReplay')}</button>}
        {replayReady && <button type="button" className="d-btn d-btn-primary" disabled={busy} onClick={() => { void act(() => call('POST environment/candidates/:id/approve', { id: pending.id, body: { by: 'operator' } })) }}>
          <Icon name="check" size={14} />{t('duty.approvePublish', { revision: String(pack.revision + 1) })}</button>}
        <button type="button" className="d-btn d-btn-quiet" disabled={busy} onClick={() => { void act(() => call('POST environment/candidates/:id/reject', { id: pending.id, body: { by: 'operator', note: t('duty.rejectedNote') } })) }}>{t('envReject')}</button></div>
      </article> : <article className="d-proposal"><div className="d-proposal-top"><Icon name="check" size={13} />{t('duty.activeGuards', { revision: String(pack.revision) })}</div><h2>{t('duty.noProposalTitle')}</h2><p className="d-proposal-rationale">{t('duty.noProposalHint')}</p>
        <div className="d-proposal-actions"><button type="button" className="d-btn d-btn-outline" onClick={() => navigate(preferencesRoute('environment'))}>{t('duty.manageEnvironment')}</button></div></article>}</div>
      <aside className="d-side-stack"><div><div className="d-side-label">{t('duty.activeGuards', { revision: String(pack.revision) })}</div>{pack.gates.length + pack.rules.length === 0 ? <p className="d-summary-text">{t('duty.noGuards')}</p>
        : <div className="d-guard-list">{pack.gates.map(gate => <div className="d-guard-row" key={`gate-${gate.id}`}><div><span className="d-guard-name">{gateLabel(t, gate)}</span><span className="d-guard-id">{gate.id} · {gate.command}</span></div><span className="d-guard-kind">{t('duty.guardGate')}</span></div>)}
          {pack.rules.map(rule => <div className="d-guard-row" key={`rule-${rule.id}`}><div><span className="d-guard-name">{rule.title}</span><span className="d-guard-id">{rule.id} · Worker prompt</span></div><span className="d-guard-kind">{t('duty.guardRule')}</span></div>)}</div>}</div>
        <div><div className="d-side-label">{t('duty.recentReleases')}</div>{history.length === 0 ? <p className="d-summary-text">{t('duty.noReleases')}</p> : <div className="d-version-list">{history.map(item => <div className="d-version-row" key={item.revision}>
          <span className="d-version-id">r{item.revision}</span><span className="d-version-text">{t(`duty.packSource.${item.source}`)}{item.note ? ` · ${item.note}` : ''}</span><span className="d-version-date">{when(item.createdAt, LANG(t))}</span></div>)}</div>}</div></aside></div></div>
}

function DutyPreferences({ route, deploymentForm }: { route: Extract<DutyRoute, { page: 'preferences' }>; deploymentForm: DeploymentForm }) {
  const { t, navigate } = usePanel()
  const { state } = usePanelData()
  if (!state) return <StateNotice error={undefined} />
  return <div className="d-view d-preferences"><div className="d-view-head"><div className="d-view-eyebrow"><span>SETTINGS</span></div>
    <h1 className="d-h1">{t('tab.settings')}</h1><p className="d-sub">{t('duty.settingsSub')}</p></div>
    <SettingsPage group={route.query.group} query={route.query} state={state} deploymentForm={deploymentForm}
      onGroup={group => navigate(preferencesRoute(group), true)} /></div>
}

function DutyNightly() {
  const { t, call, openSession, notify } = usePanel()
  const nightly = useDutyPoll(() => call('GET nightly'))
  const manual = useAction(() => call('POST nightly/run'), { reload: nightly.reload })
  const applyTest = useAction((date: string, id: string) => call('POST nightly/test-proposals/apply', { body: { date, id } }), { reload: nightly.reload })
  if (!nightly.data) return <StateNotice error={nightly.error} onRetry={nightly.reload} />
  const { runs, reports, directory } = nightly.data
  const openNightly = (sessionId: string) => { void openSession(sessionId).catch(failure => notify(errorText(failure))) }
  const latestRun = runs[0]
  return <div className="d-view d-nightly-view">
    <div className="d-view-head">
      <div className="d-view-eyebrow"><span>{t('duty.nav.nightly')}</span></div>
      <div className="d-title-row"><h1 className="d-h1">{t('duty.nightlyTitle')}</h1>
        <button type="button" className="d-btn d-btn-primary" disabled={manual.busy} onClick={() => { void manual.run() }}><Icon name="play" size={13} />{t('duty.nightlyRunNow')}</button></div>
      <p className="d-sub">{t('duty.nightlySub')}</p>
    </div>
    <div className="d-nightly-overview">
      <div className="d-nightly-stat"><span>{t('duty.nightlyRunsTitle')}</span><strong>{runs.length}</strong></div>
      <div className="d-nightly-stat"><span>{t('duty.nightlyReportsTitle')}</span><strong>{reports.length}</strong></div>
      <div className="d-nightly-stat d-nightly-latest"><span>{latestRun?.date ?? t('duty.nightlyNoRuns')}</span><strong>{latestRun ? (latestRun.ok ? t('duty.nightlyOk') : t('duty.nightlyFailed')) : '—'}</strong></div>
      <div className="d-nightly-dir" title={directory}><span>{t('duty.nightlyDirectory')}</span><code>{directory}</code></div>
    </div>
    <div className="d-nightly-grid">
      <section className="d-panel d-nightly-runs">
        <div className="d-panel-head"><h2>{t('duty.nightlyRunsTitle')}</h2><span className="d-count">{runs.length}</span></div>
        {runs.length === 0 ? <p className="d-summary-text">{t('duty.nightlyNoRuns')}</p> : <div className="d-run-list">{runs.map(run => <div className="d-run" key={run.startedAt}>
          <div className="d-run-head"><strong>{run.date ?? '—'}</strong><span className="d-pill" data-tone={run.ok ? 'ok' : 'error'}><i />{run.ok ? t('duty.nightlyOk') : t('duty.nightlyFailed')}</span><time>{when(run.startedAt, LANG(t))}</time></div>
          {run.trigger && <div className="d-run-meta"><span>{run.trigger}</span></div>}
          {run.stages.length > 0 && <div className="d-run-stages">{run.stages.map(stage => <span key={stage.name}>{stage.name} <code>{stage.exitCode ?? (stage.timedOut ? 'timeout' : '—')}</code></span>)}</div>}
          {run.publication && <div className="d-run-publication" data-ok={run.publication.ok}>
            <div className="d-run-publication-head"><Icon name={run.publication.ok ? 'check' : 'alert'} size={13} /><strong>{run.publication.ok ? t('duty.nightlyPublished') : t('duty.nightlyPublishFailed')}</strong>
              {run.publication.ok && run.publication.prNumber && run.publication.prUrl && <a href={run.publication.prUrl} target="_blank" rel="noreferrer">{t('duty.openPr', { number: String(run.publication.prNumber) })}</a>}</div>
            {run.publication.ok && run.publication.branch && <code>{run.publication.branch}</code>}
            {!run.publication.ok && <><span>{t('duty.nightlyRetryHint')}</span>{run.publication.error && <code>{run.publication.error}</code>}</>}
          </div>}
          {run.sessionId && <button type="button" className="d-btn d-btn-outline d-btn-sm" onClick={() => openNightly(run.sessionId!)}><Icon name="session" size={13} />{t('duty.openNightlySession')}</button>}
        </div>)}</div>}
      </section>
      <section className="d-panel d-nightly-reports">
        <div className="d-panel-head"><h2>{t('duty.nightlyReportsTitle')}</h2><span className="d-count">{reports.length}</span></div>
        {reports.length === 0 ? <p className="d-summary-text">{t('duty.nightlyNoReports')}</p> : <div className="d-report-list">{reports.map(report => <article className="d-report" key={report.date}>
          <details open={report.date === reports[0]?.date}>
            <summary className="d-report-summary"><strong>{report.date}</strong><span>{t('duty.nightlyReportMeta', { lessons: String(report.reflection?.lessons.length ?? 0), candidates: String(report.reflection?.ruleCandidates.length ?? 0) })}</span><Icon name="chevron-down" size={14} /></summary>
            <div className="d-report-body">
              {report.sessionId && <button type="button" className="d-btn d-btn-outline d-btn-sm" onClick={() => openNightly(report.sessionId!)}><Icon name="spark" size={13} />{t('duty.openNightlySession')}</button>}
              {report.testCandidates?.length ? <section className="d-test-proposals"><h3>{t('duty.nightlyTestProposals')}</h3>{report.testCandidates.map(test => {
                const content = report.reflection?.testCandidates?.find(candidate => candidate.id === test.id)?.content
                return <div className="d-test-proposal" key={test.id}><div className="d-test-head"><strong>{test.title}</strong><span className="d-pill" data-tone={test.status === 'applied' ? 'ok' : 'plain'}><i />{test.status === 'applied' ? t('duty.nightlyApplied') : test.status}</span></div><code className="d-test-path">{test.path}</code>
                  {content && <details className="d-test-details"><summary>{t('duty.nightlyViewTest')}</summary><pre>{content}</pre></details>}
                  {test.status === 'proposed' && <button type="button" className="d-btn d-btn-outline d-btn-sm" disabled={applyTest.busy} onClick={() => { void applyTest.run(report.date, test.id) }}>{t('duty.nightlyApplyTest')}</button>}
                </div>})}</section> : null}
              <pre className="d-nightly-md">{report.reflectionMarkdown || report.digestMarkdown}</pre>
            </div>
          </details>
        </article>)}</div>}
      </section>
    </div>
  </div>
}

export function DutyDesk({ route, deploymentForm }: { route: DutyRoute; deploymentForm: DeploymentForm }) {
  let content: ReactNode
  if (route.page === 'duty') content = <DutyHome />
  else if (route.page === 'work') content = <DutyWork />
  else if (route.page === 'sources') content = <DutySources />
  else if (route.page === 'standards') content = <DutyStandards />
  else if (route.page === 'nightly') content = <DutyNightly />
  else if (route.page === 'preferences') content = <DutyPreferences route={route} deploymentForm={deploymentForm} />
  else {
    if (route.page !== 'dossier' || !route.id) return null
    content = <DutyDossier id={route.id} />
  }
  return <DutyShell route={route}>{content}</DutyShell>
}
