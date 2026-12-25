/** A worker's background work in DSH: waiting for its shell jobs and subagents, and stopping them. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, vi } from 'vitest'
import { killJobs, stopBackground, stopSubagents, untilQuiet } from '../src/executor/background.ts'
import { jobRegistry } from './fixtures/host.ts'

/**
 * A context with DSH's job registry and its 0.3 subagent service, and an idle worker agent with one live subagent,
 * `child-1`, unless `descendants` names other catalog entries.
 */
function setup(waitForTreeWork: (agent: Agent) => Promise<boolean>, descendants = ['child-1']) {
  const jobs = jobRegistry()
  const agent = { id: 'worker-t1', status: 'idle', whenIdle: async () => {}, inbox: { nextTurn: [], nextStep: [], clear: vi.fn() }, cancel: vi.fn() } as unknown as
    Agent & { status: string; cancel: ReturnType<typeof vi.fn>; inbox: { clear: ReturnType<typeof vi.fn> } }
  const child = { id: 'child-1', status: 'idle', whenIdle: async () => {}, inbox: { nextTurn: [], nextStep: [], clear: vi.fn() }, cancel: vi.fn() }
  const agents = new Map<string, unknown>([['worker-t1', agent], ['child-1', child]])
  const subagents = {
    waitForTreeWork: vi.fn(waitForTreeWork),
    listDescendants: vi.fn(async () => descendants.map(id => ({ kind: 'child' as const, id }))),
    interrupt: vi.fn(),
  }
  const services: Record<string, unknown> = { jobs: jobs.service, subagents }
  const ctx = { get: (name: string) => services[name], agents } as unknown as Context
  return { ctx, agent, child, jobs, subagents }
}

it('is not quiet when an end during the subagent check woke the worker, whose own idle looks again', async () => {
  const { ctx, agent, jobs } = setup(async () => {
    // The job settles meanwhile, and its end wakes the worker.
    jobs.end(id); (agent as { status: string }).status = 'running'
    return false
  })
  const id = jobs.run('worker-t1')
  expect(await untilQuiet(ctx, agent, new AbortController().signal)).toBe(false)
})

it('stops waiting for subagents that never settle once the host stops', async () => {
  let joining!: () => void
  const joined = new Promise<void>(resolve => { joining = resolve })
  const { ctx, agent } = setup(() => { joining(); return new Promise(() => {}) })
  const stop = new AbortController()
  const quiet = untilQuiet(ctx, agent, stop.signal)
  // The host stops while the wait for its subagents runs.
  await joined
  stop.abort()
  expect(await quiet).toBe(false)
})

it('looks at the jobs only when one ends, not at each output of a noisy one', async () => {
  const { ctx, agent, jobs } = setup(async () => false)
  const id = jobs.run('worker-t1')
  const stop = new AbortController()
  const quiet = untilQuiet(ctx, agent, stop.signal)
  await new Promise(resolve => setTimeout(resolve, 0))
  const looked = jobs.service.list.mock.calls.length
  for (let line = 0; line < 100; line++) jobs.output(id)
  expect(jobs.service.list.mock.calls.length).toBe(looked)
  jobs.end(id)
  expect(await quiet).toBe(true)
})

it('joins a worker\'s subagents once for the looks that wait on them, as DSH cannot cancel the join', async () => {
  const { ctx, agent, subagents } = setup(() => new Promise(() => {}))
  for (let look = 0; look < 3; look++) {
    const stop = new AbortController()
    const quiet = untilQuiet(ctx, agent, stop.signal)
    stop.abort()
    expect(await quiet).toBe(false)
  }
  expect(subagents.waitForTreeWork).toHaveBeenCalledTimes(1)
})

it('interrupts the worker\'s subagents, drops their pending input, gives up after 10 seconds, and cancels the turn they woke', async () => {
  const { ctx, agent, child, subagents } = setup(() => new Promise(() => {}))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    let stopped = false
    const stopping = stopSubagents(ctx, agent).then(() => { stopped = true })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(stopped).toBe(false)
    expect(subagents.interrupt).toHaveBeenCalledWith('child-1', { kind: 'user' })
    expect(child.inbox.clear).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await stopping
  } finally { vi.useRealTimers() }
  expect(agent.cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: false })
})

it('stops a worker with no live subagent through DSH\'s subagent service without an AggregateError', async () => {
  const { ctx, agent } = setup(async () => false, [])
  await expect(stopBackground(ctx, 'worker-t1', 'merged')).resolves.toBeUndefined()
  expect(agent.cancel).not.toHaveBeenCalled()
})

it('interrupts each live subagent of a worker and stops its background work without failing', async () => {
  const { ctx, agent, child, subagents } = setup(async () => false)
  await expect(stopBackground(ctx, 'worker-t1', 'merged')).resolves.toBeUndefined()
  expect(subagents.listDescendants).toHaveBeenCalledWith('worker-t1')
  expect(subagents.interrupt).toHaveBeenCalledWith('child-1', { kind: 'user' })
  expect(child.inbox.clear).toHaveBeenCalledTimes(1)
  expect(subagents.waitForTreeWork).toHaveBeenCalledWith(agent)
  expect(agent.cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: false })
})

it('leaves a subagent the catalog lists after it ended alone and cancels no worker for it', async () => {
  const { ctx, agent, subagents } = setup(async () => false, ['ended-1'])
  await expect(stopBackground(ctx, 'worker-t1', 'merged')).resolves.toBeUndefined()
  expect(subagents.interrupt).not.toHaveBeenCalled()
  expect(agent.cancel).not.toHaveBeenCalled()
})

it('does not report a failed kill when the background job ends while being collected', async () => {
  const { ctx, jobs } = setup(async () => false)
  const id = jobs.run('worker-t1')
  jobs.service.kill.mockImplementationOnce(() => {
    queueMicrotask(() => { jobs.end(id, 'killed') })
    throw new Error('already stopping')
  })
  await expect(killJobs(ctx, 'worker-t1', 'merged')).resolves.toBeUndefined()
})

it('still reports a kill failure when the background job remains active after the collection wait', async () => {
  const { ctx, jobs } = setup(async () => false)
  const id = jobs.run('worker-t1')
  jobs.service.wait.mockResolvedValueOnce({ id, owner: 'worker-t1', status: 'running' })
  jobs.service.kill.mockImplementationOnce(() => { throw new Error('kill denied') })
  await expect(killJobs(ctx, 'worker-t1', 'merged')).rejects.toThrow('Killing the shell jobs of worker-t1 failed')
})
