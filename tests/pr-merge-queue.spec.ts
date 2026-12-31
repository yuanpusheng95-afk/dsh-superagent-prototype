import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { Engine, MemoryRepositories, ticketStage, type PullMergeState, type Ticket } from '../src/core/index.ts'
import { TICKET_STATES, ticketCard } from '../src/app/cards.ts'
import { inputMessage } from '../src/executor/dsh.ts'
import * as githubPull from '../src/sources/github-pull.ts'
import type { Pull } from '../src/sources/github-pull.ts'
import { mergeTool, reviewTool, type MainToolsHost } from '../src/app/tools/main.ts'
import { newReview } from '../src/reviews.ts'
import { Commands } from '../src/infra/commands.ts'
import { startRuntime, feishu } from './fixtures/host.ts'
import { ticketMark } from '../packages/dsh-superagent-client/src/marks.ts'
import { zh } from '../packages/dsh-superagent-client/src/locales.ts'
import { translator } from './fixtures/panel.tsx'

const at = '2026-12-31T00:00:00.000Z'
const ticket = (overrides: Partial<Ticket> = {}): Ticket => ({
  id: 'ticket-1', title: 'Stacked change', decisionId: 'd1',
  mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'listed' }, actor: { source: 'github', id: 'alice' }, scope: '' },
  channels: [], assignments: [{ id: 'a1', state: 'running', createdAt: at }], inputs: [], undelivered: [],
  createdAt: at, updatedAt: at, origin: { triggerId: 'request-1', triggerIds: ['request-1'] }, ...overrides,
})
const ready = (merge: NonNullable<NonNullable<Ticket['follows']>[number]['merge']>, extra: Partial<Ticket> = {}): Ticket =>
  ticket({ assignments: [{ id: 'a1', state: 'running', createdAt: at, report: { state: 'ready', summary: 'Ready', at } }],
    follows: [{ thread: 'github:94', own: true, merge }], ...extra })

describe('merge queue ticket states and inputs', () => {
  it('shows waiting dependencies, conflicts and main sync instead of review', () => {
    const dependency = ready({ observedAt: at, dependsOn: [{ thread: 'github:88' }] })
    const conflict = ready({ observedAt: at, head: 'h1', conflict: true })
    const sync = ready({ observedAt: at, head: 'h1', dependsOn: [{ thread: 'github:88', resolved: { at, outcome: 'merged' } }],
      sync: { reason: 'dependency-merged', at, head: 'h1', dependency: 'github:88' } })
    const resolved = ready({ observedAt: at, dependsOn: [{ thread: 'github:88', resolved: { at, outcome: 'merged' } }] })
    expect(ticketStage(dependency)).toEqual({ stage: 'working', action: 'dependency' })
    expect(ticketStage(conflict)).toEqual({ stage: 'working', action: 'conflict' })
    expect(ticketStage(sync)).toEqual({ stage: 'working', action: 'sync' })
    expect(ticketStage(resolved)).toEqual({ stage: 'review' })
    // An actively working worker still shows working while it resolves the integration state.
    expect(ticketStage(ticket({ follows: [{ thread: 'github:94', own: true, merge: { observedAt: at, conflict: true } }],
      assignments: [{ id: 'a1', state: 'running', createdAt: at, report: { state: 'progress', summary: 'Rebasing', at } }] })))
      .toEqual({ stage: 'working' })
    for (const state of ['working/dependency', 'working/conflict', 'working/sync']) expect(TICKET_STATES).toContain(state)
    expect(ticketCard(dependency)).toMatchObject({ state: 'working/dependency', merge: { depends_on: [{ thread: 'github:88' }] } })
    expect(ticketCard(conflict)).toMatchObject({ state: 'working/conflict', merge: { conflict: true } })
    expect(ticketCard(sync)).toMatchObject({ state: 'working/sync', merge: { sync: { reason: 'dependency-merged' } } })
  })

  it('marks the new integration states distinctly in the panel', () => {
    const t = translator(zh)
    const label = (action: 'dependency' | 'conflict' | 'sync') =>
      ticketMark(t, { stage: 'working', action, ended: undefined }).label
    expect(label('dependency')).toBe(zh['stage.dependency'])
    expect(label('conflict')).toBe(zh['stage.conflict'])
    expect(label('sync')).toBe(zh['stage.sync'])
    expect(new Set([zh['stage.dependency'], zh['stage.conflict'], zh['stage.sync']])).toEqual(new Set([
      '等待依赖 PR', '冲突待 rebase', '待同步最新 main']))
  })

  it('renders an automatic merge-sync input with concrete rebase and revalidation steps', () => {
    const text = inputMessage({ id: 'i', kind: 'merge-sync', thread: 'github:94', reason: 'dependency-merged',
      dependency: 'github:88', head: 'h1', at })
    expect(text).toContain('Prerequisite pull request #88 merged')
    expect(text).toContain('Fetch origin, rebase the ticket branch onto origin/main')
    expect(text).toContain('Do not rely on host acceptance, tester evidence, or superagent review recorded for an earlier head.')
    expect(inputMessage({ id: 'i', kind: 'merge-sync', thread: 'github:94', reason: 'conflict', at }))
      .toContain('conflicts with its base branch')
  })
})

