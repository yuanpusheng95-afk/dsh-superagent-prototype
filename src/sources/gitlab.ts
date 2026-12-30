/** GitLab Source: API polling, Issue and merge request Triggers, notes, Channel replies, thread context, and policy. */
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

export const SOURCE = 'gitlab'
const OBSERVED = { issues: 'observeIssues', pulls: 'observePulls', comments: 'observeComments' } as const
type Scope = keyof typeof OBSERVED
export const GITLAB_POLL_ROUND_TIMEOUT_MS = 5 * 60_000
export const GITLAB_WATCH_RESTART_DELAY_MS = 5_000
const HOST = z.url().refine(value => /^https?:\/\//i.test(value), 'An http(s) URL')
const AccountId = z.string().regex(/^[A-Za-z0-9_.-]+$/)
export const GitlabConfigSchema = z.object({
  project: z.string().trim().regex(/^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)?$/, 'group/project').default(''),
  host: HOST.default('https://gitlab.com'),
  tokenEnv: z.string().trim().regex(/^([A-Za-z_][A-Za-z0-9_]*)?$/, 'An environment variable name').default('GITLAB_TOKEN'),
  tokenFile: z.string().trim().default(''),
  pollSeconds: z.number().int().min(60).max(3600).default(60),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
  observeIssues: z.boolean().default(false),
  observePulls: z.boolean().default(false),
  observeComments: z.boolean().default(false),
}).strict()
export type GitlabConfig = z.infer<typeof GitlabConfigSchema>
export const GitlabIssueSchema = z.looseObject({
  id: z.union([z.number(), z.string()]).optional(),
  iid: z.union([z.number(), z.string()]),
  title: z.string().nullish(),
  description: z.string().nullish(),
  state: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  web_url: z.string().nullish(),
  author: RawUserSchema.nullish(),
})
export type GitlabIssue = z.infer<typeof GitlabIssueSchema>
export const GitlabMergeRequestSchema = GitlabIssueSchema.extend({
  merged_at: z.string().nullish(),
  merged_by: RawUserSchema.nullish(),
  source_branch: z.string().nullish(),
  target_branch: z.string().nullish(),
  sha: z.string().nullish(),
  draft: z.boolean().nullish(),
  work_in_progress: z.boolean().nullish(),
})
export type GitlabMergeRequest = z.infer<typeof GitlabMergeRequestSchema>
export const GitlabNoteSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  body: z.string().nullish(),
  author: RawUserSchema.nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  system: z.boolean().nullish(),
  internal: z.boolean().nullish(),
  type: z.string().nullish(),
  position: z.looseObject({
    new_path: z.string().nullish(), old_path: z.string().nullish(),
    new_line: z.union([z.number(), z.string()]).nullish(), old_line: z.union([z.number(), z.string()]).nullish(),
  }).nullish(),
})
export type GitlabNote = z.infer<typeof GitlabNoteSchema>
export interface GitlabRef { agent: string; project: string; host: string }
export type GitlabTargetKind = 'issue' | 'mr'
const targetKind = (value: unknown): GitlabTargetKind => value === 'mr' ? 'mr' : 'issue'
const scopeOf = (meta: Record<string, unknown>): Scope | undefined =>
  meta.kind === 'issue' ? 'issues' : meta.kind === 'mr' ? 'pulls' : meta.kind === 'comment' ? 'comments' : undefined
export const gitlabThreadRef = (kind: GitlabTargetKind, iid: string) => ({ source: SOURCE, id: `${kind}:${iid}` })
export const gitlabPageUrl = (host: string, project: string, kind: GitlabTargetKind, iid: string): string =>
  `${normalizeHost(host)}/${project.replace(/^\/+|\/+$/g, '')}/-/${kind === 'issue' ? 'issues' : 'merge_requests'}/${encodeURIComponent(iid)}`
function gitlabChannel(ref: GitlabRef, kind: GitlabTargetKind, iid: string, url: string): ChannelRef {
  return { source: SOURCE, thread: threadKey(gitlabThreadRef(kind, iid)),
    address: { project: ref.project, host: normalizeHost(ref.host), kind, iid, ...(url ? { url } : {}) } }
}
const issueTime = (item: { created_at?: string | null; updated_at?: string | null }): string =>
  item.created_at ?? item.updated_at ?? new Date().toISOString()
