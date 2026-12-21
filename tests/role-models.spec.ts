import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { AgentModel, type Agent, type AgentOptions, type ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { initializeRoleModel } from '../src/app/role-models.ts'

function fixture() {
  const events: { type: string; data: any }[] = []
  let projection: { lastUsed: ModelSelection | null; pending: ModelSelection | null } = { lastUsed: null, pending: null }
  const session = {
    requestHeader: () => events.filter(event => event.type === 'request/header').at(-1)?.data.header,
    snapshotEvents: () => events,
    append: (type: string, data: any) => {
      events.push({ type, data })
      if (type === 'model/selection') projection = { ...projection, pending: data }
      if (type === 'request/header') projection = { lastUsed: data.header.config, pending: null }
      return { type, data }
    },
  } as unknown as Session
  const options: AgentOptions = { provider: 'host', model: 'default', reasoningEffort: ReasoningEffortId('high') }
  const model = new AgentModel(() => projection, session, options)
  const resolve = vi.fn(async (value: unknown) => value)
  const flush = vi.fn(async () => {})
  const ctx = { llm: { resolveCallConfig: resolve }, sessionPersistence: { flush } } as unknown as Context
  const agent = { session, model, options } as unknown as Agent
  return { ctx, agent, model, resolve, flush, events, projection: () => projection }
}

it('seeds the initial role route on the Agent without changing the host default or later selections', async () => {
  const { ctx, agent, model, resolve, flush, events } = fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker-provider', model: 'worker-model', reasoningEffort: 'high' })
  expect(resolve).toHaveBeenCalledWith({ provider: 'worker-provider', model: 'worker-model', reasoningEffort: ReasoningEffortId('high') })
  expect(flush).toHaveBeenCalledOnce()
  expect(events.some(event => event.type === 'model/selection')).toBe(true)
  expect(model.current()).toEqual({ provider: 'worker-provider', model: 'worker-model', reasoningEffort: ReasoningEffortId('high') })
  expect(agent.options).toMatchObject({ provider: 'host', model: 'default' })
  const manual = { provider: 'manual', model: 'two', reasoningEffort: ReasoningEffortId('low') }
  model.select(manual)
  expect(model.current()).toEqual(manual)
})

it('does not overwrite an existing request header or an explicit model selection', async () => {
  for (const kind of ['header', 'selection'] as const) {
    const { ctx, agent, resolve } = fixture()
    if (kind === 'header') agent.session.append('request/header', { header: { config: { provider: 'existing', model: 'keep' } }, reason: 'initial' } as never)
    else agent.session.append('model/selection', { provider: 'existing', model: 'keep' })
    await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'new' })
    expect(resolve).not.toHaveBeenCalled()
  }
})

it('inherits the host route when no role model is configured and fails before recording an unavailable model', async () => {
  const { ctx, agent, model, resolve, events } = fixture()
  await initializeRoleModel(ctx, agent, null)
  expect(model.current()).toEqual({ provider: 'host', model: 'default', reasoningEffort: ReasoningEffortId('high') })
  resolve.mockRejectedValueOnce(new Error('unknown provider'))
  await expect(initializeRoleModel(ctx, agent, { provider: 'unknown', model: 'x' })).rejects.toThrow('unknown provider')
  expect(events.some(event => event.type === 'model/selection')).toBe(false)
  expect(model.current()).toEqual({ provider: 'host', model: 'default', reasoningEffort: ReasoningEffortId('high') })
})
