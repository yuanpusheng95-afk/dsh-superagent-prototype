import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, vi } from 'vitest'
import { createIssueTool, type MainToolsHost } from '../src/app/tools/main.ts'

it('files a direct supervisor chat request as an owner-authored GitHub issue mentioning the agent', async () => {
  const createIssue = vi.fn(async () => ({ number: 77, url: 'https://github.com/acme/widgets/issues/77' }))
  const host = { commands: { deployment: { github: { login: 'agent-bot' } }, createIssue } } as unknown as MainToolsHost
  const tool = createIssueTool(host)
  const result = await tool.execute({ title: 'Improve the briefing layout', body: 'Please make the waiting tickets easier to scan.' }, new AbortController().signal)
  expect(createIssue).toHaveBeenCalledWith('Improve the briefing layout', 'Please make the waiting tickets easier to scan.\n\n@agent-bot')
  expect(result).toMatchObject({ created: true, issue: { number: 77, url: 'https://github.com/acme/widgets/issues/77' } })
})

it('does not duplicate the agent mention when the direct request already includes it', async () => {
  const createIssue = vi.fn(async () => ({ number: 78, url: 'https://github.com/acme/widgets/issues/78' }))
  const host = { commands: { deployment: { github: { login: 'agent-bot' } }, createIssue } } as unknown as MainToolsHost
  const tool = createIssueTool(host)
  await tool.execute({ title: 'Request', body: '@agent-bot please fix the filter' }, new AbortController().signal)
  expect(createIssue).toHaveBeenCalledWith('Request', '@agent-bot please fix the filter')
})
