import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, vi } from 'vitest'
import { mergeTool, retryAcceptanceTool, reviewTool, type MainToolsHost } from '../src/app/tools/main.ts'
import { newReview, reviewsForTicket } from '../src/reviews.ts'
import { appendTesterEvidence } from '../src/app/tester.ts'

const head = '62b1b4d6c6888602389c8ea366d0a9340fa25317'
it('documents the stored source-language policy on review summaries and findings', () => {
  const review = reviewTool({} as MainToolsHost, { id: 'orchestrator-main' } as Agent)
  const shape = (review.schema as unknown as { shape: Record<string, { description?: string }> }).shape
  expect(shape.summary?.description).toContain('source request/PR language')
  expect(shape.summary?.description).toContain('stored')
  expect(shape.findings?.description).toContain('source request/PR language')
})

it('request_changes records the head-bound review and wakes the Worker with actionable findings', async () => {
  const ticket = { id: 'ticket-1', execution: { directory: '/tmp/ticket-1' } }
  let history: unknown[] = []
  let noted: { id: string; text: string } | undefined
  let passes = 0
  const store = {
    tickets: new Map([['ticket-1', ticket]]),
    get: (key: string) => key === 'review-record:ticket-1' ? history : undefined,
    set: (key: string, value: unknown) => { if (key === 'review-record:ticket-1') history = value as unknown[] },
    atomic: <T>(run: () => T) => run(),
  }
  const host = {
    store,
    acceptance: {
      latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: head, pullRequest: { number: 13, url: 'https://example.test/13' },
        gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }),
      effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }],
    },
    commands: {
      api: async () => ({ number: 13, state: 'open', draft: false, title: 'Test PR', user: { login: 'yuanps' }, head: { sha: head }, base: { ref: 'main' } }),
      deployment: { repository: 'acme/widgets', github: { login: 'yuanps' } },
    },
    engine: { note: (id: string, text: string) => { noted = { id, text } } },
    requestPass: () => { passes++ },
  } as unknown as MainToolsHost
  const review = reviewTool(host, { id: 'orchestrator-main' } as Agent)
  const result = await review.execute({ ticket_id: 'ticket-1', head, verdict: 'request_changes', summary: 'The regression test is missing.',
    findings: [{ path: 'src/retry.ts', line: 12, message: 'Add a test that fails without this fix.' }] }, new AbortController().signal)
  expect(result).toMatchObject({ recorded: true, verdict: 'request_changes', worker_notified: true })
  expect(noted?.id).toBe('ticket-1')
  expect(noted?.text).toContain('Superagent review requested changes')
  expect(noted?.text).toContain('src/retry.ts:12')
  expect(passes).toBe(1)
  expect(reviewsForTicket(store as never, 'ticket-1')).toMatchObject([{ verdict: 'request_changes', head, sessionId: 'orchestrator-main', hostAcceptanceId: 'accept-1' }])
})

it('refuses to record a review when the head does not match verified host acceptance', async () => {
  const host = {
    store: { tickets: new Map([['ticket-1', { id: 'ticket-1', execution: { directory: '/tmp/ticket-1' } }]]) },
    acceptance: { latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: 'a'.repeat(40), pullRequest: { number: 13 },
      gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }), effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }] },
  } as unknown as MainToolsHost
  const review = reviewTool(host, { id: 'orchestrator-main' } as Agent)
  await expect(review.execute({ ticket_id: 'ticket-1', head, verdict: 'approve', summary: 'Looks good.' }, new AbortController().signal))
    .rejects.toThrow('does not match the verified host acceptance head')
})

it('accepts verified host acceptance whose non-applicable gates were explicitly skipped', async () => {
  const ticket = { id: 'ticket-1', execution: { directory: '/tmp/ticket-1' } }
  let history: unknown[] = []
  const store = {
    tickets: new Map([['ticket-1', ticket]]),
    get: (key: string) => key === 'review-record:ticket-1' ? history : undefined,
    set: (key: string, value: unknown) => { if (key === 'review-record:ticket-1') history = value as unknown[] },
    atomic: <T>(run: () => T) => run(),
  }
  const host = {
    store,
    acceptance: {
      latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: head, pullRequest: { number: 13, url: 'https://example.test/13' },
        gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' },
          { gateId: 'web-ui-smoke', status: 'skipped', command: 'node scripts/ui-smoke-gate.mjs', skipReason: 'not selected for this change set' }] }),
      effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }, { id: 'web-ui-smoke', command: 'node scripts/ui-smoke-gate.mjs' }],
    },
    commands: {
      api: async (_schema: unknown, path: string) => path === 'pulls/13' ? { number: 13, state: 'open', draft: false, title: 'Docs PR',
        user: { login: 'yuanps' }, head: { sha: head }, base: { ref: 'main' } } : [],
      deployment: { repository: 'acme/widgets', github: { login: 'yuanps' } },
    },
  } as unknown as MainToolsHost
  const review = reviewTool(host, { id: 'orchestrator-main' } as Agent)
  await expect(review.execute({ ticket_id: 'ticket-1', head, verdict: 'approve', summary: 'Docs-only change.' }, new AbortController().signal))
    .resolves.toMatchObject({ recorded: true, verdict: 'approve' })
})


