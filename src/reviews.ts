/** Durable superagent review decisions, written in the orchestrator's own session and shown in the ticket dossier. */
import { z } from 'zod'
import { key } from './core/index.ts'
import type { Store } from './app/store.ts'
import { KV } from './kv.ts'

export const ReviewFindingSchema = z.object({
  path: z.string().trim().min(1).max(300).optional(),
  line: z.number().int().positive().optional(),
  message: z.string().trim().min(1).max(2000),
}).strict()
export const SuperagentReviewSchema = z.object({
  id: z.string().min(1),
  ticketId: z.string().min(1),
  prNumber: z.number().int().positive(),
  head: z.string().regex(/^[0-9a-f]{40}$/),
  verdict: z.enum(['approve', 'request_changes']),
  summary: z.string().trim().min(1).max(4000),
  findings: z.array(ReviewFindingSchema).max(30).default([]),
  reviewer: z.literal('superagent'),
  sessionId: z.string().min(1),
  hostAcceptanceId: z.string().min(1),
  createdAt: z.string(),
  mergedSha: z.string().min(1).optional(),
}).strict()
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>
export type SuperagentReview = z.infer<typeof SuperagentReviewSchema>

export function newReview(input: Omit<SuperagentReview, 'id' | 'reviewer' | 'createdAt' | 'findings'> & { findings?: ReviewFinding[]; createdAt?: string }): SuperagentReview {
  const createdAt = input.createdAt ?? new Date().toISOString()
  return SuperagentReviewSchema.parse({ ...input, findings: input.findings ?? [], reviewer: 'superagent', createdAt,
    id: key('review', input.ticketId, input.head, createdAt) })
}
export function reviewsForTicket(store: Pick<Store, 'get'>, ticketId: string): SuperagentReview[] {
  return store.get(KV.reviews.ticket(ticketId)) ?? []
}
export function appendReview(store: Pick<Store, 'get' | 'set' | 'atomic'>, review: SuperagentReview): void {
  const history = reviewsForTicket(store, review.ticketId)
  store.atomic(() => store.set(KV.reviews.ticket(review.ticketId), [...history, review]))
}
export function updateReview(store: Pick<Store, 'get' | 'set' | 'atomic'>, review: SuperagentReview): void {
  const history = reviewsForTicket(store, review.ticketId).map(item => item.id === review.id ? review : item)
  store.atomic(() => store.set(KV.reviews.ticket(review.ticketId), history))
}
/** The latest review recorded for this ticket/head pair, if any. */
export function latestReviewForHead(history: readonly SuperagentReview[], head: string): SuperagentReview | undefined {
  return history.filter(item => item.head === head).at(-1)
}
