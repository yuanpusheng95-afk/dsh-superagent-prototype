/**
 * Coding Environment Pack runtime: host-enforced acceptance gates with evidence, automatic and human-authored cases,
 * and a governed proposal -> deterministic replay -> human approval/rejection -> rollback loop for rules and gates.
 */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { z } from 'zod'
import type { Store } from '../app/store.ts'
import { key, type Ticket } from '../core/index.ts'
import { captureAsWorker, type CapturedCommand } from '../infra/environment.ts'
import { KV } from '../kv.ts'
import {
  EnvironmentProposalSchema, type AcceptanceEvidence, type AcceptanceReason, type EnvironmentCandidate, type EnvironmentCase,
  type EnvironmentCaseKind, type EnvironmentPackRevision, type GateDefinition, type GateEvidence, type ReplayCaseResult,
} from './model.ts'

/** A management-operation refusal with a user-safe message (mapped to HTTP 400 by the panel routes). */
export class EnvironmentError extends Error {}

export interface EnvironmentHost {
  readonly store: Store
  readonly subprocess: SubprocessRuntime
  readonly lifetime: AbortSignal
  /** Worker-context variables passed to gate and replay commands. */
  environment?(ticket: Ticket): Record<string, string>
  /** Injectable clock for deterministic tests. */
  now?(): number
}

export interface ReadyClaim {
  ticketId: string
  assignmentId: string
  summary: string
  pullRequest?: { number: number; url: string }
}

const OUTPUT_TAIL = 4000
const MAX_ACCEPTANCE_HISTORY = 30
const GATE_RESULT_PREFIX = 'DSH_GATE_RESULT '
interface GateResultMarker { status?: unknown; reason?: unknown }
/** Reads the last structured gate marker from stdout; malformed or unrelated lines are ignored. */
function parseGateResult(stdout: string): GateResultMarker | undefined {
  for (const line of stdout.split('\n').reverse()) {
    const trimmed = line.trim()
    if (!trimmed.startsWith(GATE_RESULT_PREFIX)) continue
    try {
      const value: unknown = JSON.parse(trimmed.slice(GATE_RESULT_PREFIX.length))
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as GateResultMarker
    } catch { /* ignore an incomplete marker */ }
  }
  return undefined
}
const MutableCandidateInput = z.object({
  title: z.string().trim().min(1).max(200),
  rationale: z.string().trim().min(1).max(4000),
  proposal: EnvironmentProposalSchema,
  caseIds: z.array(z.string().trim().min(1)).max(50).default([]),
}).strict()
export type CandidateInput = z.input<typeof MutableCandidateInput>
const ManualCaseInput = z.object({
  ticketId: z.string().trim().min(1).optional(),
  kind: z.enum(['human_rework', 'human_accepted']),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(4000),
  reason: z.string().trim().min(1).max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  /** Optional imported commit snapshot; otherwise borrowed from the Ticket's latest acceptance evidence. */
  snapshot: z.object({ directory: z.string().trim().startsWith('/'), commit: z.string().regex(/^[0-9a-f]{40}$/), branch: z.string().trim().min(1).max(200).optional() }).strict().optional(),
}).strict()
export type ManualCaseInput = z.input<typeof ManualCaseInput>

const iso = (ms: number): string => new Date(ms).toISOString()
const tail = (text: string): { text: string; truncated: boolean } => text.length <= OUTPUT_TAIL
  ? { text, truncated: false } : { text: `…${text.slice(-OUTPUT_TAIL)}`, truncated: true }
const reasonForKind = (kind: EnvironmentCaseKind): 'pass' | 'fail' => kind === 'gate_verified' || kind === 'human_accepted' ? 'pass' : 'fail'

/** Host-side Coding Environment Pack: executable ready-gates, evidence and cases, and the governed candidate lifecycle. */
export class EnvironmentPack {
  constructor(private readonly host: EnvironmentHost) {
    this.ensureBaseline()
  }

  private now(): number { return this.host.now?.() ?? Date.now() }
  private get store(): Store { return this.host.store }

  /** Creates the empty immutable baseline pack revision 0 on first use. */
  private ensureBaseline(): void {
    if (this.store.get(KV.environment.packRevision) !== undefined) return
    this.store.atomic(() => {
      const baseline: EnvironmentPackRevision = { revision: 0, createdAt: iso(this.now()), source: 'baseline', rules: [], gates: [] }
      this.store.set(KV.environment.packVersion(0), baseline)
      this.store.set(KV.environment.packRevision, 0)
    })
  }

