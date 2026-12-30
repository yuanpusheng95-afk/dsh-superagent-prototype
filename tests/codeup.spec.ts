/** The Aliyun Codeup Source adapter subpackage: translation, polling, Channel idempotency, Thread context, Policy and component lifecycle. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Engine, type Assessor, type Executor, type Trigger } from '../src/core/index.ts'
import { Store } from '../src/app/store.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import { settingsView } from '../src/app/views/settings.ts'
import { Commands } from '../src/infra/commands.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { testDeployment } from './fixtures/deployment.ts'
import {
  apply as applyCodeup, automatedBody, codeupChannel, codeupKey, codeupKind, CodeupConfigSchema, codeupThread, configComplete,
  DEFAULT_API_BASE, latestMergeSourcePatchset, mergeRequestCommentTrigger, mergeRequestTrigger, normalizeComment, normalizeMergeRequest,
  normalizePatchset, normalizeRepository, pollCodeupRound, readToken, sendCodeup, watchCodeup, type CodeupConfig,
} from '../packages/dsh-superagent-codeup-watch/index.js'

const ORG = 'org1'
const REPO_ID = '123'
const REPO = 'team/app'
const ACCOUNT = 'agent'
const TOKEN_ENV = 'CODEUP_TEST_TOKEN'
const TOKEN = 'unit-test-credential'
const repo = { organizationId: ORG, repositoryId: REPO_ID, repository: REPO, pathWithNamespace: REPO,
  webUrl: `https://codeup.aliyun.com/${ORG}/${REPO}` }
const configValue = (overrides: Partial<CodeupConfig> = {}): CodeupConfig => CodeupConfigSchema.parse({
  organizationId: ORG, repository: REPO, account: ACCOUNT, tokenEnv: TOKEN_ENV, pollSeconds: 30,
  observeMergeRequests: true, observeComments: true, ...overrides,
})
const authorRaw = (username: string, name = username) => ({ userId: `u-${username}`, username, name, state: 'active' })
const mrRaw = (overrides: Record<string, unknown> = {}) => ({
  localId: 7, projectId: 123, title: 'Fix the header', description: '@agent please take a look', state: 'UNDER_REVIEW',
  author: authorRaw('alice', 'Alice'), createdAt: '2026-12-30T07:00:00Z', updatedAt: '2026-12-30T07:00:00Z',
  webUrl: `https://codeup.aliyun.com/${ORG}/${REPO}/change/7`,
  detailUrl: `https://codeup.aliyun.com/${ORG}/${REPO}/change/7`, ...overrides,
})
const mrDetailRaw = (overrides: Record<string, unknown> = {}) => ({
  localId: 7, projectId: 123, title: 'Fix the header', description: '@agent please take a look',
  author: authorRaw('alice', 'Alice'), createTime: '2026-12-30T07:00:00Z', updateTime: '2026-12-30T07:00:00Z',
  status: 'UNDER_REVIEW', detailUrl: `https://codeup.aliyun.com/${ORG}/${REPO}/change/7`, ...overrides,
})
const commentRaw = (overrides: Record<string, unknown> = {}) => ({
  comment_biz_id: '10', content: '@agent please fix', author: authorRaw('bob', 'Bob'),
  comment_time: '2026-12-30T07:01:00Z', last_edit_time: '2026-12-30T07:01:00Z',
  comment_type: 'GLOBAL_COMMENT', resolved: false, ...overrides,
})
const patchsetRaw = (overrides: Record<string, unknown> = {}) => ({
  commitId: '45ede4680536406d793e0e629bc771cb9fcaa153', createTime: '2026-12-30T07:00:00Z',
  patchSetBizId: 'patchset-source', patchSetName: '版本 1', ref: 'null', relatedMergeItemType: 'MERGE_SOURCE',
  shortId: '45ede468', versionNo: 1, ...overrides,
})
const mr = () => normalizeMergeRequest(mrRaw())!
const comment = (overrides: Record<string, unknown> = {}) => normalizeComment(commentRaw(overrides))!

function host(overrides: Partial<SourceContextDeps> & { config?: Partial<CodeupConfig> } = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'codeup-')), 'db.sqlite'))
  const settings = SettingsSchema.parse({
    policy: { sources: { codeup: { allowed: [{ id: 'alice', name: 'Alice' }], bots: [{ id: 'ci-bot' }] } } },
    eval: { mode: 'auto' },
    sources: { codeup: { enabled: true, config: { organizationId: ORG, repository: REPO, account: ACCOUNT, tokenEnv: TOKEN_ENV,
      pollSeconds: 30, observeMergeRequests: true, observeComments: true, ...overrides.config } } },
  })
  store.saveSettings(settings)
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  const deployment = testDeployment()
  sources.register(codeupKind)
  const assessor: Assessor = { request: vi.fn(async () => {}) }
  const executor: Executor = { start: vi.fn(async () => {}), deliver: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const outbox = { send: () => {}, status: () => undefined, withdraw: () => {} }
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources), assessor, executor, outbox })
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const receive = vi.fn(async (trigger: Trigger) => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  const { config: _config, ...rest } = overrides
  const parts: SourceContextDeps = { store, engine, outbox: { send: message => { store.receipts.add(message) } }, commands, sources,
    deployment, ready: Promise.resolve(), configured: () => true, receive, ...rest }
  return { ...parts, ctx: sourceContextOf(parts, codeupKind), health: board.all, store, engine, commands, receive, board }
}

type Call = { method: string; path: string; url: string; query: Record<string, string>; headers: Record<string, string>; body?: unknown }
function mockFetch(routes: Record<string, unknown>, calls: Call[] = []): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]))
    calls.push({ method, path: url.pathname, url: url.toString(), query: Object.fromEntries(url.searchParams), headers,
      ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) } : {}) })
    const route = routes[`${method} ${url.pathname}`]
    const value = typeof route === 'function' ? (route as (call: Call) => unknown)(calls.at(-1)!) : route
    if (value === undefined) return new Response(JSON.stringify({ errorMessage: 'not found' }), { status: 404 })
    if (value instanceof Response) return value
    const wrapped = typeof value === 'object' && value && 'status' in value && 'payload' in value
      && typeof (value as { status: unknown }).status === 'number'
    const status = wrapped ? Number((value as { status: number }).status) : 200
    const payload = wrapped ? (value as { payload: unknown }).payload : value
    return new Response(JSON.stringify(payload), { status })
  }) as typeof fetch
}
const orgPath = (suffix = '') => `/oapi/v1/codeup/organizations/${ORG}${suffix}`
const repoListPath = orgPath('/repositories')
const changeRequestsPath = orgPath('/changeRequests')
const apiPath = (suffix = '') => `${orgPath(`/repositories/${REPO_ID}`)}${suffix}`
const commentsListPath = apiPath('/changeRequests/7/comments/list')
const commentsCreatePath = apiPath('/changeRequests/7/comments')
const patchesPath = apiPath('/changeRequests/7/diffs/patches')
const options = (fetchImpl: typeof fetch) => ({ fetch: fetchImpl, env: { [TOKEN_ENV]: TOKEN } })

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('Codeup translation', () => {
  it('normalizes Codeup payloads and builds stable merge request and comment Triggers', () => {
    expect(normalizeRepository({ id: 123, pathWithNamespace: REPO, webUrl: 'https://codeup.aliyun.com/org1/team/app' }))
      .toEqual({ id: '123', pathWithNamespace: REPO, webUrl: 'https://codeup.aliyun.com/org1/team/app', defaultBranch: '' })
    const request = mr()
    expect(request).toMatchObject({ localId: 7, title: 'Fix the header', author: { id: 'alice', name: 'Alice', bot: false } })
    expect(normalizeMergeRequest(mrDetailRaw({ localId: 8, title: 'Detail', createTime: '2026-12-30T08:00:00Z',
      updateTime: '2026-12-30T08:05:00Z', status: 'UNDER_REVIEW', detailUrl: `https://codeup.aliyun.com/${ORG}/${REPO}/change/8` })))
      .toMatchObject({ localId: 8, createdAt: '2026-12-30T08:00:00.000Z', updatedAt: '2026-12-30T08:05:00.000Z',
        state: 'UNDER_REVIEW', webUrl: `https://codeup.aliyun.com/${ORG}/${REPO}/change/8` })
    const trigger = mergeRequestTrigger(request, ACCOUNT, repo)!
    expect(trigger).toMatchObject({
      id: codeupKey('codeup-mr', `${ORG}/${REPO_ID}`, '7'), source: 'codeup', threads: [{ source: 'codeup', id: '7' }],
      actor: { source: 'codeup', id: 'alice' }, human: true, addressed: 'mention',
      channel: { source: 'codeup', thread: 'codeup:7', address: { organizationId: ORG, repositoryId: REPO_ID, localId: '7',
        repository: REPO, url: `https://codeup.aliyun.com/${ORG}/${REPO}/change/7` } },
      meta: { organizationId: ORG, repositoryId: REPO_ID, repository: REPO, localId: 7, kind: 'merge_request', isPr: true, title: 'Fix the header' },
    })
    expect(mergeRequestTrigger({ ...request, author: { id: ACCOUNT, name: '', bot: false } }, ACCOUNT, repo)).toBeUndefined()
    expect(mergeRequestTrigger({ ...request, description: 'This is by an automated agent, not a human.\n@agent' }, ACCOUNT, repo)).toBeUndefined()
    expect(automatedBody('<!-- dsh-superagent:reply-1 -->')).toBe(true)

    const reply = mergeRequestCommentTrigger(comment({ parent_comment_biz_id: '9', filePath: 'src/a.ts', line_number: 12 }),
      request, ACCOUNT, repo)!
    expect(reply).toMatchObject({
      id: codeupKey('codeup-comment', `${ORG}/${REPO_ID}`, '7', '10', '2026-12-30T07:01:00.000Z'), source: 'codeup',
      threads: [{ source: 'codeup', id: '7' }], actor: { source: 'codeup', id: 'bob' }, human: true, addressed: 'mention',
      text: 'src/a.ts:12\n\n@agent please fix', meta: { kind: 'comment', commentId: '10', inReplyTo: '9', path: 'src/a.ts', line: 12 },
    })
    expect(mergeRequestCommentTrigger(comment({ last_edit_time: '2026-12-30T07:02:00Z' }), request, ACCOUNT, repo)!.id).not.toBe(reply.id)
    expect(mergeRequestCommentTrigger(comment({ author: authorRaw(ACCOUNT) }), request, ACCOUNT, repo)).toBeUndefined()
    expect(mergeRequestCommentTrigger(comment({ content: 'looks good' }), request, ACCOUNT, repo)).not.toHaveProperty('addressed')
    expect(mergeRequestCommentTrigger(comment({ author: { ...authorRaw('ci-bot'), type: 'Bot' } }), request, ACCOUNT, repo))
      .toMatchObject({ human: false, actor: { source: 'codeup', id: 'ci-bot' } })
    expect(mergeRequestCommentTrigger(comment({ is_deleted: true }), request, ACCOUNT, repo)).toBeUndefined()
  })

  it('declares the installed Source configuration, Policy rows, search and environment for the Sources page', () => {
    const config = configValue()
    expect(DEFAULT_API_BASE).toBe('https://openapi-rdc.aliyuncs.com')
    expect(CodeupConfigSchema.parse({}).apiBase).toBe(DEFAULT_API_BASE)
    const apiField = codeupKind.fields.find(field => field.key === 'apiBase')!
    expect(apiField.hint).toEqual({ zh: `默认 ${DEFAULT_API_BASE}。`, en: `Defaults to ${DEFAULT_API_BASE}.` })
    expect(configComplete(config)).toBe(true)
    expect(configComplete(configValue({ organizationId: '' }))).toBe(false)
    expect(codeupKind.scope!({ meta: { kind: 'merge_request' } }, config)).toEqual({ listened: true, observed: true, row: 'mergeRequests' })
    expect(codeupKind.scope!({ meta: { kind: 'comment' } }, configValue({ observeComments: false })))
      .toEqual({ listened: true, observed: false, row: 'comments' })
    expect(codeupKind.policy!.rows!(config)).toEqual([
      { id: 'mergeRequests', label: { zh: '新合并请求', en: 'New merge requests' }, note: { zh: '全部', en: 'All' },
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } },
      { id: 'comments', label: { zh: '合并请求评论', en: 'Merge request comments' }, note: { zh: '全部', en: 'All' },
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } },
    ])
    expect(codeupKind.policy!.schema.parse({ allowed: [{ id: 'alice', name: 'Alice' }], bots: [{ id: 'ci-bot' }] }))
      .toEqual({ allowed: [{ id: 'alice', name: 'Alice' }], bots: [{ id: 'ci-bot' }] })
    expect(() => codeupKind.policy!.schema.parse({ allowed: [{ id: 'bad id' }] })).toThrow()
    expect(codeupKind.find!(`https://codeup.aliyun.com/${ORG}/${REPO}/change/7#comment-10`)).toEqual({ threads: ['codeup:7'], terms: [] })
    expect(codeupKind.find!('please check !12')).toEqual({ threads: ['codeup:12'], terms: [] })
    expect(codeupKind.find!('nothing')).toEqual({ threads: [], terms: [] })
    expect(codeupKind.channel!.allowed!(codeupChannel(ORG, REPO_ID, 7, '', REPO).address, config)).toBe(true)
    expect(codeupKind.channel!.allowed!(codeupChannel(ORG, REPO_ID, 7, '', 'other/repo').address, config)).toBe(false)
    expect(codeupKind.channel!.link({ localId: '7', url: 'https://codeup.aliyun.com/org1/team/app/change/7' }, {}))
      .toEqual({ url: 'https://codeup.aliyun.com/org1/team/app/change/7', label: { zh: 'Codeup 合并请求 !7', en: 'Codeup merge request !7' } })
    expect(codeupKind.environment!.values({ deployment: testDeployment(), config,
      trigger: mergeRequestTrigger(mr(), ACCOUNT, repo) })).toEqual({
      DSH_SUPERAGENT_CODEUP_ORGANIZATION: ORG, DSH_SUPERAGENT_CODEUP_REPOSITORY: REPO,
      DSH_SUPERAGENT_CODEUP_ACCOUNT: ACCOUNT, DSH_SUPERAGENT_CODEUP_MR: '7',
    })
    expect(codeupKind.environment!.values({ deployment: testDeployment(), config })).toMatchObject({ DSH_SUPERAGENT_CODEUP_MR: '' })
    const trigger = mergeRequestCommentTrigger(comment(), mr(), ACCOUNT, repo)!
    const sources = new SourceRegistry(() => SettingsSchema.parse({
      policy: { sources: { codeup: { allowed: [{ id: 'bob', name: 'Bob' }] } } },
      sources: { codeup: { enabled: true, config: { organizationId: ORG, repository: REPO, account: ACCOUNT } } },
      eval: { mode: 'auto' },
    }))
    sources.register(codeupKind)
    expect(settingsPolicy(SettingsSchema.parse({
      policy: { sources: { codeup: { allowed: [{ id: 'bob', name: 'Bob' }] } } }, eval: { mode: 'auto' },
    }), sources).gate(trigger, { key: 'codeup:7', ref: { source: 'codeup', id: '7' }, createdAt: '', subscriptions: [], correlated: [], pending: [], meta: {} }, []))
      .toMatchObject({ admissible: true, strength: 'explicit', basis: { via: 'addressed', sender: 'Bob', addressed: 'mention' } })
  })

  it('displays an installed Codeup Source card and Policy form through the generic settings view', () => {
    const h = host()
    const view = settingsView(h.store, h.sources, h.health, { deployment: testDeployment() }, '/tmp/state')
    const card = view.sources.find(source => source.id === 'codeup')!
    expect(card).toMatchObject({ installed: true, title: { zh: '阿里云 Codeup', en: 'Aliyun Codeup' },
      value: { enabled: true, config: expect.objectContaining({ organizationId: ORG, repository: REPO, account: ACCOUNT }) }, restarts: [] })
    expect(card.fields.map(field => field.key)).toEqual(['organizationId', 'repository', 'account', 'observeMergeRequests', 'observeComments',
      'pollSeconds', 'failuresBeforeError', 'tokenEnv', 'tokenFile', 'apiBase'])
    expect(card.policy).toMatchObject({ fields: expect.arrayContaining([expect.objectContaining({ key: 'allowed' })]),
      rows: expect.arrayContaining([expect.objectContaining({ id: 'mergeRequests' }), expect.objectContaining({ id: 'comments' })]) })
    expect(view.environment.variables.find(group => group.owner === 'codeup')?.variables.map(variable => variable.key))
      .toEqual(['DSH_SUPERAGENT_CODEUP_ORGANIZATION', 'DSH_SUPERAGENT_CODEUP_REPOSITORY', 'DSH_SUPERAGENT_CODEUP_ACCOUNT', 'DSH_SUPERAGENT_CODEUP_MR'])
    h.store.close()
  })
})

describe('Codeup polling', () => {
  it('reads recent merge requests and comments once, advances cursors, and reports ready health', async () => {
    const now = Date.now()
    const t0 = new Date(now - 300_000).toISOString()
    const tMr = new Date(now - 60_000).toISOString()
    const tComment = new Date(now - 30_000).toISOString()
    const h = host()
    h.store.set('codeup-since', t0)
    const calls: Call[] = []
    const fetchImpl = mockFetch({
      [`GET ${repoListPath}`]: [{ id: 123, pathWithNamespace: REPO, webUrl: `https://codeup.aliyun.com/${ORG}/${REPO}` }],
      [`GET ${changeRequestsPath}`]: [mrRaw({ createdAt: tMr, updatedAt: tMr })],
      [`POST ${commentsListPath}`]: [
        commentRaw({ comment_biz_id: '10', content: '@agent please fix', author: authorRaw('alice', 'Alice'),
          comment_time: tComment, last_edit_time: tComment }),
        commentRaw({ comment_biz_id: '11', content: 'agent own comment', author: authorRaw(ACCOUNT),
          comment_time: tComment, last_edit_time: tComment }),
        commentRaw({ comment_biz_id: '12', content: 'old comment', comment_time: new Date(now - 400_000).toISOString(),
          last_edit_time: new Date(now - 400_000).toISOString() }),
      ],
    }, calls)
    expect(await pollCodeupRound(h.ctx, new AbortController().signal, options(fetchImpl))).toBe(2)
    expect(h.receive).toHaveBeenCalledTimes(2)
    expect(h.receive.mock.calls[0]![0]).toMatchObject({ source: 'codeup', threads: [{ source: 'codeup', id: '7' }],
      actor: { source: 'codeup', id: 'alice' }, addressed: 'mention', meta: { kind: 'merge_request', localId: 7 } })
    expect(h.receive.mock.calls[1]![0]).toMatchObject({ source: 'codeup', threads: [{ source: 'codeup', id: '7' }],
      actor: { source: 'codeup', id: 'alice' }, addressed: 'mention', meta: { kind: 'comment', commentId: '10' } })
    expect(await h.receive.mock.results[0]!.value).toBe('stored')
    const thread = h.store.threads.get('codeup:7')!
    expect(settingsPolicy(h.store.settings(), h.sources).gate(h.receive.mock.calls[1]![0], thread, []))
      .toMatchObject({ admissible: true, strength: 'explicit', basis: { via: 'addressed', sender: 'Alice' } })
    expect(h.store.get('codeup-repo:org1:team/app')).toMatchObject({ repositoryId: REPO_ID })
    expect(h.store.get('codeup-cursor:7')).toEqual(expect.any(String))
    expect(h.store.get('codeup-since')).toEqual(expect.any(String))
    expect(h.store.threads.get('codeup:7')?.meta).toMatchObject({ label: '!7 Fix the header', url: `https://codeup.aliyun.com/${ORG}/${REPO}/change/7`,
      facts: { number: { value: '!7' } } })
    expect(h.health.codeup).toMatchObject({ state: 'ready', detail: '2 new triggers' })
    expect(calls.every(call => call.headers['x-yunxiao-token'] === TOKEN)).toBe(true)
    expect(calls.every(call => !call.url.includes(TOKEN) && !('accessToken' in call.query))).toBe(true)
    expect(calls.find(call => call.path === repoListPath)!.query.search).toBe('app')
    const listCall = calls.find(call => call.path === changeRequestsPath)!
    expect(listCall.query).toMatchObject({ projectIds: REPO_ID, orderBy: 'updated_at', sort: 'desc' })
    expect(listCall.query).not.toHaveProperty('state')
    expect(calls.find(call => call.path === commentsListPath)).toMatchObject({ method: 'POST', body: {} })
    // A second round with no changed merge requests does not ingest the same items again.
    expect(await pollCodeupRound(h.ctx, new AbortController().signal, options(fetchImpl))).toBe(0)
    expect(h.receive).toHaveBeenCalledTimes(2)
    h.store.close()
  })

  it('does not observe unaddressed merge requests or comments when their observe switches are off', async () => {
    const now = Date.now()
    const t0 = new Date(now - 300_000).toISOString()
    const tMr = new Date(now - 60_000).toISOString()
    const h = host({ config: { observeMergeRequests: false, observeComments: false } })
    h.store.set('codeup-since', t0)
    const fetchImpl = mockFetch({
      [`GET ${repoListPath}`]: [{ id: 123, pathWithNamespace: REPO }],
      [`GET ${changeRequestsPath}`]: [mrRaw({ description: 'no mention here', createdAt: tMr, updatedAt: tMr })],
      [`POST ${commentsListPath}`]: [
        commentRaw({ comment_biz_id: '10', content: 'no mention here', author: authorRaw('alice', 'Alice'),
          comment_time: tMr, last_edit_time: tMr }),
      ],
    })
    expect(await pollCodeupRound(h.ctx, new AbortController().signal, options(fetchImpl))).toBe(2)
    expect(h.receive).toHaveBeenCalledTimes(2)
    const policy = settingsPolicy(h.store.settings(), h.sources)
    const thread = { key: 'codeup:7', ref: { source: 'codeup', id: '7' }, createdAt: '', subscriptions: [], correlated: [], pending: [], meta: {} }
    for (const [trigger] of h.receive.mock.calls) {
      expect(trigger).not.toHaveProperty('addressed')
      expect(policy.gate(trigger, thread, [])).toEqual({ admissible: false, reason: 'no_mention' })
    }
    h.store.close()
  })

  it('polls subscribed Threads outside the recent stream and records a comment read failure without advancing the global cursor', async () => {
    const now = Date.now()
    const t0 = new Date(now - 300_000).toISOString()
    const tComment = new Date(now - 30_000).toISOString()
    const h = host()
    h.store.set('codeup-since', t0)
    h.store.threads.save({ key: 'codeup:7', ref: { source: 'codeup', id: '7' }, createdAt: t0, subscriptions: ['ticket-1'],
      correlated: [], pending: [], meta: {} })
    const oldMr = mrDetailRaw({ description: 'old', createTime: new Date(now - 400_000).toISOString(),
      updateTime: new Date(now - 400_000).toISOString() })
    const fetchImpl = mockFetch({
      [`GET ${repoListPath}`]: [{ id: 123, pathWithNamespace: REPO }],
      [`GET ${changeRequestsPath}`]: [],
      [`GET ${apiPath('/changeRequests/7')}`]: oldMr,
      [`POST ${commentsListPath}`]: { status: 500, payload: { errorMessage: 'boom' } },
    })
    await expect(pollCodeupRound(h.ctx, new AbortController().signal, options(fetchImpl))).rejects.toThrow('Codeup reads failed')
    expect(h.store.get('codeup-since')).toBe(t0)
    expect(h.store.threads.get('codeup:7')?.meta.pollError).toContain('boom')
    const calls: Call[] = []
    const okFetch = mockFetch({
      [`GET ${repoListPath}`]: [{ id: 123, pathWithNamespace: REPO }],
      [`GET ${changeRequestsPath}`]: [],
      [`GET ${apiPath('/changeRequests/7')}`]: oldMr,
      [`POST ${commentsListPath}`]: [
        commentRaw({ comment_biz_id: '20', content: '@agent from a subscribed thread', comment_time: tComment, last_edit_time: tComment }),
      ],
    }, calls)
    expect(await pollCodeupRound(h.ctx, new AbortController().signal, options(okFetch))).toBe(1)
    expect(h.receive.mock.calls[0]![0]).toMatchObject({ meta: { kind: 'comment', commentId: '20' }, addressed: 'mention' })
    expect(h.store.threads.get('codeup:7')?.meta.pollError).toBeUndefined()
    h.store.close()
  })
})

describe('Codeup replies and thread context', () => {
  it('reads a token from the configured environment variable or token file', async () => {
    vi.stubEnv(TOKEN_ENV, TOKEN)
    expect(await readToken(configValue())).toBe(TOKEN)
    const dir = mkdtempSync(join(tmpdir(), 'codeup-token-'))
    const file = join(dir, 'token.txt')
    try {
      writeFileSync(file, `${TOKEN}\nsecond line\n`)
      expect(await readToken(configValue({ tokenFile: file }))).toBe(TOKEN)
      writeFileSync(file, '\n')
      await expect(readToken(configValue({ tokenFile: file }))).rejects.toThrow('empty')
      vi.stubEnv(TOKEN_ENV, '')
      await expect(readToken(configValue())).rejects.toThrow(`not set in ${TOKEN_ENV}`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('posts one idempotent merge request comment with the latest MERGE_SOURCE patchset and documented global-comment body', async () => {
    vi.stubEnv(TOKEN_ENV, TOKEN)
    const config = configValue()
    const message = { id: 'reply-1', channel: codeupChannel(ORG, REPO_ID, 7, `https://codeup.aliyun.com/${ORG}/${REPO}/change/7`, REPO),
      text: 'Done', kind: 'reply' as const }
    const calls: Call[] = []
    const existing = mockFetch({ [`POST ${commentsListPath}`]: [
      commentRaw({ comment_biz_id: '1', content: 'Done\n\n<!-- dsh-superagent:reply-1 -->' }),
    ] }, calls)
    vi.stubGlobal('fetch', existing)
    expect(await sendCodeup({} as never, message, config)).toBe('sent')
    expect(calls.map(call => call.method)).toEqual(['POST'])
    const created: Call[] = []
    const patches = [
      patchsetRaw({ patchSetBizId: 'source-old', versionNo: 1, createTime: '2026-12-30T07:00:00Z' }),
      patchsetRaw({ patchSetBizId: 'target-newest', relatedMergeItemType: 'MERGE_TARGET', versionNo: 5, createTime: '2026-12-30T08:00:00Z' }),
      patchsetRaw({ patchSetBizId: 'source-latest', versionNo: 3, createTime: '2026-12-30T07:30:00Z' }),
    ]
    expect(latestMergeSourcePatchset(patches.map(raw => normalizePatchset(raw)!))).toBe('source-latest')
    const createFetch = mockFetch({
      [`POST ${commentsListPath}`]: [],
      [`GET ${patchesPath}`]: patches,
      [`POST ${commentsCreatePath}`]: commentRaw({ comment_biz_id: '99', content: 'Done\n\n<!-- dsh-superagent:reply-1 -->' }),
    }, created)
    vi.stubGlobal('fetch', createFetch)
    expect(await sendCodeup({} as never, message, config)).toBe('sent')
    expect(created.map(call => `${call.method} ${call.path}`)).toEqual([
      `POST ${commentsListPath}`, `GET ${patchesPath}`, `POST ${commentsCreatePath}`,
    ])
    expect(created[0]).toMatchObject({ path: commentsListPath, body: {} })
    expect(created[1]!.method).toBe('GET')
    expect(created[1]!.query).not.toHaveProperty('accessToken')
    expect(created[2]!.body).toEqual({ comment_type: 'GLOBAL_COMMENT', content: 'Done\n\n<!-- dsh-superagent:reply-1 -->',
      draft: false, resolved: false, patchset_biz_id: 'source-latest' })
    expect(created[2]!.body).toMatchObject({ comment_type: 'GLOBAL_COMMENT', patchset_biz_id: 'source-latest' })
    expect(created[2]!.headers['x-yunxiao-token']).toBe(TOKEN)
    expect(created[2]!.url).not.toContain(TOKEN)
    expect(created[2]!.query).not.toHaveProperty('accessToken')
    vi.stubGlobal('fetch', mockFetch({ [`POST ${commentsListPath}`]: { status: 404, payload: { errorMessage: 'gone' } } }))
    expect(await sendCodeup({} as never, message, config)).toBe('gone')
    vi.stubGlobal('fetch', mockFetch({ [`POST ${commentsListPath}`]: { status: 500, payload: { errorMessage: 'boom' } } }))
    await expect(sendCodeup({} as never, message, config)).rejects.toThrow('boom')
  })

  it('fails without posting when a merge request has no MERGE_SOURCE patchset', async () => {
    vi.stubEnv(TOKEN_ENV, TOKEN)
    const config = configValue()
    const message = { id: 'reply-2', channel: codeupChannel(ORG, REPO_ID, 7, `https://codeup.aliyun.com/${ORG}/${REPO}/change/7`, REPO),
      text: 'Done', kind: 'reply' as const }
    for (const patches of [[], [patchsetRaw({ patchSetBizId: 'target-only', relatedMergeItemType: 'MERGE_TARGET', versionNo: 4 })]]) {
      const calls: Call[] = []
      vi.stubGlobal('fetch', mockFetch({
        [`POST ${commentsListPath}`]: [],
        [`GET ${patchesPath}`]: patches,
        [`POST ${commentsCreatePath}`]: commentRaw({ comment_biz_id: '99' }),
      }, calls))
      await expect(sendCodeup({} as never, message, config)).rejects.toThrow('MERGE_SOURCE')
      expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([`POST ${commentsListPath}`, `GET ${patchesPath}`])
    }
  })

  it('reads merge request description and comments, the replied-to comment, and its message id', async () => {
    vi.stubEnv(TOKEN_ENV, TOKEN)
    const config = configValue()
    const mrTrigger = mergeRequestTrigger(mr(), ACCOUNT, repo)!
    const context = codeupKind.threadContext!
    expect(context.messageId(mrTrigger)).toBe('mr:7')
    const commentTrigger = mergeRequestCommentTrigger(comment({ comment_biz_id: '10' }), mr(), ACCOUNT, repo)!
    expect(context.messageId(commentTrigger)).toBe('comment:10')
    const calls: Call[] = []
    const fetchImpl = mockFetch({
      [`GET ${apiPath('/changeRequests/7')}`]: mrDetailRaw(),
      [`POST ${commentsListPath}`]: [
        commentRaw({ comment_biz_id: '10' }),
        commentRaw({ comment_biz_id: '11', parent_comment_biz_id: '9', filePath: 'src/a.ts', line_number: 12, content: 'follow up' }),
      ],
    }, calls)
    vi.stubGlobal('fetch', fetchImpl)
    const thread = await context.read(new Commands(() => testDeployment(), {}, new AbortController().signal), mrTrigger, 'thread', undefined, config)
    expect(thread.messages[0]).toMatchObject({ id: 'mr:7', from: 'alice', text: 'Fix the header\n\n@agent please take a look' })
    expect(thread.messages).toHaveLength(3)
    expect(thread.messages[2]).toMatchObject({ id: 'comment:11', from: 'bob', text: 'src/a.ts:12\n\nfollow up', reply_to: 'comment:9' })
    expect(thread).not.toHaveProperty('next')
    expect(calls.find(call => call.path === commentsListPath)).toMatchObject({ method: 'POST', body: {} })
    const root = await context.read(new Commands(() => testDeployment(), {}, new AbortController().signal), mrTrigger, 'root', undefined, config)
    expect(root.messages).toEqual([expect.objectContaining({ id: 'mr:7' })])
    expect(root.body.mergeRequest).toMatchObject({ localId: 7, title: 'Fix the header' })
    const parentCalls: Call[] = []
    vi.stubGlobal('fetch', mockFetch({ [`POST ${commentsListPath}`]: [commentRaw({ comment_biz_id: '9', content: 'parent' })] }, parentCalls))
    const parent = await context.read(new Commands(() => testDeployment(), {}, new AbortController().signal),
      { ...commentTrigger, meta: { ...commentTrigger.meta, inReplyTo: '9' } }, 'parent', undefined, config)
    expect(parent.messages).toEqual([expect.objectContaining({ id: 'comment:9', text: 'parent' })])
    expect(parent.body.parent).toMatchObject({ id: '9', content: 'parent' })
  })
})

describe('Codeup component', () => {
  it('declares the component package with localized titles, descriptions and bundled entry files', () => {
    const root = join(import.meta.dirname, '..', 'packages', 'dsh-superagent-codeup-watch')
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; exports: Record<string, string>; files: string[];
      dependencies: Record<string, string> }
    expect(pkg.name).toBe('dsh-superagent-codeup-watch')
    expect(pkg.exports['./locale/*.json']).toBe('./locale/*.json')
    expect(pkg.dependencies).toEqual({ zod: '4.6.6' })
    for (const file of ['index.js', 'api.js', 'trigger.js', 'README.md', 'locale/*.json']) expect(pkg.files).toContain(file)
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    expect(readme).toContain(DEFAULT_API_BASE)
    expect(readme).not.toContain('openapi.aliyuncs.com')
    const en = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')) as { meta: { title: string; description: string } }
    const zh = JSON.parse(readFileSync(join(root, 'locale', 'zh.json'), 'utf8')) as { meta: { title: string; description: string } }
    for (const locale of [en, zh]) {
      expect(locale.meta.title.trim()).not.toBe('')
      expect(locale.meta.description.trim()).not.toBe('')
    }
    expect(zh.meta.title).not.toBe(en.meta.title)
    expect(zh.meta.description).not.toBe(en.meta.description)
  })

  it('registers its kind in an effect, reports setup pending and disposes cleanly', async () => {
    const unregister = vi.fn()
    const report = vi.fn()
    const source = { ready: Promise.resolve(), configured: () => false, report, config: () => undefined }
    const orchestrator = { sources: { register: vi.fn(() => unregister) }, context: vi.fn(() => source) }
    const cleanups: (() => unknown)[] = []
    applyCodeup({ orchestrator, effect: (fn: () => () => unknown, label: string) => {
      expect(label).toBe('codeup: source'); cleanups.push(fn()); return () => {}
    } } as never)
    expect(orchestrator.sources.register).toHaveBeenCalledWith(codeupKind)
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('codeup', expect.objectContaining({ state: 'paused', code: 'setupPending' })))
    await Promise.all(cleanups.map(cleanup => cleanup()))
    expect(unregister).toHaveBeenCalledTimes(1)
  })

  it('keeps polling failures quiet until the configured threshold, then reports pollFailures and recovers', async () => {
    const report = vi.fn()
    let configured = true
    const calls: Call[] = []
    let fail = true
    const fetchImpl = mockFetch({
      [`GET ${repoListPath}`]: (call: Call) => {
        calls.push(call)
        return fail ? { status: 500, payload: { errorMessage: 'temporary' } } : [{ id: 123, pathWithNamespace: REPO }]
      },
      [`GET ${changeRequestsPath}`]: [],
    })
    const config = { ...configValue({ failuresBeforeError: 2 }), pollSeconds: 0.01 }
    const ctx = {
      ready: Promise.resolve(), configured: () => configured, config: () => config, report,
      state: { get: () => undefined, set: () => {} }, threads: { subscribed: () => [], get: () => undefined, describe: () => {}, patch: () => {} },
      receive: vi.fn(async () => 'stored'),
    }
    const controller = new AbortController()
    const running = watchCodeup(ctx as never, controller.signal, { fetch: fetchImpl, env: { [TOKEN_ENV]: TOKEN } })
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('codeup', expect.objectContaining({ state: 'error', code: 'pollFailures' })))
    fail = false
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('codeup', expect.objectContaining({ state: 'ready' })))
    controller.abort()
    await running
  })
})
