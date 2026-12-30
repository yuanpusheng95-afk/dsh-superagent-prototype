/** Standalone Cordis component for the Gitee Source watch loop. */
export const name = 'dsh-superagent-gitee-watch'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startGiteeSource?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => { if (disposed) cleanup(); else stop = cleanup },
      error => { ctx.logger.warn('dsh-superagent Gitee source component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'gitee: source')
}
