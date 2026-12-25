/** Standalone Cordis component for the DSH superagent Nightly scheduler. */
export const name = 'dsh-superagent-nightly'
export const inject = ['orchestrator']

export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startNightly?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => {
      if (disposed) cleanup()
      else stop = cleanup
    }, error => { ctx.logger.warn('dsh-superagent nightly component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'nightly: scheduler')
}
