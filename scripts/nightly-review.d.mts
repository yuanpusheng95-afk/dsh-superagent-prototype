export const DEFAULT_NIGHTLY_CUTOVER: string
export function buildNightlyReport(input: {
  repo: string; since: string; until: string; cutover?: string
  merged: { number: number; title?: string; merged_at?: string | null; head?: { sha?: string }; files?: { filename: string }[] }[]
  reviews: { prNumber?: number; verdict?: string; summary?: string; createdAt?: string }[]
  acceptances: { pullRequest?: { number?: number }; ticketId?: string; status?: string; commit?: string; reason?: string; message?: string; gates?: { gateId?: string }[] }[]
  testers?: { ticketId?: string; head?: string; verdict?: string; summary?: string; failures?: string[] }[]
}): { markdown: string; merged: number; signals: string[] }
