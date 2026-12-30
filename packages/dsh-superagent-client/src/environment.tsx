/** Coding Environment settings: active pack overview, human-reviewable cases, governed candidates and immutable history. */
import { useState, type ReactNode } from 'react'
import type { ApiResponse } from '../../../src/app/api.ts'
import type { EnvironmentCandidate, EnvironmentCase, EnvironmentPackRevision, EnvironmentRule, GateDefinition, ReplayCaseResult } from '../../../src/environment/model.ts'
import { Button, Icon, Input, SegmentedControl, Tag, type IconName, type TagTone } from './controls.tsx'
import { usePoll } from './api.ts'
import { usePanel } from './provider.tsx'
import { Field } from './settings-kit.tsx'
import { errorText, gateLabel, when } from './text.ts'
import { Hint, LoadState } from './widgets.tsx'

type EnvironmentView = ApiResponse<'GET environment'>
type EnvView = 'overview' | 'cases' | 'candidates' | 'history'
type GuardKind = 'gates' | 'rules'
const EMPTY_CASE = { kind: 'human_rework' as 'human_rework' | 'human_accepted', ticketId: '', title: '', summary: '', reason: '', tags: '' }
const EMPTY_CANDIDATE = { kind: 'rule' as 'rule' | 'gate', title: '', rationale: '', id: '', name: '', text: '', command: '', timeoutSeconds: '300',
  caseIds: [] as string[] }

const candidateTone = (status: EnvironmentCandidate['status']): TagTone => status === 'approved' ? 'success' : status === 'rejected' ? 'danger'
  : status === 'replay_passed' ? 'info' : status === 'replay_failed' ? 'warning' : 'neutral'
const caseTone = (kind: EnvironmentCase['kind']): TagTone => kind === 'gate_verified' || kind === 'human_accepted' ? 'success'
  : kind === 'human_rework' ? 'warning' : 'danger'
const packTone = (source: EnvironmentPackRevision['source']): string => source === 'candidate' ? 'brand' : source === 'rollback' ? 'warning' : 'neutral'
const isPendingCandidate = (candidate: EnvironmentCandidate): boolean => candidate.status !== 'approved' && candidate.status !== 'rejected'
const short = (value: string, size = 12): string => value.length > size ? value.slice(0, size) : value

