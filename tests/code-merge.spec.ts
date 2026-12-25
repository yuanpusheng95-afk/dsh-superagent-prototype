import { describe, expect, it } from 'vitest'
import * as codeMergeModule from '../scripts/code-merge.mjs'
import { mergeCommitIncludesHead, outstandingChangeRequests, preMergeError, releaseTagFor } from '../scripts/code-merge.mjs'

// Accessed through the module namespace so the base code (without the export) fails these tests as real assertions,
// not as a static import error that red-check would reject.
const approvalMirrorLogin = (codeMergeModule as unknown as {
  approvalMirrorLogin?: (input: { prAuthor?: string; owner: string; agent?: string }) => string | undefined
}).approvalMirrorLogin

const reviewer = 'human-reviewer'
const head = 'a89a5ff51b7d673ebe3f9a22d1b0c68eaab9f47c'
const review = (state: string, commit: string, submittedAt: string, login = reviewer) =>
  ({ user: { login }, state, commit_id: commit, submitted_at: submittedAt, body: '' })
const safe = { state: 'open', draft: false, headSha: head, mergeable: true, mergeableState: 'clean', reviews: [], reviewedHead: head, reviewApproved: true }

describe('mechanical merge evidence guard', () => {
  it('requires the merge commit to have the reviewed head as a parent', () => {
    expect(mergeCommitIncludesHead([{ sha: 'main-commit' }, { sha: head }], head)).toBe(true)
    expect(mergeCommitIncludesHead([{ sha: 'main-commit' }, { sha: 'other-head' }], head)).toBe(false)
    expect(mergeCommitIncludesHead([], head)).toBe(false)
    expect(mergeCommitIncludesHead(undefined, head)).toBe(false)
  })

  it('builds a stable merge-scoped release tag for provenance', () => {
    expect(releaseTagFor('57024eb868720155fdcafa49452ac18602dd6a70', '2026-12-22T13:03:32Z')).toBe('dsh-20261222-57024eb8')
    expect(releaseTagFor('abcdef0123456789', null)).toBe('dsh-unknown-date-abcdef01')
  })

  it('refuses missing superagent approval, a moved head, closure, dirty mergeability, or outstanding change requests', () => {
    expect(preMergeError(safe)).toBeUndefined()
    expect(preMergeError({ ...safe, mergeableState: 'blocked' })).toBeUndefined()
    expect(preMergeError({ ...safe, reviewApproved: false })).toContain('no approved superagent review')
    expect(preMergeError({ ...safe, headSha: 'new-unreviewed-head' })).toContain('head changed')
    expect(preMergeError({ ...safe, state: 'closed' })).toContain('no longer open')
    expect(preMergeError({ ...safe, mergeable: false, mergeableState: 'dirty' })).toContain('not cleanly mergeable')
    expect(preMergeError({ ...safe, reviews: [review('CHANGES_REQUESTED', head, '2026-12-22T08:05:00Z')] })).toContain('CHANGES_REQUESTED')
  })

  it('allows resubmission after review: only the latest substantive review of each person governs', () => {
    const oldHead = 'old-head'
    const newHead = 'new-head'
    const oldRequest = review('CHANGES_REQUESTED', oldHead, '2026-12-22T08:00:00Z')
    const newApproval = review('APPROVED', newHead, '2026-12-22T08:10:00Z')
    const timeline = [oldRequest, newApproval]
    expect(outstandingChangeRequests(timeline)).toEqual([])
    // Another reviewer's latest outstanding request still blocks.
    const otherRequest = review('CHANGES_REQUESTED', newHead, '2026-12-22T08:12:00Z', 'second-reviewer')
    expect(outstandingChangeRequests([...timeline, otherRequest])).toHaveLength(1)
    expect(preMergeError({ ...safe, headSha: newHead, reviewedHead: newHead, reviews: [...timeline, otherRequest] })).toContain('CHANGES_REQUESTED')
  })
})

describe('mechanical merge approval mirror', () => {
  it('posts the owner mirror for a non-owner-authored PR', () => {
    expect(typeof approvalMirrorLogin).toBe('function')
    expect(approvalMirrorLogin?.({ prAuthor: 'yuanps', owner: 'owner', agent: 'yuanps' })).toBe('owner')
    expect(approvalMirrorLogin?.({ prAuthor: 'contributor', owner: 'owner', agent: 'yuanps' })).toBe('owner')
  })

  it('uses the agent account when the repository owner authored the PR so GitHub does not reject self-approval', () => {
    expect(typeof approvalMirrorLogin).toBe('function')
    expect(approvalMirrorLogin?.({ prAuthor: 'owner', owner: 'owner', agent: 'yuanps' })).toBe('yuanps')
  })

  it('refuses when only the owner-authored PR author account is available', () => {
    expect(typeof approvalMirrorLogin).toBe('function')
    expect(approvalMirrorLogin?.({ prAuthor: 'owner', owner: 'owner', agent: 'owner' })).toBeUndefined()
    expect(approvalMirrorLogin?.({ prAuthor: 'owner', owner: 'owner', agent: '' })).toBeUndefined()
    expect(approvalMirrorLogin?.({ prAuthor: 'owner', owner: 'owner' })).toBeUndefined()
  })
})

describe('mechanical merge test-scope guard', () => {
  it('refuses production src changes without a changed test file', () => {
    const refusal = preMergeError({ ...safe, changedPaths: ['src/app.ts'] })
    expect(refusal).toContain('production source')
    expect(refusal).toContain('test file')
    expect(preMergeError({ ...safe, changedPaths: ['src/views/panel.tsx', 'docs/011-copy-automerge-pilot.md'] })).toContain('src/views/panel.tsx')
  })

  it('allows production src changes accompanied by a test file change', () => {
    expect(preMergeError({ ...safe, changedPaths: ['src/app.ts', 'tests/app.spec.ts'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: ['src/views/panel.tsx', 'tests/panel.spec.tsx'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: ['src/app.ts', 'tests/app.test.ts'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: ['src/app.ts', 'tests/app.test.tsx'] })).toBeUndefined()
  })

  it('allows docs-only, tests-only, and scripts-only changes', () => {
    expect(preMergeError({ ...safe, changedPaths: ['docs/011-copy-automerge-pilot.md'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: ['tests/code-merge.spec.ts'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: ['scripts/code-merge.mjs'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: ['src/app.spec.ts'] })).toBeUndefined()
    expect(preMergeError({ ...safe, changedPaths: [] })).toBeUndefined()
  })

  it('keeps existing evidence refusals ahead of the test-scope check', () => {
    expect(preMergeError({ ...safe, changedPaths: ['src/app.ts'], reviewApproved: false })).toContain('no approved superagent review')
    expect(preMergeError({ ...safe, changedPaths: ['src/app.ts'], state: 'closed' })).toContain('no longer open')
  })
})
