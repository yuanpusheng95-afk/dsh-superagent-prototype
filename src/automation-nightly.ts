/** Cordis component for the Nightly scheduler, kept separate from the main Runtime entry. */
import type { Context } from '@deepseek-ai/cordis'

export const name = 'dsh-superagent-nightly'
export const inject = ['orchestrator']

export function apply(ctx: Context): void {
  ctx.effect(() => {
    let stop: (() => void) | undefined
    let disposed = false
    const start = ctx.orchestrator.startNightly?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => {
      if (disposed) cleanup(); else stop = cleanup
    }, error => { ctx.logger.warn('dsh-superagent nightly component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'nightly: scheduler')
}
