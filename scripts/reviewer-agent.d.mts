export type Verdict = 'APPROVE' | 'REQUEST_CHANGES'
export function parseVerdict(text: unknown): Verdict | undefined
export function reviewBrief(input: {
  repo: string
  pr: { number: number; title: string; body?: string | null; user?: { login?: string }; base?: { ref?: string }; head?: { sha?: string }; additions?: number; deletions?: number }
  issues: { number: number; title: string; state: string; body?: string | null; user?: { login?: string } }[]
  files: { filename: string; status: string; additions: number; deletions: number; patch?: string }[]
}): string
