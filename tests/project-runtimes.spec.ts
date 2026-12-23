import { expect, it } from 'vitest'
import { startRuntime } from './fixtures/host.ts'
import { githubKind } from '../src/sources/github.ts'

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
