import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRuntime } from './fixtures/host.ts'
import { testMachine } from './fixtures/deployment.ts'
import { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { githubKind } from '../src/sources/github.ts'
import { WorkerQuota } from '../src/projects.ts'
import { feishu } from './fixtures/host.ts'

it('keeps two project runtimes separate while the root host fans Source contexts out to its peer', async () => {
  const first = await startRuntime()
  const second = await startRuntime()
  try {
    first.runtime.setSourcePeers([second.runtime])
    expect(first.runtime.store).not.toBe(second.runtime.store)
    expect(first.runtime.masterId).not.toBe(second.runtime.masterId)
    expect(first.runtime.machine.projectId).toBe('default')
    const contexts = first.runtime.contexts(githubKind)
    expect(contexts).toHaveLength(2)
    expect(contexts[0]!.commands).toBe(first.runtime.commands)
    expect(contexts[1]!.commands).toBe(second.runtime.commands)
    expect(contexts[0]!.commands).not.toBe(contexts[1]!.commands)
    expect(contexts.every(context => context.configured())).toBe(true)
    expect(contexts[0]!.tickets.get('missing')).toBeUndefined()
    expect(contexts[1]!.tickets.get('missing')).toBeUndefined()
  } finally {
    await second.stop()
    await first.stop()
  }
})

it('mounts a second Runtime in an isolated orchestrator scope of the same fixture context', async () => {
  const first = await startRuntime()
  const secondDir = mkdtempSync(join(tmpdir(), 'dsh-project-runtime-'))
  let second: Runtime | undefined
  try {
    const seed = new Store(join(secondDir, 'orchestrator.sqlite'))
    seed.saveSettings(first.runtime.store.settings())
    seed.close()
    second = new Runtime(first.ctx.isolate('orchestrator'),
      testMachine({ stateDir: secondDir, projectId: 'second', projectName: 'Second project' }), () => {})
    await second.ready
    expect(second.masterId).not.toBe(first.runtime.masterId)
    expect(second.store).not.toBe(first.runtime.store)
    first.runtime.setSourcePeers([second])
    const contexts = first.runtime.contexts(githubKind)
    expect(contexts).toHaveLength(2)
    expect(contexts[1]!.commands).toBe(second.commands)
    // The fixture's subprocess answers are bound to the first temp directory; the second Runtime is mounted but stays setup-pending here.
    expect(contexts[0]!.configured()).toBe(true)
    expect(contexts[1]!.configured()).toBe(false)
  } finally {
    if (second) await second.stop()
    await first.stop()
    rmSync(secondDir, { recursive: true, force: true })
  }
})

it('blocks a second configured project worker when the shared WorkerQuota is already held', async () => {
  const quota = new WorkerQuota(1)
  const first = await startRuntime(undefined, { workerQuota: quota })
  const second = await startRuntime(undefined, { workerQuota: quota })
  try {
    const one = await first.acceptedTicket(feishu('1', '@bot first project'))
    expect(first.agents.get(one.sessionId)!.status).toBe('running')
    expect(quota.inUse).toBe(1)
    const two = await second.acceptedTicket(feishu('5', '@bot second project'))
    expect(second.agents.get(two.sessionId)).toBeUndefined()
    expect(second.runtime.store.tickets.get(two.ticket.id)!.assignments).toEqual([expect.objectContaining({ state: 'pending' })])
    expect(quota.inUse).toBe(1)
  } finally {
    await second.stop()
    await first.stop()
  }
  expect(quota.inUse).toBe(0)
})
