/** Aliyun Codeup Source kind, polling loop and standalone Cordis component. */
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { CodeupClient, CodeupConfigSchema, CodeupError, DEFAULT_API_BASE, configComplete } from './api.js'
import {
  SOURCE, codeupChannel, codeupThread, mergeRequestCommentTrigger, mergeRequestTrigger, mergeRequestUrl,
} from './trigger.js'

export { SOURCE, codeupChannel, codeupThread, mergeRequestTrigger, mergeRequestCommentTrigger, mergeRequestUrl, codeupKey, automatedBody, mentions } from './trigger.js'
export { CodeupClient, CodeupConfigSchema, CodeupError, DEFAULT_API_BASE, configComplete, normalizeAuthor, normalizeRepository, normalizeMergeRequest, normalizeComment, normalizePatchset, latestMergeSourcePatchset, readToken } from './api.js'

const COMPLETE_HINT = 'Codeup organization, repository and account are not set'
const same = (left, right) => String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase()

export const codeupKind = {
  kind: SOURCE,
  title: { zh: '阿里云 Codeup', en: 'Aliyun Codeup' },
  description: { zh: '接收配置仓库的 Codeup 合并请求与评论，并轮询已订阅的合并请求线程。', en: 'Receives merge requests and comments in the configured Codeup repository, and polls subscribed merge request Threads.' },
  schema: CodeupConfigSchema,
  fields: [
    { key: 'organizationId', type: 'text', label: { zh: '组织 ID', en: 'Organization ID' },
      hint: { zh: 'Codeup 组织 ID，可在云效 Codeup 组织页面或 OpenAPI 调用地址中找到。', en: 'The Codeup organization ID, shown in Yunxiao Codeup organization settings or OpenAPI addresses.' } },
    { key: 'repository', type: 'text', label: { zh: '监听的仓库', en: 'Repository' },
      hint: { zh: '仓库数字 ID 或 group/repo 路径。只接收这个仓库的合并请求和评论。', en: 'The numeric repository ID or group/repo path. Only this repository\'s merge requests and comments are received.' } },
    { key: 'account', type: 'text', label: { zh: '智能体的 Codeup 账号', en: 'Agent Codeup account' },
      hint: { zh: '用于识别 @ 智能体的评论，并跳过智能体自己的评论。', en: 'Used to recognize mentions of the agent and skip its own comments.' } },
    { key: 'observeMergeRequests', type: 'switch', label: { zh: '接收仓库里的新合并请求', en: 'Receive new merge requests in the repository' },
      hint: { zh: '打开后，没有 @ 智能体的新合并请求也会收到，由策略的接收表决定是否成为候选。', en: 'New merge requests that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates.' } },
    { key: 'observeComments', type: 'switch', label: { zh: '接收仓库里的合并请求评论', en: 'Receive merge request comments in the repository' },
      hint: { zh: '打开后，合并请求上没有 @ 智能体的评论也会收到，由策略的接收表决定是否成为候选。', en: 'Comments on merge requests that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 30, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次网络中断会在下一次轮询时自动重试，不必报告。', en: 'A single network interruption is retried on the next poll and need not be reported.' } },
    { key: 'tokenEnv', type: 'text', advanced: true, label: { zh: '令牌环境变量', en: 'Token environment variable' },
      hint: { zh: '存放 Codeup 个人访问令牌的环境变量名，默认 CODEUP_ACCESS_TOKEN。令牌不会保存在设置里。', en: 'Environment variable holding the Codeup personal access token; defaults to CODEUP_ACCESS_TOKEN. The token is never stored in settings.' } },
    { key: 'tokenFile', type: 'text', advanced: true, label: { zh: '令牌文件', en: 'Token file' },
      hint: { zh: '可选的令牌文件路径；文件里有令牌时优先于环境变量。', en: 'Optional path to a file containing the token; when set it takes precedence over the environment variable.' } },
    { key: 'apiBase', type: 'text', advanced: true, label: { zh: 'OpenAPI 地址', en: 'OpenAPI base URL' },
      hint: { zh: `默认 ${DEFAULT_API_BASE}。`, en: `Defaults to ${DEFAULT_API_BASE}.` } },
  ],
  health: ['codeup'],
  scope: ({ meta }, config) => {
    const row = meta.kind === 'merge_request' ? 'mergeRequests' : meta.kind === 'comment' ? 'comments' : undefined
    if (!row) return { listened: true, observed: false }
    const observed = row === 'mergeRequests' ? config.observeMergeRequests : config.observeComments
    return { listened: true, observed, row }
  },
  channel: {
    allowed: (address, config) => configComplete(config)
      && address.organizationId === config.organizationId
      && (address.repositoryId === config.repository || same(address.repository, config.repository)),
    send: sendCodeup,
    link: address => ({ url: address.url ?? '', label: { zh: `Codeup 合并请求 !${address.localId ?? ''}`, en: `Codeup merge request !${address.localId ?? ''}` } }),
  },
  threadContext: {
    messageId: trigger => trigger.meta.kind === 'merge_request' ? `mr:${trigger.meta.localId}` : `comment:${trigger.meta.commentId}`,
    read: async (_commands, trigger, part, cursor, config) => readCodeupThread(trigger, part, cursor, config),
  },
  find: query => {
    const match = /codeup\.aliyun\.com\/[^\s]*\/(?:change|merge_request|merge-requests)\/(\d+)/i.exec(query.trim())
      ?? /(?:^|\s)!(\d+)(?=\s|$)/.exec(query)
    return { threads: match ? [codeupThread(match[1])] : [], terms: [] }
  },
  policy: {
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_.-]+$/), name: z.string().trim().max(100).optional() }).strict()).default([]),
      bots: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_.-]+$/), name: z.string().trim().max(100).optional() }).strict()).optional(),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的 Codeup 账号', en: 'Codeup accounts that may originate work' },
        columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_.-]+' },
          { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
      { key: 'bots', type: 'rows', label: { zh: '评论可以成为候选的机器人', en: 'Bots whose comments may become candidates' },
        hint: { zh: '名单里的机器人账号的评论在来源收到时成为推断的候选，交给评估；它们不能发起明确的请求，也不能停止工单。', en: 'A comment of a bot account on this list becomes an inferred candidate for assessment when the Source receives it. Such a comment never makes an explicit request or stops a ticket.' },
        columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_.-]+' },
          { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '名单里的账号在合并请求描述或评论里 @ 智能体的 Codeup 账号。', en: 'An account on the list mentions the agent\'s Codeup account in a merge request description or comment.' },
    rows(stored) {
      const config = CodeupConfigSchema.partial().parse(stored)
      const note = observed => observed ? { zh: '全部', en: 'All' } : { zh: '仅 @', en: '@ only' }
      const row = (id, label, observed) => ({ id, label, note: note(observed),
        cells: { listedUnaddressed: !!observed, unlistedAddressed: true, unlistedUnaddressed: !!observed } })
      return [row('mergeRequests', { zh: '新合并请求', en: 'New merge requests' }, config.observeMergeRequests),
        row('comments', { zh: '合并请求评论', en: 'Merge request comments' }, config.observeComments)]
    },
  },
  environment: {
    variables: [
      { key: 'DSH_SUPERAGENT_CODEUP_ORGANIZATION', description: { zh: '这个来源监听的 Codeup 组织 ID', en: 'The Codeup organization ID this Source watches' } },
      { key: 'DSH_SUPERAGENT_CODEUP_REPOSITORY', description: { zh: '这个来源监听的仓库 ID 或路径', en: 'The repository ID or path this Source watches' } },
      { key: 'DSH_SUPERAGENT_CODEUP_ACCOUNT', description: { zh: '智能体的 Codeup 账号', en: 'The agent\'s Codeup account' } },
      { key: 'DSH_SUPERAGENT_CODEUP_MR', description: { zh: '接下工单的合并请求编号；工单不是从 Codeup 来的时为空', en: 'Number of the merge request that started the ticket; empty when the ticket did not start on Codeup' } },
    ],
    values: ({ config, trigger }) => ({
      DSH_SUPERAGENT_CODEUP_ORGANIZATION: config.organizationId ?? '',
      DSH_SUPERAGENT_CODEUP_REPOSITORY: config.repository ?? '',
      DSH_SUPERAGENT_CODEUP_ACCOUNT: config.account ?? '',
      DSH_SUPERAGENT_CODEUP_MR: trigger?.source === SOURCE ? String(trigger.meta.localId ?? '') : '',
    }),
  },
}

