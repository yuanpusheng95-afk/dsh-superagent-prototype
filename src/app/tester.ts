/** Independent acceptance tester: one DSH Session per ready ticket/head, parsing a pass/fail verdict and evidence. */
import type { Context } from '@deepseek-ai/cordis'
import type { Store } from './store.ts'
import { KV } from '../kv.ts'
import { TESTER_PRESET } from './sessions.ts'
import type { Ticket } from '../core/index.ts'
import type { AcceptanceEvidence } from '../environment/model.ts'
import type { TesterUiEvidence } from './tester-ui.ts'
import { testerFailureTimedOut } from './tester-run.ts'

export interface TesterEvidence {
  ticketId: string
  head: string
  verdict: 'pass' | 'fail'
  summary: string
  checks: string[]
  failures: string[]
  at: string
  sessionId?: string
  error?: string
  ui?: TesterUiEvidence
}
export interface TesterInput {
  ticketId: string
  head: string
  title: string
  request: string
  directory: string
  prNumber?: number
  timeoutMs?: number
  ui?: TesterUiEvidence
  /** Aborted when the runtime stops so a tester Session does not outlive the orchestrator. */
  signal?: AbortSignal
  /** Called once the tester Session exists, so its persisted run can name the live Session while it runs. */
  onSession?: (sessionId: string) => void
}
/** Default Tester Session budget (600 s); pre-merge acceptance can need a full diff, source and test audit. */
export const TESTER_DEFAULT_TIMEOUT_MS = 600_000
/** Maximum automatic re-runs of a current head after an infrastructure/timeout failure; substantive verdicts are never retried as passes. */
export const TESTER_MAX_INFRA_RETRIES = 2
type TesterStore = Pick<Store, 'get' | 'set' | 'atomic'>

export function testerRecords(store: TesterStore, ticketId: string): TesterEvidence[] {
  return store.get(KV.tester.records(ticketId)) ?? []
}

export interface PendingTesterWork {
  ticketId: string
  head: string
  directory: string
  prNumber?: number
}

/**
 * Finds open Tickets whose latest Worker report is ready and host-verified but whose exact head has no Tester evidence.
 * Used on Runtime startup/reload so an in-flight Tester task interrupted by a restart is retried automatically.
 */
export function pendingTesterWork(tickets: readonly Ticket[],
  acceptanceOf: (ticketId: string) => AcceptanceEvidence | undefined,
  recordsOf: (ticketId: string) => readonly TesterEvidence[]): PendingTesterWork[] {
  const work: PendingTesterWork[] = []
  for (const ticket of tickets) {
    if (ticket.ended) continue
    const assignment = ticket.assignments.at(-1)
    const directory = ticket.execution?.directory
    if (!assignment || assignment.state !== 'running' || assignment.report?.state !== 'ready' || !directory) continue
    const acceptance = acceptanceOf(ticket.id)
    if (!acceptance || acceptance.status !== 'verified' || !acceptance.commit) continue
    if (latestTesterEvidence(recordsOf(ticket.id), acceptance.commit)) continue
    work.push({ ticketId: ticket.id, head: acceptance.commit, directory,
      ...(acceptance.pullRequest ? { prNumber: acceptance.pullRequest.number } : {}) })
  }
  return work
}
export function latestTesterEvidence(records: readonly TesterEvidence[], head: string): TesterEvidence | undefined {
  return [...records].reverse().find(record => record.head === head)
}
/** A tester pass is usable only for its exact head and must include complete isolated real-browser UI evidence when UI testing applied. */
export function testerEvidencePasses(evidence: TesterEvidence | undefined, head: string): boolean {
  if (!evidence || evidence.head !== head || evidence.verdict !== 'pass' || !evidence.ui?.ok) return false
  if (evidence.ui.head !== head) return false
  return !evidence.ui.required || (evidence.ui.ran && !!evidence.ui.runner)
}
/** True when a failed evidence record came from an interrupted/errored/timeout run rather than a substantive verdict on the change. */
export function testerFailureRetryable(evidence: Pick<TesterEvidence, 'verdict' | 'error' | 'summary'>): boolean {
  return evidence.verdict === 'fail' && (!!evidence.error || testerFailureTimedOut(evidence))
}
export function appendTesterEvidence(store: TesterStore, evidence: TesterEvidence): void {
  store.atomic(() => { const records = testerRecords(store, evidence.ticketId); records.push(evidence); store.set(KV.tester.records(evidence.ticketId), records) })
}

