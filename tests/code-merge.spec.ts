import { describe, expect, it } from 'vitest'
import { reviewerDecision } from '../scripts/code-merge.mjs'

const reviewer = 'reviewer'
const head = 'head-commit'
const review = (state: string, commit: string, submittedAt: string, login = reviewer) =>
  ({ user: { login }, state, commit_id: commit, submitted_at: submittedAt })

describe('reviewerDecision', () => {
  it('accepts an APPROVED review at the exact head', () => {
    expect(reviewerDecision([review('APPROVED', head, '2026-12-22T08:00:00Z')], reviewer, head)).toBe('approved')
  })

  it('rejects a stale APPROVED review at an older commit', () => {
    expect(reviewerDecision([review('APPROVED', 'older-commit', '2026-12-22T08:00:00Z')], reviewer, head)).toBe('missing')
  })

  it('lets a later REQUEST_CHANGES override an earlier approval', () => {
    const approval = review('APPROVED', head, '2026-12-22T08:00:00Z')
    const changesRequested = review('CHANGES_REQUESTED', head, '2026-12-22T08:05:00Z')
    expect(reviewerDecision([approval, changesRequested], reviewer, head)).toBe('changes-requested')
    expect(reviewerDecision([changesRequested, approval], reviewer, head)).toBe('changes-requested')
  })

  it('rejects a reviewer who never voted', () => {
    expect(reviewerDecision([], reviewer, head)).toBe('missing')
    expect(reviewerDecision([
      review('COMMENTED', head, '2026-12-22T08:00:00Z'),
      review('PENDING', head, '2026-12-22T08:01:00Z'),
      review('APPROVED', head, '2026-12-22T08:02:00Z', 'someone-else'),
    ], reviewer, head)).toBe('missing')
  })
})
