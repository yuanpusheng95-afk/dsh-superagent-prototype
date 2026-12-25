/** Cordis component for the GitHub PR watcher loop, kept separate from the main Runtime entry. */
import type { Context } from '@deepseek-ai/cordis'

export const name = 'dsh-superagent-github-pr-watch'
export const inject = ['orchestrator']

export function apply(ctx: Context): void {
  ctx.effect(() => {
    let stop: (() => void) | undefined
    let disposed = false
    const start = ctx.orchestrator.startGithubPrWatcher?.() ?? Promise.resolve(() => {})
    void start.then(cleanup => {
      if (disposed) cleanup(); else stop = cleanup
    }, error => { ctx.logger.warn('dsh-superagent GitHub PR watcher component: %s', String(error)) })
    return () => { disposed = true; stop?.() }
  }, 'github PR watcher: loop')
}
