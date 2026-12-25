/** Standalone Cordis component for the optional Feishu Source watch loop. */
export const name = 'dsh-superagent-feishu-watch'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startFeishuSource?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => { if (disposed) cleanup(); else stop = cleanup },
      error => { ctx.logger.warn('dsh-superagent Feishu source component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'feishu: source')
}