  /** The active immutable pack revision. */
  active(): EnvironmentPackRevision {
    const revision = this.store.get(KV.environment.packRevision)
    if (revision === undefined) throw new Error('Environment pack baseline is missing')
    const pack = this.store.get(KV.environment.packVersion(revision))
    if (!pack) throw new Error(`Environment pack revision ${revision} is missing`)
    return pack
  }

  /** Every pack revision, oldest first. */
  history(): EnvironmentPackRevision[] {
    return this.store.keys(KV.environment.packVersion.prefix).map(name => this.store.get(name as ReturnType<typeof KV.environment.packVersion>))
      .filter((pack): pack is EnvironmentPackRevision => pack !== undefined).sort((a, b) => a.revision - b.revision)
  }

  /** Operator baseline gates plus gates promoted into the active pack, in execution order. */
  effectiveGates(): GateDefinition[] {
    const baseline = this.store.settings().executor.acceptance.gates
    const byId = new Map<string, GateDefinition>()
    for (const gate of [...baseline, ...this.active().gates]) byId.set(gate.id, gate)
    return [...byId.values()]
  }

  /** Approved engineering rules rendered into new Worker prompts; empty when the pack has no enabled rules. */
  rulePrompt(): string {
    const pack = this.active()
    const rules = pack.rules.filter(rule => rule.enabled)
    if (!rules.length) return ''
    return `\n\n## Coding environment constraints (approved pack revision ${pack.revision})\n`
      + 'These are approved engineering constraints for this repository. Follow them together with the original request and repository instructions.\n'
      + rules.map(rule => `- ${rule.title} (${rule.id}): ${rule.text}`).join('\n')
  }

  acceptanceHistory(ticketId: string): AcceptanceEvidence[] {
    return this.store.get(KV.environment.acceptance(ticketId)) ?? []
  }

  latestAcceptance(ticketId: string): AcceptanceEvidence | undefined {
    return this.acceptanceHistory(ticketId).at(-1)
  }

  private saveCandidate(candidate: EnvironmentCandidate): void {
    this.store.atomic(() => {
      const ids = this.store.get(KV.environment.candidates) ?? []
      if (!ids.includes(candidate.id)) this.store.set(KV.environment.candidates, [...ids, candidate.id])
      this.store.set(KV.environment.candidate(candidate.id), candidate)
    })
  }

  private saveCase(record: EnvironmentCase): void {
    if (this.store.get(KV.environment.case(record.id))) return
    this.store.atomic(() => {
      const ids = this.store.get(KV.environment.cases) ?? []
      this.store.set(KV.environment.cases, [...ids, record.id])
      this.store.set(KV.environment.case(record.id), record)
    })
  }

  /** Persist one acceptance evidence record and automatically capture its verification result as a replayable case. */
  recordAcceptance(record: AcceptanceEvidence, ticket?: Ticket): void {
    const history = this.acceptanceHistory(record.ticketId)
    this.store.set(KV.environment.acceptance(record.ticketId), [...history, record].slice(-MAX_ACCEPTANCE_HISTORY))
    const currentTicket = ticket ?? this.store.tickets.get(record.ticketId)
    if (!currentTicket) return
    const verified = record.status === 'verified'
    const rejected = record.status === 'rejected' && record.reason !== undefined
      && ['gates-failed', 'gate-error', 'dirty-worktree', 'head-moved'].includes(record.reason)
    if (!verified && !rejected) return
    const kind: EnvironmentCaseKind = verified ? 'gate_verified' : 'gate_rejected'
    const skipped = record.gates.filter(gate => gate.status === 'skipped').length
    const snapshot = record.commit && currentTicket.execution?.directory && record.reason !== 'dirty-worktree'
      ? { directory: currentTicket.execution.directory, commit: record.commit, ...(record.branch ? { branch: record.branch } : {}) }
      : undefined
    this.saveCase({
      id: key('environment-case', record.ticketId, record.id),
      createdAt: iso(this.now()),
      kind,
      title: `${verified ? 'Verified' : 'Ready rejected'}: ${currentTicket.title}`,
      summary: record.message ?? (verified ? (skipped ? 'Host acceptance verified; some gates were skipped.' : 'All acceptance gates passed.')
        : 'Acceptance gates rejected a ready claim.'),
      ...(record.reason ? { reason: record.reason } : {}),
      tags: ['acceptance', record.status, ...new Set(record.gates.map(gate => gate.gateId))],
      ticketId: record.ticketId,
      acceptanceId: record.id,
      ...(snapshot ? { snapshot } : {}),
    })
  }