/** Parse the tester's final JSON object; fenced JSON is accepted as well as a bare object. */
export function parseTesterVerdict(raw: string): Pick<TesterEvidence, 'verdict' | 'summary' | 'checks' | 'failures'> {
  let text = raw.trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) text = fenced[1].trim()
  if (!text.startsWith('{')) { const start = text.indexOf('{'); const end = text.lastIndexOf('}'); if (start >= 0 && end > start) text = text.slice(start, end + 1) }
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('Tester response did not contain valid JSON') }
  if (!value || typeof value !== 'object') throw new Error('Tester response JSON must be an object')
  const v = value as Record<string, unknown>
  if (v.verdict !== 'pass' && v.verdict !== 'fail') throw new Error('Tester JSON verdict must be pass or fail')
  if (typeof v.summary !== 'string' || !v.summary.trim()) throw new Error('Tester JSON summary is required')
  const strings = (name: string): string[] => Array.isArray(v[name]) ? (v[name] as unknown[]).filter(item => typeof item === 'string') as string[] : []
  return { verdict: v.verdict, summary: v.summary.trim(), checks: strings('checks'), failures: strings('failures') }
}

export function buildTesterPrompt(input: TesterInput): string {
  const uiLines = input.ui?.required
    ? [
        `Real browser UI acceptance ran against an isolated DSH Web for exact head ${input.ui.head}: ${input.ui.ok ? 'PASS' : 'FAIL'} (runner: ${input.ui.runner ?? 'ego-browser'}; changed: ${(input.ui.changedPaths ?? []).join(', ')}).`,
        `UI evidence: ${input.ui.evidencePath ?? '(no artifact path)'}${input.ui.summary ? ` — ${input.ui.summary}` : ''}`,
        'The change affects the UI. Verify the specific requested UI behavior in the diff and tests; run additional focused checks where needed. Treat the real browser result as required evidence and never claim a UI check you did not perform.',
      ]
    : ['web-ui-smoke was not selected for this change set; still run focused tests or commands needed to exercise the requested behavior.']
  return [
    'You are the independent acceptance tester for one Superagent coding Ticket. Your job is to verify the original request, not to trust the Worker\'s own tests.',
    'Do not modify repository source or test files; do not commit, push, merge or edit the Ticket. You may run read-only inspections and tests. Temporary files must live under /tmp and be cleaned up before you finish.',
    `Ticket: ${input.ticketId}`,
    `PR: ${input.prNumber ? `#${input.prNumber}` : '(no PR number supplied)'}`,
    `Exact head under test: ${input.head}`,
    `Working directory: ${input.directory}`,
    '', 'Original request:', input.request.slice(0, 14000),
    '', 'The host acceptance gates already ran for this head (repo-check, red-check/break-check and web-ui-smoke when applicable), but those do not prove every requirement is covered. Independently verify:',
    ...uiLines,
    'desktop-smoke is post-merge release acceptance after deploying main, not part of this pre-merge run; do not invoke Computer Use or block approval on the packaged desktop app.',
    '- check the diff and implementation against the original request;',
    '- run focused existing tests or commands needed to exercise the requested behavior;',
    '- look for unhandled edge cases, regressions, missing validation, and tests that only exercise mocks;',
    '- do not make acceptance dependent on undocumented future work.',
    '', 'Finish with exactly one JSON object, no prose outside it:',
    '{"verdict":"pass","summary":"concise evidence-backed conclusion","checks":["what you checked"],"failures":["specific unmet requirement or risk; use [] on pass"]}',
    'Use "fail" if any original requirement is unmet, a relevant test or required browser UI check fails, or there is a material verification gap. Use "pass" only when the head is independently acceptable.'
  ].join('\n')
}