function EmptyState({ icon, title, hint, action }: { icon: IconName; title: string; hint?: string; action?: ReactNode }) {
  return <div className="dt-env-empty">
    <span className="dt-env-empty-icon"><Icon name={icon} size={16} /></span>
    <div className="dt-env-empty-copy"><strong className="dt-env-empty-title">{title}</strong>{hint && <p className="dt-env-empty-hint">{hint}</p>}</div>
    {action && <div className="dt-env-empty-action">{action}</div>}
  </div>
}
function Metric({ icon, label, value, tone, muted }: { icon: IconName; label: string; value: number; tone?: 'brand'; muted?: boolean }) {
  return <div className="dt-env-metric">
    <div><div className="dt-env-metric-label">{label}</div><div className="dt-env-metric-value" data-muted={muted || undefined}>{value}</div></div>
    <span className="dt-env-metric-icon" data-tone={tone}><Icon name={icon} size={16} /></span>
  </div>
}
function GateRow({ gate }: { gate: GateDefinition }) {
  const { t } = usePanel()
  return <div className="dt-env-row">
    <span className="dt-env-check"><Icon name="check" size={13} /></span>
    <div className="dt-env-row-main">
      <div className="dt-env-row-title"><code>{gate.id}</code><span className="dt-env-row-name">{gateLabel(t, gate)}</span></div>
      <details className="dt-env-row-details">
        <summary className="dt-env-row-code" title={gate.command}>{gate.command}</summary>
        <pre className="dt-env-row-pre">{gate.command}</pre>
      </details>
    </div>
    <span className="dt-env-row-tag">{t('envTimeoutValue', { seconds: String(gate.timeoutSeconds) })}</span>
  </div>
}
function RuleRow({ rule }: { rule: EnvironmentRule }) {
  const { t } = usePanel()
  return <div className="dt-env-row">
    <span className="dt-env-check" data-off={!rule.enabled || undefined}><Icon name={rule.enabled ? 'check' : 'pause'} size={12} /></span>
    <div className="dt-env-row-main">
      <div className="dt-env-row-title"><code>{rule.id}</code><span className="dt-env-row-name">{rule.title}</span>{!rule.enabled && <Tag tone="quiet">{t('envRuleDisabled')}</Tag>}</div>
      <p className="dt-env-row-desc">{rule.text}</p>
    </div>
  </div>
}
/** A single trail entry: revision, its origin and rule/gate counts, and when it was published. */
function VersionRow({ revision, active, totalCases }: { revision: EnvironmentPackRevision; active: boolean; totalCases: number }) {
  const { t } = usePanel()
  return <div className="dt-env-version" data-active={active || undefined}>
    <span className="dt-env-version-dot" />
    <div className="dt-env-version-main">
      <div className="dt-env-version-top"><span className="dt-env-version-name">r{revision.revision}</span>
        {active && <span className="dt-env-badge dt-env-badge-sm" data-tone="brand">{t('envHistoryActive')}</span>}</div>
      <div className="dt-env-version-note">{t(`envPackSource.${revision.source}`)} · {t('envRuleCount', { count: String(revision.rules.length) })} · {t('envGateCount', { count: String(revision.gates.length) })}
        {active ? ` · ${t('envCaseCount', { count: String(totalCases) })}` : ''}</div>
    </div>
    <span className="dt-env-version-date">{when(revision.createdAt, t('lang'))}</span>
  </div>
}
function PendingRow({ candidate, onOpen }: { candidate: EnvironmentCandidate; onOpen: () => void }) {
  const { t } = usePanel()
  const proposal = candidate.proposal
  return <article className="dt-env-pending-row">
    <span className="dt-env-type-mark" data-kind={proposal.kind}><Icon name={proposal.kind === 'rule' ? 'shield' : 'decision'} size={15} /></span>
    <div className="dt-env-pending-main">
      <div className="dt-env-item-title">{candidate.title}</div>
      <div className="dt-env-meta">
        <Tag tone={candidateTone(candidate.status)}>{t(`envCandidateStatus.${candidate.status}`)}</Tag>
        <span>{t(`envProposalKind.${proposal.kind}`)} · <code className="dt-env-inline-code">{proposal.kind === 'rule' ? proposal.rule.id : proposal.gate.id}</code></span>
        <span>{t('envCandidateCases', { count: String(candidate.caseIds.length) })}</span>
        <span>{when(candidate.createdAt, t('lang'))}</span>
      </div>
    </div>
    <Button variant="outline" size="sm" onClick={onOpen}>{t('envReviewCandidate')}</Button>
  </article>
}
function CaseCard({ item }: { item: EnvironmentCase }) {
  const { t } = usePanel()
  return <article className="dt-env-item dt-env-case">
    <div className="dt-env-item-head">
      <Tag tone={caseTone(item.kind)}>{t(`envCaseKind.${item.kind}`)}</Tag>
      <span className="dt-env-item-title">{item.title}</span>
      <span className="dt-env-item-side">{when(item.createdAt, t('lang'))}</span>
    </div>
    <p className="dt-env-text">{item.summary}</p>
    <div className="dt-env-meta">
      {item.ticketId && <span><span className="dt-env-meta-label">{t('envTicketShort')}</span><code className="dt-env-inline-code">{short(item.ticketId, 10)}</code></span>}
      {item.snapshot && <span><span className="dt-env-meta-label">{t('envSnapshotShort')}</span><code className="dt-env-inline-code">{short(item.snapshot.commit, 12)}</code></span>}
      {item.reason && <span><span className="dt-env-meta-label">{t('envReason')}</span>{item.reason}</span>}
      {item.tags.map(tag => <Tag key={tag} tone="quiet">{tag}</Tag>)}
    </div>
  </article>
}
function ReplayResult({ result }: { result: ReplayCaseResult }) {
  const { t } = usePanel()
  return <div className="dt-env-replay-result" data-ok={result.ok}>
    <span className="dt-env-replay-icon"><Icon name={result.ok ? 'decision' : 'blocked'} size={14} /></span>
    <span className="dt-env-replay-title">{result.title}</span>
    <span className="dt-env-replay-expect">{t('envExpected')} {t(`envReplayActual.${result.expected}`)} · {t('envActual')} {t(`envReplayActual.${result.actual}`)}</span>
    {!result.ok && <span className="dt-env-replay-detail">{result.detail}</span>}
  </div>
}
function CandidateCard({ candidate, busy, act, openCases }: { candidate: EnvironmentCandidate; busy: boolean; act: (work: () => Promise<unknown>) => Promise<void>;
  openCases: () => void }) {
  const { t, call } = usePanel()
  const final = candidate.status === 'approved' || candidate.status === 'rejected'
  const proposal = candidate.proposal
  const replayReady = proposal.kind === 'rule' ? candidate.replay.status !== 'not_run' : candidate.status === 'replay_passed'
  const action = (work: () => Promise<unknown>) => () => { void act(work) }
  return <article className="dt-env-item dt-env-candidate">
    <div className="dt-env-item-head dt-env-candidate-head">
      <span className="dt-env-type-mark" data-kind={proposal.kind}><Icon name={proposal.kind === 'rule' ? 'shield' : 'decision'} size={15} /></span>
      <div className="dt-env-candidate-title">
        <div className="dt-env-item-title">{candidate.title}</div>
        <div className="dt-env-meta">
          <Tag tone={candidateTone(candidate.status)}>{t(`envCandidateStatus.${candidate.status}`)}</Tag>
          <span>{t(`envProposalKind.${proposal.kind}`)} · <code className="dt-env-inline-code">{proposal.kind === 'rule' ? proposal.rule.id : proposal.gate.id}</code></span>
          <span>{t('envCandidateCases', { count: String(candidate.caseIds.length) })}</span>
          <span>{when(candidate.createdAt, t('lang'))}</span>
        </div>
      </div>
      <div className="dt-env-actions">
        {!final && (proposal.kind === 'gate' || candidate.replay.status === 'not_run') && <Button variant="outline" size="sm" icon={<Icon name={proposal.kind === 'rule' ? 'review' : 'refresh'} size={14} />} disabled={busy}
          onClick={action(() => call('POST environment/candidates/:id/replay', { id: candidate.id }))}>
          {proposal.kind === 'rule' ? t('envMarkReviewed') : t('envReplay')}</Button>}
        {!final && replayReady && <Button variant="primary" size="sm" icon={<Icon name="decision" size={14} />} disabled={busy}
          onClick={action(() => call('POST environment/candidates/:id/approve', { id: candidate.id, body: { by: 'operator' } }))}>{t('envApprove')}</Button>}
        {!final && <Button variant="ghost" size="sm" disabled={busy}
          onClick={action(() => call('POST environment/candidates/:id/reject', { id: candidate.id, body: { by: 'operator', note: 'Rejected in environment panel' } }))}>{t('envReject')}</Button>}
      </div>
    </div>
    <p className="dt-env-text">{candidate.rationale}</p>
    {proposal.kind === 'rule'
      ? <blockquote className="dt-env-quote">{proposal.rule.text}</blockquote>
      : <pre className="dt-env-code">{proposal.gate.command}</pre>}
    {candidate.replay.status !== 'not_run' && <div className="dt-env-replay">
      <div className="dt-env-replay-head"><span>{t('envReplayResults')}</span><span className="dt-env-muted">{t(`envReplayStatus.${candidate.replay.status}`)} · {t('envCandidateCases', { count: String(candidate.replay.results.length) })}</span></div>
      {candidate.replay.results.length > 0 ? candidate.replay.results.map(result => <ReplayResult key={result.caseId} result={result} />)
        : <Hint>{t('envRuleReplayHint')}</Hint>}
    </div>}
    {candidate.caseIds.length > 0 && !final && <div className="dt-env-links"><button type="button" className="dt-textlink" onClick={openCases}>{t('envInspectCases', { count: String(candidate.caseIds.length) })}</button></div>}
    {candidate.decision && <div className="dt-env-meta dt-env-decision"><span>{t('envDecision')} · {candidate.decision.by} · {when(candidate.decision.at, t('lang'))}</span>{candidate.decision.note && <span>{candidate.decision.note}</span>}{candidate.appliedRevision !== undefined && <span>→ r{candidate.appliedRevision}</span>}</div>}
  </article>
}

