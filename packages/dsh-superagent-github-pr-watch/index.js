/** Standalone Cordis component for the DSH superagent GitHub PR watcher loop. */
export const name = 'dsh-superagent-github-pr-watch'
export const inject = ['orchestrator']

export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startGithubPrWatcher?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => {
      if (disposed) cleanup()
      else stop = cleanup
    }, error => { ctx.logger.warn('dsh-superagent GitHub PR watcher component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'github PR watcher: loop')
}