/** Builds the Trigger for a newly opened GitLab Issue. */
export function gitlabIssueTrigger(issue: GitlabIssue, ref: GitlabRef): Trigger {
  const user = userOf(issue.author)
  const iid = String(issue.iid)
  const title = issue.title ?? ''
  const body = issue.description ?? ''
  const url = issue.web_url ?? gitlabPageUrl(ref.host, ref.project, 'issue', iid)
  const mentioned = mentions(`${title}\n${body}`, ref.agent)
  return {
    id: key('gitlab-issue', ref.project, iid),
    source: SOURCE,
    threads: [gitlabThreadRef('issue', iid)],
    actor: { source: SOURCE, id: user.login },
    human: !user.bot && !sameName(user.login, ref.agent) && !automatedNotice(body),
    ...(mentioned ? { addressed: 'mention' as const } : {}),
    at: issueTime(issue),
    text: `${title}\n\n${body}`,
    channel: gitlabChannel(ref, 'issue', iid, url),
    url,
    meta: { project: ref.project, host: normalizeHost(ref.host), iid, kind: 'issue', target: 'issue', isPr: false,
      agent: ref.agent, ...(issue.state ? { state: issue.state } : {}) },
  }
}
/** Builds the Trigger for a newly opened GitLab merge request. */
export function gitlabMergeRequestTrigger(mr: GitlabMergeRequest, ref: GitlabRef): Trigger {
  const user = userOf(mr.author)
  const iid = String(mr.iid)
  const title = mr.title ?? ''
  const body = mr.description ?? ''
  const url = mr.web_url ?? gitlabPageUrl(ref.host, ref.project, 'mr', iid)
  const mentioned = mentions(`${title}\n${body}`, ref.agent)
  const base = gitlabIssueTrigger(mr, ref)
  const { addressed: _addressed, ...rest } = base
  return {
    ...rest,
    id: key('gitlab-mr', ref.project, iid),
    threads: [gitlabThreadRef('mr', iid)],
    ...(mentioned ? { addressed: 'mention' as const } : {}),
    channel: gitlabChannel(ref, 'mr', iid, url),
    url,
    meta: { project: ref.project, host: normalizeHost(ref.host), iid, kind: 'mr', target: 'mr', isPr: true,
      prAuthor: user.login, agent: ref.agent, ...(mr.state ? { state: mr.state } : {}) },
  }
}
/** Builds the Trigger for a GitLab note on an Issue or merge request. */
export function gitlabNoteTrigger(note: GitlabNote, target: { kind: GitlabTargetKind; iid: string; url?: string }, ref: GitlabRef): Trigger {
  const user = userOf(note.author)
  const iid = String(target.iid)
  const parentUrl = target.url ?? gitlabPageUrl(ref.host, ref.project, target.kind, iid)
  const url = `${parentUrl}#note_${String(note.id)}`
  const body = note.body ?? ''
  const place = note.position?.new_path ?? note.position?.old_path
  const line = note.position?.new_line ?? note.position?.old_line
  const lineNumber = line != null && line !== '' ? Number(line) : undefined
  return {
    id: key('gitlab-note', ref.project, target.kind, iid, String(note.id), note.updated_at ?? note.created_at ?? ''),
    source: SOURCE,
    threads: [gitlabThreadRef(target.kind, iid)],
    actor: { source: SOURCE, id: user.login },
    human: !user.bot && !note.system && !sameName(user.login, ref.agent) && !automatedNotice(body),
    ...(mentions(body, ref.agent) ? { addressed: 'mention' as const } : {}),
    at: note.updated_at ?? note.created_at ?? new Date().toISOString(),
    text: body,
    channel: gitlabChannel(ref, target.kind, iid, url),
    url,
    meta: { project: ref.project, host: normalizeHost(ref.host), iid, kind: 'comment', target: target.kind, isPr: target.kind === 'mr',
      commentId: String(note.id), agent: ref.agent, ...(place ? { path: place, ...(Number.isFinite(lineNumber) ? { line: lineNumber } : {}) } : {}) },
  }
}
const projectPath = (project: string): string => `projects/${encodeURIComponent(project)}`
const itemPath = (project: string, kind: GitlabTargetKind, iid: string): string =>
  `${projectPath(project)}/${kind === 'issue' ? 'issues' : 'merge_requests'}/${encodeURIComponent(iid)}`
