/** Standalone Cordis component for the GitHub Source watch loop. */
export const name = 'dsh-superagent-github-watch'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startGithubSource?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => { if (disposed) cleanup(); else stop = cleanup },
      error => { ctx.logger.warn('dsh-superagent GitHub source component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'github: source')
}
