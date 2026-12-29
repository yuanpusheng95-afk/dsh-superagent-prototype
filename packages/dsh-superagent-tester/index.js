/** Standalone Cordis component enabling the independent acceptance tester. */
export const name = 'dsh-superagent-tester'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => ctx.orchestrator.startTester?.() ?? (() => {}), 'tester: independent acceptance')
}
