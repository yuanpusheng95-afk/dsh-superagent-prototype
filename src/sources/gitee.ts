/** Gitee Source: API polling, Issue and pull request Triggers, comments, Channel replies, thread context, and policy. */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { key, threadKey, type ChannelRef, type OutboundMessage, type Thread, type Trigger } from '../core/index.ts'
import { validItems, type Tally } from '../infra/commands.ts'
import { sameName } from '../infra/text.ts'
import { KV } from '../kv.ts'
import { pause, pollThreads } from './poll.ts'
import { health, sourceContext, type SourceContext, type SourceHost } from './host.ts'
import type { ChannelLink, ChannelLinks, ContextMessage, Localized, SourceKind, ThreadContext } from './kind.ts'
import {
  apiBase, automatedNotice, ForgeApi, goneError, listSince, MAX_LIST_PAGES, mentions, normalizeHost, pollFailure, pollSince,
  RawUserSchema, resolveApiToken, userOf, type FetchLike, type ForgeUser,
} from './hosting.ts'

export const SOURCE = 'gitee'
const OBSERVED = { issues: 'observeIssues', pulls: 'observePulls', comments: 'observeComments' } as const
type Scope = keyof typeof OBSERVED
export const GITEE_POLL_ROUND_TIMEOUT_MS = 5 * 60_000
export const GITEE_WATCH_RESTART_DELAY_MS = 5_000
const HOST = z.url().refine(value => /^https?:\/\//i.test(value), 'An http(s) URL')
const AccountId = z.string().regex(/^[A-Za-z0-9_.-]+$/)
export const GiteeConfigSchema = z.object({
  repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, 'owner/name').default(''),
  host: HOST.default('https://gitee.com'),
  tokenEnv: z.string().trim().regex(/^([A-Za-z_][A-Za-z0-9_]*)?$/, 'An environment variable name').default('GITEE_TOKEN'),
  tokenFile: z.string().trim().default(''),
  pollSeconds: z.number().int().min(60).max(3600).default(60),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
  observeIssues: z.boolean().default(false),
  observePulls: z.boolean().default(false),
  observeComments: z.boolean().default(false),
}).strict()
export type GiteeConfig = z.infer<typeof GiteeConfigSchema>
export const GiteeIssueSchema = z.looseObject({
  id: z.union([z.number(), z.string()]).optional(),
  number: z.union([z.string(), z.number()]),
  title: z.string().nullish(),
  body: z.string().nullish(),
  state: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  html_url: z.string().nullish(),
  user: RawUserSchema.nullish(),
})
export type GiteeIssue = z.infer<typeof GiteeIssueSchema>
export const GiteePullSchema = GiteeIssueSchema.extend({
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  head: z.looseObject({ ref: z.string().nullish(), sha: z.string().nullish() }).nullish(),
  base: z.looseObject({ ref: z.string().nullish(), sha: z.string().nullish() }).nullish(),
})
export type GiteePull = z.infer<typeof GiteePullSchema>
export const GiteeCommentSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  body: z.string().nullish(),
  user: RawUserSchema.nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  html_url: z.string().nullish(),
  path: z.string().nullish(),
  line: z.number().nullish(),
  reply_to: z.union([z.number(), z.string()]).nullish(),
})
export type GiteeComment = z.infer<typeof GiteeCommentSchema>
export interface GiteeRef { agent: string; repository: string; host: string }
export type GiteeTargetKind = 'issue' | 'pull'
const targetKind = (value: unknown): GiteeTargetKind => value === 'pull' ? 'pull' : 'issue'
const scopeOf = (meta: Record<string, unknown>): Scope | undefined =>
  meta.kind === 'issue' ? 'issues' : meta.kind === 'pull' ? 'pulls' : meta.kind === 'comment' ? 'comments' : undefined
export const giteeThreadRef = (kind: GiteeTargetKind, number: string) => ({ source: SOURCE, id: `${kind}:${number}` })
export const giteePageUrl = (host: string, repository: string, kind: GiteeTargetKind, number: string): string =>
  `${normalizeHost(host)}/${repository.replace(/^\/+|\/+$/g, '')}/${kind === 'issue' ? 'issues' : 'pulls'}/${encodeURIComponent(number)}`
function giteeChannel(ref: GiteeRef, kind: GiteeTargetKind, number: string, url: string): ChannelRef {
  return { source: SOURCE, thread: threadKey(giteeThreadRef(kind, number)),
    address: { repository: ref.repository, host: normalizeHost(ref.host), kind, number, ...(url ? { url } : {}) } }
}
const textMentions = (text: string, agent: string): boolean => mentions(text, agent)
const issueTime = (item: { created_at?: string | null; updated_at?: string | null }): string =>
  item.created_at ?? item.updated_at ?? new Date().toISOString()
