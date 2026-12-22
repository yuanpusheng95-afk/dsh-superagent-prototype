export interface PullRequestReview {
  user?: { login?: string } | null
  state?: string
  commit_id?: string | null
  submitted_at?: string | null
  body?: string | null
}
export type ReviewerDecision = 'approved' | 'changes-requested' | 'missing'
export function reviewerDecision(reviews: PullRequestReview[], reviewer: string, head: string): ReviewerDecision