const cursorBefore = iso => new Date(Date.parse(iso) - 5_000).toISOString()
const HORIZON_MS = 24 * 3600_000
const stopped = (ctx, signal) => !!signal?.aborted || !ctx.config(SOURCE)
const repoCacheKey = config => `codeup-repo:${config.organizationId}:${config.repository}`
const cursorKey = localId => `codeup-cursor:${localId}`

async function resolveRepository(ctx, config, options, signal) {
  const cached = ctx.state.get(repoCacheKey(config))
  if (cached?.repositoryId) return cached
  const client = new CodeupClient(config, { ...options, signal })
  const repo = await client.resolveRepository()
  ctx.state.set(repoCacheKey(config), repo)
  return repo
}

async function intakeMergeRequest(ctx, config, repo, mr, client, round, signal) {
  if (round.seen.has(mr.localId)) return
  round.seen.add(mr.localId)
  const thread = codeupThread(mr.localId)
  const url = mergeRequestUrl(mr, repo)
  const description = { label: `!${mr.localId} ${mr.title}`.trim(), ...(url ? { url } : {}), facts: { number: { value: `!${mr.localId}` } } }
  if (Date.parse(mr.createdAt) >= Date.parse(round.since)) {
    const trigger = mergeRequestTrigger(mr, config.account, repo)
    if (trigger) {
      const result = await ctx.receive(trigger)
      if (result === 'stored') round.count++
      ctx.threads.describe(thread, description)
    }
  }
  const since = ctx.state.get(cursorKey(mr.localId)) ?? round.since
  try {
    const comments = await client.listAllComments(mr.localId)
    for (const comment of comments) {
      if (stopped(ctx, signal)) return
      const at = Date.parse(comment.updatedAt ?? comment.createdAt)
      if (!Number.isFinite(at) || at < Date.parse(since)) continue
      const trigger = mergeRequestCommentTrigger(comment, mr, config.account, repo)
      if (!trigger) continue
      const result = await ctx.receive(trigger)
      if (result === 'stored') round.count++
      ctx.threads.describe(thread, description)
    }
    ctx.threads.describe(thread, description)
    ctx.threads.patch(thread, { pollError: undefined })
    ctx.state.set(cursorKey(mr.localId), cursorBefore(round.started))
  } catch (error) {
    if (signal?.aborted) throw error
    ctx.threads.patch(thread, { pollError: String(error) })
    round.failures.push(`!${mr.localId}: ${String(error)}`)
  }
}