describe('pull dependency detection', () => {
  const pull = (number: number, sha: string, ref = `agent/p${number}`, base = 'main'): Pull => ({
    number, title: `PR ${number}`, state: 'open', html_url: `https://github.com/acme/widgets/pull/${number}`,
    user: { login: 'agent-bot' }, head: { sha, ref, repo: { full_name: 'acme/widgets' } },
    base: { ref: base, sha: 'main-sha' }, mergeable: true, mergeable_state: 'clean',
  })
  const detect = (pr: Pull, others: readonly Pull[], commits: readonly string[], otherCommits?: ReadonlyMap<number, readonly string[]>) =>
    (githubPull as unknown as { pullDependencies?: (pr: Pull, others: readonly Pull[], commits: readonly string[],
      otherCommits?: ReadonlyMap<number, readonly string[]>) => number[] }).pullDependencies?.(pr, others, commits, otherCommits)

  it('records prerequisites by included head, shared commit history and explicit base branch in merge order', () => {
    const pr88 = pull(88, 'head88')
    const pr94 = pull(94, 'head94')
    expect(detect(pr94, [pr88], ['main-sha', 'head88', 'head94'])).toEqual([88])
    // A prerequisite that advanced after the stack was created is still found through shared branch commits.
    expect(detect(pr94, [pull(88, 'head88-new')], ['shared', 'head94'], new Map([[88, ['shared', 'head88-new']]]))).toEqual([88])
    // The same shared history does not make the older prerequisite depend on its newer successor.
    expect(detect(pull(88, 'head88-new'), [pull(94, 'head94')], ['shared', 'head88-new'],
      new Map([[94, ['shared', 'head94']]]))).toEqual([])
    // Creation time decides direction when pull request numbers do not follow stack order.
    const older = { ...pull(100, 'head100'), created_at: '2026-12-01T00:00:00Z' }
    const newer = { ...pull(90, 'head90'), created_at: '2026-12-02T00:00:00Z' }
    expect(detect(newer, [older], ['shared', 'head90'], new Map([[100, ['shared', 'head100']]]))).toEqual([100])
    // An explicit base branch records the merge edge even when no commit list is available.
    expect(detect(pull(94, 'head94', 'agent/p94', 'agent/p88'), [pr88], [])).toEqual([88])
    // Merge order follows the commit history (earliest prerequisite first), then explicit bases.
    expect(detect(pull(100, 'head100', 'agent/p100', 'agent/p99'), [pull(88, 'h88'), pull(90, 'h90'), pull(99, 'h99')],
      ['h88', 'h90', 'h100'])).toEqual([99, 88, 90])
  })
})