/** Settings group for the Coding Environment Pack: approve or reject proposals, inspect evidence and roll back versions. */
export function EnvironmentPage() {
  const { t, call, notify } = usePanel()
  const { data, error, reload } = usePoll(() => call('GET environment'), [])
  const [view, setView] = useState<EnvView>('overview')
  const [guards, setGuards] = useState<GuardKind>('gates')
  const [busy, setBusy] = useState(false)
  const [showCaseForm, setShowCaseForm] = useState(false)
  const [showCandidateForm, setShowCandidateForm] = useState(false)
  const [manual, setManual] = useState(EMPTY_CASE)
  const [draft, setDraft] = useState(EMPTY_CANDIDATE)
  const act = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await work(); await reload(); notify(t('envDone')) }
    catch (failure) { notify(errorText(failure)) }
    finally { setBusy(false) }
  }
  const editManual = (next: Partial<typeof manual>) => setManual({ ...manual, ...next })
  const editDraft = (next: Partial<typeof draft>) => setDraft({ ...draft, ...next })
  const toggleCase = (id: string, on: boolean) => editDraft({ caseIds: on ? [...draft.caseIds, id] : draft.caseIds.filter(item => item !== id) })
  if (!data) return <LoadState error={error} loading />
  const pack = data.pack
  const pending = data.candidates.filter(isPendingCandidate)
  const trail = data.history.slice().sort((left, right) => right.revision - left.revision).slice(0, 3)
  const packCandidate = pack.candidateId ? data.candidates.find(item => item.id === pack.candidateId) : undefined
  const packOrigin = pack.source === 'candidate' && packCandidate?.decision
    ? `${t('envPackSource.candidate')} · ${packCandidate.decision.by}` : t(`envPackSource.${pack.source}`)
  const createCandidate = async () => {
    const proposal = draft.kind === 'rule'
      ? { kind: 'rule', rule: { id: draft.id.trim(), title: draft.name.trim(), text: draft.text.trim(), enabled: true } }
      : { kind: 'gate', gate: { id: draft.id.trim(), name: draft.name.trim(), command: draft.command.trim(), timeoutSeconds: Math.max(1, Number(draft.timeoutSeconds) || 300) } }
    await call('POST environment/candidates', { body: { title: draft.title.trim() || draft.name.trim(), rationale: draft.rationale.trim(), proposal, caseIds: draft.caseIds } })
    setDraft(EMPTY_CANDIDATE); setShowCandidateForm(false)
  }
  const recordManual = async () => {
    await call('POST environment/cases', { body: { ...(manual.ticketId.trim() ? { ticketId: manual.ticketId.trim() } : {}), kind: manual.kind,
      title: manual.title.trim(), summary: manual.summary.trim(), ...(manual.reason.trim() ? { reason: manual.reason.trim() } : {}),
      tags: manual.tags.split(/[,，\s]+/).filter(Boolean) } })
    setManual(EMPTY_CASE); setShowCaseForm(false)
  }
  const openCases = () => setView('cases')
  const openCandidates = () => setView('candidates')
  const openHistory = () => setView('history')
  const propose = () => { setView('candidates'); setShowCandidateForm(true) }
  const back = <button type="button" className="dt-env-back" onClick={() => setView('overview')}><Icon name="chevron-left" size={14} />{t('envBackOverview')}</button>

  return <div className="dt-env">
    {view === 'overview' && <>
      <div className="dt-env-head">
        <div>
          <div className="dt-env-kicker">ENVIRONMENT ENGINEERING</div>
          <h2 className="dt-env-title dt-settings-title">{t('settingsGroup.environment')}</h2>
          <p className="dt-env-desc">{t('envSectionDesc')}</p>
        </div>
        <div className="dt-env-head-actions">
          <Button variant="ghost" size="sm" icon={<Icon name="history" size={14} />} onClick={openHistory}>{t('envTab.history')}</Button>
          <Button variant="ghost" size="sm" icon={<Icon name="book" size={14} />} onClick={openCases}>{t('envTab.cases')}</Button>
          <Button variant="outline" size="sm" icon={<Icon name="plus" size={14} />} onClick={propose}>{t('envNewCandidate')}</Button>
        </div>
      </div>
      <article className="dt-env-hero" aria-label={t('envPackTitle')}>
        <div className="dt-env-hero-main">
          <div className="dt-env-kicker">{t('envPackTitle')}</div>
          <div className="dt-env-hero-line">
            <span className="dt-env-revision">r{pack.revision}</span>
            <span className="dt-env-badge" data-tone={packTone(pack.source)}><span className="dt-env-badge-dot" />{t(`envPackSource.${pack.source}`)}</span>
            <span className="dt-env-badge" data-tone="success"><span className="dt-env-badge-dot" />{t('envActiveBadge')}</span>
            {pack.rollbackOf !== undefined && <span className="dt-env-muted">{t('envRolledFrom', { revision: String(pack.rollbackOf) })}</span>}
          </div>
          <p className="dt-env-hero-hint">{t('envPackHintShort')}</p>
        </div>
        <div className="dt-env-hero-side">
          <Button variant="outline" size="sm" onClick={openCandidates}>{t('envViewReplay')}<Icon name="chevron-right" size={13} /></Button>
          <div className="dt-env-hero-meta">
            <span>{t('envSourceLabel')} <strong>{packOrigin}</strong></span>
            <span>{t('envScopeLabel')} <strong>{t('envScopeAll')}</strong></span>
          </div>
        </div>
      </article>
      <div className="dt-env-metrics">
        <Metric icon="queue" label={t('envMetricRules')} value={pack.rules.length} />
        <Metric icon="shield" tone="brand" label={t('envMetricGates')} value={pack.gates.length} />
        <Metric icon="book" label={t('envMetricCases')} value={data.cases.length} />
        <Metric icon="decision" label={t('envMetricPending')} value={pending.length} muted={pending.length === 0} />
      </div>
      <div className="dt-env-grid">
        <section className="dt-env-panel" aria-label={t('envGuardsTitle')}>
          <div className="dt-env-panel-head">
            <div>
              <h3 className="dt-env-panel-title">{t('envGuardsTitle')}</h3>
              <p className="dt-env-panel-desc">{t('envGuardsShort')}</p>
            </div>
            <div className="dt-env-seg" role="tablist" aria-label={t('envGuardsTitle')}>
              <button type="button" role="tab" className="dt-env-seg-btn" aria-selected={guards === 'gates'} onClick={() => setGuards('gates')}>{t('envMetricGates')} {pack.gates.length}</button>
              <button type="button" role="tab" className="dt-env-seg-btn" aria-selected={guards === 'rules'} onClick={() => setGuards('rules')}>{t('envMetricRules')} {pack.rules.length}</button>
            </div>
          </div>
          {guards === 'gates'
            ? pack.gates.length === 0
              ? <EmptyState icon="shield" title={t('envNoGatesTitle')} hint={t('envNoGatesHint')}
                action={<Button variant="outline" size="sm" icon={<Icon name="plus" size={14} />} onClick={propose}>{t('envProposeGate')}</Button>} />
              : <div className="dt-env-list">{pack.gates.map(gate => <GateRow key={gate.id} gate={gate} />)}</div>
            : pack.rules.length === 0
              ? <EmptyState icon="review" title={t('envNoRulesTitle')} hint={t('envNoRulesHint')} />
              : <div className="dt-env-list">{pack.rules.map(rule => <RuleRow key={rule.id} rule={rule} />)}</div>}
        </section>
        <section className="dt-env-panel" aria-label={t('envTrailTitle')}>
          <div className="dt-env-panel-head">
            <div>
              <h3 className="dt-env-panel-title">{t('envTrailTitle')}</h3>
              <p className="dt-env-panel-desc">{t('envTrailHint')}</p>
            </div>
            <button type="button" className="dt-env-link" onClick={openHistory}>{t('envAllVersions')} →</button>
          </div>
          <div className="dt-env-timeline">
            {trail.map(revision => <VersionRow key={revision.revision} revision={revision} active={revision.revision === pack.revision} totalCases={data.cases.length} />)}
          </div>
        </section>
      </div>
      <section className="dt-env-panel dt-env-pending" aria-label={t('envPendingTitle')}>
        <div className="dt-env-panel-head">
          <div>
            <h3 className="dt-env-panel-title">{t('envPendingTitle')}</h3>
            <p className="dt-env-panel-desc">{t('envPendingHint')}</p>
          </div>
          <span className="dt-env-counter">{pending.length}</span>
        </div>
        {pending.length === 0
          ? <EmptyState icon="spark" title={t('envPendingEmptyTitle')} hint={t('envPendingEmptyHint')} />
          : <div className="dt-env-pending-list">{pending.map(candidate => <PendingRow key={candidate.id} candidate={candidate} onOpen={openCandidates} />)}</div>}
      </section>
    </>}

    {view === 'cases' && <div className="dt-env-view">
      {back}
      <div className="dt-env-section-head">
        <div><h2 className="dt-env-section-title">{t('envCasesTitle')}</h2><Hint>{t('envCasesHintShort')}</Hint></div>
        <Button variant="outline" size="sm" icon={<Icon name={showCaseForm ? 'close' : 'plus'} size={14} />} onClick={() => setShowCaseForm(!showCaseForm)}>{t('envRecordCase')}</Button>
      </div>
      {showCaseForm && <form className="dt-env-form" onSubmit={event => { event.preventDefault(); void act(recordManual) }}>
        <div className="dt-env-form-head"><div><div className="dt-env-form-title">{t('envRecordCase')}</div><Hint>{t('envRecordCaseHint')}</Hint></div></div>
        <div className="dt-env-form-grid">
          <Field label={t('envCaseKindLabel')}><SegmentedControl options={[{ value: 'human_rework', label: t('envCaseKind.human_rework'), title: t('envCaseReworkOption') },
            { value: 'human_accepted', label: t('envCaseKind.human_accepted'), title: t('envCaseAcceptedOption') }]} value={manual.kind}
            onChange={kind => editManual({ kind })} label={t('envCaseKindLabel')} /></Field>
          <Field label={t('envTicketId')} hint={t('envTicketIdHint')}><Input aria-label={t('envTicketId')} placeholder={t('envTicketIdPlaceholder')} value={manual.ticketId}
            onChange={event => editManual({ ticketId: event.target.value })} /></Field>
        </div>
        <div className="dt-env-form-grid">
          <Field label={t('envTitle')}><Input aria-label={t('envTitle')} placeholder={t('envTitlePlaceholder')} value={manual.title}
            onChange={event => editManual({ title: event.target.value })} /></Field>
          <Field label={t('envTags')}><Input aria-label={t('envTags')} placeholder={t('envTagsPlaceholder')} value={manual.tags}
            onChange={event => editManual({ tags: event.target.value })} /></Field>
        </div>
        <Field label={t('envSummary')}><textarea className="dt-textarea" rows={2} aria-label={t('envSummary')} placeholder={t('envSummaryPlaceholder')} value={manual.summary}
          onChange={event => editManual({ summary: event.target.value })} /></Field>
        <Field label={t('envReason')}><Input aria-label={t('envReason')} placeholder={t('envReasonPlaceholder')} value={manual.reason}
          onChange={event => editManual({ reason: event.target.value })} /></Field>
        <div className="dt-env-form-actions"><Button variant="outline" onClick={() => { setShowCaseForm(false); setManual(EMPTY_CASE) }}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy || !manual.title.trim() || !manual.summary.trim()} onClick={() => void act(recordManual)}>{t('envSaveCase')}</Button></div>
      </form>}
      {data.cases.length === 0 ? <EmptyState icon="inbox" title={t('envNoCasesTitle')} hint={t('envNoCasesHint')} />
        : <div className="dt-env-stack">{data.cases.map(item => <CaseCard key={item.id} item={item} />)}</div>}
    </div>}

    {view === 'candidates' && <div className="dt-env-view">
      {back}
      <div className="dt-env-section-head">
        <div><h2 className="dt-env-section-title">{t('envCandidatesTitle')}</h2><Hint>{t('envCandidatesHintShort')}</Hint></div>
        <Button variant="outline" size="sm" icon={<Icon name={showCandidateForm ? 'close' : 'plus'} size={14} />} onClick={() => setShowCandidateForm(!showCandidateForm)}>{t('envNewCandidate')}</Button>
      </div>
      {showCandidateForm && <form className="dt-env-form" onSubmit={event => { event.preventDefault(); void act(createCandidate) }}>
        <div className="dt-env-form-head"><div><div className="dt-env-form-title">{t('envNewCandidate')}</div><Hint>{t('envNewCandidateHint')}</Hint></div>
          <SegmentedControl options={[{ value: 'rule', label: t('envProposalKind.rule'), title: t('envRuleOptionHint') },
            { value: 'gate', label: t('envProposalKind.gate'), title: t('envGateOptionHint') }]} value={draft.kind} onChange={kind => editDraft({ kind })} label={t('envProposalKind')} /></div>
        <div className="dt-env-form-grid">
          <Field label={t('envTitle')}><Input aria-label={t('envTitle')} placeholder={t('envTitlePlaceholder')} value={draft.title}
            onChange={event => editDraft({ title: event.target.value })} /></Field>
          <Field label={t('envProposalId')} hint={t('envProposalIdHint')}><Input className="dt-mono" aria-label={t('envProposalId')} placeholder={t('envProposalIdPlaceholder')} value={draft.id}
            onChange={event => editDraft({ id: event.target.value })} /></Field>
        </div>
        <Field label={t('envName')}><Input aria-label={t('envName')} placeholder={t('envNamePlaceholder')} value={draft.name} onChange={event => editDraft({ name: event.target.value })} /></Field>
        {draft.kind === 'rule'
          ? <Field label={t('envRuleText')} hint={t('envRuleTextHint')}><textarea className="dt-textarea" rows={3} aria-label={t('envRuleText')} placeholder={t('envRuleTextPlaceholder')} value={draft.text}
            onChange={event => editDraft({ text: event.target.value })} /></Field>
          : <div className="dt-env-form-grid">
            <Field label={t('envCommand')} hint={t('envCommandHint')}><textarea className="dt-textarea dt-mono" rows={3} aria-label={t('envCommand')} placeholder={t('envCommandPlaceholder')} value={draft.command}
              onChange={event => editDraft({ command: event.target.value })} /></Field>
            <Field label={t('envTimeout')}><Input type="number" min={1} max={1800} aria-label={t('envTimeout')} value={draft.timeoutSeconds}
              onChange={event => editDraft({ timeoutSeconds: event.target.value })} /></Field>
          </div>}
        <Field label={t('envRationale')} hint={t('envRationaleHint')}><textarea className="dt-textarea" rows={2} aria-label={t('envRationale')} placeholder={t('envRationalePlaceholder')} value={draft.rationale}
          onChange={event => editDraft({ rationale: event.target.value })} /></Field>
        <div className="dt-field"><span className="dt-field-head"><span>{t('envPickCases')}</span><span className="dt-count">{draft.caseIds.length}</span></span>
          {data.cases.length === 0 ? <div className="dt-env-empty-inline">{t('envNoCasesForReplay')}</div>
            : <div className="dt-env-case-picker">{data.cases.map(item => <label key={item.id} className="dt-env-pick" data-picked={draft.caseIds.includes(item.id)}>
              <input type="checkbox" checked={draft.caseIds.includes(item.id)} onChange={event => toggleCase(item.id, event.target.checked)} />
              <span className="dt-env-pick-body"><span className="dt-env-pick-title">{item.title}</span><span className="dt-env-pick-meta">
                {t(`envCaseKind.${item.kind}`)}{item.snapshot ? ` · ${short(item.snapshot.commit, 10)}` : ` · ${t('envNoSnapshot')}`}</span></span></label>)}</div>}
        </div>
        <div className="dt-env-form-actions"><Button variant="outline" onClick={() => { setShowCandidateForm(false); setDraft(EMPTY_CANDIDATE) }}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy || !draft.id.trim() || !draft.name.trim() || !draft.rationale.trim()
            || (draft.kind === 'rule' ? !draft.text.trim() : !draft.command.trim())} onClick={() => void act(createCandidate)}>{t('envCreateCandidate')}</Button></div>
      </form>}
      {data.candidates.length === 0 ? <EmptyState icon="decision" title={t('envNoCandidatesTitle')} hint={t('envNoCandidatesHint')}
        action={<Button variant="outline" size="sm" icon={<Icon name="plus" size={14} />} onClick={() => setShowCandidateForm(true)}>{t('envNewCandidate')}</Button>} />
        : <div className="dt-env-stack">{data.candidates.map(candidate => <CandidateCard key={candidate.id} candidate={candidate} busy={busy} act={act} openCases={openCases} />)}</div>}
    </div>}

    {view === 'history' && <div className="dt-env-view">
      {back}
      <div className="dt-env-section-head">
        <div><h2 className="dt-env-section-title">{t('envHistoryTitle')}</h2><Hint>{t('envHistoryHint')}</Hint></div>
      </div>
      <div className="dt-env-history">{data.history.slice().reverse().map(revision => {
        const active = revision.revision === pack.revision
        return <article key={revision.revision} className="dt-env-history-item" data-active={active || undefined}>
          <span className="dt-env-history-rev">r{revision.revision}</span>
          <div className="dt-env-history-body">
            <div className="dt-env-item-head"><span className="dt-env-item-title">{t(`envPackSource.${revision.source}`)}</span>{active && <Tag tone="info">{t('envHistoryActive')}</Tag>}
              {revision.rollbackOf !== undefined && <span className="dt-env-muted">{t('envRolledFrom', { revision: String(revision.rollbackOf) })}</span>}</div>
            <div className="dt-env-meta"><span>{when(revision.createdAt, t('lang'))}</span><span>{t('envRuleCount', { count: String(revision.rules.length) })}</span>
              <span>{t('envGateCount', { count: String(revision.gates.length) })}</span>{revision.candidateId && <span>candidate <code className="dt-env-inline-code">{short(revision.candidateId, 8)}</code></span>}</div>
            {revision.rules.length > 0 && <div className="dt-env-history-detail">{revision.rules.map(rule => <Tag key={rule.id} tone="neutral">{rule.title}</Tag>)}</div>}
            {revision.gates.length > 0 && <div className="dt-env-history-detail">{revision.gates.map(gate => <Tag key={gate.id} tone="neutral">{gateLabel(t, gate)}</Tag>)}</div>}
            {revision.note && <p className="dt-env-text dt-env-muted">{revision.note}</p>}
          </div>
          {!active && <div className="dt-env-history-action"><Button variant="outline" size="sm" disabled={busy}
            onClick={() => void act(() => call('POST environment/rollback', { body: { revision: revision.revision, by: 'operator', note: 'Rollback from environment panel' } }))}>{t('envRollback')}</Button></div>}
        </article>
      })}</div>
    </div>}
  </div>
}
