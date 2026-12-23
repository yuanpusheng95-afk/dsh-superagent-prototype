export const LIVE_SMOKE_LABEL: string
export function liveSmokeIssue(input: { stamp: string; agent?: string; repo: string }): { title: string; body: string; labels: string[]; marker: string; assignee?: string; repo: string }
export function findLinkedPr(events: { event?: string; source?: { issue?: { number?: number; pull_request?: unknown } } }[], pulls: { number: number; user?: { login?: string }; created_at: string; body?: string | null; title?: string | null }[], issueNumber: number, agent: string, since: string): { number: number; user?: { login?: string }; created_at: string; body?: string | null; title?: string | null } | null
export function liveSmokeOptions(argv?: string[], env?: Record<string, string | undefined>): {
  repo: string; agent: string; db: string; timeoutSeconds: number; pollSeconds: number; stamp: string; existingIssue?: number; dryRun: boolean; out: string; titlePrefix: string
}
export function runLiveSmoke(options: ReturnType<typeof liveSmokeOptions>, client?: { api?: (method: string, path: string, body?: unknown) => Promise<{ data: any }>; now?: () => number; pause?: (ms: number) => Promise<void> }): Promise<Record<string, unknown>>