it('orchestrator_merge_pr refuses without an approved review for the exact head', async () => {
  const store = { tickets: new Map([['ticket-1', { id: 'ticket-1', execution: { directory: '/tmp/ticket-1' } }]]), get: () => undefined }
  const merge = mergeTool({ store, mergePull: vi.fn() } as unknown as MainToolsHost)
  await expect(merge.execute({ ticket_id: 'ticket-1', head }, new AbortController().signal)).rejects.toThrow('requires an approved superagent review')
})

it('orchestrator_retry_acceptance delegates a bounded requeue of the exact head to the host', async () => {
  const retryAcceptance = vi.fn(() => ({ retry: 1, limit: 2 }))
  const retry = retryAcceptanceTool({ retryAcceptance } as unknown as MainToolsHost)
  await expect(retry.execute({ ticket_id: 'ticket-1', head }, new AbortController().signal))
    .resolves.toMatchObject({ queued: true, head, retry: 1, retry_limit: 2 })
  expect(retryAcceptance).toHaveBeenCalledWith({ ticketId: 'ticket-1', head })
  const unavailable = retryAcceptanceTool({} as MainToolsHost)
  await expect(unavailable.execute({ ticket_id: 'ticket-1', head }, new AbortController().signal))
    .rejects.toThrow('acceptance tester component active')
})

it('orchestrator_merge_pr asks the host to merge only an approved head and reports the actual result', async () => {
  const ticket = { id: 'ticket-1', execution: { directory: '/tmp/ticket-1' } }
  const approved = newReview({ ticketId: 'ticket-1', prNumber: 13, head, verdict: 'approve', summary: 'Looks correct.', sessionId: 'orchestrator-main', hostAcceptanceId: 'accept-1' })
  const history = [approved]
  const store = { tickets: new Map([['ticket-1', ticket]]), get: (key: string) => key === 'review-record:ticket-1' ? history : undefined }
  const mergePull = vi.fn(async () => ({ merged: true, exitCode: 0, signal: null, output: 'merged as abc' }))
  const merge = mergeTool({ store, mergePull } as unknown as MainToolsHost)
  await expect(merge.execute({ ticket_id: 'ticket-1', head }, new AbortController().signal))
    .resolves.toMatchObject({ merged: true, exit_code: 0, output_tail: 'merged as abc' })
  expect(mergePull).toHaveBeenCalledWith({ prNumber: 13, head, cwd: '/tmp/ticket-1' })
  mergePull.mockResolvedValueOnce({ merged: false, exitCode: 1, signal: null, output: 'red-check failed' })
  await expect(merge.execute({ ticket_id: 'ticket-1', head }, new AbortController().signal)).resolves.toMatchObject({ merged: false, exit_code: 1, output_tail: 'red-check failed' })
})

it('orchestrator_review refuses approve for a src production change without a changed test', async () => {
  const ticket = { id: 'ticket-1', execution: { directory: '/tmp/ticket-1' } }
  let history: unknown[] = []
  let files = [{ filename: 'src/retry.ts' }]
  const store = { tickets: new Map([['ticket-1', ticket]]), get: (key: string) => key === 'review-record:ticket-1' ? history : undefined,
    set: (_key: string, value: unknown) => { history = value as unknown[] }, atomic: <T>(run: () => T) => run() }
  const host = {
    store,
    acceptance: { latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: head, pullRequest: { number: 13, url: 'https://example.test/13' },
      gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }), effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }] },
    commands: { api: async (_schema: unknown, path: string) => path === 'pulls/13' ? { number: 13, state: 'open', draft: false, title: 'Test PR',
      user: { login: 'yuanps' }, head: { sha: head }, base: { ref: 'main' } } : files,
    deployment: { repository: 'acme/widgets', github: { login: 'yuanps' } } },
  } as unknown as MainToolsHost
  const review = reviewTool(host, { id: 'orchestrator-main' } as Agent)
  await expect(review.execute({ ticket_id: 'ticket-1', head, verdict: 'approve', summary: 'Looks fine.' }, new AbortController().signal))
    .rejects.toThrow('without an added or modified test file')
  files = [{ filename: 'src/retry.ts' }, { filename: 'tests/retry.spec.ts' }]
  await expect(review.execute({ ticket_id: 'ticket-1', head, verdict: 'approve', summary: 'Looks fine.' }, new AbortController().signal))
    .resolves.toMatchObject({ recorded: true, verdict: 'approve' })
})