/** Builds the Trigger for a newly opened Gitee Issue. */
export function giteeIssueTrigger(issue: GiteeIssue, ref: GiteeRef): Trigger {
  const user = userOf(issue.user)
  const number = String(issue.number)
  const title = issue.title ?? ''
  const body = issue.body ?? ''
  const url = issue.html_url ?? giteePageUrl(ref.host, ref.repository, 'issue', number)
  const mentioned = textMentions(`${title}\n${body}`, ref.agent)
  return {
    id: key('gitee-issue', ref.repository, number),
    source: SOURCE,
    threads: [giteeThreadRef('issue', number)],
    actor: { source: SOURCE, id: user.login },
    human: !user.bot && !sameName(user.login, ref.agent) && !automatedNotice(body),
    ...(mentioned ? { addressed: 'mention' as const } : {}),
    at: issueTime(issue),
    text: `${title}\n\n${body}`,
    channel: giteeChannel(ref, 'issue', number, url),
    url,
    meta: { repository: ref.repository, host: normalizeHost(ref.host), number, kind: 'issue', target: 'issue', isPr: false,
      agent: ref.agent, ...(issue.state ? { state: issue.state } : {}) },
  }
}
/** Builds the Trigger for a newly opened Gitee pull request. */
export function giteePullTrigger(pull: GiteePull, ref: GiteeRef): Trigger {
  const user = userOf(pull.user)
  const number = String(pull.number)
  const title = pull.title ?? ''
  const body = pull.body ?? ''
  const url = pull.html_url ?? giteePageUrl(ref.host, ref.repository, 'pull', number)
  const mentioned = textMentions(`${title}\n${body}`, ref.agent)
  const base = giteeIssueTrigger(pull, ref)
  const { addressed: _addressed, ...rest } = base
  return {
    ...rest,
    id: key('gitee-pull', ref.repository, number),
    threads: [giteeThreadRef('pull', number)],
    ...(mentioned ? { addressed: 'mention' as const } : {}),
    channel: giteeChannel(ref, 'pull', number, url),
    url,
    meta: { repository: ref.repository, host: normalizeHost(ref.host), number, kind: 'pull', target: 'pull', isPr: true,
      prAuthor: user.login, agent: ref.agent, ...(pull.state ? { state: pull.state } : {}) },
  }
}
/** Builds the Trigger for a Gitee comment on an Issue or pull request. */
export function giteeCommentTrigger(comment: GiteeComment, target: { kind: GiteeTargetKind; number: string; url?: string }, ref: GiteeRef): Trigger {
  const user = userOf(comment.user)
  const number = String(target.number)
  const parentUrl = target.url ?? giteePageUrl(ref.host, ref.repository, target.kind, number)
  const url = comment.html_url ?? `${parentUrl}#note_${String(comment.id)}`
  const body = comment.body ?? ''
  const line = comment.line
  return {
    id: key('gitee-comment', ref.repository, target.kind, number, String(comment.id), comment.updated_at ?? comment.created_at ?? ''),
    source: SOURCE,
    threads: [giteeThreadRef(target.kind, number)],
    actor: { source: SOURCE, id: user.login },
    human: !user.bot && !sameName(user.login, ref.agent) && !automatedNotice(body),
    ...(textMentions(body, ref.agent) ? { addressed: 'mention' as const } : {}),
    at: comment.updated_at ?? comment.created_at ?? new Date().toISOString(),
    text: body,
    channel: giteeChannel(ref, target.kind, number, url),
    url,
    meta: { repository: ref.repository, host: normalizeHost(ref.host), number, kind: 'comment', target: target.kind, isPr: target.kind === 'pull',
      commentId: String(comment.id), agent: ref.agent, ...(comment.path ? { path: comment.path, ...(line != null ? { line } : {}) } : {}) },
  }
}
function repoPath(repository: string): string {
  const [owner, name, ...rest] = repository.split('/')
  if (!owner || !name || rest.length) throw new Error(`Invalid Gitee repository: ${repository}`)
  return `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
}
const itemPath = (repository: string, kind: GiteeTargetKind, number: string): string =>
  `${repoPath(repository)}/${kind === 'issue' ? 'issues' : 'pulls'}/${encodeURIComponent(number)}`
const commentsPath = (repository: string, kind: GiteeTargetKind, number: string): string => `${itemPath(repository, kind, number)}/comments`
/**
 * Gitee comment lists default to oldest-first. Issue comments ignore sort/direction and only honor `order=desc`;
 * pull request comments support `sort=updated&direction=desc`.
 */
const commentQuery = (kind: GiteeTargetKind): Record<string, string> =>
  kind === 'issue' ? { order: 'desc' } : { sort: 'updated', direction: 'desc' }
export function giteeApi(config: Pick<GiteeConfig, 'host'>, token: string, options: { fetch?: FetchLike } = {}): ForgeApi {
  return new ForgeApi({ baseUrl: apiBase(config.host, '/api/v5'), headers: { Authorization: `token ${token}`, 'User-Agent': 'dsh-superagent' },
    ...(options.fetch ? { fetch: options.fetch } : {}) })
}
const triggerKind = (trigger: Trigger): GiteeTargetKind => trigger.meta.target === 'pull' || trigger.meta.kind === 'pull' ? 'pull' : 'issue'
const commentTime = (comment: GiteeComment): string | null | undefined => comment.updated_at ?? comment.created_at
const MAX_ISSUE_COMMENT_PAGES = 100
/**
 * Issue comments only support `order=desc`, which Gitee sorts by `created_at` rather than `updated_at`. An edited
 * older comment therefore stays on a later page with a newer `updated_at`; scan to the end of the pagination and filter
 * locally instead of early-stopping on timestamps that are not monotonic in the API's order.
 */
async function listGiteeIssueComments(api: ForgeApi, path: string, since: string, signal?: AbortSignal, tally?: Tally): Promise<GiteeComment[]> {
  const sinceMs = Date.parse(since)
  const items: GiteeComment[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= MAX_ISSUE_COMMENT_PAGES; page++) {
    const listed = await api.request(z.array(z.unknown()), 'GET', path, {
      query: { per_page: 100, page, ...commentQuery('issue') }, ...(signal ? { signal } : {}) })
    if (!listed.length) return items
    for (const comment of validItems(GiteeCommentSchema, listed, tally)) {
      const at = Date.parse(commentTime(comment) ?? '')
      if (Number.isFinite(at) && at < sinceMs) continue
      const id = String(comment.id)
      if (seen.has(id)) continue
      seen.add(id)
      items.push(comment)
    }
    if (listed.length < 100) return items
  }
  throw new Error(`More than ${MAX_ISSUE_COMMENT_PAGES} pages of Gitee Issue comments on ${path}; increase polling frequency`)
}
const commentMessage = (comment: GiteeComment, parentUrl: string): ContextMessage => {
  const user = userOf(comment.user)
  const url = comment.html_url ?? `${parentUrl}#note_${String(comment.id)}`
  const line = comment.line
  return { id: url, from: user.login, at: comment.created_at ?? comment.updated_at ?? '', text: comment.body ?? '',
    ...(user.bot ? { bot: true as const } : {}), url,
    ...(comment.path ? { path: comment.path, ...(line != null ? { line } : {}) } : {}) }
}
async function giteeConversationPage(api: ForgeApi, config: GiteeConfig, kind: GiteeTargetKind, number: string, page: number, parentHint?: string) {
  const messages: ContextMessage[] = []
  let parentUrl = parentHint
  if (page === 1 || !parentUrl) {
    const path = itemPath(config.repository, kind, number)
    const item: GiteeIssue | GiteePull = kind === 'issue'
      ? await api.request(GiteeIssueSchema, 'GET', path)
      : await api.request(GiteePullSchema, 'GET', path)
    parentUrl ??= item.html_url ?? giteePageUrl(config.host, config.repository, kind, number)
    if (page === 1) {
      const user = userOf(item.user)
      messages.push({ id: parentUrl, from: user.login, at: issueTime(item), text: `${item.title ?? ''}\n\n${item.body ?? ''}`.trim(),
        ...(user.bot ? { bot: true as const } : {}), url: parentUrl })
    }
  }
  const baseUrl = parentUrl ?? giteePageUrl(config.host, config.repository, kind, number)
  const listed = await api.request(z.array(z.unknown()), 'GET', commentsPath(config.repository, kind, number), { query: { per_page: 100, page } })
  const comments = validItems(GiteeCommentSchema, listed).sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  messages.push(...comments.map(comment => commentMessage(comment, baseUrl)))
  return { messages, ...(listed.length === 100 ? { next: String(page + 1) } : {}) }
}
/** Thread context reader for Gitee Issues and pull requests: the description followed by comment pages. */
export const giteeThreadContext: ThreadContext<GiteeConfig> = {
  messageId: trigger => trigger.url ?? String(trigger.meta.commentId ?? trigger.id),
  read: async (_commands, trigger, part, cursor, config) => {
    if (!config.repository) throw new Error('The Gitee Source names no repository')
    const token = await resolveApiToken(config)
    if (!token) throw new Error('The Gitee Source needs an API token')
    const number = String(trigger.meta.number ?? '')
    if (!number) throw new Error('Gitee trigger has no Issue or pull request number')
    const page = Number(cursor ?? '1')
    if (!Number.isInteger(page) || page < 1) throw new Error('Invalid Gitee thread page cursor')
    const parentHint = trigger.url ? trigger.url.split('#')[0] : undefined
    const listed = await giteeConversationPage(giteeApi(config, token), config, triggerKind(trigger), number, page, parentHint)
    const messages = part === 'thread' ? listed.messages : page === 1 ? listed.messages.slice(0, 1) : []
    const next = part === 'thread' ? listed.next : undefined
    const status = part === 'root' ? 'thread_root' : part === 'parent' ? 'thread_parent' : undefined
    return { messages, ...(next ? { next } : {}), body: { messages, ...(next ? { next } : {}), ...(status ? { status } : {}) },
      ...(status ? { status } : {}) }
  },
}
async function hasGiteeMarker(api: ForgeApi, path: string, marker: string, kind: GiteeTargetKind): Promise<boolean> {
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const listed = await api.request(z.array(z.unknown()), 'GET', path, { query: { per_page: 100, page, ...commentQuery(kind) } })
    const comments = validItems(GiteeCommentSchema, listed)
    if (comments.some(comment => (comment.body ?? '').includes(marker))) return true
    if (listed.length < 100) return false
  }
  return false
}
/** Posts a reply comment on the configured Gitee Issue or pull request once per outbound message id. */
export async function sendGitee(_host: Pick<SourceContext, 'commands'>, message: OutboundMessage, config: GiteeConfig): Promise<'sent' | 'gone'> {
  if (!config.repository) throw new Error('The Gitee Source names no repository')
  const token = await resolveApiToken(config)
  if (!token) throw new Error('The Gitee Source needs an API token')
  const { kind, number, repository } = message.channel.address
  if ((kind !== 'issue' && kind !== 'pull') || !number) throw new Error('Missing Gitee reply target')
  if (repository && !sameName(repository, config.repository)) throw new Error('Gitee reply target is not in the configured repository')
  const api = giteeApi(config, token)
  const marker = `<!-- dsh-superagent:${message.id} -->`
  const path = commentsPath(config.repository, kind, number)
  try {
    if (await hasGiteeMarker(api, path, marker, kind)) return 'sent'
    await api.request(z.unknown(), 'POST', path, { body: { body: `${message.text}\n\n${marker}` } })
    return 'sent'
  } catch (error) {
    if (goneError(error)) return 'gone'
    throw error
  }
}
export function giteeLink(address: Record<string, string>, _links: ChannelLinks): ChannelLink {
  const number = address.number ?? ''
  const pull = address.kind === 'pull'
  const url = address.url ?? (address.repository && address.host ? giteePageUrl(address.host, address.repository, pull ? 'pull' : 'issue', number) : '')
  return { url, label: pull ? { zh: `Gitee PR #${number}`, en: `Gitee PR #${number}` } : { zh: `Gitee Issue #${number}`, en: `Gitee Issue #${number}` } }
}
export const giteeKind: SourceKind<GiteeConfig> = {
  kind: SOURCE,
  title: { zh: 'Gitee', en: 'Gitee' },
  description: { zh: '监听 Gitee 仓库的 Issue、Pull Request、评论和 @ 智能体；通过 API 令牌读取并回复。',
    en: 'Watches a Gitee repository for Issues, Pull Requests, comments and mentions of the agent; reads and replies through an API token.' },
  schema: GiteeConfigSchema,
  fields: [
    { key: 'repository', type: 'text', pattern: '[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+', label: { zh: '监听的仓库', en: 'Repository' },
      hint: { zh: '写作 owner/name。这个来源读取并回复这个仓库的 Issue、PR 和评论。', en: 'Written owner/name. This Source reads and replies to Issues, pull requests and comments in this repository.' } },
    { key: 'host', type: 'text', advanced: true, label: { zh: 'Gitee 地址', en: 'Gitee host' },
      hint: { zh: '默认 https://gitee.com；也可以填写自建或企业版的 http(s) 地址。', en: 'Defaults to https://gitee.com; also accepts a self-hosted or enterprise http(s) host.' } },
    { key: 'tokenEnv', type: 'text', advanced: true, pattern: '[A-Za-z_][A-Za-z0-9_]*', label: { zh: 'API 令牌环境变量', en: 'API token environment variable' },
      hint: { zh: '保存令牌的环境变量名，默认 GITEE_TOKEN；令牌不会写入设置或执行环境。', en: 'Name of the environment variable holding the token, GITEE_TOKEN by default; the token is never stored in settings or the worker environment.' } },
    { key: 'tokenFile', type: 'text', advanced: true, label: { zh: 'API 令牌文件', en: 'API token file' },
      hint: { zh: '包含令牌的文件路径（可以是 ~/...）；设置后优先于环境变量。', en: 'Path to a file containing the token (may start with ~/...); takes precedence over the environment variable when set.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' },
      hint: { zh: 'Gitee 要求更长间隔时以 Gitee 为准。', en: 'A longer interval requested by Gitee wins.' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次网络中断会在下一次轮询时自动重试，不必报告。', en: 'A single network interruption is retried on the next poll and need not be reported.' } },
    { key: 'observeIssues', type: 'switch', label: { zh: '接收仓库里的新 Issue', en: 'Receive new Issues in the repository' },
      hint: { zh: '打开后，没有 @ 智能体的新 Issue 也会收到，由策略的接收表决定是否成为候选。从打开的时候开始，不读以前的。', en: 'New Issues that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates. Starts when switched on; earlier ones are not read.' } },
    { key: 'observePulls', type: 'switch', label: { zh: '接收仓库里的新 PR', en: 'Receive new pull requests in the repository' },
      hint: { zh: '打开后，没有 @ 智能体的新 PR 也会收到，由策略的接收表决定是否成为候选。', en: 'New pull requests that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates.' } },
    { key: 'observeComments', type: 'switch', label: { zh: '接收仓库里的评论', en: 'Receive comments in the repository' },
      hint: { zh: '打开后，Issue 和 PR 上没有 @ 智能体的评论也会收到，由策略的接收表决定是否成为候选。', en: 'Comments on Issues and pull requests that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates.' } },
  ],
  scope: ({ meta }, config) => {
    const row = scopeOf(meta)
    return { listened: true, observed: row !== undefined && config[OBSERVED[row]], ...(row ? { row } : {}) }
  },
  health: [SOURCE],
  channel: {
    allowed: (address, config) => !!config.repository && sameName(address.repository ?? '', config.repository)
      && normalizeHost(address.host ?? '') === normalizeHost(config.host),
    send: sendGitee,
    link: giteeLink,
  },
  threadContext: giteeThreadContext,
  find: query => {
    const trimmed = query.trim()
    const url = /^https?:\/\/[^/]+\/([^/\s]+\/[^/\s]+)\/(issues|pulls)\/([A-Za-z0-9]+)/i.exec(trimmed)
    if (url) return { threads: [`${SOURCE}:${url[2]!.toLowerCase() === 'issues' ? 'issue' : 'pull'}:${url[3]!}`], terms: [] }
    const word = /^#?([A-Za-z]\d+[A-Za-z0-9]*|\d+)$/.exec(trimmed)?.[1]
    if (!word) return { threads: [], terms: [] }
    return { threads: [`${SOURCE}:issue:${word}`, .../^\d+$/.test(word) ? [`${SOURCE}:pull:${word}`] : []], terms: [] }
  },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: AccountId }).strict()).default([]),
      bots: z.array(z.object({ id: AccountId }).strict()).optional() }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的 Gitee 账号', en: 'Gitee accounts that may originate work' },
        columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_.\\-]+' }] },
      { key: 'bots', type: 'rows', label: { zh: '评论可以成为候选的机器人', en: 'Bots whose comments may become candidates' },
        hint: { zh: '名单里的机器人账号的评论在来源收到时成为推断的候选，交给评估。它们不能发起明确的请求，也不能停止工单；其他机器人的评论不接收。', en: 'A comment of a bot account on this list becomes an inferred candidate for an assessment when the Source receives it. Such a comment never makes an explicit request or stops a ticket; other bots\' comments are not admitted.' },
        columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_.\\-]+' }] },
    ],
    explicit: { zh: '名单里的账号在 Issue、PR 或评论里 @ 智能体的账号。', en: 'An account on the list mentions the agent\'s account in an Issue, pull request or comment.' },
    rows(stored) {
      const config = GiteeConfigSchema.partial().parse(stored)
      const note = (observed: boolean | undefined) => observed ? { zh: '全部', en: 'All' } : { zh: '仅 @', en: '@ only' }
      const row = (id: Scope, label: Localized) => ({ id, label, note: note(config[OBSERVED[id]]),
        cells: { listedUnaddressed: !!config[OBSERVED[id]], unlistedAddressed: true, unlistedUnaddressed: !!config[OBSERVED[id]] } })
      return [row('issues', { zh: '新 Issue', en: 'New Issues' }), row('pulls', { zh: '新 PR', en: 'New pull requests' }), row('comments', { zh: '评论', en: 'Comments' })]
    },
  },
  environment: {
    variables: [
      { key: 'DSH_SUPERAGENT_GITEE_HOST', description: { zh: '这个来源配置的 Gitee 地址；工单不是来自 Gitee 时为空', en: 'The Gitee host configured on this Source; empty when the ticket did not start on Gitee' } },
      { key: 'DSH_SUPERAGENT_GITEE_REPOSITORY', description: { zh: '这个来源监听的仓库，owner/name；工单不是来自 Gitee 时为空', en: 'The repository this Source watches, as owner/name; empty when the ticket did not start on Gitee' } },
      { key: 'DSH_SUPERAGENT_GITEE_ACCOUNT', description: { zh: '这个来源的 Gitee 智能体账号；工单不是来自 Gitee 时为空', en: 'The Gitee agent account of this Source; empty when the ticket did not start on Gitee' } },
      { key: 'DSH_SUPERAGENT_GITEE_KIND', description: { zh: '工单来源的 Gitee 对象类型（issue 或 pull）；工单不是来自 Gitee 时为空', en: 'The Gitee object kind the ticket started on (issue or pull); empty when the ticket did not start on Gitee' } },
      { key: 'DSH_SUPERAGENT_GITEE_NUMBER', description: { zh: '工单来源的 Issue 或 PR 编号；不是 Gitee 工单时为空', en: 'The Issue or PR number the ticket started on; empty when the ticket did not start on Gitee' } },
    ],
    values: ({ config, trigger }) => {
      const mine = trigger?.source === SOURCE
      return { DSH_SUPERAGENT_GITEE_HOST: mine ? normalizeHost(config.host) : '', DSH_SUPERAGENT_GITEE_REPOSITORY: mine ? config.repository : '',
        DSH_SUPERAGENT_GITEE_ACCOUNT: mine ? String(trigger?.meta.agent ?? '') : '', DSH_SUPERAGENT_GITEE_KIND: mine ? String(trigger?.meta.target ?? '') : '',
        DSH_SUPERAGENT_GITEE_NUMBER: mine ? String(trigger?.meta.number ?? '') : '' }
    },
  },
}
function nameThread(ctx: SourceContext, kind: GiteeTargetKind, number: string, title: string, url: string): void {
  const key = threadKey(giteeThreadRef(kind, number))
  ctx.threads.patch(key, { number, isPr: kind === 'pull', title, url })
  ctx.threads.describe(key, { label: `#${number} ${title}`, url, facts: { number: { value: `#${number}` } } })
}
interface GiteeRound {
  started: string
  since: string
  config: GiteeConfig
  ref: GiteeRef
  api: ForgeApi
  signal?: AbortSignal
  tally: Tally
  emitted: Set<string>
  failures: string[]
  count: number
}
const stopped = (ctx: SourceContext, round: GiteeRound): boolean => !!round.signal?.aborted || !ctx.config(SOURCE)
async function emit(ctx: SourceContext, round: GiteeRound, trigger: Trigger): Promise<void> {
  if (round.emitted.has(trigger.id)) return
  if (stopped(ctx, round)) throw new Error('The Gitee Source stopped during the poll')
  round.emitted.add(trigger.id)
  await ctx.receive(trigger)
  round.count += 1
}
async function pollItemComments(ctx: SourceContext, round: GiteeRound, kind: GiteeTargetKind, number: string, parentUrl: string): Promise<void> {
  try {
    const path = commentsPath(round.config.repository, kind, number)
    const comments = kind === 'issue'
      ? await listGiteeIssueComments(round.api, path, round.since, round.signal, round.tally)
      : await listSince(round.api, GiteeCommentSchema, {
        path, since: round.since, updatedAt: commentTime, query: commentQuery(kind),
        ...(round.signal ? { signal: round.signal } : {}), tally: round.tally })
    comments.sort((a, b) => (a.created_at ?? a.updated_at ?? '').localeCompare(b.created_at ?? b.updated_at ?? ''))
    for (const comment of comments) {
      if (stopped(ctx, round)) throw new Error('The Gitee Source stopped during the poll')
      const user = userOf(comment.user)
      if (sameName(user.login, round.ref.agent) || automatedNotice(comment.body)) continue
      const mentioned = textMentions(comment.body ?? '', round.ref.agent)
      if (!mentioned && !round.config.observeComments) continue
      await emit(ctx, round, giteeCommentTrigger(comment, { kind, number, url: parentUrl }, round.ref))
    }
  } catch (error) {
    if (stopped(ctx, round)) throw error
    if (goneError(error)) return
    round.failures.push(`${kind} ${number} comments: ${String(error)}`)
  }
}
async function pollRepository(ctx: SourceContext, round: GiteeRound): Promise<void> {
  const { config, api, signal, tally, since } = round
  const lists: { kind: GiteeTargetKind; path: string; schema: z.ZodType<GiteeIssue | GiteePull>; observed: boolean }[] = [
    { kind: 'issue', path: `${repoPath(config.repository)}/issues`, schema: GiteeIssueSchema, observed: config.observeIssues },
    { kind: 'pull', path: `${repoPath(config.repository)}/pulls`, schema: GiteePullSchema, observed: config.observePulls },
  ]
  for (const list of lists) {
    try {
      const updates = await listSince(api, list.schema, { path: list.path, since, query: { state: 'all', sort: 'updated', direction: 'desc', since },
        updatedAt: item => item.updated_at ?? item.created_at, ...(signal ? { signal } : {}), tally })
      updates.sort((a, b) => (a.updated_at ?? a.created_at ?? '').localeCompare(b.updated_at ?? b.created_at ?? ''))
      for (const item of updates) {
        if (stopped(ctx, round)) throw new Error('The Gitee Source stopped during the poll')
        const number = String(item.number)
        const user = userOf(item.user)
        const title = item.title ?? ''
        const url = item.html_url ?? giteePageUrl(round.ref.host, config.repository, list.kind, number)
        const created = Date.parse(item.created_at ?? '') >= Date.parse(since)
        const mentioned = textMentions(`${title}\n${item.body ?? ''}`, round.ref.agent)
        if (created && !sameName(user.login, round.ref.agent) && (list.observed || mentioned)) {
          const trigger = list.kind === 'issue' ? giteeIssueTrigger(item, round.ref) : giteePullTrigger(item as GiteePull, round.ref)
          await emit(ctx, round, trigger)
          nameThread(ctx, list.kind, number, title, url)
        }
        await pollItemComments(ctx, round, list.kind, number, url)
      }
    } catch (error) {
      if (stopped(ctx, round)) throw error
      round.failures.push(`${list.kind === 'issue' ? 'issues' : 'pulls'}: ${String(error)}`)
    }
  }
}
async function pollThread(ctx: SourceContext, round: GiteeRound, thread: Thread): Promise<void> {
  const match = /^(issue|pull):(.+)$/.exec(thread.ref.id)
  if (!match) throw new Error('Subscribed Gitee thread has no Issue or pull request number')
  const kind = targetKind(match[1])
  const number = match[2]!
  const checkpoint = KV.gitee.thread(thread.key)
  const since = ctx.state.get(checkpoint) ?? (thread.createdAt || round.started)
  const url = typeof thread.meta.url === 'string' && thread.meta.url ? thread.meta.url
    : giteePageUrl(round.ref.host, round.config.repository, kind, number)
  const path = commentsPath(round.config.repository, kind, number)
  const comments = kind === 'issue'
    ? await listGiteeIssueComments(round.api, path, since, round.signal, round.tally)
    : await listSince(round.api, GiteeCommentSchema, {
      path, since, updatedAt: commentTime, query: commentQuery(kind),
      ...(round.signal ? { signal: round.signal } : {}), tally: round.tally })
  comments.sort((a, b) => (a.created_at ?? a.updated_at ?? '').localeCompare(b.created_at ?? b.updated_at ?? ''))
  for (const comment of comments) {
    if (stopped(ctx, round)) throw new Error('The Gitee Source stopped during the poll')
    const user = userOf(comment.user)
    if (sameName(user.login, round.ref.agent) || automatedNotice(comment.body)) continue
    await emit(ctx, round, giteeCommentTrigger(comment, { kind, number, url }, round.ref))
  }
  ctx.state.set(checkpoint, new Date(Date.parse(round.started) - 5000).toISOString())
}
/** One Gitee polling round: updated Issues and pull requests with their comments, then subscribed Threads. */
export async function pollGiteeRound(ctx: SourceContext, signal?: AbortSignal, token?: string): Promise<number> {
  const config = ctx.config<GiteeConfig>(SOURCE)
  if (!config) throw new Error('The Gitee Source is disabled or not installed')
  if (!config.repository) throw new Error('The Gitee Source names no repository')
  const secret = token ?? await resolveApiToken(config)
  if (!secret) throw new Error('The Gitee Source needs an API token')
  const started = new Date().toISOString()
  const stored = ctx.state.get(KV.gitee.cursor)
  const since = pollSince(stored, started)
  const api = giteeApi(config, secret)
  const me: ForgeUser = userOf(await api.request(RawUserSchema, 'GET', 'user', { signal }))
  const round: GiteeRound = { started, since, config, ref: { agent: me.login, repository: config.repository, host: config.host }, api,
    ...(signal ? { signal } : {}), tally: { skipped: 0 }, emitted: new Set(), failures: [], count: 0 }
  if (stored === undefined) ctx.state.set(KV.gitee.cursor, started)
  try {
    await pollRepository(ctx, round)
    await pollThreads(ctx, SOURCE, () => stopped(ctx, round), thread => pollThread(ctx, round, thread))
    if (stopped(ctx, round)) return 0
    if (round.failures.length) throw new Error(`${round.failures.length} Gitee reads failed: ${round.failures.slice(0, 3).join('; ')}`)
    ctx.atomic(() => ctx.state.set(KV.gitee.cursor, new Date(Date.parse(round.started) - 5000).toISOString()))
    const skipped = round.tally.skipped ? `; ${round.tally.skipped} unreadable items skipped` : ''
    ctx.report(SOURCE, { state: 'ready', detail: `${round.count} new events; next poll ≥ ${config.pollSeconds}s${skipped}`, at: round.started })
    return config.pollSeconds
  } catch (error) {
    // Keep the previous cursor so failed reads retry; stored triggers deduplicate replays.
    throw error
  }
}
async function pollWithTimeout(ctx: SourceContext, signal: AbortSignal, token: string): Promise<number> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), GITEE_POLL_ROUND_TIMEOUT_MS)
  timer.unref?.()
  try {
    const interval = await pollGiteeRound(ctx, AbortSignal.any([signal, timeout.signal]), token)
    if (timeout.signal.aborted) throw new Error(`Gitee poll round timed out after ${GITEE_POLL_ROUND_TIMEOUT_MS / 1000}s`)
    return interval
  } finally { clearTimeout(timer) }
}
/** Polls a registered Gitee Source; shared by the legacy Cordis entry and the Runtime's gitee-watch package API. */
export function startGiteeWatch(host: SourceHost, signal: AbortSignal): Promise<void> {
  const source = sourceContext(host, giteeKind)
  return (async () => {
    while (!signal.aborted) {
      try {
        await watch(source, signal)
        if (signal.aborted) return
        source.report(SOURCE, health('error', 'pollFailures', { count: '1', error: 'Gitee polling loop stopped unexpectedly; restarting' }))
      } catch (error) {
        if (signal.aborted) return
        source.report(SOURCE, health('error', 'pollFailures', { count: '1', error: String(error) }))
      }
      await pause(GITEE_WATCH_RESTART_DELAY_MS, signal)
    }
  })()
}
async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  let interval = 60
  let failures = 0
  let pollSeconds = 60
  await ctx.ready
  while (!signal.aborted) {
    let config: GiteeConfig | undefined
    let waitMs = Math.max(interval, pollSeconds) * 1000
    try {
      if (!ctx.configured()) {
        ctx.report(SOURCE, health('paused', 'setupPending'))
        waitMs = GITEE_WATCH_RESTART_DELAY_MS
      } else {
        config = ctx.config<GiteeConfig>(SOURCE)
        if (!config) { ctx.report(SOURCE, health('paused', 'sourceOff')); waitMs = GITEE_WATCH_RESTART_DELAY_MS }
        else if (!config.repository) { ctx.report(SOURCE, health('paused', 'configMissing')); waitMs = GITEE_WATCH_RESTART_DELAY_MS }
        else {
          const token = await resolveApiToken(config)
          if (!token) { ctx.report(SOURCE, health('paused', 'configMissing')); waitMs = GITEE_WATCH_RESTART_DELAY_MS }
          else {
            pollSeconds = Math.max(60, Number(config.pollSeconds) || 60)
            interval = await pollWithTimeout(ctx, signal, token)
            failures = 0
            waitMs = Math.max(interval, pollSeconds) * 1000
          }
        }
      }
    } catch (error) {
      failures += 1
      const failed = pollFailure(failures, config?.failuresBeforeError ?? 1, error)
      if (!signal.aborted && failed) ctx.report(SOURCE, failed)
    }
    await pause(waitMs, signal)
  }
}
export const name = 'dsh-superagent-gitee'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(giteeKind), 'gitee: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = startGiteeWatch(ctx.orchestrator, controller.signal)
    return async () => { controller.abort(); await running }
  }, 'gitee: source')
}
