export interface PullRequestReview {
  user?: { login?: string } | null
  state?: string
  commit_id?: string | null
  submitted_at?: string | null
  body?: string | null
}
export function outstandingChangeRequests(reviews: PullRequestReview[]): PullRequestReview[]
export function mergeCommitIncludesHead(parents: readonly { sha?: string }[] | undefined, head: string): boolean
export function releaseTagFor(sha: string, mergedAt?: string | null): string
export function preMergeError(input: {
  state?: string
  draft?: boolean
  headSha?: string | null
  mergeable?: boolean | null
  mergeableState?: string | null
  reviews: PullRequestReview[]
  reviewedHead: string
  reviewApproved: boolean
  changedPaths?: readonly string[]
}): string | undefined
