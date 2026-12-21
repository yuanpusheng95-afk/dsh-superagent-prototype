/** Coding Environment settings: active pack, acceptance gates, recorded cases, governed candidates, and rollback history. */
import { useState } from 'react'
import { usePanel } from './provider.tsx'
import { usePoll } from './api.ts'
import type { ApiResponse } from '../app/api.ts'
import { Button, Input } from './controls.tsx'
import { Section, Hint, LoadState } from './widgets.tsx'
import { errorText, when } from './text.ts'

type EnvironmentView = ApiResponse<'GET environment'>
const emptyCase = { kind: 'human_rework' as 'human_rework' | 'human_accepted', ticketId: '', title: '', summary: '', reason: '', tags: '' }
const emptyCandidate = { kind: 'rule' as 'rule' | 'gate', title: '', rationale: '', id: '', name: '', text: '', command: '', timeoutSeconds: '300',
  caseIds: [] as string[] }

/** Settings group for the Coding Environment Pack: approve or reject proposals, inspect evidence and roll back versions. */
export function EnvironmentPage() {
  const { t, call, notify } = usePanel()
  const { data, error, reload } = usePoll(() => call('GET environment'), [])
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState(emptyCase)
  const [draft, setDraft] = useState(emptyCandidate)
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
  const createCandidate = async () => {
    const proposal = draft.kind === 'rule'
      ? { kind: 'rule', rule: { id: draft.id.trim(), title: draft.name.trim(), text: draft.text.trim(), enabled: true } }
      : { kind: 'gate', gate: { id: draft.id.trim(), name: draft.name.trim(), command: draft.command.trim(),
          timeoutSeconds: Math.max(1, Number(draft.timeoutSeconds) || 300) } }
    await call('POST environment/candidates', { body: { title: draft.title.trim() || draft.name.trim(), rationale: draft.rationale.trim(),
      proposal, caseIds: draft.caseIds } })
    setDraft(emptyCandidate)
  }
  const recordManual = async () => {
    await call('POST environment/cases', { body: { ...(manual.ticketId.trim() ? { ticketId: manual.ticketId.trim() } : {}), kind: manual.kind,
      title: manual.title.trim(), summary: manual.summary.trim(), ...(manual.reason.trim() ? { reason: manual.reason.trim() } : {}),
      tags: manual.tags.split(/[,，\s]+/).filter(Boolean) } })
    setManual(emptyCase)
  }
  return <div className="dt-form">
    <div className="dt-card">
      <h3 className="dt-block-title">{t('envPackTitle')} · r{pack.revision}</h3>
      <Hint>{t('envPackHint')}</Hint>
      <div><strong>{t('envRulesTitle')}</strong>{pack.rules.length === 0 ? <Hint>{t('envNone')}</Hint> : <ul className="dt-list">
        {pack.rules.map(rule => <li key={rule.id}><code>{rule.id}</code> · {rule.title} — {rule.text}</li>)}</ul>}</div>
      <div><strong>{t('envGatesTitle')}</strong>{pack.gates.length === 0 ? <Hint>{t('envNone')}</Hint> : <ul className="dt-list">
        {pack.gates.map(gate => <li key={gate.id}><code>{gate.id}</code> · {gate.name} · <code>{gate.command}</code> · {gate.timeoutSeconds}s</li>)}</ul>}
      </div>
    </div>

    <div className="dt-card">
      <h3 className="dt-block-title">{t('envCasesTitle')} <span className="dt-count">{data.cases.length}</span></h3>
      <Hint>{t('envCasesHint')}</Hint>
      {data.cases.length === 0 ? <Hint>{t('envNone')}</Hint> : <ul className="dt-list">{data.cases.map(item => <li key={item.id}>
        <strong>{item.title}</strong> · {t(`envCaseKind.${item.kind}`)} · {when(item.createdAt, t('lang') === 'en' ? 'en' : 'zh')}
        {item.snapshot && <> · <code>{item.snapshot.commit.slice(0, 12)}</code></>}
        <div className="dt-hint">{item.summary}{item.reason ? ` · ${item.reason}` : ''}</div>
        <code className="dt-mono">{item.id}</code>
      </li>)}</ul>}
      <Section title={t('envRecordCase')}>
        <div className="dt-grid3">
          <select className="dt-select" aria-label={t('envCaseKindLabel')} value={manual.kind} onChange={event => editManual({ kind: event.target.value as typeof manual.kind })}>
            <option value="human_rework">{t('envCaseKind.human_rework')}</option><option value="human_accepted">{t('envCaseKind.human_accepted')}</option>
          </select>
          <Input aria-label={t('envTicketId')} placeholder={t('envTicketId')} value={manual.ticketId} onChange={event => editManual({ ticketId: event.target.value })} />
          <Input aria-label={t('envTags')} placeholder={t('envTags')} value={manual.tags} onChange={event => editManual({ tags: event.target.value })} />
        </div>
        <Input aria-label={t('envTitle')} placeholder={t('envTitle')} value={manual.title} onChange={event => editManual({ title: event.target.value })} />
        <textarea className="dt-textarea" rows={2} aria-label={t('envSummary')} placeholder={t('envSummary')} value={manual.summary}
          onChange={event => editManual({ summary: event.target.value })} />
        <Input aria-label={t('envReason')} placeholder={t('envReason')} value={manual.reason} onChange={event => editManual({ reason: event.target.value })} />
        <div className="dt-row-buttons"><Button variant="outline" disabled={busy || !manual.title.trim() || !manual.summary.trim()} onClick={() => void act(recordManual)}>{t('envSaveCase')}</Button></div>
      </Section>
    </div>

    <div className="dt-card">
      <h3 className="dt-block-title">{t('envCandidatesTitle')} <span className="dt-count">{data.candidates.length}</span></h3>
      <Hint>{t('envCandidatesHint')}</Hint>
      {data.candidates.length === 0 ? <Hint>{t('envNone')}</Hint> : <ul className="dt-list">{data.candidates.map(candidate => {
        const final = candidate.status === 'approved' || candidate.status === 'rejected'
        const proposal = candidate.proposal.kind === 'rule' ? `rule ${candidate.proposal.rule.id}: ${candidate.proposal.rule.text}`
          : `gate ${candidate.proposal.gate.id}: ${candidate.proposal.gate.command}`
        const replayReady = candidate.proposal.kind === 'rule' ? candidate.replay.status !== 'not_run' : candidate.status === 'replay_passed'
        return <li key={candidate.id}>
          <strong>{candidate.title}</strong> · {t(`envCandidateStatus.${candidate.status}`)}
          <div className="dt-hint">{candidate.rationale}</div>
          <code className="dt-mono">{proposal}</code>
          <div className="dt-hint">{candidate.replay.summary}</div>
          {candidate.replay.results.map(result => <div key={result.caseId} className="dt-hint">
            {result.ok ? '✓' : '✗'} {result.title}: {t(`envReplayActual.${result.actual}`)} ({t('envExpected')} {t(`envReplayActual.${result.expected}`)}) — {result.detail}
          </div>)}
          {!final && <div className="dt-row-buttons">
            {(candidate.proposal.kind === 'gate' || candidate.replay.status === 'not_run') && <Button variant="outline" size="sm" disabled={busy}
              onClick={() => void act(() => call('POST environment/candidates/:id/replay', { id: candidate.id }))}>
              {candidate.proposal.kind === 'rule' ? t('envMarkReviewed') : t('envReplay')}</Button>}
            {replayReady && <Button variant="primary" size="sm" disabled={busy}
              onClick={() => void act(() => call('POST environment/candidates/:id/approve', { id: candidate.id, body: { by: 'operator' } }))}>{t('envApprove')}</Button>}
            <Button variant="ghost" size="sm" disabled={busy}
              onClick={() => void act(() => call('POST environment/candidates/:id/reject', { id: candidate.id, body: { by: 'operator', note: 'Rejected in panel' } }))}>{t('envReject')}</Button>
          </div>}
          {candidate.decision && <div className="dt-hint">{t('envDecision')} {t(`envCandidateStatus.${candidate.status}`)} · {candidate.decision.by}</div>}
        </li>
      })}</ul>}
      <Section title={t('envNewCandidate')}>
        <div className="dt-grid3">
          <select className="dt-select" aria-label={t('envProposalKind')} value={draft.kind}
            onChange={event => editDraft({ kind: event.target.value as typeof draft.kind })}>
            <option value="rule">{t('envProposalKind.rule')}</option><option value="gate">{t('envProposalKind.gate')}</option>
          </select>
          <Input aria-label={t('envTitle')} placeholder={t('envTitle')} value={draft.title} onChange={event => editDraft({ title: event.target.value })} />
          <Input aria-label={t('envProposalId')} placeholder={t('envProposalId')} value={draft.id} onChange={event => editDraft({ id: event.target.value })} />
        </div>
        <div className="dt-grid3">
          <Input aria-label={t('envName')} placeholder={t('envName')} value={draft.name} onChange={event => editDraft({ name: event.target.value })} />
          {draft.kind === 'gate' ? <>
            <Input aria-label={t('envCommand')} placeholder={t('envCommand')} value={draft.command} onChange={event => editDraft({ command: event.target.value })} />
            <Input aria-label={t('envTimeout')} placeholder={t('envTimeout')} value={draft.timeoutSeconds} onChange={event => editDraft({ timeoutSeconds: event.target.value })} />
          </> : <Input aria-label={t('envRuleText')} placeholder={t('envRuleText')} value={draft.text} onChange={event => editDraft({ text: event.target.value })} />}
        </div>
        <textarea className="dt-textarea" rows={2} aria-label={t('envRationale')} placeholder={t('envRationale')} value={draft.rationale}
          onChange={event => editDraft({ rationale: event.target.value })} />
        <div><strong>{t('envPickCases')}</strong></div>
        <div className="dt-hint">{data.cases.length === 0 ? t('envNone') : data.cases.map(item =>
          <label key={item.id} style={{ display: 'block' }}><input type="checkbox" checked={draft.caseIds.includes(item.id)} onChange={event => toggleCase(item.id, event.target.checked)} />
            {' '}{item.title} ({t(`envCaseKind.${item.kind}`)}){!item.snapshot ? ` · ${t('envNoSnapshot')}` : ''}</label>)}</div>
        <div className="dt-row-buttons"><Button variant="outline" disabled={busy || !draft.id.trim() || !draft.name.trim() || !draft.rationale.trim()
          || (draft.kind === 'rule' ? !draft.text.trim() : !draft.command.trim())} onClick={() => void act(createCandidate)}>{t('envCreateCandidate')}</Button></div>
      </Section>
    </div>

    <div className="dt-card">
      <h3 className="dt-block-title">{t('envHistoryTitle')}</h3>
      <ul className="dt-list">{data.history.slice().reverse().map(revision => <li key={revision.revision}>
        <strong>r{revision.revision}</strong> · {t(`envPackSource.${revision.source}`)} · {when(revision.createdAt, t('lang') === 'en' ? 'en' : 'zh')} · {t('envRuleCount', { count: String(revision.rules.length) })} · {t('envGateCount', { count: String(revision.gates.length) })}
        {revision.rollbackOf !== undefined && <> · {t('envRolledFrom', { revision: String(revision.rollbackOf) })}</>}
        {revision.revision !== pack.revision && <div className="dt-row-buttons"><Button variant="outline" size="sm" disabled={busy}
          onClick={() => void act(() => call('POST environment/rollback', { body: { revision: revision.revision, by: 'operator', note: 'Rollback from panel' } }))}>{t('envRollback')}</Button></div>}
      </li>)}</ul>
    </div>
  </div>
}
