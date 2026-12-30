/** The GitLab Source: trigger translation, API polling, notes, Channels, thread context, policy, environment, health and component package. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

const load = () => import('../src/sources/gitlab.ts')
const componentRoot = join(import.meta.dirname, '..', 'packages', 'dsh-superagent-gitlab-watch')
const REF = { agent: 'agent-bot', project: 'acme/widgets', host: 'https://gitlab.com' }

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
  const iid = String(fields.iid ?? 1)
  return { id: `gitlab-issue-${iid}`, iid, title: 'Fix login', description: 'details', state: 'opened',
    created_at: '2026-12-30T07:00:00Z', updated_at: '2026-12-30T07:01:00Z', web_url: `https://gitlab.com/acme/widgets/-/issues/${iid}`,
    author: { username: 'alice' }, ...fields }
}
const mr = (fields: Record<string, unknown> = {}) => {
  const iid = String(fields.iid ?? 1)
  return { id: `gitlab-mr-${iid}`, iid, title: 'Add cache', description: 'no mention', state: 'opened',
    created_at: '2026-12-30T07:00:00Z', updated_at: '2026-12-30T07:01:00Z', web_url: `https://gitlab.com/acme/widgets/-/merge_requests/${iid}`,
    author: { username: 'alice' }, source_branch: 'feature', target_branch: 'main', ...fields }
}
const note = (fields: Record<string, unknown> = {}) => ({ id: 9, body: '@agent-bot take a look', author: { username: 'alice' },
  created_at: '2026-12-30T07:02:00Z', updated_at: '2026-12-30T07:02:00Z', system: false, ...fields })

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('gitlab source', () => {
  it('translates Issues, merge requests and notes without colliding issue and MR iids', async () => {
    const g = await load()
    expect(KV.gitlab.cursor).toBe('gitlab-cursor')
    expect(KV.gitlab.thread('gitlab:mr:1')).toBe('gitlab-thread-cursor:gitlab:mr:1')
    expect(zh['source.gitlab']).toBe('GitLab')
    expect(en['source.gitlab']).toBe('GitLab')
    expect(zh['health.gitlab']).toBe('GitLab 来源')
    expect(en['health.gitlab']).toBe('GitLab Source')
    const trigger = g.gitlabIssueTrigger(issue({ description: 'cc @agent-bot please' }), { ...REF, host: 'https://gitlab.com/' })
    expect(trigger).toMatchObject({
      id: key('gitlab-issue', 'acme/widgets', '1'), source: 'gitlab', threads: [{ source: 'gitlab', id: 'issue:1' }],
      actor: { source: 'gitlab', id: 'alice' }, human: true, addressed: 'mention', at: '2026-12-30T07:00:00Z',
      text: 'Fix login\n\ncc @agent-bot please',
      channel: { source: 'gitlab', thread: 'gitlab:issue:1', address: { project: 'acme/widgets', host: 'https://gitlab.com',
        kind: 'issue', iid: '1', url: 'https://gitlab.com/acme/widgets/-/issues/1' } },
      url: 'https://gitlab.com/acme/widgets/-/issues/1',
      meta: { project: 'acme/widgets', host: 'https://gitlab.com', iid: '1', kind: 'issue', target: 'issue', isPr: false, agent: 'agent-bot', state: 'opened' },
    })
    expect(g.gitlabIssueTrigger(issue({ description: 'cc @agent-bot2' }), REF)).not.toHaveProperty('addressed')
    const merge = g.gitlabMergeRequestTrigger(mr({ iid: 1 }), REF)
    expect(merge.id).not.toBe(trigger.id)
    expect(merge).toMatchObject({ id: key('gitlab-mr', 'acme/widgets', '1'), threads: [{ source: 'gitlab', id: 'mr:1' }],
      human: true, meta: { iid: '1', kind: 'mr', target: 'mr', isPr: true, prAuthor: 'alice', agent: 'agent-bot' } })
    expect(g.gitlabMergeRequestTrigger(mr({ iid: 2, description: '@agent-bot review' }), REF)).toMatchObject({ addressed: 'mention', threads: [{ source: 'gitlab', id: 'mr:2' }] })
    const comment = g.gitlabNoteTrigger(note({ position: { new_path: 'src/a.ts', new_line: 12 } }), { kind: 'mr', iid: '2' }, REF)
    expect(comment).toMatchObject({ id: key('gitlab-note', 'acme/widgets', 'mr', '2', '9', '2026-12-30T07:02:00Z'),
      threads: [{ source: 'gitlab', id: 'mr:2' }], addressed: 'mention', human: true,
      url: 'https://gitlab.com/acme/widgets/-/merge_requests/2#note_9',
      meta: { kind: 'comment', target: 'mr', isPr: true, commentId: '9', path: 'src/a.ts', line: 12 } })
    expect(g.gitlabNoteTrigger(note({ updated_at: '2026-12-30T07:04:00Z' }), { kind: 'mr', iid: '2' }, REF).id).not.toBe(comment.id)
    expect(g.gitlabNoteTrigger(note({ system: true }), { kind: 'mr', iid: '2' }, REF).human).toBe(false)
    expect(g.gitlabNoteTrigger(note({ author: { username: 'project_1_bot' } }), { kind: 'mr', iid: '2' }, REF).human).toBe(false)
    expect(g.gitlabNoteTrigger(note({ author: { username: 'agent-bot' } }), { kind: 'mr', iid: '2' }, REF).human).toBe(false)
    expect(g.gitlabNoteTrigger(note({ body: 'This is by an automated agent, not a human.\n\nnotice' }), { kind: 'mr', iid: '2' }, REF).human).toBe(false)
  })

  it('starts at the enabling time, then polls Issues, merge requests and notes once', async () => {
    const g = await load()
    vi.stubEnv('GITLAB_TOKEN', 'gitlab-secret')
    const h = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({ project: 'acme/widgets' }))
    try {
      const first = stubFetch(({ path }) => path.startsWith('/api/v4/user') ? { username: 'agent-bot' }
        : [{ id: 1, iid: 1, title: 'Old', description: '@agent-bot', author: { username: 'alice' },
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }])
      expect(await g.pollGitlabRound(h.ctx)).toBe(60)
      expect(h.receive).not.toHaveBeenCalled()
      expect(Date.parse(h.store.get(KV.gitlab.cursor) ?? '')).toBeGreaterThan(Date.parse('2026-12-01T00:00:00Z'))
      expect(first.calls.find(call => call.path.includes('/projects/acme%2Fwidgets/issues'))?.headers['private-token']).toBe('gitlab-secret')
      expect(first.calls.every(call => call.headers.authorization === undefined)).toBe(true)
      vi.unstubAllGlobals()

      h.receive.mockClear()
      h.store.set(KV.gitlab.cursor, '2026-12-30T07:00:00.000Z')
      const calls = stubFetch(({ path }) => {
        if (path.startsWith('/api/v4/user')) return { username: 'agent-bot' }
        if (path.includes('/projects/acme%2Fwidgets/issues?')) return [
          issue({ iid: 1, title: 'Fix login', description: 'please @agent-bot look', created_at: '2026-12-30T07:01:00Z', updated_at: '2026-12-30T07:02:00Z' }),
          issue({ iid: 9, title: 'Old', description: '@agent-bot', created_at: '2026-12-30T06:00:00Z', updated_at: '2026-12-30T06:00:00Z' }),
          issue({ iid: 10, title: 'Self', description: 'self', author: { username: 'agent-bot' }, created_at: '2026-12-30T07:03:00Z', updated_at: '2026-12-30T07:03:00Z' }),
        ]
        if (path.includes('/projects/acme%2Fwidgets/merge_requests?')) return [
          mr({ iid: 1, title: 'Unaddressed', description: 'no mention', created_at: '2026-12-30T07:04:00Z', updated_at: '2026-12-30T07:04:00Z' }),
          mr({ iid: 2, title: 'Mention MR', description: '@agent-bot check', created_at: '2026-12-30T07:05:00Z', updated_at: '2026-12-30T07:05:00Z' }),
        ]
        if (path.includes('/issues/1/notes')) return [
          note({ id: 21, body: 'more @agent-bot', author: { username: 'bob' } }),
          note({ id: 22, body: 'unaddressed', author: { username: 'bob' } }),
          note({ id: 23, body: '@agent-bot system', system: true }),
        ]
        if (path.includes('/merge_requests/2/notes')) return [
          note({ id: 31, body: '@agent-bot look', author: { username: 'bob' } }),
        ]
        return []
      })
      expect(await g.pollGitlabRound(h.ctx)).toBe(60)
      expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.kind)).toEqual(['issue', 'comment', 'mr', 'comment'])
      expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.iid)).toEqual(['1', '1', '2', '2'])
      expect(h.health.gitlab).toMatchObject({ state: 'ready', detail: '4 new events; next poll ≥ 60s' })
      expect(Date.parse(h.store.get(KV.gitlab.cursor) ?? '')).toBeGreaterThan(Date.parse('2026-12-30T07:00:00Z'))
      expect(h.store.threads.get('gitlab:issue:1')?.meta).toMatchObject({ title: 'Fix login', iid: '1', isPr: false })
      expect(h.store.threads.get('gitlab:mr:2')?.meta).toMatchObject({ title: 'Mention MR', iid: '2', isPr: true })
      expect(calls.calls.some(call => call.path.includes('updated_after=2026-12-30T07%3A00%3A00.000Z'))).toBe(true)
      const before = h.receive.mock.calls.length
      h.store.set(KV.gitlab.cursor, '2026-12-30T07:00:00.000Z')
      await g.pollGitlabRound(h.ctx)
      const replays = h.receive.mock.results.slice(before).map(result => result.value)
      expect(await Promise.all(replays)).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate'])
    } finally { h.close() }
  })

  it('reads its token from a file and encodes nested project paths', async () => {
    const g = await load()
    const directory = mkdtempSync(join(tmpdir(), 'gitlab-token-'))
    const file = join(directory, 'token')
    writeFileSync(file, 'file-token\n')
    const h = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({ project: 'group/sub/project', tokenFile: file, tokenEnv: '' }))
    try {
      h.store.set(KV.gitlab.cursor, '2026-12-30T07:00:00.000Z')
      const { calls } = stubFetch(({ path }) => path.startsWith('/api/v4/user') ? { username: 'agent-bot' } : [])
      await g.pollGitlabRound(h.ctx)
      const request = calls.find(call => call.path.includes('/projects/group%2Fsub%2Fproject/issues'))
      expect(request?.headers['private-token']).toBe('file-token')
      expect(calls.every(call => call.path.startsWith('/api/v4/'))).toBe(true)
    } finally { h.close(); rmSync(directory, { recursive: true, force: true }) }
  })

  it('polls subscribed Threads for unaddressed notes and remembers each Thread cursor', async () => {
    const g = await load()
    vi.stubEnv('GITLAB_TOKEN', 'gitlab-secret')
    const h = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({ project: 'acme/widgets' }))
    try {
      h.store.set(KV.gitlab.cursor, '2026-12-30T07:00:00.000Z')
      h.store.threads.save({ key: 'gitlab:mr:2', ref: { source: 'gitlab', id: 'mr:2' }, createdAt: '2026-12-30T07:00:00Z',
        subscriptions: ['t1'], correlated: [], pending: [], meta: { iid: '2', url: 'https://gitlab.com/acme/widgets/-/merge_requests/2', isPr: true } })
      let fail = false
      stubFetch(({ path }) => {
        if (path.startsWith('/api/v4/user')) return { username: 'agent-bot' }
        if (path.includes('/merge_requests/2/notes')) {
          if (fail) return errorResponse(502, 'Bad Gateway')
          return [note({ id: 41, body: 'plain follow-up', author: { username: 'bob' }, created_at: '2026-12-30T07:05:00Z', updated_at: '2026-12-30T07:05:00Z' })]
        }
        return []
      })
      await g.pollGitlabRound(h.ctx)
      expect(h.receive.mock.calls.map(([trigger]) => trigger.text)).toEqual(['plain follow-up'])
      expect(h.store.get(KV.gitlab.thread('gitlab:mr:2'))).toBeDefined()
      fail = true
      const checkpoint = h.store.get(KV.gitlab.thread('gitlab:mr:2'))
      await g.pollGitlabRound(h.ctx)
      expect(h.store.threads.get('gitlab:mr:2')?.meta.pollError).toContain('Bad Gateway')
      expect(h.store.get(KV.gitlab.thread('gitlab:mr:2'))).toBe(checkpoint)
    } finally { h.close() }
  })

  it('computes Source scope, Policy rows, search references and Executor variables', async () => {
    const g = await load()
    const off = g.GitlabConfigSchema.parse({ project: 'acme/widgets' })
    expect(g.gitlabKind.scope!({ meta: { kind: 'mr' } }, off)).toEqual({ listened: true, observed: false, row: 'pulls' })
    expect(g.gitlabKind.scope!({ meta: { kind: 'issue' } }, { ...off, observeIssues: true })).toEqual({ listened: true, observed: true, row: 'issues' })
    expect(g.gitlabKind.scope!({ meta: { kind: 'comment' } }, { ...off, observeComments: true })).toEqual({ listened: true, observed: true, row: 'comments' })
    expect(g.gitlabKind.scope!({ meta: {} }, off)).toEqual({ listened: true, observed: false })
    expect(g.gitlabKind.policy!.schema.safeParse({ allowed: [{ id: 'alice' }], bots: [{ id: 'project_1_bot' }] }).success).toBe(true)
    expect(g.gitlabKind.policy!.schema.safeParse({ allowed: [{ id: 'bad account' }] }).success).toBe(false)
    expect(g.gitlabKind.policy!.rows!(g.GitlabConfigSchema.parse({ observePulls: true }))).toEqual([
      { id: 'issues', label: { zh: '新 Issue', en: 'New Issues' }, note: { zh: '仅 @', en: '@ only' },
        cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false } },
      { id: 'pulls', label: { zh: '新 MR', en: 'New merge requests' }, note: { zh: '全部', en: 'All' },
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } },
      { id: 'comments', label: { zh: '评论', en: 'Comments' }, note: { zh: '仅 @', en: '@ only' },
        cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false } },
    ])
    const trigger = g.gitlabMergeRequestTrigger(mr({ iid: 2 }), REF)
    const deployment = testDeployment()
    expect(g.gitlabKind.environment!.values({ deployment, config: { ...off, host: 'https://gitlab.com/' }, trigger })).toEqual({
      DSH_SUPERAGENT_GITLAB_HOST: 'https://gitlab.com', DSH_SUPERAGENT_GITLAB_PROJECT: 'acme/widgets', DSH_SUPERAGENT_GITLAB_ACCOUNT: 'agent-bot',
      DSH_SUPERAGENT_GITLAB_KIND: 'mr', DSH_SUPERAGENT_GITLAB_IID: '2',
    })
    expect(Object.values(g.gitlabKind.environment!.values({ deployment, config: off })).every(value => value === '')).toBe(true)
    expect(g.gitlabKind.find!('https://gitlab.com/group/sub/project/-/merge_requests/3').threads).toEqual(['gitlab:mr:3'])
    expect(g.gitlabKind.find!('!12').threads).toEqual(['gitlab:mr:12'])
    expect(g.gitlabKind.find!('#12').threads).toEqual(['gitlab:issue:12', 'gitlab:mr:12'])
  })

  it('posts notes once per message, maps gone targets to gone, and leaves retryable failures thrown', async () => {
    const g = await load()
    vi.stubEnv('GITLAB_TOKEN', 'gitlab-secret')
    const config = g.GitlabConfigSchema.parse({ project: 'acme/widgets' })
    const message = { id: 'reply-1', kind: 'reply' as const, text: 'Done', channel: { source: 'gitlab', thread: 'gitlab:mr:2',
      address: { project: 'acme/widgets', host: 'https://gitlab.com', kind: 'mr', iid: '2' } } }
    expect(g.gitlabKind.channel!.allowed!(message.channel.address, config)).toBe(true)
    expect(g.gitlabKind.channel!.allowed!({ ...message.channel.address, project: 'other/repo' }, config)).toBe(false)
    expect(g.gitlabKind.channel!.allowed!({ ...message.channel.address, host: 'https://evil.example' }, config)).toBe(false)
    const h = forgeHost(g.gitlabKind, config)
    try {
      const calls = stubFetch(({ method, path, body }) => {
        if (method === 'GET') return []
        expect(method).toBe('POST')
        expect(path).toContain('/projects/acme%2Fwidgets/merge_requests/2/notes')
        expect((body as { body: string }).body).toContain('<!-- dsh-superagent:reply-1 -->')
        return { id: 1 }
      })
      expect(await g.sendGitlab(h, message, config)).toBe('sent')
      expect(calls.calls.map(call => call.method)).toEqual(['GET', 'POST'])
      vi.unstubAllGlobals()
      const existing = stubFetch(() => [note({ id: 99, body: 'Done\n\n<!-- dsh-superagent:reply-1 -->', author: { username: 'agent-bot' } })])
      expect(await g.sendGitlab(h, message, config)).toBe('sent')
      expect(existing.calls.map(call => call.method)).toEqual(['GET'])
      vi.unstubAllGlobals()
      stubFetch(() => errorResponse(404, 'Not Found'))
      expect(await g.sendGitlab(h, message, config)).toBe('gone')
      vi.unstubAllGlobals()
      stubFetch(() => errorResponse(500, 'boom gitlab-secret'))
      await expect(g.sendGitlab(h, message, config)).rejects.toThrow('HTTP 500')
      await expect(g.sendGitlab(h, message, { ...config, project: 'other/repo' })).rejects.toThrow('not in the configured project')
    } finally { h.close() }
  })

  it('reads GitLab thread context pages, notes and links', async () => {
    const g = await load()
    vi.stubEnv('GITLAB_TOKEN', 'gitlab-secret')
    const config = g.GitlabConfigSchema.parse({ project: 'acme/widgets' })
    const trigger = g.gitlabNoteTrigger(note(), { kind: 'mr', iid: '2' }, REF)
    const h = forgeHost(g.gitlabKind, config)
    try {
      let page = ''
      stubFetch(({ path }) => {
        if (path.includes('/notes')) { page = path; return [
          note({ id: 9, body: 'first', author: { username: 'ci_bot', bot: true }, created_at: '2026-12-30T07:02:00Z' }),
          note({ id: 10, body: 'second', created_at: '2026-12-30T07:03:00Z', position: { old_path: 'src/b.ts', old_line: 4 } }),
          note({ id: 11, body: 'system', created_at: '2026-12-30T07:04:00Z', system: true }),
        ] }
        return mr({ iid: 2, title: 'Add cache', description: 'details' })
      })
      const result = await g.gitlabThreadContext.read(h.commands, trigger, 'thread', undefined, config)
      expect(page).toContain('per_page=100')
      expect(result.messages.map(item => ({ id: item.id, from: item.from, text: item.text, bot: item.bot, path: item.path, line: item.line }))).toEqual([
        { id: 'https://gitlab.com/acme/widgets/-/merge_requests/2', from: 'alice', text: 'Add cache\n\ndetails', bot: undefined, path: undefined, line: undefined },
        { id: 'https://gitlab.com/acme/widgets/-/merge_requests/2#note_9', from: 'ci_bot', text: 'first', bot: true, path: undefined, line: undefined },
        { id: 'https://gitlab.com/acme/widgets/-/merge_requests/2#note_10', from: 'alice', text: 'second', bot: undefined, path: 'src/b.ts', line: 4 },
      ])
      expect(result.next).toBeUndefined()
      const root = await g.gitlabThreadContext.read(h.commands, trigger, 'root', undefined, config)
      expect(root.messages).toHaveLength(1)
      expect(root.status).toBe('thread_root')
      expect(g.gitlabThreadContext.messageId(trigger)).toBe(trigger.url)
      expect(g.gitlabKind.channel!.link({ project: 'acme/widgets', host: 'https://gitlab.com', kind: 'mr', iid: '2' }, {})).toEqual({
        url: 'https://gitlab.com/acme/widgets/-/merge_requests/2', label: { zh: 'GitLab MR !2', en: 'GitLab MR !2' } })
    } finally { h.close() }
  })

  it('matches GitLab.com work_items issue URLs across triggers, pages and search', async () => {
    const g = await load()
    vi.stubEnv('GITLAB_TOKEN', 'gitlab-secret')
    const config = g.GitlabConfigSchema.parse({ project: 'gitlab-org/gitlab' })
    const ref = { agent: 'agent-bot', project: 'gitlab-org/gitlab', host: 'https://gitlab.com' }
    const workUrl = 'https://gitlab.com/gitlab-org/gitlab/-/work_items/123'
    const legacyUrl = 'https://gitlab.com/gitlab-org/gitlab/-/issues/123'
    const workIssue = issue({ iid: 123, title: 'Work item', description: 'details', web_url: workUrl })
    const description = g.gitlabIssueTrigger(workIssue, ref)
    expect(description.url).toBe(workUrl)
    const trigger = g.gitlabNoteTrigger(note({ id: 9, body: '@agent-bot look' }), { kind: 'issue', iid: '123', url: workUrl }, ref)
    expect(trigger.url).toBe(`${workUrl}#note_9`)
    expect(trigger.channel?.address.url).toBe(`${workUrl}#note_9`)
    expect(g.gitlabKind.find!(`${workUrl}#note_9`).threads).toEqual(['gitlab:issue:123'])
    expect(g.gitlabKind.find!(workUrl).threads).toEqual(['gitlab:issue:123'])
    expect(g.gitlabKind.find!(legacyUrl).threads).toEqual(['gitlab:issue:123'])
    const h = forgeHost(g.gitlabKind, config)
    try {
      let itemReads = 0
      stubFetch(({ url }) => {
        if (url.pathname.endsWith('/notes')) {
          const page = Number(url.searchParams.get('page') ?? '1')
          return page === 1
            ? [note({ id: 9, body: 'trigger note', created_at: '2026-12-30T07:02:00Z', author: { username: 'bob' } })]
            : [note({ id: 10, body: 'second page', created_at: '2026-12-30T07:03:00Z', author: { username: 'bob' } })]
        }
        itemReads++
        return workIssue
      })
      const first = await g.gitlabThreadContext.read(h.commands, trigger, 'thread', undefined, config)
      expect(first.messages.map(message => message.id)).toEqual([workUrl, `${workUrl}#note_9`])
      expect(first.messages.some(message => message.id === g.gitlabThreadContext.messageId(trigger))).toBe(true)
      const reads = itemReads
      const second = await g.gitlabThreadContext.read(h.commands, trigger, 'thread', '2', config)
      expect(itemReads).toBe(reads)
      expect(second.messages.map(message => message.id)).toEqual([`${workUrl}#note_10`])
      // A legacy /-/issues trigger URL stays stable even when the API returns the new work_items web_url.
      const legacyTrigger = g.gitlabNoteTrigger(note({ id: 9, body: 'legacy', created_at: '2026-12-30T07:02:00Z' }), { kind: 'issue', iid: '123', url: legacyUrl }, ref)
      const legacy = await g.gitlabThreadContext.read(h.commands, legacyTrigger, 'thread', undefined, config)
      expect(legacy.messages.map(message => message.id)).toEqual([legacyUrl, `${legacyUrl}#note_9`])
      expect(legacy.messages.some(message => message.id === g.gitlabThreadContext.messageId(legacyTrigger))).toBe(true)
      const root = await g.gitlabThreadContext.read(h.commands, description, 'root', undefined, config)
      expect(root.messages.map(message => message.id)).toEqual([workUrl])
    } finally { h.close() }
  })

  it('shows installed GitLab settings in the Sources page view and exposes its health states', async () => {
    const g = await load()
    const directory = mkdtempSync(join(tmpdir(), 'gitlab-view-'))
    const store = new Store(join(directory, 'db.sqlite'))
    try {
      store.saveSettings(SettingsSchema.parse({}))
      const sources = new SourceRegistry(() => store.settings(), new HealthBoard())
      sources.register(g.gitlabKind)
      const view = settingsView(store, sources, {}, {}, directory)
      const card = view.sources.find(source => source.id === 'gitlab')!
      expect(card).toMatchObject({ id: 'gitlab', kind: 'gitlab', installed: true, value: { enabled: true }, title: { zh: 'GitLab', en: 'GitLab' } })
      expect(card.fields.map(field => field.key)).toEqual(expect.arrayContaining(['project', 'host', 'tokenEnv']))
      expect(card.policy).toBeDefined()
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }) }

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const unconfigured = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({}), { configured: () => false }, { register: false })
      const stops: (() => unknown)[] = []
      g.apply({ orchestrator: unconfigured, effect: (effect: () => () => unknown) => { stops.push(effect()) } } as never)
      await vi.waitFor(() => expect(unconfigured.health.gitlab).toMatchObject({ state: 'paused', code: 'setupPending' }))
      for (const stop of stops) await stop()
      unconfigured.close()

      const noProject = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({}), {}, { register: false })
      const noProjectStops: (() => unknown)[] = []
      g.apply({ orchestrator: noProject, effect: (effect: () => () => unknown) => { noProjectStops.push(effect()) } } as never)
      await vi.waitFor(() => expect(noProject.health.gitlab).toMatchObject({ state: 'paused', code: 'configMissing' }))
      for (const stop of noProjectStops) await stop()
      noProject.close()

      const missingToken = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({ project: 'acme/widgets' }), {}, { register: false })
      const missingStops: (() => unknown)[] = []
      g.apply({ orchestrator: missingToken, effect: (effect: () => () => unknown) => { missingStops.push(effect()) } } as never)
      await vi.waitFor(() => expect(missingToken.health.gitlab).toMatchObject({ state: 'paused', code: 'configMissing' }))
      for (const stop of missingStops) await stop()
      missingToken.close()

      vi.stubEnv('GITLAB_TOKEN', 'gitlab-secret')
      let round = 0
      stubFetch(({ path }) => {
        if (path.startsWith('/api/v4/user')) {
          round++
          if (round < 3) return errorResponse(502, 'Bad Gateway')
          return jsonResponse({ username: 'agent-bot' })
        }
        return []
      })
      const flaky = forgeHost(g.gitlabKind, g.GitlabConfigSchema.parse({ project: 'acme/widgets', failuresBeforeError: 2 }), {}, { register: false })
      const flakyStops: (() => unknown)[] = []
      g.apply({ orchestrator: flaky, effect: (effect: () => () => unknown) => { flakyStops.push(effect()) } } as never)
      await vi.waitFor(() => expect(round).toBe(1))
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(flaky.health.gitlab).toMatchObject({ state: 'error', code: 'pollFailures', values: { count: '2' } }))
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(flaky.health.gitlab).toMatchObject({ state: 'ready' }))
      for (const stop of flakyStops) await stop()
      flaky.close()
    } finally { vi.useRealTimers() }
  })

  it('declares the GitLab component package with localized metadata and a start/stop lifecycle', async () => {
    const pkg = JSON.parse(readFileSync(join(componentRoot, 'package.json'), 'utf8')) as { name: string; exports: Record<string, string>; files: string[] }
    expect(pkg.name).toBe('dsh-superagent-gitlab-watch')
    expect(pkg.exports['./locale/*.json']).toBe('./locale/*.json')
    expect(pkg.files).toContain('locale/*.json')
    const en = JSON.parse(readFileSync(join(componentRoot, 'locale', 'en.json'), 'utf8')) as { meta: { title: string; description: string } }
    const zh = JSON.parse(readFileSync(join(componentRoot, 'locale', 'zh.json'), 'utf8')) as { meta: { title: string; description: string } }
    expect(zh.meta.title).not.toBe(en.meta.title)
    expect(zh.meta.description).not.toBe(en.meta.description)
    const component = await import(/* @vite-ignore */ pathToFileURL(join(componentRoot, 'index.js')).href) as {
      name: string; inject: string[]; apply(ctx: unknown): void }
    expect(component.name).toBe('dsh-superagent-gitlab-watch')
    expect(component.inject).toEqual(['orchestrator'])
    const stop = vi.fn()
    const startGitlabSource = vi.fn(async () => stop)
    const cleanups: (() => void)[] = []
    const ctx = { orchestrator: { startGitlabSource }, effect: (fn: () => () => void, label: string) => { expect(label).toBe('gitlab: source'); cleanups.push(fn()); return () => {} },
      logger: { warn: vi.fn() } }
    component.apply(ctx)
    await vi.waitFor(() => expect(startGitlabSource).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(cleanups).toHaveLength(1))
    cleanups[0]!()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
