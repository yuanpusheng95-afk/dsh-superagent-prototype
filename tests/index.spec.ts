import { expect, it, vi } from 'vitest'
import { Config, type Machine } from '../src/deployment.ts'
import { apply } from '../src/index.ts'

// Stub Runtime to capture the resolved Machine settings and restart callback.
const runtimes = vi.hoisted(() => [] as { context: unknown; machine: Machine; restart: () => void; options?: { httpBasePath?: string; httpAliases?: string[]; projectOptions?: unknown[] }; sourcePeers?: unknown[] }[])
vi.mock('../src/app/runtime.ts', () => ({ Runtime: class {
  ready = Promise.resolve()
  constructor(readonly context: unknown, readonly machine: Machine, readonly restart: () => void, readonly options: { httpBasePath?: string; httpAliases?: string[]; projectOptions?: unknown[] } = {}) { runtimes.push(this) }
  configured() { return true }
  async stop() {}
  sourcePeers: unknown[] = []
  setSourcePeers(peers: unknown[]) { this.sourcePeers = peers }
} }))
/** Simulate the Cordis loader updating a volatile configuration reference in place. */
const commit = (reference: unknown, value: unknown) => { (reference as Record<symbol, (value: unknown) => void>)[Symbol.for('cosmokit.volatile.write')]!(value) }

function context() {
  const handlers = new Map<string, () => void>()
  const configure = vi.fn(() => () => {})
  const describe = vi.fn(() => [])
  const ctx = {
    on: vi.fn((name: string, handler: () => void) => { handlers.set(name, handler) }),
    inject: vi.fn((_services: string[], callback: (child: unknown) => void) => { callback({ effect: (effect: () => unknown) => effect(), settings: { configure } }) }),
    effect: vi.fn(),
    isolate: vi.fn((name: string) => ({ isolated: name })),
    fiber: { restart: vi.fn(async () => {}) },
    get: vi.fn((name: string) => name === 'settings' ? { describe } : undefined),
    logger: { info: vi.fn(), error: vi.fn() },
  }
  return { ctx, handlers, configure, describe }
}

it('reads a limit DSH commits a new value of without a restart, and asks DSH to generate no settings page', async () => {
  const { ctx, handlers, configure } = context()
  const config = Config({ stateDir: '/srv/state', promptMaxChars: 5000 })
  await apply(ctx as never, config)
  expect(configure).toHaveBeenCalledExactlyOnceWith({ auto: false }, ctx.fiber)
  const { machine } = runtimes.at(-1)!
  expect(machine.promptMaxChars.get()).toBe(5000)
  commit(config.promptMaxChars, 8000)
  expect(machine.promptMaxChars.get()).toBe(8000)
  expect(handlers.has('loader/volatile-update')).toBe(false)
  expect(ctx.fiber.restart).not.toHaveBeenCalled()
})

it('asks DSH to read its settings entry again once a restart it started finished', async () => {
  const { ctx, describe } = context()
  let finish = () => {}
  ctx.fiber.restart.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  await apply(ctx as never, Config({ stateDir: '/srv/state' }))
  // Saving a Source account change restarts dsh-superagent, which re-runs setup and refreshes the settings descriptor.
  runtimes.at(-1)!.restart()
  await Promise.resolve()
  expect(describe).not.toHaveBeenCalled()
  finish()
  await vi.waitFor(() => { expect(describe).toHaveBeenCalledTimes(1) })
})

it('refuses keys of the previous configuration before registering anything', async () => {
  const { ctx } = context()
  await expect(apply(ctx as never, Config({ stateDir: '/srv/state', github: { cli: 'gh' } } as never))).rejects.toThrow('github (now on the GitHub Source)')
  expect(ctx.on).not.toHaveBeenCalled()
  expect(ctx.inject).not.toHaveBeenCalled()
})

it('mounts every enabled project as its own Runtime, keeping the active project on the legacy route with a scoped alias', async () => {
  const { ctx } = context()
  const config = Config({ projects: [
    { id: 'coding', name: 'Coding', stateDir: '/srv/coding' },
    { id: 'fiction', name: 'Fiction', stateDir: '/srv/fiction' },
  ], activeProject: 'fiction' })
  await apply(ctx as never, config)
  const mounted = runtimes.slice(-2)
  expect(mounted.map(item => item.machine.projectId)).toEqual(['coding', 'fiction'])
  expect(mounted[0]!.options).toMatchObject({ httpBasePath: '/orchestrator/projects/coding' })
  expect(mounted[1]!.options).toMatchObject({ httpAliases: ['/orchestrator/projects/fiction'] })
  expect(mounted[0]!.options?.projectOptions).toEqual(mounted[1]!.options?.projectOptions)
  expect(mounted[1]!.options?.projectOptions).toMatchObject([
    { id: 'coding', current: false }, { id: 'fiction', current: true },
  ])
  expect(ctx.isolate).toHaveBeenCalledExactlyOnceWith('orchestrator')
  expect(mounted[0]!.context).toEqual({ isolated: 'orchestrator' })
  expect(mounted[1]!.context).toBe(ctx)
  expect(mounted[1]!.sourcePeers).toEqual([mounted[0]])
})
