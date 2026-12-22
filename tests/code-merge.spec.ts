import { describe, expect, it } from 'vitest'
import { mergeCommitIncludesHead, outstandingChangeRequests, preMergeError, reviewerDecision } from '../scripts/code-merge.mjs'

const reviewer = 'reviewer'
const head = 'head-commit'
const review = (state: string, commit: string, submittedAt: string, login = reviewer, body = commit === head && state === 'APPROVED' ? `reviewed head \`${head}\`` : '') =>
  ({ user: { login }, state, commit_id: commit, submitted_at: submittedAt, body })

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

  it('rejects an old approval whose body names a different reviewed head after a force-push', () => {
    // GitHub can present a review commit_id against the current head after a force-push; the reviewer body pins the reviewed SHA.
    expect(reviewerDecision([review('APPROVED', head, '2026-12-22T08:00:00Z', reviewer, 'reviewed head `older-commit`')], reviewer, head)).toBe('missing')
    expect(reviewerDecision([review('APPROVED', head, '2026-12-22T08:00:00Z', reviewer, '')], reviewer, head)).toBe('missing')
  })

  it('requires the merge commit to have the reviewed head as a parent', () => {
    expect(mergeCommitIncludesHead([{ sha: 'main-commit' }, { sha: head }], head)).toBe(true)
    expect(mergeCommitIncludesHead([{ sha: 'main-commit' }, { sha: 'other-head' }], head)).toBe(false)
    expect(mergeCommitIncludesHead([], head)).toBe(false)
    expect(mergeCommitIncludesHead(undefined, head)).toBe(false)
  })

  it('fails closed if anything in the evidence chain changes while the gate is running', () => {
    const approval = review('APPROVED', head, '2026-12-22T08:00:00Z')
    const safe = { state: 'open', draft: false, headSha: head, mergeable: true, mergeableState: 'clean', reviews: [approval], reviewer, reviewedHead: head }
    expect(preMergeError(safe)).toBeUndefined()
    expect(preMergeError({ ...safe, headSha: 'new-unreviewed-head' })).toContain('head changed')
    expect(preMergeError({ ...safe, state: 'closed' })).toContain('no longer open')
    expect(preMergeError({ ...safe, mergeable: false, mergeableState: 'dirty' })).toContain('not cleanly mergeable')
    expect(preMergeError({ ...safe, reviews: [approval, review('CHANGES_REQUESTED', head, '2026-12-22T08:05:00Z')] })).toContain('CHANGES_REQUESTED')
    expect(preMergeError({ ...safe, reviews: [review('APPROVED', head, '2026-12-22T08:00:00Z', reviewer, 'reviewed head `old`')] })).toContain('no valid')
  })

  it('allows a resubmission after REQUEST_CHANGES: only the latest substantive review of each person governs', () => {
    const oldHead = 'old-head'
    const newHead = 'new-head'
    const oldRequest = review('CHANGES_REQUESTED', oldHead, '2026-12-22T08:00:00Z')
    const newApproval = review('APPROVED', newHead, '2026-12-22T08:10:00Z', reviewer, `reviewed head \`${newHead}\``)
    const timeline = [oldRequest, newApproval]
    expect(outstandingChangeRequests(timeline)).toEqual([])
    expect(reviewerDecision(timeline, reviewer, newHead)).toBe('approved')
    expect(preMergeError({ state: 'open', draft: false, headSha: newHead, mergeable: true, mergeableState: 'clean',
      reviews: timeline, reviewer, reviewedHead: newHead })).toBeUndefined()
    // Another reviewer's latest outstanding request still blocks.
    const otherRequest = review('CHANGES_REQUESTED', newHead, '2026-12-22T08:12:00Z', 'human-reviewer')
    expect(outstandingChangeRequests([...timeline, otherRequest])).toHaveLength(1)
    expect(preMergeError({ state: 'open', draft: false, headSha: newHead, mergeable: true, mergeableState: 'clean',
      reviews: [...timeline, otherRequest], reviewer, reviewedHead: newHead })).toContain('CHANGES_REQUESTED')
  })
})