  /** All recorded cases, newest first. */
  cases(): EnvironmentCase[] {
    const ids = this.store.get(KV.environment.cases) ?? []
    return ids.slice().reverse().map(id => this.store.get(KV.environment.case(id))).filter((item): item is EnvironmentCase => item !== undefined)
  }

  caseRecord(id: string): EnvironmentCase | undefined { return this.store.get(KV.environment.case(id)) }

  /** Record a human acceptance or rework-case against a ticket, taking its snapshot from the latest acceptance evidence. */
  recordManualCase(input: unknown): EnvironmentCase {
    const args = ManualCaseInput.parse(input)
    let latest: AcceptanceEvidence | undefined
    let ticket: Ticket | undefined
    if (args.ticketId) {
      ticket = this.store.tickets.get(args.ticketId)
      if (!ticket) throw new EnvironmentError(`Unknown ticket: ${args.ticketId}`)
      latest = this.latestAcceptance(args.ticketId)
    }
    const snapshot = args.snapshot ?? (latest?.commit && ticket?.execution?.directory
      ? { directory: ticket.execution.directory, commit: latest.commit, ...(latest.branch ? { branch: latest.branch } : {}) } : undefined)
    const count = (this.store.get(KV.environment.cases) ?? []).length
    const record: EnvironmentCase = {
      id: key('environment-case', 'manual', args.kind, args.ticketId ?? '', args.title, iso(this.now()), String(count)),
      createdAt: iso(this.now()), kind: args.kind, title: args.title, summary: args.summary,
      ...(args.reason ? { reason: args.reason } : {}), tags: args.tags, ...(args.ticketId ? { ticketId: args.ticketId } : {}),
      ...(latest ? { acceptanceId: latest.id } : {}), ...(snapshot ? { snapshot } : {}),
    }
    this.saveCase(record)
    return record
  }

  /** All governance candidates, newest first. */
  candidates(): EnvironmentCandidate[] {
    const ids = this.store.get(KV.environment.candidates) ?? []
    return ids.slice().reverse().map(id => this.store.get(KV.environment.candidate(id))).filter((item): item is EnvironmentCandidate => item !== undefined)
  }

  candidate(id: string): EnvironmentCandidate | undefined { return this.store.get(KV.environment.candidate(id)) }

  /** Validate that a proposed rule or gate is new against the operator baseline and active pack. */
  private validateProposal(proposal: EnvironmentCandidate['proposal']): void {
    const pack = this.active()
    if (proposal.kind === 'rule') {
      if (pack.rules.some(rule => rule.id === proposal.rule.id)) throw new EnvironmentError(`Rule id already exists in the active pack: ${proposal.rule.id}`)
    } else if (this.effectiveGates().some(gate => gate.id === proposal.gate.id)) {
      throw new EnvironmentError(`Gate id already exists in the effective acceptance configuration: ${proposal.gate.id}`)
    }
  }

  /** Add a proposed rule or gate to the slow loop; it is not effective until replayed (for gates) and approved by a person. */
  createCandidate(input: unknown): EnvironmentCandidate {
    const args = MutableCandidateInput.parse(input)
    this.validateProposal(args.proposal)
    for (const id of args.caseIds) if (!this.caseRecord(id)) throw new EnvironmentError(`Unknown environment case: ${id}`)
    const existing = this.store.get(KV.environment.candidates) ?? []
    const candidate: EnvironmentCandidate = {
      id: key('environment-candidate', args.title, iso(this.now()), String(existing.length)),
      createdAt: iso(this.now()), updatedAt: iso(this.now()), title: args.title, rationale: args.rationale,
      proposal: args.proposal, caseIds: [...new Set(args.caseIds)], status: 'proposed',
      replay: { status: 'not_run', summary: 'Replay has not run.', results: [] },
    }
    this.saveCandidate(candidate)
    return candidate
  }

