/** Schemas and records of the Coding Environment Pack: executable gates, acceptance evidence, cases, and governed candidates. */
import { z } from 'zod'

const Identifier = (label: string) => z.string().trim().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/, `${label} must be lowercase letters, digits and hyphens, starting with a letter`)

/** One operator-configured or approved executable acceptance gate. */
export const GateDefinitionSchema = z.object({
  id: Identifier('Gate id'),
  name: z.string().trim().min(1).max(120),
  command: z.string().trim().min(1).max(2000),
  timeoutSeconds: z.number().int().min(1).max(1800).default(300),
}).strict()
export type GateDefinition = z.infer<typeof GateDefinitionSchema>

/** Executor-level acceptance switch and operator baseline gates. Approved pack gates are added to these. */
export const AcceptanceConfigSchema = z.object({
  requireGates: z.boolean().default(false),
  gates: z.array(GateDefinitionSchema).max(32).default([]),
}).strict().superRefine((value, context) => {
  const seen = new Set<string>()
  for (const [index, gate] of value.gates.entries()) {
    if (seen.has(gate.id)) context.addIssue({ code: 'custom', path: ['gates', index, 'id'], message: `Duplicate gate id: ${gate.id}` })
    seen.add(gate.id)
  }
})
export type AcceptanceConfig = z.infer<typeof AcceptanceConfigSchema>

/** A versioned natural-language engineering constraint approved for Worker prompts. */
export const EnvironmentRuleSchema = z.object({
  id: Identifier('Rule id'),
  title: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(2000),
  enabled: z.boolean().default(true),
}).strict()
export type EnvironmentRule = z.infer<typeof EnvironmentRuleSchema>

export type PackRevisionSource = 'baseline' | 'candidate' | 'rollback'
export interface EnvironmentPackRevision {
  revision: number
  createdAt: string
  source: PackRevisionSource
  parentRevision?: number
  candidateId?: string
  rollbackOf?: number
  note?: string
  rules: EnvironmentRule[]
  gates: GateDefinition[]
}

export const EnvironmentProposalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rule'), rule: EnvironmentRuleSchema }).strict(),
  z.object({ kind: z.literal('gate'), gate: GateDefinitionSchema }).strict(),
])
export type EnvironmentProposal = z.infer<typeof EnvironmentProposalSchema>

export type ReplayStatus = 'not_run' | 'passed' | 'failed' | 'manual'
export interface ReplayCaseResult {
  caseId: string
  title: string
  expected: 'pass' | 'fail'
  actual: 'pass' | 'fail' | 'unavailable'
  ok: boolean
  detail: string
  durationMs?: number
  exitCode?: number | null
}

export interface ReplayReport {
  status: ReplayStatus
  at?: string
  summary: string
  results: ReplayCaseResult[]
}

export type CandidateStatus = 'proposed' | 'replay_passed' | 'replay_failed' | 'approved' | 'rejected'
export interface EnvironmentCandidate {
  id: string
  createdAt: string
  updatedAt: string
  title: string
  rationale: string
  proposal: EnvironmentProposal
  caseIds: string[]
  status: CandidateStatus
  replay: ReplayReport
  decision?: { action: 'approved' | 'rejected'; by: string; note?: string; at: string }
  appliedRevision?: number
}

export type EnvironmentCaseKind = 'gate_rejected' | 'gate_verified' | 'human_rework' | 'human_accepted'
export interface EnvironmentCaseSnapshot {
  /** Existing workspace used as the repository entry for creating a clean replay worktree. */
  directory: string
  /** Exact commit whose working tree was verified. */
  commit: string
  branch?: string
}
export interface EnvironmentCase {
  id: string
  createdAt: string
  kind: EnvironmentCaseKind
  title: string
  summary: string
  reason?: string
  tags: string[]
  ticketId?: string
  acceptanceId?: string
  snapshot?: EnvironmentCaseSnapshot
}

export type GateStatus = 'passed' | 'failed' | 'timed_out' | 'error' | 'skipped'
export interface GateEvidence {
  gateId: string
  name: string
  command: string
  status: GateStatus
  exitCode: number | null
  startedAt: string
  finishedAt: string
  durationMs: number
  /** Present when the gate command explicitly reported that it did not apply to this change set. */
  skipReason?: string
  stdoutTail: string
  stderrTail: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
  message?: string
}

export type AcceptanceReason = 'gates-failed' | 'gates-required' | 'no-gates' | 'dirty-worktree' | 'not-git' | 'head-moved' | 'gate-error' | 'superseded'
export interface AcceptanceEvidence {
  id: string
  ticketId: string
  assignmentId: string
  createdAt: string
  startedAt: string
  finishedAt: string
  status: 'verified' | 'rejected' | 'unverified'
  reason?: AcceptanceReason
  commit?: string
  branch?: string
  dirty?: string[]
  pullRequest?: { number: number; url: string }
  gates: GateEvidence[]
  message?: string
}
