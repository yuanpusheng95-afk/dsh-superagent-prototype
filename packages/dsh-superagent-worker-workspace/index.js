/** Standalone Cordis component for the DSH Workspace that groups Worker Sessions below the project Workspace. */
export const name = 'dsh-superagent-worker-workspace'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => {
    let stop
    let disposed = false
    const start = ctx.orchestrator.startWorkerWorkspace?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => { if (disposed) cleanup(); else stop = cleanup },
      error => { ctx.logger.warn('dsh-superagent Worker Workspace component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'worker: workspace')
}
