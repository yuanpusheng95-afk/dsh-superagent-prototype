/** Standalone Cordis component enabling the orchestrator_merge_pr mechanical merge tool for the shared superagent Runtime. */
export const name = 'dsh-superagent-merge'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => ctx.orchestrator.startMergeTool?.() ?? (() => {}), 'merge: governance tool')
}