  /**
   * Replay a gate candidate against the exact commits of its linked cases. Accepted cases must pass; rejected/rework cases must fail.
   * Rule candidates cannot be replayed deterministically and remain for human review. Replay uses clean temporary git worktrees.
   */
  async replayCandidate(id: string, signal?: AbortSignal): Promise<EnvironmentCandidate> {
    const candidate = this.candidate(id)
    if (!candidate) throw new EnvironmentError(`Unknown candidate: ${id}`)
    if (candidate.status === 'approved' || candidate.status === 'rejected') throw new EnvironmentError('A decided candidate cannot be replayed')
    const at = iso(this.now())
    if (candidate.proposal.kind === 'rule') {
      candidate.replay = { status: 'manual', at, summary: 'Rules have no deterministic replay; a person must review whether the rule follows from the cited cases.', results: [] }
      candidate.updatedAt = at
      this.saveCandidate(candidate)
      return candidate
    }
    const gate = candidate.proposal.gate
    const results: ReplayCaseResult[] = []
    if (candidate.caseIds.length === 0) {
      candidate.replay = { status: 'failed', at, summary: 'Select at least one recorded case before replaying a gate.', results }
      candidate.status = 'replay_failed'; candidate.updatedAt = at; this.saveCandidate(candidate); return candidate
    }
    for (const caseId of candidate.caseIds) {
      const item = this.caseRecord(caseId)
      if (!item) {
        results.push({ caseId, title: 'Missing case', expected: 'pass', actual: 'unavailable', ok: false, detail: 'Case record no longer exists.' })
        continue
      }
      const expected = reasonForKind(item.kind)
      const snapshot = item.snapshot
      if (!snapshot) {
        results.push({ caseId, title: item.title, expected, actual: 'unavailable', ok: false, detail: 'This case has no exact-commit snapshot to replay against.' })
        continue
      }
      let worktree: string | undefined
      try {
        await stat(snapshot.directory)
        await stat(join(snapshot.directory, '.git'))
        worktree = await mkdtemp(join(tmpdir(), 'dsh-superagent-replay-'))
        const add = await captureAsWorker(this.host.subprocess, ['git', '-C', snapshot.directory, 'worktree', 'add', '--detach', worktree, snapshot.commit],
          snapshot.directory, this.host.lifetime, undefined, { stdout: 1 << 16, stderr: 1 << 16 })
        if (add.exitCode !== 0) {
          results.push({ caseId, title: item.title, expected, actual: 'unavailable', ok: false, detail: `Cannot create replay worktree: ${add.error ?? add.stderr.trim() ?? `git worktree exited with ${add.exitCode}`}`.slice(0, 1000) })
          continue
        }
        const timeout = AbortSignal.timeout(gate.timeoutSeconds * 1000)
        const combined = signal ? AbortSignal.any([this.host.lifetime, signal, timeout]) : AbortSignal.any([this.host.lifetime, timeout])
        const started = this.now()
        const result = await captureAsWorker(this.host.subprocess, ['sh', '-c', gate.command], worktree, combined, undefined,
          { stdout: 1 << 20, stderr: 1 << 18 })
        const durationMs = this.now() - started
        const unavailable = result.exitCode === null || timeout.aborted || result.error !== undefined
        const actual: ReplayCaseResult['actual'] = unavailable ? 'unavailable' : result.exitCode === 0 ? 'pass' : 'fail'
        const detail = unavailable
          ? (timeout.aborted ? `Timed out after ${gate.timeoutSeconds}s.` : result.error ?? result.stderr.trim() ?? 'Gate command did not finish.')
          : (actual === 'pass' ? 'Gate exited 0.' : `Gate exited ${result.exitCode}.`)
        results.push({ caseId, title: item.title, expected, actual, ok: !unavailable && actual === expected,
          detail: detail.slice(0, 1000), durationMs, exitCode: result.exitCode })
      } catch (error) {
        results.push({ caseId, title: item.title, expected, actual: 'unavailable', ok: false, detail: (error instanceof Error ? error.message : String(error)).slice(0, 1000) })
      } finally {
        if (worktree) {
          try { await captureAsWorker(this.host.subprocess, ['git', '-C', snapshot.directory, 'worktree', 'remove', '--force', worktree], snapshot.directory,
            this.host.lifetime, undefined, { stdout: 1 << 15, stderr: 1 << 15 }) } catch { /* Best-effort cleanup; the directory is removed below. */ }
          await rm(worktree, { recursive: true, force: true }).catch(() => {})
        }
      }
    }
    const failed = results.filter(result => !result.ok)
    const passed = results.length > 0 && failed.length === 0
    candidate.replay = {
      status: passed ? 'passed' : 'failed', at, results,
      summary: passed ? `${results.length}/${results.length} replay cases matched expected outcomes.`
        : `${results.length - failed.length}/${results.length} replay cases matched expected outcomes; ${failed.length} did not.`,
    }
    candidate.status = passed ? 'replay_passed' : 'replay_failed'
    candidate.updatedAt = at
    this.saveCandidate(candidate)
    return candidate
  }