describe('engine pull observation', () => {
  it('stores dependency/conflict state and queues one automatic sync input per head and reason', () => {
    const repo = new MemoryRepositories()
    const executor = { start: vi.fn(), deliver: vi.fn(), stop: vi.fn() }
    const engine = new Engine({ repo, scope: { scope: () => ({ listened: true, observed: false }) },
      policy: () => ({ version: 'v', paused: false, gate: () => ({ admissible: false, reason: 'none' }), revalidate: () => true,
        admitsInferred: () => false, evalTimeoutMs: 1000 }),
      assessor: { request: vi.fn() }, executor, outbox: { send: vi.fn(), status: () => undefined, withdraw: vi.fn() } })
    repo.tickets.save(ticket({ follows: [{ thread: 'github:94', own: true }] }))
    const observe = (engine as unknown as { pullObserved?: (id: string, thread: { source: string; id: string },
      merge: { observedAt: string; head?: string; conflict?: boolean; sync?: { reason: 'conflict'; at: string; head?: string } }) => Ticket | undefined })
      .pullObserved
    const conflict = { observedAt: at, head: 'h1', conflict: true, sync: { reason: 'conflict' as const, at, head: 'h1' } }
    const first = observe?.call(engine, 'ticket-1', { source: 'github', id: '94' }, conflict)
    expect(first?.follows?.[0]?.merge).toEqual(conflict)
    expect(first?.inputs.filter(input => input.kind === 'merge-sync')).toHaveLength(1)
    expect(first?.inputs.find(input => input.kind === 'merge-sync')).toMatchObject({ thread: 'github:94', reason: 'conflict' })
    expect(executor.deliver).toHaveBeenCalledOnce()
    // Polling the same conflict again does not queue a second wake-up for the same head.
    observe?.call(engine, 'ticket-1', { source: 'github', id: '94' }, conflict)
    expect(repo.tickets.get('ticket-1')!.inputs.filter(input => input.kind === 'merge-sync')).toHaveLength(1)
    // A new conflicting head queues its own sync input.
    observe?.call(engine, 'ticket-1', { source: 'github', id: '94' }, { ...conflict, head: 'h2', sync: { reason: 'conflict', at, head: 'h2' } })
    expect(repo.tickets.get('ticket-1')!.inputs.filter(input => input.kind === 'merge-sync')).toHaveLength(2)
  })
})

