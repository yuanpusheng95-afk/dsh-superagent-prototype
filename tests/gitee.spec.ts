/** The Gitee Source: trigger translation, API polling, Channels, thread context, policy, environment, health and component package. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Engine, key, type Assessor, type Executor, type Trigger } from '../src/core/index.ts'
import { KV } from '../src/kv.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import { settingsView } from '../src/app/views/settings.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { Store } from '../src/app/store.ts'
import { Commands } from '../src/infra/commands.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import { en, zh } from '../packages/dsh-superagent-client/src/locales.ts'
import { testDeployment } from './fixtures/deployment.ts'

const load = () => import('../src/sources/gitee.ts')
const componentRoot = join(import.meta.dirname, '..', 'packages', 'dsh-superagent-gitee-watch')
const REF = { agent: 'agent-bot', repository: 'acme/widgets', host: 'https://gitee.com' }

function forgeHost<C extends Record<string, unknown>>(kind: SourceKind<C>, config: C, overrides: Partial<SourceContextDeps> = {},
  options: { register?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), `${kind.kind}-`))
  const store = new Store(join(directory, 'db.sqlite'))
  store.saveSettings(SettingsSchema.parse({
    eval: { mode: 'auto' },
    sources: { [kind.kind]: { enabled: true, config } },
    policy: { sources: { [kind.kind]: { allowed: [{ id: 'alice' }] } } },
  }))
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  if (options.register !== false) sources.register(kind)
  const deployment = testDeployment()
  const assessor: Assessor = { request: vi.fn(async () => {}) }
  const executor: Executor = { start: vi.fn(async () => {}), deliver: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const outbox = { send: () => {}, status: () => undefined, withdraw: () => {} }
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources), assessor, executor, outbox })
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const receive = vi.fn(async (trigger: Trigger) => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  const parts: SourceContextDeps = { store, engine, outbox: { send: message => { store.receipts.add(message) } }, commands, sources, deployment,
    ready: Promise.resolve(), configured: () => true, receive, ...overrides }
  const context = (value: { kind: string; health: readonly string[] }) => sourceContextOf(parts, value)
  const ctx = context(kind)
  const close = () => { store.close(); rmSync(directory, { recursive: true, force: true }) }
  return { ...parts, context, ctx, store, engine, commands, receive, health: board.all, close }
}
interface FetchCall { method: string; url: URL; path: string; headers: Record<string, string>; body: unknown }
function stubFetch(handler: (call: FetchCall) => unknown) {
  const calls: FetchCall[] = []
  const mock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const rawBody = typeof init?.body === 'string' ? init.body : undefined
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]))
    const call: FetchCall = { method: init?.method ?? 'GET', url, path: `${url.pathname}${url.search}`, headers,
      body: rawBody === undefined ? undefined : JSON.parse(rawBody) as unknown }
    calls.push(call)
    const result = handler(call)
    if (result instanceof Response) return result
    if (result instanceof Error) throw result
    return new Response(JSON.stringify(result ?? {}), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', mock)
  return { calls, mock }
}
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const errorResponse = (status: number, message: string): Response => jsonResponse({ message }, status)
const issue = (fields: Record<string, unknown> = {}) => {
  const number = String(fields.number ?? 'I8ABC')
  return { id: `gitee-issue-${number}`, number, title: 'Fix login', body: 'details', state: 'open',
    created_at: '2026-12-30T07:00:00Z', updated_at: '2026-12-30T07:01:00Z', html_url: `https://gitee.com/acme/widgets/issues/${number}`,
    user: { login: 'alice' }, ...fields }
}
const pull = (fields: Record<string, unknown> = {}) => {
  const number = String(fields.number ?? 7)
  return { id: `gitee-pull-${number}`, number, title: 'Add cache', body: 'no mention', state: 'open',
    created_at: '2026-12-30T07:00:00Z', updated_at: '2026-12-30T07:01:00Z', html_url: `https://gitee.com/acme/widgets/pulls/${number}`,
    user: { login: 'alice' }, ...fields }
}
const comment = (fields: Record<string, unknown> = {}) => ({ id: 9, body: '@agent-bot take a look', user: { login: 'alice' },
  created_at: '2026-12-30T07:02:00Z', updated_at: '2026-12-30T07:02:00Z', html_url: 'https://gitee.com/acme/widgets/issues/I8ABC#note_9', ...fields })
/** 105 recent comments after 2026-12-30T07:00:00Z plus 2011 old ones; Gitee returns oldest-first unless asked for newest-first. */
function hugeGiteeThread() {
  const recent = Array.from({ length: 105 }, (_, index) => {
    const at = new Date(Date.parse('2026-12-30T07:00:10Z') + index * 500).toISOString()
    return comment({ id: 3000 + index, body: index === 104 ? 'newest @agent-bot' : `recent ${index}`, created_at: at, updated_at: at, user: { login: 'bob' } })
  })
  const old = Array.from({ length: 2011 }, (_, index) => {
    const at = new Date(Date.parse('2025-01-01T00:00:00Z') + index * 1000).toISOString()
    return comment({ id: index + 1, body: `old ${index}`, created_at: at, updated_at: at, user: { login: 'bob' } })
  })
  const oldestFirst = [...old, ...recent]
  const newestFirst = [...recent].reverse().concat([...old].reverse())
  return { oldestFirst, newestFirst }
}
function giteeCommentsPage(url: URL, data: ReturnType<typeof hugeGiteeThread>) {
  const page = Number(url.searchParams.get('page') ?? '1')
  const perPage = Number(url.searchParams.get('per_page') ?? '100')
  // Issue comments ignore sort/direction and honor only order=desc; pull request comments honor sort=updated&direction=desc.
  const newestFirst = url.pathname.includes('/pulls/')
    ? url.searchParams.get('sort') === 'updated' && url.searchParams.get('direction') === 'desc'
    : url.searchParams.get('order') === 'desc'
  return (newestFirst ? data.newestFirst : data.oldestFirst).slice((page - 1) * perPage, page * perPage)
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('gitee source', () => {
  it('translates Issues, pull requests and comments into stable Triggers', async () => {
    const g = await load()
    expect(KV.gitee.cursor).toBe('gitee-cursor')
    expect(KV.gitee.thread('gitee:issue:1')).toBe('gitee-thread-cursor:gitee:issue:1')
    expect(zh['source.gitee']).toBe('Gitee')
    expect(en['source.gitee']).toBe('Gitee')
    expect(zh['health.gitee']).toBe('Gitee 来源')
    expect(en['health.gitee']).toBe('Gitee Source')
    expect(zh['healthCode.configMissing']).toBe('来源已打开，必需设置还没有填完')
    const trigger = g.giteeIssueTrigger(issue({ body: 'cc @agent-bot please' }), { ...REF, host: 'https://gitee.com/' })
    expect(trigger).toMatchObject({
      id: key('gitee-issue', 'acme/widgets', 'I8ABC'), source: 'gitee', threads: [{ source: 'gitee', id: 'issue:I8ABC' }],
      actor: { source: 'gitee', id: 'alice' }, human: true, addressed: 'mention', at: '2026-12-30T07:00:00Z',
      text: 'Fix login\n\ncc @agent-bot please',
      channel: { source: 'gitee', thread: 'gitee:issue:I8ABC', address: { repository: 'acme/widgets', host: 'https://gitee.com',
        kind: 'issue', number: 'I8ABC', url: 'https://gitee.com/acme/widgets/issues/I8ABC' } },
      url: 'https://gitee.com/acme/widgets/issues/I8ABC',
      meta: { repository: 'acme/widgets', host: 'https://gitee.com', number: 'I8ABC', kind: 'issue', target: 'issue', isPr: false, agent: 'agent-bot', state: 'open' },
    })
    // A mention whose handle is a prefix of another account does not address the agent.
    expect(g.giteeIssueTrigger(issue({ body: 'cc @agent-bot2' }), REF)).not.toHaveProperty('addressed')
    const pr = g.giteePullTrigger(pull(), REF)
    expect(pr).toMatchObject({ id: key('gitee-pull', 'acme/widgets', '7'), threads: [{ source: 'gitee', id: 'pull:7' }],
      human: true, meta: { number: '7', kind: 'pull', target: 'pull', isPr: true, prAuthor: 'alice', agent: 'agent-bot' } })
    expect(pr).not.toHaveProperty('addressed')
    const note = g.giteeCommentTrigger(comment(), { kind: 'issue', number: 'I8ABC' }, REF)
    expect(note).toMatchObject({ id: key('gitee-comment', 'acme/widgets', 'issue', 'I8ABC', '9', '2026-12-30T07:02:00Z'),
      threads: [{ source: 'gitee', id: 'issue:I8ABC' }], addressed: 'mention', human: true,
      url: 'https://gitee.com/acme/widgets/issues/I8ABC#note_9', meta: { kind: 'comment', target: 'issue', commentId: '9', isPr: false } })
    expect(g.giteeCommentTrigger(comment({ updated_at: '2026-12-30T07:03:00Z' }), { kind: 'issue', number: 'I8ABC' }, REF).id)
      .not.toBe(note.id)
    expect(g.giteeCommentTrigger(comment({ user: { login: 'ci_bot' } }), { kind: 'issue', number: 'I8ABC' }, REF).human).toBe(false)
    expect(g.giteeCommentTrigger(comment({ user: { login: 'agent-bot' } }), { kind: 'issue', number: 'I8ABC' }, REF).human).toBe(false)
    expect(g.giteeCommentTrigger(comment({ body: 'This is by an automated agent, not a human.\n\nnotice' }), { kind: 'issue', number: 'I8ABC' }, REF).human).toBe(false)
    expect(g.giteeCommentTrigger(comment({ body: 'plain' }), { kind: 'pull', number: '7' }, REF)).toMatchObject({ meta: { target: 'pull', isPr: true } })
  })

  it('starts at the enabling time, then polls updated Issues, pull requests and comments once', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const h = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets' }))
    try {
      // The first round establishes a cursor at the current time and ignores older history.
      const first = stubFetch(({ path }) => path.startsWith('/api/v5/user') ? { login: 'agent-bot' }
        : [{ id: 1, number: 'IOLD', title: 'Old', body: '@agent-bot', user: { login: 'alice' },
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }])
      expect(await g.pollGiteeRound(h.ctx)).toBe(60)
      expect(h.receive).not.toHaveBeenCalled()
      expect(Date.parse(h.store.get(KV.gitee.cursor) ?? '')).toBeGreaterThan(Date.parse('2026-12-01T00:00:00Z'))
      expect(first.calls.find(call => call.path.includes('/repos/acme/widgets/issues'))?.headers.authorization).toBe('token gitee-secret')
      vi.unstubAllGlobals()

      h.receive.mockClear()
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      stubFetch(({ path }) => {
        if (path.startsWith('/api/v5/user')) return { login: 'agent-bot' }
        if (path.includes('/repos/acme/widgets/issues?')) return [
          issue({ number: 'IOLD', title: 'Old', body: '@agent-bot old', created_at: '2026-12-30T06:00:00Z', updated_at: '2026-12-30T06:00:00Z' }),
          issue({ number: 'I8ABC', title: 'Fix login', body: 'please @agent-bot look', created_at: '2026-12-30T07:01:00Z', updated_at: '2026-12-30T07:02:00Z' }),
          issue({ number: 'ISELF', title: 'Self', body: 'self', user: { login: 'agent-bot' }, created_at: '2026-12-30T07:03:00Z', updated_at: '2026-12-30T07:03:00Z' }),
        ]
        if (path.includes('/repos/acme/widgets/pulls?')) return [
          pull({ number: 5, title: 'Unaddressed', body: 'no mention', created_at: '2026-12-30T07:04:00Z', updated_at: '2026-12-30T07:04:00Z' }),
          pull({ number: 6, title: 'Mention PR', body: '@agent-bot check', created_at: '2026-12-30T07:05:00Z', updated_at: '2026-12-30T07:05:00Z' }),
        ]
        if (path.includes('/issues/I8ABC/comments')) return [
          comment({ id: 21, body: 'more @agent-bot', user: { login: 'bob' } }),
          comment({ id: 22, body: 'unaddressed', user: { login: 'bob' } }),
          comment({ id: 23, body: '@agent-bot self', user: { login: 'agent-bot' } }),
        ]
        if (path.includes('/pulls/6/comments')) return [comment({ id: 31, body: '@agent-bot look', user: { login: 'bob' }, html_url: 'https://gitee.com/acme/widgets/pulls/6#note_31' })]
        return []
      })
      expect(await g.pollGiteeRound(h.ctx)).toBe(60)
      expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.kind)).toEqual(['issue', 'comment', 'pull', 'comment'])
      expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.number)).toEqual(['I8ABC', 'I8ABC', '6', '6'])
      expect(h.health.gitee).toMatchObject({ state: 'ready', detail: '4 new events; next poll ≥ 60s' })
      expect(Date.parse(h.store.get(KV.gitee.cursor) ?? '')).toBeGreaterThan(Date.parse('2026-12-30T07:00:00Z'))
      expect(h.store.threads.get('gitee:issue:I8ABC')?.meta).toMatchObject({ title: 'Fix login', number: 'I8ABC', isPr: false })
      expect(h.store.threads.get('gitee:pull:6')?.meta).toMatchObject({ title: 'Mention PR', number: '6', isPr: true })
      // Replaying the same events yields duplicate receipts, not duplicate candidates.
      const before = h.receive.mock.calls.length
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      await g.pollGiteeRound(h.ctx)
      const replays = h.receive.mock.results.slice(before).map(result => result.value)
      expect(await Promise.all(replays)).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate'])
      expect(h.engine.candidate(key('gitee-issue', 'acme/widgets', 'I8ABC'))).toBeDefined()
    } finally { h.close() }
  })

  it('polls >1000-comment Gitee threads newest-first and advances the cursor', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const h = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets' }))
    try {
      const data = hugeGiteeThread()
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      const { calls } = stubFetch(({ url }) => {
        if (url.pathname === '/api/v5/user') return { login: 'agent-bot' }
        if (url.pathname === '/api/v5/repos/acme/widgets/issues') return [
          issue({ number: 'I8ABC', title: 'Huge thread', body: 'tracking', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-30T07:02:00Z' }),
        ]
        if (url.pathname === '/api/v5/repos/acme/widgets/pulls') return []
        if (url.pathname === '/api/v5/repos/acme/widgets/issues/I8ABC/comments') return giteeCommentsPage(url, data)
        return []
      })
      expect(await g.pollGiteeRound(h.ctx)).toBe(60)
      const commentRequests = calls.filter(call => call.url.pathname.endsWith('/issues/I8ABC/comments'))
      expect(commentRequests.length).toBe(22)
      expect(commentRequests.every(call => call.url.searchParams.get('order') === 'desc'
        && call.url.searchParams.get('sort') === null && call.url.searchParams.get('direction') === null)).toBe(true)
      expect(commentRequests.map(call => call.url.searchParams.get('page'))).toEqual(Array.from({ length: 22 }, (_, index) => String(index + 1)))
      expect(h.receive.mock.calls.map(([trigger]) => trigger.text)).toEqual(['newest @agent-bot'])
      expect(h.health.gitee).toMatchObject({ state: 'ready', detail: '1 new events; next poll ≥ 60s' })
      expect(Date.parse(h.store.get(KV.gitee.cursor) ?? '')).toBeGreaterThan(Date.parse('2026-12-30T07:00:00Z'))
    } finally { h.close() }
  })

  it('polls subscribed Gitee Threads with >1000 comments newest-first without poisoning the Thread', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const h = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets' }))
    try {
      const data = hugeGiteeThread()
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      h.store.threads.save({ key: 'gitee:pull:1', ref: { source: 'gitee', id: 'pull:1' }, createdAt: '2026-12-30T07:00:00Z',
        subscriptions: ['t1'], correlated: [], pending: [], meta: { number: '1', url: 'https://gitee.com/acme/widgets/pulls/1', isPr: true } })
      const { calls } = stubFetch(({ url }) => {
        if (url.pathname === '/api/v5/user') return { login: 'agent-bot' }
        if (url.pathname === '/api/v5/repos/acme/widgets/pulls/1/comments') return giteeCommentsPage(url, data)
        return []
      })
      await g.pollGiteeRound(h.ctx)
      const commentRequests = calls.filter(call => call.url.pathname.endsWith('/pulls/1/comments'))
      expect(commentRequests.length).toBe(2)
      expect(commentRequests.every(call => call.url.searchParams.get('sort') === 'updated'
        && call.url.searchParams.get('direction') === 'desc')).toBe(true)
      expect(h.receive.mock.calls).toHaveLength(105)
      expect(h.store.threads.get('gitee:pull:1')?.meta.pollError).toBeUndefined()
      expect(h.store.get(KV.gitee.thread('gitee:pull:1'))).toBeDefined()
    } finally { h.close() }
  })

  it('polls subscribed Gitee Issue Threads with >1000 comments using order=desc', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const h = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets' }))
    try {
      const data = hugeGiteeThread()
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      h.store.threads.save({ key: 'gitee:issue:I8ABC', ref: { source: 'gitee', id: 'issue:I8ABC' }, createdAt: '2026-12-30T07:00:00Z',
        subscriptions: ['t1'], correlated: [], pending: [], meta: { number: 'I8ABC', url: 'https://gitee.com/acme/widgets/issues/I8ABC', isPr: false } })
      const { calls } = stubFetch(({ url }) => {
        if (url.pathname === '/api/v5/user') return { login: 'agent-bot' }
        if (url.pathname === '/api/v5/repos/acme/widgets/issues/I8ABC/comments') return giteeCommentsPage(url, data)
        return []
      })
      await g.pollGiteeRound(h.ctx)
      const commentRequests = calls.filter(call => call.url.pathname.endsWith('/issues/I8ABC/comments'))
      expect(commentRequests.length).toBe(22)
      expect(commentRequests.every(call => call.url.searchParams.get('order') === 'desc'
        && call.url.searchParams.get('sort') === null && call.url.searchParams.get('direction') === null)).toBe(true)
      expect(commentRequests.map(call => call.url.searchParams.get('page'))).toEqual(Array.from({ length: 22 }, (_, index) => String(index + 1)))
      expect(h.receive.mock.calls).toHaveLength(105)
      expect(h.store.threads.get('gitee:issue:I8ABC')?.meta.pollError).toBeUndefined()
    } finally { h.close() }
  })

  it('keeps renamed or case-different Gitee Issue URLs aligned between Triggers and thread context', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const canonical = 'https://gitee.com/chinabugotech/HuTool/issues/IL022U'
    const config = g.GiteeConfigSchema.parse({ repository: 'dromara/hutool' })
    const h = forgeHost(g.giteeKind, config)
    try {
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      const issueData = issue({ number: 'IL022U', title: 'Canonical issue', body: 'please @agent-bot look', html_url: canonical,
        created_at: '2026-12-30T07:01:00Z', updated_at: '2026-12-30T07:02:00Z' })
      const noteData = comment({ id: 77, body: '@agent-bot comment', html_url: undefined, user: { login: 'bob' },
        created_at: '2026-12-30T07:02:00Z', updated_at: '2026-12-30T07:02:00Z' })
      stubFetch(({ url }) => {
        if (url.pathname === '/api/v5/user') return { login: 'agent-bot' }
        if (url.pathname === '/api/v5/repos/dromara/hutool/issues') return [issueData]
        if (url.pathname === '/api/v5/repos/dromara/hutool/issues/IL022U') return issueData
        if (url.pathname === '/api/v5/repos/dromara/hutool/issues/IL022U/comments') {
          const page = Number(url.searchParams.get('page') ?? '1')
          return page === 1 ? [noteData] : [comment({ id: 78, body: 'page two', html_url: undefined, user: { login: 'bob' },
            created_at: '2026-12-30T07:03:00Z', updated_at: '2026-12-30T07:03:00Z' })]
        }
        return []
      })
      await g.pollGiteeRound(h.ctx)
      const triggers = h.receive.mock.calls.map(([trigger]) => trigger)
      expect(triggers.map(trigger => trigger.url)).toEqual([canonical, `${canonical}#note_77`])
      const noteTrigger = triggers[1]!
      const context = await g.giteeThreadContext.read(h.commands, noteTrigger, 'thread', undefined, config)
      expect(context.messages.map(message => message.id)).toEqual([canonical, `${canonical}#note_77`])
      expect(context.messages.map(message => message.id)).toContain(g.giteeThreadContext.messageId(noteTrigger))
      const second = await g.giteeThreadContext.read(h.commands, noteTrigger, 'thread', '2', config)
      expect(second.messages.map(message => message.id)).toEqual([`${canonical}#note_78`])
    } finally { h.close() }
  })

  it('emits an edited older Gitee Issue comment from a later created_at page and on subscribed Threads', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const config = g.GiteeConfigSchema.parse({ repository: 'acme/widgets' })
    const pageOne = Array.from({ length: 100 }, (_, index) => {
      const at = new Date(Date.parse('2026-12-30T06:59:59Z') - index * 1000).toISOString()
      return comment({ id: 1000 + index, body: `recent unedited ${index}`, created_at: at, updated_at: at, user: { login: 'bob' }, html_url: undefined })
    })
    const pageTwo = [
      comment({ id: 500, body: 'old edited @agent-bot', created_at: '2025-01-01T00:00:00Z', updated_at: '2026-12-30T07:05:00Z',
        user: { login: 'bob' }, html_url: undefined }),
      comment({ id: 501, body: 'old unedited', created_at: '2024-01-01T00:00:00Z', updated_at: '2024-01-01T00:00:00Z',
        user: { login: 'bob' }, html_url: undefined }),
    ]
    const pages = (url: URL) => {
      const page = Number(url.searchParams.get('page') ?? '1')
      return page === 1 ? pageOne : page === 2 ? pageTwo : []
    }
    const editedId = key('gitee-comment', 'acme/widgets', 'issue', 'IEDIT', '500', '2026-12-30T07:05:00Z')
    const h = forgeHost(g.giteeKind, config)
    try {
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      stubFetch(({ url }) => {
        if (url.pathname === '/api/v5/user') return { login: 'agent-bot' }
        if (url.pathname === '/api/v5/repos/acme/widgets/issues') return [
          issue({ number: 'IEDIT', title: 'Edited old comment', body: 'tracking', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-30T07:05:00Z' }),
        ]
        if (url.pathname === '/api/v5/repos/acme/widgets/issues/IEDIT/comments') return pages(url)
        return []
      })
      await g.pollGiteeRound(h.ctx)
      expect(h.receive.mock.calls.map(([trigger]) => trigger.id)).toEqual([editedId])
      expect(h.receive.mock.calls[0]![0]).toMatchObject({ text: 'old edited @agent-bot', addressed: 'mention' })
      expect(h.health.gitee).toMatchObject({ state: 'ready', detail: '1 new events; next poll ≥ 60s' })
      expect(Date.parse(h.store.get(KV.gitee.cursor) ?? '')).toBeGreaterThan(Date.parse('2026-12-30T07:00:00Z'))
    } finally { h.close() }

    const threadHost = forgeHost(g.giteeKind, config)
    try {
      threadHost.receive.mockClear()
      threadHost.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      threadHost.store.threads.save({ key: 'gitee:issue:IEDIT', ref: { source: 'gitee', id: 'issue:IEDIT' }, createdAt: '2026-12-30T07:00:00Z',
        subscriptions: ['t1'], correlated: [], pending: [], meta: { number: 'IEDIT', url: 'https://gitee.com/acme/widgets/issues/IEDIT', isPr: false } })
      const { calls } = stubFetch(({ url }) => {
        if (url.pathname === '/api/v5/user') return { login: 'agent-bot' }
        if (url.pathname === '/api/v5/repos/acme/widgets/issues/IEDIT/comments') return pages(url)
        return []
      })
      await g.pollGiteeRound(threadHost.ctx)
      expect(calls.filter(call => call.url.pathname.endsWith('/issues/IEDIT/comments')).map(call => call.url.searchParams.get('page')))
        .toEqual(['1', '2'])
      expect(threadHost.receive.mock.calls.map(([trigger]) => trigger.id)).toEqual([editedId])
      expect(threadHost.store.threads.get('gitee:issue:IEDIT')?.meta.pollError).toBeUndefined()
    } finally { threadHost.close() }
  })

  it('finds Gitee reply markers newest-first on both Issue and PR endpoints', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const config = g.GiteeConfigSchema.parse({ repository: 'acme/widgets' })
    const data = hugeGiteeThread()
    data.newestFirst[0] = comment({ ...data.newestFirst[0]!,
      body: 'Done\n\n<!-- dsh-superagent:reply-1 -->\n<!-- dsh-superagent:reply-pr -->', user: { login: 'agent-bot' } })
    const issueMessage = { id: 'reply-1', kind: 'reply' as const, text: 'Done', channel: { source: 'gitee', thread: 'gitee:issue:I8ABC',
      address: { repository: 'acme/widgets', host: 'https://gitee.com', kind: 'issue', number: 'I8ABC' } } }
    const pullMessage = { id: 'reply-pr', kind: 'reply' as const, text: 'Done', channel: { source: 'gitee', thread: 'gitee:pull:7',
      address: { repository: 'acme/widgets', host: 'https://gitee.com', kind: 'pull', number: '7' } } }
    const h = forgeHost(g.giteeKind, config)
    try {
      const { calls } = stubFetch(({ method, url }) => {
        if (method === 'POST') return new Error('duplicate reply posted')
        if (url.pathname.endsWith('/comments')) return giteeCommentsPage(url, data)
        return []
      })
      expect(await g.sendGitee(h, issueMessage, config)).toBe('sent')
      expect(await g.sendGitee(h, pullMessage, config)).toBe('sent')
      expect(calls.map(call => call.method)).toEqual(['GET', 'GET'])
      expect(calls[0]!.url.pathname).toContain('/issues/I8ABC/comments')
      expect(calls[0]!.url.searchParams.get('order')).toBe('desc')
      expect(calls[0]!.url.searchParams.get('sort')).toBeNull()
      expect(calls[0]!.url.searchParams.get('direction')).toBeNull()
      expect(calls[1]!.url.pathname).toContain('/pulls/7/comments')
      expect(calls[1]!.url.searchParams.get('sort')).toBe('updated')
      expect(calls[1]!.url.searchParams.get('direction')).toBe('desc')
      expect(calls[1]!.url.searchParams.get('order')).toBeNull()
    } finally { h.close() }
  })

  it('polls subscribed Threads for unaddressed comments and remembers each Thread cursor', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const h = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets' }))
    try {
      h.store.set(KV.gitee.cursor, '2026-12-30T07:00:00.000Z')
      h.store.threads.save({ key: 'gitee:issue:I8ABC', ref: { source: 'gitee', id: 'issue:I8ABC' }, createdAt: '2026-12-30T07:00:00Z',
        subscriptions: ['t1'], correlated: [], pending: [], meta: { number: 'I8ABC', url: 'https://gitee.com/acme/widgets/issues/I8ABC', isPr: false } })
      let fail = false
      stubFetch(({ path }) => {
        if (path.startsWith('/api/v5/user')) return { login: 'agent-bot' }
        if (path.includes('/issues/I8ABC/comments')) {
          if (fail) return errorResponse(502, 'Bad Gateway')
          return [comment({ id: 41, body: 'plain follow-up', user: { login: 'bob' }, created_at: '2026-12-30T07:05:00Z', updated_at: '2026-12-30T07:05:00Z' })]
        }
        return []
      })
      await g.pollGiteeRound(h.ctx)
      expect(h.receive.mock.calls.map(([trigger]) => trigger.text)).toEqual(['plain follow-up'])
      expect(h.store.get(KV.gitee.thread('gitee:issue:I8ABC'))).toBeDefined()
      // A failed Thread read stays on the Thread in place of losing the cursor.
      fail = true
      const checkpoint = h.store.get(KV.gitee.thread('gitee:issue:I8ABC'))
      await g.pollGiteeRound(h.ctx)
      expect(h.store.threads.get('gitee:issue:I8ABC')?.meta.pollError).toContain('Bad Gateway')
      expect(h.store.get(KV.gitee.thread('gitee:issue:I8ABC'))).toBe(checkpoint)
    } finally { h.close() }
  })

  it('computes Source scope, Policy rows and Executor variables', async () => {
    const g = await load()
    const off = g.GiteeConfigSchema.parse({ repository: 'acme/widgets' })
    expect(g.giteeKind.scope!({ meta: { kind: 'issue' } }, off)).toEqual({ listened: true, observed: false, row: 'issues' })
    expect(g.giteeKind.scope!({ meta: { kind: 'pull' } }, { ...off, observePulls: true })).toEqual({ listened: true, observed: true, row: 'pulls' })
    expect(g.giteeKind.scope!({ meta: { kind: 'comment' } }, off)).toEqual({ listened: true, observed: false, row: 'comments' })
    expect(g.giteeKind.scope!({ meta: {} }, off)).toEqual({ listened: true, observed: false })
    expect(g.giteeKind.policy!.schema.safeParse({ allowed: [{ id: 'alice' }], bots: [{ id: 'ci_bot' }] }).success).toBe(true)
    expect(g.giteeKind.policy!.schema.safeParse({ allowed: [{ id: 'bad account' }] }).success).toBe(false)
    expect(g.giteeKind.policy!.rows!(g.GiteeConfigSchema.parse({ observeIssues: true, observeComments: true }))).toEqual([
      { id: 'issues', label: { zh: '新 Issue', en: 'New Issues' }, note: { zh: '全部', en: 'All' },
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } },
      { id: 'pulls', label: { zh: '新 PR', en: 'New pull requests' }, note: { zh: '仅 @', en: '@ only' },
        cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false } },
      { id: 'comments', label: { zh: '评论', en: 'Comments' }, note: { zh: '全部', en: 'All' },
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } },
    ])
    const trigger = g.giteeIssueTrigger(issue(), REF)
    const deployment = testDeployment()
    expect(g.giteeKind.environment!.values({ deployment, config: { ...off, host: 'https://gitee.com/' }, trigger })).toEqual({
      DSH_SUPERAGENT_GITEE_HOST: 'https://gitee.com', DSH_SUPERAGENT_GITEE_REPOSITORY: 'acme/widgets', DSH_SUPERAGENT_GITEE_ACCOUNT: 'agent-bot',
      DSH_SUPERAGENT_GITEE_KIND: 'issue', DSH_SUPERAGENT_GITEE_NUMBER: 'I8ABC',
    })
    expect(Object.values(g.giteeKind.environment!.values({ deployment, config: off })).every(value => value === '')).toBe(true)
    expect(g.giteeKind.find!('https://gitee.com/acme/widgets/issues/I8ABC').threads).toEqual(['gitee:issue:I8ABC'])
    expect(g.giteeKind.find!('#I8ABC').threads).toEqual(['gitee:issue:I8ABC'])
    expect(g.giteeKind.find!('#7').threads).toEqual(['gitee:issue:7', 'gitee:pull:7'])
  })

  it('posts once-per-message replies, treats gone targets as gone, and leaves retryable failures thrown', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const config = g.GiteeConfigSchema.parse({ repository: 'acme/widgets' })
    const message = { id: 'reply-1', kind: 'reply' as const, text: 'Done', channel: { source: 'gitee', thread: 'gitee:issue:I8ABC',
      address: { repository: 'acme/widgets', host: 'https://gitee.com', kind: 'issue', number: 'I8ABC' } } }
    expect(g.giteeKind.channel!.allowed!(message.channel.address, config)).toBe(true)
    expect(g.giteeKind.channel!.allowed!({ ...message.channel.address, repository: 'other/repo' }, config)).toBe(false)
    expect(g.giteeKind.channel!.allowed!({ ...message.channel.address, host: 'https://evil.example' }, config)).toBe(false)
    const h = forgeHost(g.giteeKind, config)
    try {
      const calls = stubFetch(({ method, path, body }) => {
        if (method === 'GET') return []
        expect(method).toBe('POST')
        expect(path).toContain('/repos/acme/widgets/issues/I8ABC/comments')
        expect((body as { body: string }).body).toContain('<!-- dsh-superagent:reply-1 -->')
        return { id: 1 }
      })
      expect(await g.sendGitee(h, message, config)).toBe('sent')
      expect(calls.calls.map(call => call.method)).toEqual(['GET', 'POST'])
      vi.unstubAllGlobals()
      const existing = stubFetch(() => [comment({ id: 99, body: 'Done\n\n<!-- dsh-superagent:reply-1 -->', user: { login: 'agent-bot' } })])
      expect(await g.sendGitee(h, message, config)).toBe('sent')
      expect(existing.calls.map(call => call.method)).toEqual(['GET'])
      vi.unstubAllGlobals()
      stubFetch(() => errorResponse(404, 'Not Found'))
      expect(await g.sendGitee(h, message, config)).toBe('gone')
      vi.unstubAllGlobals()
      stubFetch(() => errorResponse(500, 'boom gitee-secret'))
      await expect(g.sendGitee(h, message, config)).rejects.toThrow('HTTP 500')
      await expect(g.sendGitee(h, message, { ...config, repository: 'other/repo' })).rejects.toThrow('not in the configured repository')
    } finally { h.close() }
  })

  it('reads Gitee thread context pages and links', async () => {
    const g = await load()
    vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
    const config = g.GiteeConfigSchema.parse({ repository: 'acme/widgets' })
    const trigger = g.giteeCommentTrigger(comment(), { kind: 'issue', number: 'I8ABC' }, REF)
    const h = forgeHost(g.giteeKind, config)
    try {
      let page = ''
      stubFetch(({ path }) => {
        if (path.includes('/comments')) { page = path; return [
          comment({ id: 9, body: 'first', created_at: '2026-12-30T07:02:00Z', user: { login: 'ci_bot', bot: true } }),
          comment({ id: 10, body: 'second', created_at: '2026-12-30T07:03:00Z', html_url: undefined }),
        ] }
        return issue({ body: 'details' })
      })
      const result = await g.giteeThreadContext.read(h.commands, trigger, 'thread', undefined, config)
      expect(page).toContain('per_page=100')
      expect(result.messages.map(item => ({ id: item.id, from: item.from, text: item.text, bot: item.bot }))).toEqual([
        { id: 'https://gitee.com/acme/widgets/issues/I8ABC', from: 'alice', text: 'Fix login\n\ndetails', bot: undefined },
        { id: 'https://gitee.com/acme/widgets/issues/I8ABC#note_9', from: 'ci_bot', text: 'first', bot: true },
        { id: 'https://gitee.com/acme/widgets/issues/I8ABC#note_10', from: 'alice', text: 'second', bot: undefined },
      ])
      expect(result.next).toBeUndefined()
      const root = await g.giteeThreadContext.read(h.commands, trigger, 'root', undefined, config)
      expect(root.messages).toHaveLength(1)
      expect(root.status).toBe('thread_root')
      expect(g.giteeThreadContext.messageId(trigger)).toBe(trigger.url)
      expect(g.giteeKind.channel!.link({ repository: 'acme/widgets', host: 'https://gitee.com', kind: 'pull', number: '7' }, {})).toEqual({
        url: 'https://gitee.com/acme/widgets/pulls/7', label: { zh: 'Gitee PR #7', en: 'Gitee PR #7' } })
    } finally { h.close() }
  })

  it('shows installed Gitee settings in the Sources page view and exposes its health states', async () => {
    const g = await load()
    const directory = mkdtempSync(join(tmpdir(), 'gitee-view-'))
    const store = new Store(join(directory, 'db.sqlite'))
    try {
      store.saveSettings(SettingsSchema.parse({}))
      const sources = new SourceRegistry(() => store.settings(), new HealthBoard())
      sources.register(g.giteeKind)
      const view = settingsView(store, sources, {}, {}, directory)
      const card = view.sources.find(source => source.id === 'gitee')!
      expect(card).toMatchObject({ id: 'gitee', kind: 'gitee', installed: true, value: { enabled: true }, title: { zh: 'Gitee', en: 'Gitee' } })
      expect(card.fields.map(field => field.key)).toContain('repository')
      expect(card.fields.map(field => field.key)).toContain('tokenEnv')
      expect(card.policy).toBeDefined()
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
  })

  it('waits for setup, pauses without project or token, and counts consecutive poll failures', async () => {
    const g = await load()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const unconfigured = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({}), { configured: () => false }, { register: false })
      const stops: (() => unknown)[] = []
      g.apply({ orchestrator: unconfigured, effect: (effect: () => () => unknown) => { stops.push(effect()) } } as never)
      await vi.waitFor(() => expect(unconfigured.health.gitee).toMatchObject({ state: 'paused', code: 'setupPending' }))
      for (const stop of stops) await stop()
      unconfigured.close()

      const noProject = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({}), {}, { register: false })
      const noProjectStops: (() => unknown)[] = []
      g.apply({ orchestrator: noProject, effect: (effect: () => () => unknown) => { noProjectStops.push(effect()) } } as never)
      await vi.waitFor(() => expect(noProject.health.gitee).toMatchObject({ state: 'paused', code: 'configMissing' }))
      for (const stop of noProjectStops) await stop()
      noProject.close()

      const missingToken = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets' }), {}, { register: false })
      const missingStops: (() => unknown)[] = []
      g.apply({ orchestrator: missingToken, effect: (effect: () => () => unknown) => { missingStops.push(effect()) } } as never)
      await vi.waitFor(() => expect(missingToken.health.gitee).toMatchObject({ state: 'paused', code: 'configMissing' }))
      for (const stop of missingStops) await stop()
      missingToken.close()

      vi.stubEnv('GITEE_TOKEN', 'gitee-secret')
      let round = 0
      stubFetch(({ path }) => {
        if (path.startsWith('/api/v5/user')) {
          round++
          if (round < 3) return errorResponse(502, 'Bad Gateway')
          return jsonResponse({ login: 'agent-bot' })
        }
        return []
      })
      const flaky = forgeHost(g.giteeKind, g.GiteeConfigSchema.parse({ repository: 'acme/widgets', failuresBeforeError: 2 }), {}, { register: false })
      const flakyStops: (() => unknown)[] = []
      g.apply({ orchestrator: flaky, effect: (effect: () => () => unknown) => { flakyStops.push(effect()) } } as never)
      await vi.waitFor(() => expect(round).toBe(1))
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(flaky.health.gitee).toMatchObject({ state: 'error', code: 'pollFailures', values: { count: '2' } }))
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(flaky.health.gitee).toMatchObject({ state: 'ready' }))
      for (const stop of flakyStops) await stop()
      flaky.close()
    } finally { vi.useRealTimers() }
  })

  it('declares the Gitee component package with localized metadata and a start/stop lifecycle', async () => {
    const pkg = JSON.parse(readFileSync(join(componentRoot, 'package.json'), 'utf8')) as { name: string; exports: Record<string, string>; files: string[] }
    expect(pkg.name).toBe('dsh-superagent-gitee-watch')
    expect(pkg.exports['./locale/*.json']).toBe('./locale/*.json')
    expect(pkg.files).toContain('locale/*.json')
    const en = JSON.parse(readFileSync(join(componentRoot, 'locale', 'en.json'), 'utf8')) as { meta: { title: string; description: string } }
    const zh = JSON.parse(readFileSync(join(componentRoot, 'locale', 'zh.json'), 'utf8')) as { meta: { title: string; description: string } }
    expect(zh.meta.title).not.toBe(en.meta.title)
    expect(zh.meta.description).not.toBe(en.meta.description)
    const component = await import(/* @vite-ignore */ pathToFileURL(join(componentRoot, 'index.js')).href) as {
      name: string; inject: string[]; apply(ctx: unknown): void }
    expect(component.name).toBe('dsh-superagent-gitee-watch')
    expect(component.inject).toEqual(['orchestrator'])
    const stop = vi.fn()
    const startGiteeSource = vi.fn(async () => stop)
    const cleanups: (() => void)[] = []
    const ctx = { orchestrator: { startGiteeSource }, effect: (fn: () => () => void, label: string) => { expect(label).toBe('gitee: source'); cleanups.push(fn()); return () => {} },
      logger: { warn: vi.fn() } }
    component.apply(ctx)
    await vi.waitFor(() => expect(startGiteeSource).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(cleanups).toHaveLength(1))
    cleanups[0]!()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
