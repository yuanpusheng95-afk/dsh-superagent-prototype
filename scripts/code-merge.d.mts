export interface PullRequestReview {
  user?: { login?: string } | null
  state?: string
  commit_id?: string | null
  submitted_at?: string | null
  body?: string | null
}
export type ReviewerDecision = 'approved' | 'changes-requested' | 'missing'
export function reviewerDecision(reviews: PullRequestReview[], reviewer: string, head: string): ReviewerDecision
export function outstandingChangeRequests(reviews: PullRequestReview[]): PullRequestReview[]
export function mergeCommitIncludesHead(parents: readonly { sha?: string }[] | undefined, head: string): boolean
export function preMergeError(input: {
  state?: string
  draft?: boolean
  headSha?: string | null
  mergeable?: boolean | null
  mergeableState?: string | null
  reviews: PullRequestReview[]
  reviewer: string
  reviewedHead: string
}): string | undefined
