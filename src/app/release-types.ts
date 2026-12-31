/** Types for post-merge desktop release acceptance records, host observations and automatic Computer Use Sessions. */
import type { HealthEntry } from '../infra/health.ts'
import type { Store } from './store.ts'

export interface ReleaseGitResult { exitCode: number | null; stdout: string; stderr: string; error?: string }
export type ReleaseGit = (args: string[]) => Promise<ReleaseGitResult>
export interface ReleaseSessionEvidence { verdict: 'pass' | 'fail'; summary: string; checks: string[]; failures: string[] }
export interface ReleaseSessionResult { evidence: ReleaseSessionEvidence; sessionId: string; cuaCalls: number }
export interface ReleaseSessionInput {
  head: string; base?: string; changedPaths: string[]; repository?: string
  stagingDir: string; resultPath: string; screenshotPath: string; root?: string; timeoutMs?: number; signal?: AbortSignal
}
export type ReleaseSessionRunner = (input: ReleaseSessionInput) => Promise<ReleaseSessionResult>
export type ReleaseAcceptanceTrigger = 'deploy' | 'merge' | 'nightly' | 'manual'

export interface ReleaseAcceptanceRecord {
  id: string
  head: string
  base?: string
  changedPaths: string[]
  status: 'passed' | 'failed' | 'skipped'
  required: boolean
  reason?: string
  error?: string
  at: string
  trigger: ReleaseAcceptanceTrigger
  sessionId?: string
  cuaCalls?: number
  runner?: 'cua'
  markers?: string[]
  environmentPack?: string
  evidencePath?: string
  screenshot?: string
  screenshotFormat?: string
  summary?: string
}
export interface DeployedReleaseState {
  commit: string
  branch?: string
  mainSha?: string
  mergedIntoMain: boolean
  at: string
  error?: string
}
export interface AcceptedRelease { commit: string; acceptanceId: string; at: string }
export interface PendingRelease { prNumber: number; mergedHead: string; mainSha: string; at: string }

export interface DeployedCheckout {
  ok: boolean
  head?: string
  branch?: string
  mainSha?: string
  mergedIntoMain: boolean
  error?: string
}

export interface ReleaseAcceptanceHost {
  readonly store: Store
  readonly root: string
  readonly stateDir: string
  readonly repository?: string
  readonly planPath?: string
  readonly stagingRoot?: string
  readonly git: ReleaseGit
  runSession: ReleaseSessionRunner
  readonly relay?: (id: string, text: string) => void
  readonly health?: Pick<HealthEntry, 'set'>
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}