const notesPath = (project: string, kind: GitlabTargetKind, iid: string): string => `${itemPath(project, kind, iid)}/notes`
export function gitlabApi(config: Pick<GitlabConfig, 'host'>, token: string, options: { fetch?: FetchLike } = {}): ForgeApi {
  return new ForgeApi({ baseUrl: apiBase(config.host, '/api/v4'), headers: { 'PRIVATE-TOKEN': token, 'User-Agent': 'dsh-superagent' },
    ...(options.fetch ? { fetch: options.fetch } : {}) })
}
const triggerKind = (trigger: Trigger): GitlabTargetKind => trigger.meta.target === 'mr' || trigger.meta.kind === 'mr' ? 'mr' : 'issue'
const noteTime = (note: GitlabNote): string | null | undefined => note.updated_at ?? note.created_at
const noteMessage = (note: GitlabNote, parentUrl: string): ContextMessage => {
  const user = userOf(note.author)
  const url = `${parentUrl}#note_${String(note.id)}`
  const place = note.position?.new_path ?? note.position?.old_path
  const line = note.position?.new_line ?? note.position?.old_line
  const lineNumber = line != null && line !== '' ? Number(line) : undefined
  return { id: url, from: user.login, at: note.created_at ?? note.updated_at ?? '', text: note.body ?? '',
    ...(user.bot || note.system ? { bot: true as const } : {}), url,
    ...(place ? { path: place, ...(Number.isFinite(lineNumber) ? { line: lineNumber } : {}) } : {}) }
}
async function gitlabConversationPage(api: ForgeApi, config: GitlabConfig, kind: GitlabTargetKind, iid: string, page: number, parentHint?: string) {
  const messages: ContextMessage[] = []
  let parentUrl = parentHint
  if (page === 1 || !parentUrl) {
    const path = itemPath(config.project, kind, iid)
    const item: GitlabIssue | GitlabMergeRequest = kind === 'issue'
      ? await api.request(GitlabIssueSchema, 'GET', path)
      : await api.request(GitlabMergeRequestSchema, 'GET', path)
    parentUrl ??= item.web_url ?? gitlabPageUrl(config.host, config.project, kind, iid)
    if (page === 1) {
      const user = userOf(item.author)
      messages.push({ id: parentUrl, from: user.login, at: issueTime(item), text: `${item.title ?? ''}\n\n${item.description ?? ''}`.trim(),
        ...(user.bot ? { bot: true as const } : {}), url: parentUrl })
    }
  }
  const baseUrl = parentUrl ?? gitlabPageUrl(config.host, config.project, kind, iid)
  const listed = await api.request(z.array(z.unknown()), 'GET', notesPath(config.project, kind, iid),
    { query: { per_page: 100, page, sort: 'asc', order_by: 'created_at' } })
  const notes = validItems(GitlabNoteSchema, listed).filter(note => !note.system).sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  messages.push(...notes.map(note => noteMessage(note, baseUrl)))
  return { messages, ...(listed.length === 100 ? { next: String(page + 1) } : {}) }
}
/** Thread context reader for GitLab Issues and merge requests: the description followed by note pages. */
export const gitlabThreadContext: ThreadContext<GitlabConfig> = {
  messageId: trigger => trigger.url ?? String(trigger.meta.commentId ?? trigger.id),
  read: async (_commands, trigger, part, cursor, config) => {
    if (!config.project) throw new Error('The GitLab Source names no project')
    const token = await resolveApiToken(config)
    if (!token) throw new Error('The GitLab Source needs an API token')
    const iid = String(trigger.meta.iid ?? '')
    if (!iid) throw new Error('GitLab trigger has no Issue or merge request iid')
    const page = Number(cursor ?? '1')
    if (!Number.isInteger(page) || page < 1) throw new Error('Invalid GitLab thread page cursor')
    const parentHint = trigger.url ? trigger.url.split('#')[0] : undefined
    const listed = await gitlabConversationPage(gitlabApi(config, token), config, triggerKind(trigger), iid, page, parentHint)
    const messages = part === 'thread' ? listed.messages : page === 1 ? listed.messages.slice(0, 1) : []
    const next = part === 'thread' ? listed.next : undefined
    const status = part === 'root' ? 'thread_root' : part === 'parent' ? 'thread_parent' : undefined
    return { messages, ...(next ? { next } : {}), body: { messages, ...(next ? { next } : {}), ...(status ? { status } : {}) },
      ...(status ? { status } : {}) }
  },
}
async function hasGitlabMarker(api: ForgeApi, path: string, marker: string): Promise<boolean> {
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const listed = await api.request(z.array(z.unknown()), 'GET', path, { query: { per_page: 100, page } })
    const notes = validItems(GitlabNoteSchema, listed)
    if (notes.some(note => (note.body ?? '').includes(marker))) return true
    if (listed.length < 100) return false
  }
  return false
}
/** Posts a note on the configured GitLab Issue or merge request once per outbound message id. */
export async function sendGitlab(_host: Pick<SourceContext, 'commands'>, message: OutboundMessage, config: GitlabConfig): Promise<'sent' | 'gone'> {
  if (!config.project) throw new Error('The GitLab Source names no project')
  const token = await resolveApiToken(config)
  if (!token) throw new Error('The GitLab Source needs an API token')
  const { kind, iid, project } = message.channel.address
  if ((kind !== 'issue' && kind !== 'mr') || !iid) throw new Error('Missing GitLab reply target')
  if (project && !sameName(project, config.project)) throw new Error('GitLab reply target is not in the configured project')
  const api = gitlabApi(config, token)
  const marker = `<!-- dsh-superagent:${message.id} -->`
  const path = notesPath(config.project, kind, iid)
  try {
    if (await hasGitlabMarker(api, path, marker)) return 'sent'
    await api.request(z.unknown(), 'POST', path, { body: { body: `${message.text}\n\n${marker}` } })
    return 'sent'
  } catch (error) {
    if (goneError(error)) return 'gone'
    throw error
  }
}
export function gitlabLink(address: Record<string, string>, _links: ChannelLinks): ChannelLink {
  const iid = address.iid ?? ''
  const mr = address.kind === 'mr'
  const url = address.url ?? (address.project && address.host ? gitlabPageUrl(address.host, address.project, mr ? 'mr' : 'issue', iid) : '')
  return { url, label: mr ? { zh: `GitLab MR !${iid}`, en: `GitLab MR !${iid}` } : { zh: `GitLab Issue #${iid}`, en: `GitLab Issue #${iid}` } }
}
export const gitlabKind: SourceKind<GitlabConfig> = {
  kind: SOURCE,
  title: { zh: 'GitLab', en: 'GitLab' },
  description: { zh: '监听 GitLab 项目的 Issue、Merge Request、评论和 @ 智能体；通过 API 令牌读取并回复。',
    en: 'Watches a GitLab project for Issues, merge requests, comments and mentions of the agent; reads and replies through an API token.' },
  schema: GitlabConfigSchema,
  fields: [
    { key: 'project', type: 'text', pattern: '[A-Za-z0-9_.\\-]+(/[A-Za-z0-9_.\\-]+)+', label: { zh: '监听的项目', en: 'Project' },
      hint: { zh: '写作 group/project 或 group/subgroup/project。这个来源读取并回复这个项目的 Issue、MR 和评论。', en: 'Written group/project or group/subgroup/project. This Source reads and replies to Issues, merge requests and comments in this project.' } },
    { key: 'host', type: 'text', label: { zh: 'GitLab 地址', en: 'GitLab host' },
      hint: { zh: '默认 https://gitlab.com；自建 GitLab 填它的 http(s) 地址。', en: 'Defaults to https://gitlab.com; enter the http(s) host of a self-hosted GitLab.' } },
    { key: 'tokenEnv', type: 'text', advanced: true, pattern: '[A-Za-z_][A-Za-z0-9_]*', label: { zh: 'API 令牌环境变量', en: 'API token environment variable' },
      hint: { zh: '保存令牌的环境变量名，默认 GITLAB_TOKEN；令牌不会写入设置或执行环境。', en: 'Name of the environment variable holding the token, GITLAB_TOKEN by default; the token is never stored in settings or the worker environment.' } },
    { key: 'tokenFile', type: 'text', advanced: true, label: { zh: 'API 令牌文件', en: 'API token file' },
      hint: { zh: '包含令牌的文件路径（可以是 ~/...）；设置后优先于环境变量。', en: 'Path to a file containing the token (may start with ~/...); takes precedence over the environment variable when set.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' },
      hint: { zh: 'GitLab 要求更长间隔时以 GitLab 为准。', en: 'A longer interval requested by GitLab wins.' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次网络中断会在下一次轮询时自动重试，不必报告。', en: 'A single network interruption is retried on the next poll and need not be reported.' } },
    { key: 'observeIssues', type: 'switch', label: { zh: '接收项目里的新 Issue', en: 'Receive new Issues in the project' },
      hint: { zh: '打开后，没有 @ 智能体的新 Issue 也会收到，由策略的接收表决定是否成为候选。从打开的时候开始，不读以前的。', en: 'New Issues that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates. Starts when switched on; earlier ones are not read.' } },
    { key: 'observePulls', type: 'switch', label: { zh: '接收项目里的新 MR', en: 'Receive new merge requests in the project' },
      hint: { zh: '打开后，没有 @ 智能体的新 MR 也会收到，由策略的接收表决定是否成为候选。', en: 'New merge requests that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates.' } },
    { key: 'observeComments', type: 'switch', label: { zh: '接收项目里的评论', en: 'Receive comments in the project' },
      hint: { zh: '打开后，Issue 和 MR 上没有 @ 智能体的评论也会收到，由策略的接收表决定是否成为候选。', en: 'Comments on Issues and merge requests that do not mention the agent are received too, and the Policy\'s admission table decides whether they become candidates.' } },
  ],
  scope: ({ meta }, config) => {
    const row = scopeOf(meta)
    return { listened: true, observed: row !== undefined && config[OBSERVED[row]], ...(row ? { row } : {}) }
  },
  health: [SOURCE],
  channel: {
    allowed: (address, config) => !!config.project && sameName(address.project ?? '', config.project)
      && normalizeHost(address.host ?? '') === normalizeHost(config.host),
    send: sendGitlab,
    link: gitlabLink,
  },
  threadContext: gitlabThreadContext,
  find: query => {
    const trimmed = query.trim()
    const url = /^https?:\/\/[^/]+\/(.+?)\/-\/(issues|merge_requests|work_items)\/(\d+)/i.exec(trimmed)
    if (url) return { threads: [`${SOURCE}:${url[2]!.toLowerCase() === 'merge_requests' ? 'mr' : 'issue'}:${url[3]!}`], terms: [] }
    const bang = /^!(\d+)$/.exec(trimmed)
    if (bang) return { threads: [`${SOURCE}:mr:${bang[1]!}`], terms: [] }
    const number = /^#?(\d+)$/.exec(trimmed)?.[1]
    if (!number) return { threads: [], terms: [] }
    return { threads: [`${SOURCE}:issue:${number}`, `${SOURCE}:mr:${number}`], terms: [] }
  },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: AccountId }).strict()).default([]),
      bots: z.array(z.object({ id: AccountId }).strict()).optional() }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的 GitLab 账号', en: 'GitLab accounts that may originate work' },
        columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_.\\-]+' }] },
      { key: 'bots', type: 'rows', label: { zh: '评论可以成为候选的机器人', en: 'Bots whose comments may become candidates' },
        hint: { zh: '名单里的机器人账号的评论在来源收到时成为推断的候选，交给评估。它们不能发起明确的请求，也不能停止工单；其他机器人的评论不接收。', en: 'A comment of a bot account on this list becomes an inferred candidate for an assessment when the Source receives it. Such a comment never makes an explicit request or stops a ticket; other bots\' comments are not admitted.' },
        columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_.\\-]+' }] },
    ],
    explicit: { zh: '名单里的账号在 Issue、MR 或评论里 @ 智能体的账号。', en: 'An account on the list mentions the agent\'s account in an Issue, merge request or comment.' },
    rows(stored) {
      const config = GitlabConfigSchema.partial().parse(stored)
      const note = (observed: boolean | undefined) => observed ? { zh: '全部', en: 'All' } : { zh: '仅 @', en: '@ only' }
      const row = (id: Scope, label: Localized) => ({ id, label, note: note(config[OBSERVED[id]]),
        cells: { listedUnaddressed: !!config[OBSERVED[id]], unlistedAddressed: true, unlistedUnaddressed: !!config[OBSERVED[id]] } })
      return [row('issues', { zh: '新 Issue', en: 'New Issues' }), row('pulls', { zh: '新 MR', en: 'New merge requests' }), row('comments', { zh: '评论', en: 'Comments' })]
    },
  },
  environment: {
    variables: [
      { key: 'DSH_SUPERAGENT_GITLAB_HOST', description: { zh: '这个来源配置的 GitLab 地址；工单不是来自 GitLab 时为空', en: 'The GitLab host configured on this Source; empty when the ticket did not start on GitLab' } },
      { key: 'DSH_SUPERAGENT_GITLAB_PROJECT', description: { zh: '这个来源监听的项目路径；工单不是来自 GitLab 时为空', en: 'The project path this Source watches; empty when the ticket did not start on GitLab' } },
      { key: 'DSH_SUPERAGENT_GITLAB_ACCOUNT', description: { zh: '这个来源的 GitLab 智能体账号；工单不是来自 GitLab 时为空', en: 'The GitLab agent account of this Source; empty when the ticket did not start on GitLab' } },
      { key: 'DSH_SUPERAGENT_GITLAB_KIND', description: { zh: '工单来源的 GitLab 对象类型（issue 或 mr）；工单不是来自 GitLab 时为空', en: 'The GitLab object kind the ticket started on (issue or mr); empty when the ticket did not start on GitLab' } },
      { key: 'DSH_SUPERAGENT_GITLAB_IID', description: { zh: '工单来源的 Issue 或 MR iid；不是 GitLab 工单时为空', en: 'The Issue or merge request iid the ticket started on; empty when the ticket did not start on GitLab' } },
    ],
    values: ({ config, trigger }) => {
      const mine = trigger?.source === SOURCE
      return { DSH_SUPERAGENT_GITLAB_HOST: mine ? normalizeHost(config.host) : '', DSH_SUPERAGENT_GITLAB_PROJECT: mine ? config.project : '',
        DSH_SUPERAGENT_GITLAB_ACCOUNT: mine ? String(trigger?.meta.agent ?? '') : '', DSH_SUPERAGENT_GITLAB_KIND: mine ? String(trigger?.meta.target ?? '') : '',
        DSH_SUPERAGENT_GITLAB_IID: mine ? String(trigger?.meta.iid ?? '') : '' }
    },
  },
}
function nameThread(ctx: SourceContext, kind: GitlabTargetKind, iid: string, title: string, url: string): void {
  const key = threadKey(gitlabThreadRef(kind, iid))
  ctx.threads.patch(key, { iid, isPr: kind === 'mr', title, url })
  ctx.threads.describe(key, { label: kind === 'mr' ? `!${iid} ${title}` : `#${iid} ${title}`, url,
    facts: { number: { value: kind === 'mr' ? `!${iid}` : `#${iid}` } } })
}
interface GitlabRound {
  started: string
  since: string
  config: GitlabConfig
  ref: GitlabRef
  api: ForgeApi
  signal?: AbortSignal
  tally: Tally
  emitted: Set<string>
  failures: string[]
  count: number
}
const stopped = (ctx: SourceContext, round: GitlabRound): boolean => !!round.signal?.aborted || !ctx.config(SOURCE)
async function emit(ctx: SourceContext, round: GitlabRound, trigger: Trigger): Promise<void> {
  if (round.emitted.has(trigger.id)) return
  if (stopped(ctx, round)) throw new Error('The GitLab Source stopped during the poll')
  round.emitted.add(trigger.id)
  await ctx.receive(trigger)
  round.count += 1
}
async function pollItemNotes(ctx: SourceContext, round: GitlabRound, kind: GitlabTargetKind, iid: string, parentUrl: string): Promise<void> {
  try {
    const notes = await listSince(round.api, GitlabNoteSchema, {
      path: notesPath(round.config.project, kind, iid), since: round.since, updatedAt: noteTime,
      query: { order_by: 'updated_at', sort: 'desc' },
      ...(round.signal ? { signal: round.signal } : {}), tally: round.tally })
    notes.sort((a, b) => (a.created_at ?? a.updated_at ?? '').localeCompare(b.created_at ?? b.updated_at ?? ''))
    for (const note of notes) {
      if (stopped(ctx, round)) throw new Error('The GitLab Source stopped during the poll')
      if (note.system) continue
      const user = userOf(note.author)
      if (sameName(user.login, round.ref.agent) || automatedNotice(note.body)) continue
      const mentioned = mentions(note.body ?? '', round.ref.agent)
      if (!mentioned && !round.config.observeComments) continue
      await emit(ctx, round, gitlabNoteTrigger(note, { kind, iid, url: parentUrl }, round.ref))
    }
  } catch (error) {
    if (stopped(ctx, round)) throw error
    if (goneError(error)) return
    round.failures.push(`${kind} ${iid} notes: ${String(error)}`)
  }
}
async function pollProject(ctx: SourceContext, round: GitlabRound): Promise<void> {
  const { config, api, signal, tally, since } = round
  const lists: { kind: GitlabTargetKind; path: string; schema: z.ZodType<GitlabIssue | GitlabMergeRequest>; query: Record<string, string>; observed: boolean }[] = [
    { kind: 'issue', path: `${projectPath(config.project)}/issues`, schema: GitlabIssueSchema,
      query: { state: 'all', scope: 'all', order_by: 'updated_at', sort: 'desc', updated_after: since }, observed: config.observeIssues },
    { kind: 'mr', path: `${projectPath(config.project)}/merge_requests`, schema: GitlabMergeRequestSchema,
      query: { state: 'all', order_by: 'updated_at', sort: 'desc', updated_after: since, scope: 'all' }, observed: config.observePulls },
  ]
  for (const list of lists) {
    try {
      const updates = await listSince(api, list.schema, { path: list.path, since, query: list.query,
        updatedAt: item => item.updated_at ?? item.created_at, ...(signal ? { signal } : {}), tally })
      updates.sort((a, b) => (a.updated_at ?? a.created_at ?? '').localeCompare(b.updated_at ?? b.created_at ?? ''))
      for (const item of updates) {
        if (stopped(ctx, round)) throw new Error('The GitLab Source stopped during the poll')
        const iid = String(item.iid)
        const user = userOf(item.author)
        const title = item.title ?? ''
        const url = item.web_url ?? gitlabPageUrl(round.ref.host, config.project, list.kind, iid)
        const created = Date.parse(item.created_at ?? '') >= Date.parse(since)
        const mentioned = mentions(`${title}\n${item.description ?? ''}`, round.ref.agent)
        if (created && !sameName(user.login, round.ref.agent) && (list.observed || mentioned)) {
          const trigger = list.kind === 'issue' ? gitlabIssueTrigger(item, round.ref) : gitlabMergeRequestTrigger(item as GitlabMergeRequest, round.ref)
          await emit(ctx, round, trigger)
          nameThread(ctx, list.kind, iid, title, url)
        }
        await pollItemNotes(ctx, round, list.kind, iid, url)
      }
    } catch (error) {
      if (stopped(ctx, round)) throw error
      round.failures.push(`${list.kind === 'issue' ? 'issues' : 'merge requests'}: ${String(error)}`)
    }
  }
}
async function pollThread(ctx: SourceContext, round: GitlabRound, thread: Thread): Promise<void> {
  const match = /^(issue|mr):(.+)$/.exec(thread.ref.id)
  if (!match) throw new Error('Subscribed GitLab thread has no Issue or merge request iid')
  const kind = targetKind(match[1])
  const iid = match[2]!
  const checkpoint = KV.gitlab.thread(thread.key)
  const since = ctx.state.get(checkpoint) ?? (thread.createdAt || round.started)
  const url = typeof thread.meta.url === 'string' && thread.meta.url ? thread.meta.url
    : gitlabPageUrl(round.ref.host, round.config.project, kind, iid)
  const notes = await listSince(round.api, GitlabNoteSchema, {
    path: notesPath(round.config.project, kind, iid), since, updatedAt: noteTime,
    query: { order_by: 'updated_at', sort: 'desc' },
    ...(round.signal ? { signal: round.signal } : {}), tally: round.tally })
  notes.sort((a, b) => (a.created_at ?? a.updated_at ?? '').localeCompare(b.created_at ?? b.updated_at ?? ''))
  for (const note of notes) {
    if (stopped(ctx, round)) throw new Error('The GitLab Source stopped during the poll')
    if (note.system) continue
    const user = userOf(note.author)
    if (sameName(user.login, round.ref.agent) || automatedNotice(note.body)) continue
    await emit(ctx, round, gitlabNoteTrigger(note, { kind, iid, url }, round.ref))
  }
  ctx.state.set(checkpoint, new Date(Date.parse(round.started) - 5000).toISOString())
}
/** One GitLab polling round: updated Issues and merge requests with their notes, then subscribed Threads. */
export async function pollGitlabRound(ctx: SourceContext, signal?: AbortSignal, token?: string): Promise<number> {
  const config = ctx.config<GitlabConfig>(SOURCE)
  if (!config) throw new Error('The GitLab Source is disabled or not installed')
  if (!config.project) throw new Error('The GitLab Source names no project')
  const secret = token ?? await resolveApiToken(config)
  if (!secret) throw new Error('The GitLab Source needs an API token')
  const started = new Date().toISOString()
  const stored = ctx.state.get(KV.gitlab.cursor)
  const since = pollSince(stored, started)
  const api = gitlabApi(config, secret)
  const me: ForgeUser = userOf(await api.request(RawUserSchema, 'GET', 'user', { signal }))
  const round: GitlabRound = { started, since, config, ref: { agent: me.login, project: config.project, host: config.host }, api,
    ...(signal ? { signal } : {}), tally: { skipped: 0 }, emitted: new Set(), failures: [], count: 0 }
  if (stored === undefined) ctx.state.set(KV.gitlab.cursor, started)
  await pollProject(ctx, round)
  await pollThreads(ctx, SOURCE, () => stopped(ctx, round), thread => pollThread(ctx, round, thread))
  if (stopped(ctx, round)) return 0
  if (round.failures.length) throw new Error(`${round.failures.length} GitLab reads failed: ${round.failures.slice(0, 3).join('; ')}`)
  ctx.atomic(() => ctx.state.set(KV.gitlab.cursor, new Date(Date.parse(round.started) - 5000).toISOString()))
  const skipped = round.tally.skipped ? `; ${round.tally.skipped} unreadable items skipped` : ''
  ctx.report(SOURCE, { state: 'ready', detail: `${round.count} new events; next poll ≥ ${config.pollSeconds}s${skipped}`, at: round.started })
  return config.pollSeconds
}
async function pollWithTimeout(ctx: SourceContext, signal: AbortSignal, token: string): Promise<number> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), GITLAB_POLL_ROUND_TIMEOUT_MS)
  timer.unref?.()
  try {
    const interval = await pollGitlabRound(ctx, AbortSignal.any([signal, timeout.signal]), token)
    if (timeout.signal.aborted) throw new Error(`GitLab poll round timed out after ${GITLAB_POLL_ROUND_TIMEOUT_MS / 1000}s`)
    return interval
  } finally { clearTimeout(timer) }
}
/** Polls a registered GitLab Source; shared by the legacy Cordis entry and the Runtime's gitlab-watch package API. */
export function startGitlabWatch(host: SourceHost, signal: AbortSignal): Promise<void> {
  const source = sourceContext(host, gitlabKind)
  return (async () => {
    while (!signal.aborted) {
      try {
        await watch(source, signal)
        if (signal.aborted) return
        source.report(SOURCE, health('error', 'pollFailures', { count: '1', error: 'GitLab polling loop stopped unexpectedly; restarting' }))
      } catch (error) {
        if (signal.aborted) return
        source.report(SOURCE, health('error', 'pollFailures', { count: '1', error: String(error) }))
      }
      await pause(GITLAB_WATCH_RESTART_DELAY_MS, signal)
    }
  })()
}
async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  let interval = 60
  let failures = 0
  let pollSeconds = 60
  await ctx.ready
  while (!signal.aborted) {
    let config: GitlabConfig | undefined
    let waitMs = Math.max(interval, pollSeconds) * 1000
    try {
      if (!ctx.configured()) {
        ctx.report(SOURCE, health('paused', 'setupPending'))
        waitMs = GITLAB_WATCH_RESTART_DELAY_MS
      } else {
        config = ctx.config<GitlabConfig>(SOURCE)
        if (!config) { ctx.report(SOURCE, health('paused', 'sourceOff')); waitMs = GITLAB_WATCH_RESTART_DELAY_MS }
        else if (!config.project) { ctx.report(SOURCE, health('paused', 'configMissing')); waitMs = GITLAB_WATCH_RESTART_DELAY_MS }
        else {
          const token = await resolveApiToken(config)
          if (!token) { ctx.report(SOURCE, health('paused', 'configMissing')); waitMs = GITLAB_WATCH_RESTART_DELAY_MS }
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
export const name = 'dsh-superagent-gitlab'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(gitlabKind), 'gitlab: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = startGitlabWatch(ctx.orchestrator, controller.signal)
    return async () => { controller.abort(); await running }
  }, 'gitlab: source')
}