describe('merge pipeline gates on dependency and integration state', () => {
  const head = 'b'.repeat(40)
  const directory = '/tmp/ticket-1'

  it('defers host acceptance, tester and review when a ready PR waits on an unmerged prerequisite', async () => {
    const h = await startRuntime()
    try {
      const { ticket: accepted, sessionId } = await h.acceptedTicket(feishu('1', '@bot build the stacked change'))
      const current = h.runtime.store.tickets.get(accepted.id)!
      h.runtime.store.tickets.save({ ...current,
        follows: [{ thread: 'github:94', own: true, merge: { observedAt: at, head: 'h94',
          dependsOn: [{ thread: 'github:88' }] } }] })
      h.deliveries.mockClear()
      const result = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Stacked head ready.' })
      expect(result).toMatchObject({ reported: true, notification: 'internal_only', deferred: { waiting_for: [88] } })
      expect(h.runtime.environment.acceptanceHistory(accepted.id)).toEqual([])
      expect(h.runtime.store.tickets.get(accepted.id)!.assignments.at(-1)!.report).toMatchObject({ state: 'ready' })
      expect(ticketStage(h.runtime.store.tickets.get(accepted.id)!)).toEqual({ stage: 'working', action: 'dependency' })
      await h.runtime.idle()
      expect(h.relays(h.runtime.masterId).filter(item => item.kind === 'worker_report' && item.state === 'ready')).toEqual([])
    } finally { await h.stop() }
  })

  it('detects a live stacked prerequisite during the ready-report path without cached pull requests', async () => {
    const h = await startRuntime()
    try {
      const first = await h.acceptedTicket(feishu('11', '@bot land the prerequisite change'))
      const second = await h.acceptedTicket(feishu('12', '@bot land the stacked change'))
      h.runtime.engine.bindThread(first.ticket.id, { source: 'github', id: '88' }, true)
      const pr = (number: number, sha: string, ref: string, createdAt: string) => ({
        number, title: `PR ${number}`, state: 'open', html_url: `https://github.com/acme/widgets/pull/${number}`,
        user: { login: 'agent-bot' }, created_at: createdAt,
        head: { sha, ref, repo: { full_name: 'acme/widgets' } }, base: { ref: 'main', sha: 'main-1' },
        mergeable: true, mergeable_state: 'clean',
      })
      const reads: string[] = []
      const pr88 = pr(88, 'head88', `agent/${first.ticket.execution!.name}`, '2026-12-01T00:00:00Z')
      const pr94 = pr(94, 'head94', `agent/${second.ticket.execution!.name}`, '2026-12-02T00:00:00Z')
      vi.mocked(Commands.prototype.gh).mockImplementation(async (args: string[]) => {
        const path = String(args[1] ?? '')
        const relative = path.replace(/^repos\/acme\/widgets\//, '')
        reads.push(args.join(' '))
        if (relative === 'pulls/88') return pr88 as never
        if (relative === 'pulls/94') return pr94 as never
        if (relative.startsWith('pulls/88/commits')) return [[{ sha: 'head88' }]] as never
        if (relative.startsWith('pulls/94/commits')) return [[{ sha: 'head88' }, { sha: 'head94' }]] as never
        return { default_branch: 'main', permissions: { push: true } } as never
      })
      h.deliveries.mockClear()
      const result = await h.runTool(`worker-${second.ticket.id}`, 'orchestrator_report',
        { state: 'ready', summary: 'Stacked change ready.', pr_number: 94 })
      expect(result).toMatchObject({ reported: true, notification: 'internal_only', deferred: { waiting_for: [88] } })
      expect(reads).toEqual(expect.arrayContaining([
        'api repos/acme/widgets/pulls/94',
        'api repos/acme/widgets/pulls/88',
        'api repos/acme/widgets/pulls/94/commits?per_page=100 --paginate --slurp',
      ]))
      const stored = h.runtime.store.tickets.get(second.ticket.id)!
      expect(stored.follows?.find(item => item.thread === 'github:94')?.merge).toMatchObject({
        head: 'head94', dependsOn: [{ thread: 'github:88' }] })
      expect(ticketStage(stored)).toEqual({ stage: 'working', action: 'dependency' })
      expect(h.runtime.environment.acceptanceHistory(second.ticket.id)).toEqual([])
      await h.runtime.idle()
      expect(h.relays(h.runtime.masterId).filter(item => item.kind === 'worker_report' && item.state === 'ready')).toEqual([])
    } finally { await h.stop() }
  })

  it('never overwrites a conflict recorded while ready-report host gates ran', async () => {
    const h = await startRuntime()
    try {
      const { ticket: accepted, sessionId } = await h.acceptedTicket(feishu('14', '@bot check running gates'))
      h.runtime.engine.bindThread(accepted.id, { source: 'github', id: '94' }, true)
      vi.mocked(Commands.prototype.gh).mockImplementation(async (args: string[]) => {
        const path = String(args[1] ?? '')
        if (path === 'repos/acme/widgets/pulls/94') return { number: 94, title: 'Clean at first', state: 'open',
          html_url: 'https://github.com/acme/widgets/pull/94', user: { login: 'agent-bot' },
          head: { sha: 'h1', ref: `agent/${accepted.execution!.name}`, repo: { full_name: 'acme/widgets' } },
          base: { ref: 'main', sha: 'main-1' }, mergeable: true, mergeable_state: 'clean' } as never
        if (path.startsWith('repos/acme/widgets/pulls/')) return [] as never
        return { default_branch: 'main', permissions: { push: true } } as never
      })
      const conflict = { observedAt: at, head: 'h1', mergeable: false, mergeableState: 'dirty', conflict: true as const,
        sync: { reason: 'conflict' as const, at, head: 'h1' } }
      const verify = vi.spyOn(h.runtime.environment, 'verifyReady').mockImplementation(async () => {
        // GitHub polling records a conflict while the host acceptance gates are still running.
        h.runtime.engine.pullObserved(accepted.id, { source: 'github', id: '94' }, conflict)
        return { id: 'acc-race', ticketId: accepted.id, assignmentId: 'a1', createdAt: at, startedAt: at, finishedAt: at,
          status: 'verified', commit: 'h1', pullRequest: { number: 94, url: 'https://github.com/acme/widgets/pull/94' },
          gates: [], message: 'Verified by the host.' } as never
      })
      const tester = vi.spyOn(h.runtime, 'beginTesterTask')
      h.deliveries.mockClear()
      const result = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Gates done.' })
      expect(verify).toHaveBeenCalledOnce()
      expect(result).toMatchObject({ reported: false, notification: 'internal_only', conflict: true })
      const stored = h.runtime.store.tickets.get(accepted.id)!
      expect(stored.follows?.[0]?.merge).toMatchObject(conflict)
      expect(stored.assignments.at(-1)!.report).toBeUndefined()
      expect(stored.inputs.filter(input => input.kind === 'merge-sync')).toHaveLength(1)
      expect(tester).not.toHaveBeenCalled()
      await h.runtime.idle()
      expect(h.relays(h.runtime.masterId).filter(item => item.kind === 'worker_report' && item.state === 'ready')).toEqual([])
    } finally { await h.stop() }
  })

  it('fails closed when the followed pull request integration state cannot be read from GitHub', async () => {
    const h = await startRuntime()
    try {
      const { ticket: accepted, sessionId } = await h.acceptedTicket(feishu('15', '@bot verify the pull request state'))
      h.runtime.engine.bindThread(accepted.id, { source: 'github', id: '94' }, true)
      vi.mocked(Commands.prototype.gh).mockImplementation(async (args: string[]) => {
        const path = String(args[1] ?? '')
        if (path.includes('/pulls/94')) throw new Error('gh: Bad Gateway (HTTP 502)')
        return { default_branch: 'main', permissions: { push: true } } as never
      })
      const verify = vi.spyOn(h.runtime.environment, 'verifyReady').mockResolvedValue({ id: 'acc-read-fail', status: 'verified',
        commit: 'h1', message: 'Verified by the host.' } as never)
      const tester = vi.spyOn(h.runtime, 'beginTesterTask')
      h.deliveries.mockClear()
      const result = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Ready.' })
      expect(result).toMatchObject({ reported: false, notification: 'internal_only', integration_unavailable: true,
        error: expect.stringContaining('502') })
      expect(verify).not.toHaveBeenCalled()
      expect(tester).not.toHaveBeenCalled()
      const stored = h.runtime.store.tickets.get(accepted.id)!
      expect(stored.assignments.at(-1)!.report).toBeUndefined()
      expect(h.runtime.environment.acceptanceHistory(accepted.id)).toEqual([])
      await h.runtime.idle()
      expect(h.relays(h.runtime.masterId).filter(item => item.kind === 'worker_report' && item.state === 'ready')).toEqual([])
    } finally { await h.stop() }
  })

  it('preserves a confirmed conflict through unknown mergeability on the live ready-report path', async () => {
    const h = await startRuntime()
    try {
      const { ticket: accepted, sessionId } = await h.acceptedTicket(feishu('13', '@bot resolve the conflict'))
      const current = h.runtime.store.tickets.get(accepted.id)!
      h.runtime.store.tickets.save({ ...current,
        follows: [{ thread: 'github:94', own: true, merge: { observedAt: at, head: 'h1', mergeable: false,
          mergeableState: 'dirty', conflict: true, sync: { reason: 'conflict', at, head: 'h1' } } }] })
      vi.mocked(Commands.prototype.gh).mockImplementation(async (args: string[]) => {
        const path = String(args[1] ?? '')
        if (path === 'repos/acme/widgets/pulls/94') return { number: 94, title: 'Conflicting PR', state: 'open',
          html_url: 'https://github.com/acme/widgets/pull/94', user: { login: 'agent-bot' },
          head: { sha: 'h1', ref: `agent/${accepted.execution!.name}`, repo: { full_name: 'acme/widgets' } },
          base: { ref: 'main', sha: 'main-1' }, mergeable: null, mergeable_state: 'unknown' } as never
        if (path.startsWith('repos/acme/widgets/pulls/')) return [] as never
        return { default_branch: 'main', permissions: { push: true } } as never
      })
      const result = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Still conflicting.' })
      expect(result).toMatchObject({ reported: false, notification: 'internal_only', conflict: true })
      const stored = h.runtime.store.tickets.get(accepted.id)!
      expect(stored.follows?.[0]?.merge).toMatchObject({ head: 'h1', conflict: true, mergeable: false, mergeableState: 'dirty',
        sync: { reason: 'conflict', head: 'h1' } })
      expect(stored.assignments.at(-1)!.report).toBeUndefined()
      expect(h.runtime.environment.acceptanceHistory(accepted.id)).toEqual([])
    } finally { await h.stop() }
  })

  it('refuses a ready report for conflicting or out-of-sync heads without recording it', async () => {
    for (const merge of [
      { observedAt: at, head: 'h1', conflict: true, sync: { reason: 'conflict' as const, at, head: 'h1' } },
      { observedAt: at, head: 'h1', dependsOn: [{ thread: 'github:88', resolved: { at, outcome: 'merged' as const } }],
        sync: { reason: 'dependency-merged' as const, at, head: 'h1', dependency: 'github:88' } },
    ]) {
      const h = await startRuntime()
      try {
        const { ticket: accepted, sessionId } = await h.acceptedTicket(feishu('2', '@bot resolve the conflicts'))
        const current = h.runtime.store.tickets.get(accepted.id)!
        h.runtime.store.tickets.save({ ...current, follows: [{ thread: 'github:94', own: true, merge }] })
        vi.mocked(Commands.prototype.gh).mockImplementation(async (args: string[]) => {
          const path = String(args[1] ?? '')
          if (path === 'repos/acme/widgets/pulls/94') return { number: 94, title: 'PR 94', state: 'open',
            html_url: 'https://github.com/acme/widgets/pull/94', user: { login: 'agent-bot' },
            head: { sha: 'h1', ref: `agent/${accepted.execution!.name}`, repo: { full_name: 'acme/widgets' } },
            base: { ref: 'main', sha: 'main-1' }, mergeable: merge.conflict ? false : true,
            mergeable_state: merge.conflict ? 'dirty' : 'clean' } as never
          if (path.startsWith('repos/acme/widgets/pulls/')) return [] as never
          return { default_branch: 'main', permissions: { push: true } } as never
        })
        const result = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Try to report ready.' })
        expect(result).toMatchObject({ reported: false, notification: 'internal_only' })
        expect(h.runtime.store.tickets.get(accepted.id)!.assignments.at(-1)!.report).toBeUndefined()
        expect(h.runtime.environment.acceptanceHistory(accepted.id)).toEqual([])
      } finally { await h.stop() }
    }
  })

  it('refuses review approval and mechanical merge while prerequisites, conflicts or main sync remain', async () => {
    const approved = newReview({ ticketId: 'ticket-1', prNumber: 13, head, verdict: 'approve', summary: 'Looks good.',
      sessionId: 'orchestrator-main', hostAcceptanceId: 'accept-1' })
    const gated: [PullMergeState, string][] = [
      [{ observedAt: at, dependsOn: [{ thread: 'github:88' }] }, 'prerequisite pull requests merge'],
      [{ observedAt: at, conflict: true, mergeableState: 'dirty' }, 'not cleanly mergeable'],
      [{ observedAt: at, sync: { reason: 'dependency-merged', at, dependency: 'github:88' } }, 'must synchronize'],
    ]
    for (const [merge, message] of gated) {
      const ticketWithMerge = ticket({ execution: { name: 'fix', directory, assignment: '' },
        follows: [{ thread: 'github:13', own: true, merge }] })
      const history = (key: string) => key === 'review-record:ticket-1' ? [approved] : undefined
      const store = { tickets: new Map([['ticket-1', ticketWithMerge]]), get: history }
      const mergePull = vi.fn(async () => ({ merged: true, exitCode: 0, signal: null, output: 'merged' }))
      const mergeToolInstance = mergeTool({ store, mergePull } as unknown as MainToolsHost)
      await expect(mergeToolInstance.execute({ ticket_id: 'ticket-1', head }, new AbortController().signal)).rejects.toThrow(message)
      expect(mergePull).not.toHaveBeenCalled()
    }
    const ticketWithDependency = ticket({ execution: { name: 'fix', directory, assignment: '' },
      follows: [{ thread: 'github:13', own: true, merge: { observedAt: at, dependsOn: [{ thread: 'github:88' }] } }] })
    let reviews: unknown[] = []
    const store = {
      tickets: new Map([['ticket-1', ticketWithDependency]]),
      get: (key: string) => key === 'review-record:ticket-1' ? reviews : undefined,
      set: (_key: string, value: unknown) => { reviews = value as unknown[] }, atomic: <T>(run: () => T) => run(),
    }
    const host = {
      store,
      acceptance: {
        latestAcceptance: () => ({ id: 'accept-1', status: 'verified', commit: head, pullRequest: { number: 13, url: 'https://example.test/13' },
          gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }] }),
        effectiveGates: () => [{ id: 'repo-check', command: 'pnpm check' }],
      },
      commands: {
        api: async (_schema: unknown, path: string) => path === 'pulls/13'
          ? { number: 13, state: 'open', draft: false, title: 'Stacked PR', user: { login: 'yuanps' }, head: { sha: head },
              base: { ref: 'main' }, mergeable: true, mergeable_state: 'clean' }
          : [],
        deployment: { repository: 'acme/widgets', github: { login: 'yuanps' } },
      },
      engine: { note: vi.fn() }, requestPass: vi.fn(),
    }
    const review = reviewTool(host as unknown as MainToolsHost, { id: 'orchestrator-main' } as Agent)
    await expect(review.execute({ ticket_id: 'ticket-1', head, verdict: 'approve', summary: 'Looks good.' },
      new AbortController().signal)).rejects.toThrow('prerequisite pull requests merge')
    expect(reviews).toEqual([])
  })
})
