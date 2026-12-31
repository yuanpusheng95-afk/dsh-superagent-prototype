/** Typed helpers exported by the post-merge desktop release acceptance operator command. */
export function defaultStateDb(): string
export function parseDesktopReleaseArgs(args: string[]): { workdir: string; head: string; stateDb: string }
export function readHostReleaseState(stateDb: string, head: string): {
  deployed?: { commit: string; mergedIntoMain: boolean; [key: string]: unknown }
  accepted?: { commit: string; acceptanceId?: string; at?: string }
  pending?: { mainSha: string; prNumber?: number; [key: string]: unknown }
  latest?: { status: string; required?: boolean; runner?: string; sessionId?: string; cuaCalls?: number; evidencePath?: string; screenshot?: string; reason?: string; error?: string }
  error?: string
}
export function releaseAcceptanceVerdict(
  state: ReturnType<typeof readHostReleaseState>,
  input: { head: string; mergedIntoMain: boolean },
): { ok: boolean; status: 'passed' | 'failed' | 'skipped'; error?: string; reason?: string; record?: NonNullable<ReturnType<typeof readHostReleaseState>['latest']> }