export function lastAssistantText(events: readonly unknown[]): string {
  let text = ''
  for (const item of events) {
    if (!item || typeof item !== 'object' || (item as { type?: unknown }).type !== 'assistant/message') continue
    const content = (item as { data?: { message?: { content?: unknown[] } } }).data?.message?.content
    if (!Array.isArray(content)) continue
    const current = content.filter((block): block is { type: 'text'; text: string } => !!block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string').map(block => block.text).join('\n').trim()
    if (current) text = current
  }
  return text
}

/** Reject when `signal` aborts even if the underlying DSH call does not listen to cancellation. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('tester Session was cancelled'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('tester Session was cancelled'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error) })
  })
}

/** Run an independent DSH tester Session for the exact head; caller owns recording and notifying main. */
export async function runTesterSession(ctx: Context, input: TesterInput): Promise<{ evidence: Omit<TesterEvidence, 'ticketId' | 'head'>; sessionId: string }> {
  const controller = (ctx as unknown as { sessionController: {
    create(input: { sessionId: string; cwd: string; agentPreset?: string }): Promise<{ sessionId: string }>
    resolveAgent(id: string): Promise<{ agent?: { whenIdle(): Promise<void>; session: { snapshotEvents(): readonly unknown[] }; cancel?(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): void }; error?: unknown }>
    prompt(input: { requestId: string; sessionId: string; mode: 'queue'; content: { type: 'text'; text: string }[] }, signal: AbortSignal): Promise<unknown>
    rename(input: { sessionId: string; title: string }): Promise<unknown>
  } }).sessionController
  // Acceptance can need a full diff, source and test audit, so keep the shared 600 s budget.
  const timeoutMs = input.timeoutMs ?? TESTER_DEFAULT_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal
  const sessionId = `tester-${input.ticketId.slice(0, 8)}-${Date.now().toString(36)}`
  await abortable(controller.create({ sessionId, cwd: input.directory, agentPreset: TESTER_PRESET }), signal)
  input.onSession?.(sessionId)
  const resolved = await abortable(controller.resolveAgent(sessionId), signal)
  if (!resolved.agent) throw new Error(`tester Session could not be resolved: ${JSON.stringify(resolved.error ?? resolved)}`)
  const agent = resolved.agent
  try { (ctx as unknown as { permissionPresets?: { set?: (session: unknown, name: string) => void } }).permissionPresets?.set?.(agent.session, 'workspace-write') } catch { /* use deployment default */ }
  await abortable(controller.rename({ sessionId, title: `Acceptance test — ${input.title}` }), signal)
  await abortable(controller.prompt({ requestId: `tester:${input.ticketId}:${input.head}:${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: buildTesterPrompt(input) }] }, signal), signal)
  let timer: NodeJS.Timeout | undefined
  try {
    await abortable(new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`tester Session did not finish within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs); timer.unref?.()
      agent.whenIdle().then(resolve, reject)
    }), input.signal)
  } catch (error) { try { agent.cancel?.({ kind: 'user' }, { keepInbox: false }) } catch { /* best effort */ } throw error } finally { if (timer) clearTimeout(timer) }
  const events = agent.session.snapshotEvents()
  const raw = lastAssistantText(events)
  if (!raw) throw new Error('tester Session ended without an assistant verdict')
  const parsed = parseTesterVerdict(raw)
  return { evidence: { ...parsed, at: new Date().toISOString(), sessionId }, sessionId }
}