  /** A person approves a candidate, creating a new immutable pack revision. Gate candidates require passed replay. */
  approveCandidate(id: string, by = 'operator', note?: string): { candidate: EnvironmentCandidate; pack: EnvironmentPackRevision } {
    const candidate = this.candidate(id)
    if (!candidate) throw new EnvironmentError(`Unknown candidate: ${id}`)
    if (candidate.status === 'approved' || candidate.status === 'rejected' || candidate.decision) throw new EnvironmentError('Candidate is already decided')
    if (!by.trim()) throw new EnvironmentError('An approver is required')
    if (candidate.proposal.kind === 'gate' && candidate.replay.status !== 'passed') {
      throw new EnvironmentError('Gate candidates require a passed replay before approval')
    }
    this.validateProposal(candidate.proposal)
    const active = this.active()
    const at = iso(this.now())
    const revision: EnvironmentPackRevision = candidate.proposal.kind === 'rule'
      ? { revision: active.revision + 1, createdAt: at, source: 'candidate', parentRevision: active.revision, candidateId: candidate.id,
          ...(note ? { note } : {}), rules: [...active.rules, candidate.proposal.rule], gates: [...active.gates] }
      : { revision: active.revision + 1, createdAt: at, source: 'candidate', parentRevision: active.revision, candidateId: candidate.id,
          ...(note ? { note } : {}), rules: [...active.rules], gates: [...active.gates, candidate.proposal.gate] }
    candidate.status = 'approved'; candidate.updatedAt = at; candidate.appliedRevision = revision.revision
    candidate.decision = { action: 'approved', by, at, ...(note ? { note } : {}) }
    this.store.atomic(() => {
      this.store.set(KV.environment.packVersion(revision.revision), revision)
      this.store.set(KV.environment.packRevision, revision.revision)
      this.saveCandidate(candidate)
    })
    return { candidate, pack: revision }
  }

  rejectCandidate(id: string, by = 'operator', note?: string): EnvironmentCandidate {
    const candidate = this.candidate(id)
    if (!candidate) throw new EnvironmentError(`Unknown candidate: ${id}`)
    if (candidate.decision) throw new EnvironmentError('Candidate is already decided')
    if (!by.trim()) throw new EnvironmentError('A reviewer is required')
    candidate.status = 'rejected'
    candidate.updatedAt = iso(this.now())
    candidate.decision = { action: 'rejected', by, at: candidate.updatedAt, ...(note ? { note } : {}) }
    this.saveCandidate(candidate)
    return candidate
  }

  /** Roll the active rules/gates back to an earlier revision by publishing a new immutable revision that copies it. */
  rollback(targetRevision: number, by = 'operator', note?: string): EnvironmentPackRevision {
    const target = this.store.get(KV.environment.packVersion(targetRevision))
    if (!target) throw new EnvironmentError(`Unknown pack revision: ${targetRevision}`)
    if (!by.trim()) throw new EnvironmentError('An approver is required')
    const active = this.active()
    if (targetRevision === active.revision) throw new EnvironmentError('That pack revision is already active')
    const revision: EnvironmentPackRevision = {
      revision: active.revision + 1, createdAt: iso(this.now()), source: 'rollback', parentRevision: active.revision,
      rollbackOf: targetRevision, ...(note ? { note } : {}), rules: [...target.rules], gates: [...target.gates],
    }
    this.store.atomic(() => {
      this.store.set(KV.environment.packVersion(revision.revision), revision)
      this.store.set(KV.environment.packRevision, revision.revision)
    })
    return revision
  }

  // ------------------------------------------------------------------------------------------------------------------------
  // Acceptance verification
  // ------------------------------------------------------------------------------------------------------------------------

