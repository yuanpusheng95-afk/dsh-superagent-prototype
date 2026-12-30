/** Standalone Cordis component for the GitLab Source watch loop. */
export const name = 'dsh-superagent-gitlab-watch'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startGitlabSource?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => { if (disposed) cleanup(); else stop = cleanup },
      error => { ctx.logger.warn('dsh-superagent GitLab source component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'gitlab: source')
}