/** One polling round: recently updated merge requests, then subscribed Threads not read already. */
export async function pollCodeupRound(ctx, signal, options = {}) {
  const config = ctx.config(SOURCE)
  if (!config) {
    ctx.report('codeup', { state: 'paused', detail: 'Off', code: 'sourceOff' })
    return 0
  }
  if (!configComplete(config)) {
    ctx.report('codeup', { state: 'paused', detail: COMPLETE_HINT, code: 'configMissing' })
    return 0
  }
  const started = new Date().toISOString()
  const stored = ctx.state.get('codeup-since')
  const floor = Date.parse(started) - HORIZON_MS
  const storedAt = stored ? Date.parse(stored) : NaN
  const since = new Date(Math.max(Number.isFinite(storedAt) ? storedAt : Date.parse(started), floor)).toISOString()
  const repo = await resolveRepository(ctx, config, options, signal)
  const client = new CodeupClient({ ...config, repositoryId: repo.repositoryId }, { ...options, signal })
  const round = { started, since, count: 0, failures: [], seen: new Set() }
  for (let page = 1; page <= 5; page++) {
    if (stopped(ctx, signal)) return round.count
    const items = await client.listMergeRequests(page, 100)
    for (const mr of items) {
      if (stopped(ctx, signal)) return round.count
      if (Date.parse(mr.updatedAt) < Date.parse(since) && !ctx.threads.get(codeupThread(mr.localId))?.subscriptions.length) continue
      await intakeMergeRequest(ctx, config, repo, mr, client, round, signal)
    }
    if (items.length < 100) break
  }
  for (const thread of ctx.threads.subscribed(SOURCE)) {
    if (stopped(ctx, signal)) return round.count
    const localId = Number(thread.ref.id)
    if (!Number.isInteger(localId) || localId <= 0 || round.seen.has(localId)) continue
    try {
      const mr = await client.getMergeRequest(localId)
      if (!mr) throw new Error(`Codeup merge request !${localId} was not returned by the API`)
      await intakeMergeRequest(ctx, config, repo, mr, client, round, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      ctx.threads.patch(thread.key, { pollError: String(error) })
      if (!(error instanceof CodeupError && (error.status === 404 || error.status === 410))) round.failures.push(`${thread.key}: ${String(error)}`)
    }
  }
  if (stopped(ctx, signal)) return round.count
  if (round.failures.length) throw new Error(`${round.failures.length} Codeup reads failed: ${round.failures.slice(0, 3).join('; ')}`)
  ctx.state.set('codeup-since', cursorBefore(started))
  ctx.report('codeup', { state: 'ready', detail: `${round.count} new triggers`, at: started })
  return round.count
}

/** Polls a registered Codeup Source until the signal aborts, keeping failures on the Source health entry. */
export async function watchCodeup(ctx, signal, options = {}) {
  await ctx.ready
  let failures = 0
  while (!signal.aborted) {
    let config
    try {
      if (!ctx.configured()) {
        ctx.report('codeup', { state: 'paused', detail: 'Waiting for the deployment check', code: 'setupPending' })
        await delay(5_000, undefined, { signal }).catch(() => {})
        continue
      }
      config = ctx.config(SOURCE)
      if (!config) ctx.report('codeup', { state: 'paused', detail: 'Off', code: 'sourceOff' })
      else {
        await pollCodeupRound(ctx, signal, options)
        failures = 0
      }
    } catch (error) {
      if (signal.aborted) break
      failures++
      if (failures >= (config?.failuresBeforeError ?? 3)) {
        ctx.report('codeup', { state: 'error', detail: `${failures} consecutive failed polls; last: ${String(error)}`,
          code: 'pollFailures', values: { count: String(failures), error: String(error) } })
      }
    }
    await delay((config?.pollSeconds ?? 60) * 1000, undefined, { signal }).catch(() => {})
  }
}

/** Starts the Codeup component against a SourceHost and returns a promise that ends when the signal aborts. */
export function startCodeupWatch(host, signal, options = {}) {
  const source = host.context(codeupKind)
  return (async () => {
    while (!signal.aborted) {
      try {
        await watchCodeup(source, signal, options)
        if (signal.aborted) return
        source.report('codeup', { state: 'error', detail: 'Codeup polling loop stopped unexpectedly; restarting',
          code: 'pollFailures', values: { count: '1', error: 'Codeup polling loop stopped unexpectedly; restarting' } })
      } catch (error) {
        if (signal.aborted) return
        source.report('codeup', { state: 'error', detail: String(error), code: 'pollFailures',
          values: { count: '1', error: String(error) } })
      }
      await delay(5_000, undefined, { signal }).catch(() => {})
    }
  })()
}

async function readCodeupThread(trigger, part, cursor, config) {
  const complete = CodeupConfigSchema.parse(config ?? {})
  const meta = trigger.meta ?? {}
  const localId = Number(meta.localId)
  if (!configComplete(complete) || !Number.isInteger(localId) || localId <= 0) {
    throw new Error('The Codeup Source configuration or Trigger is incomplete')
  }
  const repositoryId = String(meta.repositoryId ?? complete.repositoryId ?? '')
  if (!repositoryId) throw new Error('The Codeup Trigger has no repository ID')
  const client = new CodeupClient({ ...complete, repositoryId })
  const repo = { organizationId: complete.organizationId, repositoryId, repository: String(meta.repository ?? complete.repository),
    webUrl: String(meta.webUrl ?? '') }
  if (part === 'parent') {
    const parentId = meta.inReplyTo != null ? String(meta.inReplyTo) : ''
    if (!parentId) return { messages: [], body: { parent: null } }
    const all = await client.listAllComments(localId)
    const parent = all.find(comment => comment.id === parentId)
    const messages = parent ? [{ id: `comment:${parent.id}`, from: parent.author.id, at: parent.updatedAt,
      text: [parent.path ? `${parent.path}${parent.line != null ? `:${parent.line}` : ''}` : '', parent.content].filter(Boolean).join('\n\n'),
      ...(parent.author.bot ? { bot: true } : {}), ...(parent.webUrl ? { url: parent.webUrl } : {}) }] : []
    return { messages, body: { parent: parent ?? null } }
  }
  const mr = await client.getMergeRequest(localId)
  const mrMessage = mr ? (() => {
    const mrUrl = mergeRequestUrl(mr, repo)
    return { id: `mr:${localId}`, from: mr.author.id, at: mr.createdAt,
      text: [mr.title, mr.description].filter(Boolean).join('\n\n'), ...(mr.author.bot ? { bot: true } : {}), ...(mrUrl ? { url: mrUrl } : {}) }
  })() : undefined
  if (part === 'root') {
    return { messages: mrMessage ? [mrMessage] : [], body: { mergeRequest: mr ?? null } }
  }
  const comments = await client.listComments(localId)
  const messages = []
  if (mrMessage) messages.push(mrMessage)
  for (const comment of comments) {
    messages.push({ id: `comment:${comment.id}`, from: comment.author.id, at: comment.updatedAt,
      text: [comment.path ? `${comment.path}${comment.line != null ? `:${comment.line}` : ''}` : '', comment.content].filter(Boolean).join('\n\n'),
      ...(comment.author.bot ? { bot: true } : {}), ...(comment.deleted ? { deleted: true } : {}),
      ...(comment.parentId ? { reply_to: `comment:${comment.parentId}` } : {}),
      ...(comment.webUrl ? { url: comment.webUrl } : {}) })
  }
  return { messages, body: { mergeRequest: mr ?? null, comments } }
}

/** Sends one Codeup merge request comment idempotently, using a hidden message marker to recognize a retried send. */
export async function sendCodeup(_host, message, config) {
  const address = message.channel.address
  const localId = Number(address.localId)
  if (!address.organizationId || !address.repositoryId || !Number.isInteger(localId) || localId <= 0) {
    throw new Error('Missing Codeup reply target')
  }
  const complete = CodeupConfigSchema.parse(config ?? {})
  if (!configComplete(complete)) throw new Error('The Codeup Source configuration is incomplete')
  const marker = `<!-- dsh-superagent:${message.id} -->`
  const content = `${message.text}\n\n${marker}`
  const client = new CodeupClient({ ...complete, repositoryId: String(address.repositoryId) })
  try {
    const comments = await client.listAllComments(localId)
    if (comments.some(comment => comment.content.includes(marker))) return 'sent'
    const patchsetBizId = await client.latestPatchsetBizId(localId)
    await client.createComment(localId, content, patchsetBizId)
    return 'sent'
  } catch (error) {
    if (error instanceof CodeupError && (error.status === 404 || error.status === 410)) return 'gone'
    throw error
  }
}

export const name = 'dsh-superagent-codeup-watch'
export const inject = ['orchestrator']
export function apply(ctx) {
  ctx.effect(() => {
    const unregister = ctx.orchestrator.sources.register(codeupKind)
    const controller = new AbortController()
    const running = startCodeupWatch(ctx.orchestrator, controller.signal)
    return async () => { controller.abort(); unregister(); await running }
  }, 'codeup: source')
}