  /** True when this Assignment still owns the open Ticket, so evidence may be recorded for it. */
  private current(ticketId: string, assignmentId: string): Ticket | undefined {
    const ticket = this.store.tickets.get(ticketId)
    const latest = ticket?.assignments.at(-1)
    return ticket && ticket.ended === undefined && latest?.id === assignmentId && latest.state === 'running' ? ticket : undefined
  }

  /**
   * Verify a Worker's `ready` claim before the host accepts it. Never trusts the claim: runs git preflight and every
   * effective gate, records evidence and a case, and returns the evidence so the caller decides whether to report ready.
   */
  async verifyReady(claim: ReadyClaim, signal?: AbortSignal): Promise<AcceptanceEvidence> {
    const started = this.now()
    const startedAt = iso(started)
    const config = this.store.settings().executor.acceptance
    const gates = this.effectiveGates()
    const ticket = this.store.tickets.get(claim.ticketId)
    const base = {
      id: key('acceptance', claim.ticketId, claim.assignmentId, claim.summary, startedAt),
      ticketId: claim.ticketId, assignmentId: claim.assignmentId, createdAt: startedAt, startedAt,
      ...(claim.pullRequest ? { pullRequest: claim.pullRequest } : {}),
    }
    const finish = (fields: Pick<AcceptanceEvidence, 'status' | 'gates'> & Partial<Pick<AcceptanceEvidence, 'reason' | 'commit' | 'branch' | 'dirty' | 'message'>>): AcceptanceEvidence => {
      const record: AcceptanceEvidence = { ...base, ...fields, finishedAt: iso(this.now()) }
      this.recordAcceptance(record, ticket)
      return record
    }
    if (!ticket?.execution?.directory) {
      return finish({ status: 'rejected', reason: 'not-git', gates: [], message: 'The Ticket has no execution directory to verify.' })
    }
    if (!gates.length) {
      if (config.requireGates) return finish({ status: 'rejected', reason: 'gates-required', gates: [],
        message: 'Acceptance gates are required, but neither operator baseline gates nor the approved environment pack defines one.' })
      return finish({ status: 'unverified', reason: 'no-gates', gates: [],
        message: 'No acceptance gates are configured; this ready claim is recorded as unverified.' })
    }
    // Check ownership before spending time on gates, and abort any running gate if the Ticket is stopped or replaced.
    if (!this.current(claim.ticketId, claim.assignmentId)) {
      return finish({ status: 'rejected', reason: 'superseded', gates: [], message: 'The Ticket or Assignment changed before acceptance verification.' })
    }
    const env = this.host.environment?.(ticket)
    const dir = ticket.execution.directory
    const outer = signal ? AbortSignal.any([this.host.lifetime, signal]) : this.host.lifetime
    const git = (args: string[], abort: AbortSignal): Promise<CapturedCommand> => captureAsWorker(this.host.subprocess, ['git', '-C', dir, ...args], dir, abort, env,
      { stdout: 1 << 16, stderr: 1 << 16 })
    const headResult = await git(['rev-parse', 'HEAD'], outer)
    if (headResult.exitCode !== 0) {
      return finish({ status: 'rejected', reason: 'not-git', gates: [],
        message: `Acceptance requires a git worktree with a committed revision: ${(headResult.error ?? headResult.stderr).trim().slice(0, 1000)}` })
    }
    const head = headResult.stdout.trim()
    const branchResult = await git(['rev-parse', '--abbrev-ref', 'HEAD'], outer)
    const branch = branchResult.exitCode === 0 ? branchResult.stdout.trim() : undefined
    const statusResult = await git(['status', '--porcelain', '--untracked-files=normal'], outer)
    if (statusResult.exitCode !== 0) {
      return finish({ status: 'rejected', reason: 'not-git', commit: head, ...(branch ? { branch } : {}), gates: [],
        message: `Acceptance could not inspect the worktree status: ${(statusResult.error ?? statusResult.stderr).trim().slice(0, 1000)}` })
    }
    const dirty = statusResult.stdout.split('\n').map(line => line.trim()).filter(Boolean)
    if (dirty.length) {
      return finish({ status: 'rejected', reason: 'dirty-worktree', commit: head, ...(branch ? { branch } : {}), dirty, gates: [],
        message: `Acceptance requires a clean committed worktree; ${dirty.length} uncommitted change(s) remain. Commit the work, then report ready again.` })
    }
    if (!this.current(claim.ticketId, claim.assignmentId)) {
      return finish({ status: 'rejected', reason: 'superseded', commit: head, ...(branch ? { branch } : {}), gates: [],
        message: 'The Ticket or Assignment changed before acceptance verification.' })
    }
    const evidence: GateEvidence[] = []
    let failure: AcceptanceReason | undefined
    let failureMessage: string | undefined
    for (const gate of gates) {
      if (outer.aborted) throw new DOMException('Acceptance verification was cancelled', 'AbortError')
      const gateStarted = this.now()
      const timeout = AbortSignal.timeout(gate.timeoutSeconds * 1000)
      const gateSignal = AbortSignal.any([outer, timeout])
      let result: CapturedCommand
      try {
        result = await captureAsWorker(this.host.subprocess, ['sh', '-c', gate.command], dir, gateSignal, env, { stdout: 1 << 20, stderr: 1 << 18 })
      } catch (error) {
        result = { exitCode: null, stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (outer.aborted) throw new DOMException('Acceptance verification was cancelled', 'AbortError')
      const timedOut = timeout.aborted
      const marker = parseGateResult(result.stdout)
      const skipped = !timedOut && result.error === undefined && result.exitCode === 0 && marker?.status === 'skipped'
      const status: GateEvidence['status'] = timedOut ? 'timed_out' : result.error !== undefined ? 'error' : result.exitCode === 0 ? (skipped ? 'skipped' : 'passed') : 'failed'
      const skipReason = skipped ? (typeof marker?.reason === 'string' && marker.reason.trim() ? marker.reason.trim() : 'Not applicable to this change set') : undefined
      const stdout = tail(result.stdout), stderr = tail(result.stderr)
      const finishedAt = iso(this.now())
      evidence.push({
        gateId: gate.id, name: gate.name, command: gate.command, status, exitCode: result.exitCode,
        startedAt: iso(gateStarted), finishedAt, durationMs: Math.max(0, this.now() - gateStarted),
        ...(skipReason ? { skipReason } : {}),
        stdoutTail: stdout.text, stderrTail: stderr.text, stdoutTruncated: stdout.truncated || result.stdoutTruncated,
        stderrTruncated: stderr.truncated || result.stderrTruncated,
        ...(result.error ? { message: result.error } : {}), ...(timedOut ? { message: `Timed out after ${gate.timeoutSeconds}s.` } : {}),
      })
      if (status !== 'passed' && status !== 'skipped') {
        failure = status === 'error' ? 'gate-error' : 'gates-failed'
        failureMessage = `Acceptance gate "${gate.name}" ${status === 'timed_out' ? `timed out after ${gate.timeoutSeconds}s` : status === 'error' ? `could not run: ${result.error}` : `exited with ${result.exitCode}`}. Fix the failure and report ready again; ready was not recorded.`
        break
      }
    }
    if (failure) {
      return finish({ status: 'rejected', reason: failure, commit: head, ...(branch ? { branch } : {}), gates: evidence, message: failureMessage ?? 'Acceptance gate failed.' })
    }
    if (!this.current(claim.ticketId, claim.assignmentId)) {
      return finish({ status: 'rejected', reason: 'superseded', commit: head, ...(branch ? { branch } : {}), gates: evidence,
        message: 'The Ticket or Assignment changed while acceptance verification ran.' })
    }
    const after = await git(['rev-parse', 'HEAD'], outer)
    if (after.exitCode !== 0 || after.stdout.trim() !== head) {
      return finish({ status: 'rejected', reason: 'head-moved', commit: head, ...(branch ? { branch } : {}), gates: evidence,
        message: 'A gate changed the checked-out revision; acceptance evidence must describe one immutable commit. Restore the revision and report ready again.' })
    }
    const passedGates = evidence.filter(gate => gate.status === 'passed')
    const skippedGates = evidence.filter(gate => gate.status === 'skipped')
    const gateSummary = skippedGates.length === 0
      ? `${evidence.length} acceptance gate(s) passed (${evidence.map(gate => gate.name).join(', ')})`
      : `${passedGates.length} acceptance gate(s) passed${passedGates.length ? ` (${passedGates.map(gate => gate.name).join(', ')})` : ''}`
        + `; ${skippedGates.length} skipped (${skippedGates.map(gate => gate.name).join(', ')})`
    return finish({ status: 'verified', commit: head, ...(branch ? { branch } : {}), gates: evidence,
      message: `Verified by the host at commit ${head.slice(0, 12)}: ${gateSummary}.` })
  }
}
