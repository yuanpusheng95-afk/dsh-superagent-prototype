import { expect, it } from 'vitest'
import { latestReviewForHead, newReview } from '../src/reviews.ts'

const head = 'a89a5ff51b7d673ebe3f9a22d1b0c68eaab9f47c'
const base = { ticketId: 'ticket-1', prNumber: 13, head, verdict: 'request_changes' as const, summary: 'Tests are missing for the new guard.',
  findings: [{ path: 'src/app/tools/main.ts', line: 12, message: 'Add a regression test.' }], sessionId: 'orchestrator-main', hostAcceptanceId: 'accept-1' }

it('records a superagent review bound to its ticket, PR, reviewed head and host acceptance', () => {
  const review = newReview(base)
  expect(review).toMatchObject({ reviewer: 'superagent', verdict: 'request_changes', head, ticketId: 'ticket-1', prNumber: 13, hostAcceptanceId: 'accept-1' })
  expect(review.id).toMatch(/^[0-9a-f]{32}$/)
  expect(() => newReview({ ...base, head: 'not-a-sha' } as never)).toThrow()
})

it('takes the latest review for the exact head, allowing a later approval after requested changes', () => {
  const first = newReview({ ...base, createdAt: '2026-12-22T10:00:00.000Z' })
  const approved = newReview({ ...base, verdict: 'approve', summary: 'Tests now cover the guard.', findings: [], createdAt: '2026-12-22T10:05:00.000Z' })
  expect(latestReviewForHead([first, approved], head)?.verdict).toBe('approve')
  expect(latestReviewForHead([approved, first], head)?.verdict).toBe('request_changes')
  expect(latestReviewForHead([first, approved], 'other-head')).toBeUndefined()
})