it('allows superagent review of a human-authored source PR while keeping the agent-author guard for worker PRs', async () => {
  const ticket = { id: 'ticket-source-pr', execution: { directory: '/tmp/ticket-source-pr' }, origin: { triggerId: 'trigger-source-pr' } }
  let history: unknown[] = []
  const store = { tickets: new Map([[ticket.id, ticket]]), triggers: new Map([['trigger-source-pr', { id: 'trigger-source-pr', source: 'github', meta: { isPr: true, number: 13 } }]]),
    get: (key: string) => key === 'review-record:ticket-source-pr' ? history : undefined,
    set: (_key: string, value: unknown) => { history = value as unknown[] }, atomic: <T>(run: () => T) => run() }
  const host = {
    store,
    acceptance: { latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: head, pullRequest: { number: 13, url: 'https://example.test/13' },
      gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }), effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }] },
    commands: { api: async (_schema: unknown, path: string) => path === 'pulls/13'
      ? { number: 13, state: 'open', draft: false, title: 'Human source PR', user: { login: 'owner' }, head: { sha: head }, base: { ref: 'main' } } : [],
      deployment: { repository: 'acme/widgets', github: { login: 'agent-bot' } } },
  } as unknown as MainToolsHost
  const review = reviewTool(host, { id: 'orchestrator-main' } as Agent)
  await expect(review.execute({ ticket_id: ticket.id, head, verdict: 'approve', summary: 'Docs-only source PR is good.' }, new AbortController().signal))
    .resolves.toMatchObject({ recorded: true, verdict: 'approve' })
  expect(reviewsForTicket(store as never, ticket.id)).toMatchObject([{ verdict: 'approve', prNumber: 13, head }])
})

it('requires passing independent tester evidence before approving or merging a ready head', async () => {
  const ticket = { id: 'ticket-tester', execution: { directory: '/tmp/ticket-tester' } }
  const kv = new Map<string, unknown>()
  const store = { tickets: new Map([[ticket.id, ticket]]), triggers: new Map(),
    get: (key: string) => kv.get(key), set: (key: string, value: unknown) => { kv.set(key, value) }, atomic: <T>(run: () => T) => run() }
  const host = { store, testerEnabled: () => true,
    acceptance: { latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: head, pullRequest: { number: 14, url: 'https://example.test/14' },
      gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }), effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }] },
    commands: { api: async (_schema: unknown, path: string) => path === 'pulls/14' ? { number: 14, state: 'open', draft: false, title: 'Test PR',
      user: { login: 'yuanps' }, head: { sha: head }, base: { ref: 'main' } } : [],
      deployment: { repository: 'acme/widgets', github: { login: 'yuanps' } } } } as unknown as MainToolsHost
  const review = reviewTool(host, { id: 'orchestrator-main' } as Agent)
  await expect(review.execute({ ticket_id: ticket.id, head, verdict: 'approve', summary: 'Looks good.' }, new AbortController().signal))
    .rejects.toThrow('Independent acceptance-tester evidence is required')
  appendTesterEvidence(store as never, { ticketId: ticket.id, head, verdict: 'fail', summary: 'Requirement missing', checks: [], failures: ['missing case'], at: '2026-12-29T08:00:00Z' })
  await expect(review.execute({ ticket_id: ticket.id, head, verdict: 'approve', summary: 'Looks good.' }, new AbortController().signal))
    .rejects.toThrow('Independent acceptance tester rejected this head')
  appendTesterEvidence(store as never, { ticketId: ticket.id, head, verdict: 'pass', summary: 'Requirement verified', checks: ['ran scenario'], failures: [], at: '2026-12-29T08:01:00Z',
    ui: { required: true, ran: false, ok: true, head, runner: 'ego-browser' } })
  await expect(review.execute({ ticket_id: ticket.id, head, verdict: 'approve', summary: 'Looks good.' }, new AbortController().signal))
    .rejects.toThrow('Independent acceptance tester rejected this head')
  appendTesterEvidence(store as never, { ticketId: ticket.id, head, verdict: 'pass', summary: 'Requirement verified with browser evidence', checks: ['ran scenario'], failures: [], at: '2026-12-29T08:02:00Z',
    ui: { required: true, ran: true, ok: true, head, runner: 'ego-browser', evidencePath: '/tmp/ui-result.json', summary: 'flows: 工作✓' } })
  await expect(review.execute({ ticket_id: ticket.id, head, verdict: 'approve', summary: 'Looks good.' }, new AbortController().signal))
    .resolves.toMatchObject({ recorded: true, verdict: 'approve' })
})
