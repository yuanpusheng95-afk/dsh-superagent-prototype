/** Standalone Cordis component enabling the orchestrator_review review approval tool for the shared superagent Runtime. */
export const name = 'dsh-superagent-review'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => ctx.orchestrator.startReviewTool?.() ?? (() => {}), 'review: governance tool')
}
