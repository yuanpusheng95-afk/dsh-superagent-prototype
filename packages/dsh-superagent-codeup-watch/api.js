/** Aliyun Codeup OpenAPI transport, configuration schema and response normalization. */
import { readFile } from 'node:fs/promises'
import { z } from 'zod'

export const DEFAULT_API_BASE = 'https://openapi-rdc.aliyuncs.com'
export const CodeupConfigSchema = z.object({
  organizationId: z.string().trim().max(100).regex(/^[A-Za-z0-9_-]*$/).default(''),
  repository: z.string().trim().max(300).default(''),
  account: z.string().trim().max(100).regex(/^[A-Za-z0-9_.-]*$/).default(''),
  tokenEnv: z.string().trim().max(100).regex(/^([A-Za-z_][A-Za-z0-9_]*)?$/).default('CODEUP_ACCESS_TOKEN'),
  tokenFile: z.string().trim().max(500).default(''),
  apiBase: z.string().trim().max(500).regex(/^https?:\/\/[^\s]+$/).default(DEFAULT_API_BASE),
  pollSeconds: z.number().int().min(30).max(3600).default(60),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
  observeMergeRequests: z.boolean().default(false),
  observeComments: z.boolean().default(false),
}).strict()
export const configComplete = config => !!(config?.organizationId && config?.repository && config?.account)

export class CodeupError extends Error {
  constructor(message, status, code) {
    super(message)
    this.name = 'CodeupError'
    this.status = status
    this.code = code
  }
}

const ID = z.union([z.number(), z.string()])
const RawUserSchema = z.looseObject({
  id: ID.optional(), username: z.string().optional(), login: z.string().optional(), name: z.string().optional(),
  displayName: z.string().optional(), email: z.string().optional(), type: z.string().optional(), isBot: z.boolean().optional(),
})
export function normalizeAuthor(raw) {
  const parsed = RawUserSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const user = parsed.data
  const id = (user.username ?? user.login ?? user.name ?? (user.id != null ? String(user.id) : '')).trim()
  if (!id) return undefined
  const name = (user.displayName ?? user.name ?? user.username ?? id).trim() || id
  const bot = user.isBot === true || /\[bot\]$/i.test(id) || /\bbot\b/i.test(user.type ?? '')
  return { id, name: name === id ? '' : name, bot }
}
const userOf = raw => normalizeAuthor(raw.author ?? raw.user ?? raw.creator ?? raw.createdBy)

const RawRepositorySchema = z.looseObject({
  id: ID, name: z.string().nullish(), path: z.string().nullish(), pathWithNamespace: z.string().nullish(),
  nameWithNamespace: z.string().nullish(), webUrl: z.string().nullish(), web_url: z.string().nullish(),
  httpUrlToRepo: z.string().nullish(), defaultBranch: z.string().nullish(), default_branch: z.string().nullish(),
})
export function normalizeRepository(raw) {
  const parsed = RawRepositorySchema.safeParse(raw)
  if (!parsed.success) return undefined
  const repo = parsed.data
  const id = String(repo.id)
  const path = repo.pathWithNamespace ?? repo.nameWithNamespace ?? repo.path ?? repo.name ?? id
  return { id, pathWithNamespace: String(path), webUrl: repo.webUrl ?? repo.web_url ?? '',
    defaultBranch: repo.defaultBranch ?? repo.default_branch ?? '' }
}

const RawMergeRequestSchema = z.looseObject({
  localId: ID.optional(), iid: ID.optional(), id: ID.optional(), title: z.string().nullish(),
  description: z.string().nullish(), body: z.string().nullish(), state: z.string().nullish(), status: z.string().nullish(),
  author: z.unknown().optional(), creator: z.unknown().optional(), createdBy: z.unknown().optional(), user: z.unknown().optional(),
  createdAt: z.string().nullish(), created_at: z.string().nullish(), createTime: z.string().nullish(),
  updatedAt: z.string().nullish(), updated_at: z.string().nullish(), updateTime: z.string().nullish(),
  webUrl: z.string().nullish(), web_url: z.string().nullish(), detailUrl: z.string().nullish(), url: z.string().nullish(),
  sourceBranch: z.string().nullish(), targetBranch: z.string().nullish(),
  source_branch: z.string().nullish(), target_branch: z.string().nullish(),
})
export function normalizeMergeRequest(raw) {
  const parsed = RawMergeRequestSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const value = parsed.data
  const localId = Number(value.localId ?? value.iid ?? value.id)
  if (!Number.isInteger(localId) || localId <= 0) return undefined
  const createdAt = value.createdAt ?? value.created_at ?? value.createTime
    ?? value.updatedAt ?? value.updated_at ?? value.updateTime
  if (!createdAt || !Number.isFinite(Date.parse(createdAt))) return undefined
  const author = userOf(value)
  if (!author) return undefined
  const updated = value.updatedAt ?? value.updated_at ?? value.updateTime ?? createdAt
  return { localId, title: String(value.title ?? ''), description: value.description ?? value.body ?? '',
    state: String(value.state ?? value.status ?? ''), author, createdAt: new Date(createdAt).toISOString(),
    updatedAt: new Date(Number.isFinite(Date.parse(updated)) ? updated : createdAt).toISOString(),
    webUrl: value.webUrl ?? value.web_url ?? value.detailUrl ?? value.url ?? '',
    sourceBranch: value.sourceBranch ?? value.source_branch ?? '', targetBranch: value.targetBranch ?? value.target_branch ?? '' }
}

const RawPatchsetSchema = z.looseObject({
  patchSetBizId: z.string().min(1), patchSetName: z.string().nullish(), commitId: z.string().nullish(),
  createTime: z.string().nullish(), relatedMergeItemType: z.string().nullish(), versionNo: z.number().int().nullish(),
  shortId: z.string().nullish(), ref: z.string().nullish(),
})
export function normalizePatchset(raw) {
  const parsed = RawPatchsetSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const value = parsed.data
  return { patchSetBizId: value.patchSetBizId, patchSetName: value.patchSetName ?? '', commitId: value.commitId ?? '',
    createTime: value.createTime ?? '', relatedMergeItemType: value.relatedMergeItemType ?? '', versionNo: value.versionNo ?? null,
    shortId: value.shortId ?? '', ref: value.ref ?? '' }
}
/** Picks the newest MERGE_SOURCE patch set by version number (then creation time), which a global comment must target. */
export function latestMergeSourcePatchset(patches) {
  const sources = patches.filter(patch => patch.patchSetBizId
    && String(patch.relatedMergeItemType ?? '').toUpperCase() === 'MERGE_SOURCE')
  if (!sources.length) return undefined
  return [...sources].sort((left, right) => (Number(right.versionNo) || 0) - (Number(left.versionNo) || 0)
    || (Date.parse(right.createTime) || 0) - (Date.parse(left.createTime) || 0))[0].patchSetBizId
}

const RawCommentSchema = z.looseObject({
  id: ID.optional(), comment_biz_id: ID.optional(),
  content: z.string().nullish(), body: z.string().nullish(), note: z.string().nullish(), text: z.string().nullish(),
  author: z.unknown().optional(), user: z.unknown().optional(), creator: z.unknown().optional(),
  comment_time: z.string().nullish(), last_edit_time: z.string().nullish(),
  createdAt: z.string().nullish(), created_at: z.string().nullish(), updatedAt: z.string().nullish(), updated_at: z.string().nullish(),
  parent_comment_biz_id: ID.nullish(), parentId: ID.nullish(), parent_id: ID.nullish(), replyToId: ID.nullish(), inReplyToId: ID.nullish(),
  filePath: z.string().nullish(), path: z.string().nullish(), line_number: z.number().nullish(), line: z.number().nullish(),
  webUrl: z.string().nullish(), web_url: z.string().nullish(), url: z.string().nullish(), is_deleted: z.boolean().nullish(),
})
export function normalizeComment(raw) {
  const parsed = RawCommentSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const value = parsed.data
  const id = value.comment_biz_id ?? value.id
  if (id == null || id === '') return undefined
  const createdAt = value.comment_time ?? value.createdAt ?? value.created_at ?? value.updatedAt ?? value.updated_at
  const updatedAt = value.last_edit_time ?? value.updatedAt ?? value.updated_at ?? createdAt
  if (!createdAt || !Number.isFinite(Date.parse(createdAt))) return undefined
  const author = userOf(value)
  if (!author) return undefined
  const parent = value.parent_comment_biz_id ?? value.parentId ?? value.parent_id ?? value.replyToId ?? value.inReplyToId
  return { id: String(id), content: value.content ?? value.body ?? value.note ?? value.text ?? '',
    author, createdAt: new Date(createdAt).toISOString(),
    updatedAt: new Date(Number.isFinite(Date.parse(updatedAt ?? '')) ? updatedAt : createdAt).toISOString(),
    ...(parent != null ? { parentId: String(parent) } : {}), ...(value.is_deleted === true ? { deleted: true } : {}),
    path: value.filePath ?? value.path ?? '', line: value.line_number ?? value.line ?? null,
    webUrl: value.webUrl ?? value.web_url ?? value.url ?? '' }
}

export async function readToken(config, env = process.env) {
  const file = String(config?.tokenFile ?? '').trim()
  if (file) {
    let text
    try { text = await readFile(file, 'utf8') } catch (error) {
      throw new Error(`Codeup access token file cannot be read: ${error instanceof Error ? error.message : String(error)}`)
    }
    const token = text.trim().split(/\r?\n/)[0]?.trim() ?? ''
    if (!token) throw new Error(`Codeup access token file is empty: ${file}`)
    return token
  }
  const name = config?.tokenEnv || 'CODEUP_ACCESS_TOKEN'
  const token = String(env?.[name] ?? '').trim()
  if (!token) throw new Error(`Codeup access token is not set in ${name}`)
  return token
}

const encode = value => encodeURIComponent(String(value))
const repoPath = (organizationId, repositoryId) =>
  `/oapi/v1/codeup/organizations/${encode(organizationId)}/repositories/${encode(repositoryId)}`

function listFrom(payload, label) {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object') {
    for (const container of [payload, payload.result, payload.data]) {
      if (Array.isArray(container)) return container
      if (container && typeof container === 'object') {
        for (const field of ['items', 'list', 'records', 'result']) {
          if (Array.isArray(container[field])) return container[field]
        }
      }
    }
    if ((payload.totalCount === 0 || payload.total === 0) && (payload.result == null || payload.result === '')) return []
  }
  throw new CodeupError(`Codeup returned an unexpected ${label} list response`, 200)
}

export class CodeupClient {
  /** @param {object} config @param {{fetch?: typeof fetch, env?: Record<string,string|undefined>, signal?: AbortSignal}} [options] */
  constructor(config, options = {}) {
    this.config = config
    this.fetch = options.fetch ?? globalThis.fetch
    this.env = options.env ?? process.env
    this.signal = options.signal
  }

  async request(method, path, { query, body } = {}) {
    if (typeof this.fetch !== 'function') throw new Error('Codeup Source requires fetch')
    const token = await readToken(this.config, this.env)
    const url = new URL(`${this.config.apiBase.replace(/\/+$/, '')}${path}`)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value))
    }
    const timeout = AbortSignal.timeout(30_000)
    const signal = this.signal ? AbortSignal.any([this.signal, timeout]) : timeout
    const response = await this.fetch(url.toString(), {
      method,
      headers: { accept: 'application/json', 'content-type': 'application/json', 'x-yunxiao-token': token },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal,
    }).catch(error => {
      if (this.signal?.aborted) throw error
      throw new CodeupError(`Codeup ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`, 0)
    })
    const text = await response.text()
    let payload
    try { payload = text ? JSON.parse(text) : {} } catch { payload = undefined }
    if (!response.ok || (payload && payload.success === false)) {
      const code = payload?.errorCode ?? payload?.code
      const detail = payload?.errorMessage ?? payload?.message ?? (text ? text.slice(0, 200) : response.statusText)
      throw new CodeupError(`Codeup ${method} ${path} failed: ${detail}${code ? ` (${code})` : ''}`, response.status, code)
    }
    if (payload === undefined) throw new CodeupError(`Codeup ${method} ${path} returned non-JSON output`, response.status)
    return payload
  }

  async resolveRepository() {
    const { organizationId, repository } = this.config
    if (/^\d+$/.test(repository)) {
      const payload = await this.request('GET', `${repoPath(organizationId, repository)}`)
      const repo = normalizeRepository(payload.result ?? payload.data ?? payload)
      if (!repo) throw new Error(`Codeup repository ${repository} was not returned by the API`)
      return { organizationId, repositoryId: repo.id, repository, pathWithNamespace: repo.pathWithNamespace, webUrl: repo.webUrl }
    }
    const wanted = repository.toLowerCase()
    for (let page = 1; page <= 20; page++) {
      const payload = await this.request('GET', `/oapi/v1/codeup/organizations/${encode(organizationId)}/repositories`,
        { query: { page, perPage: 100, search: repository.split('/').at(-1) ?? repository } })
      const items = listFrom(payload, 'repository')
      for (const raw of items) {
        const repo = normalizeRepository(raw)
        if (!repo) continue
        if (repo.pathWithNamespace.toLowerCase() === wanted || repo.id === repository) {
          return { organizationId, repositoryId: repo.id, repository, pathWithNamespace: repo.pathWithNamespace, webUrl: repo.webUrl }
        }
      }
      if (items.length < 100) break
    }
    throw new Error(`Codeup repository ${repository} was not found in organization ${organizationId}`)
  }

  async listMergeRequests(page = 1, perPage = 100) {
    const { organizationId, repositoryId } = this.config
    const payload = await this.request('GET', `/oapi/v1/codeup/organizations/${encode(organizationId)}/changeRequests`,
      { query: { page, perPage, projectIds: repositoryId, orderBy: 'updated_at', sort: 'desc' } })
    return listFrom(payload, 'merge request').map(normalizeMergeRequest).filter(Boolean)
  }

  async getMergeRequest(localId) {
    const { organizationId, repositoryId } = this.config
    const payload = await this.request('GET', `${repoPath(organizationId, repositoryId)}/changeRequests/${encode(localId)}`)
    return normalizeMergeRequest(payload.result ?? payload.data ?? payload)
  }

  async listComments(localId) {
    const { organizationId, repositoryId } = this.config
    const payload = await this.request('POST',
      `${repoPath(organizationId, repositoryId)}/changeRequests/${encode(localId)}/comments/list`, { body: {} })
    return listFrom(payload, 'comment').map(normalizeComment).filter(Boolean)
  }

  async listAllComments(localId) {
    return this.listComments(localId)
  }

  async listPatchsets(localId) {
    const { organizationId, repositoryId } = this.config
    const payload = await this.request('GET',
      `${repoPath(organizationId, repositoryId)}/changeRequests/${encode(localId)}/diffs/patches`)
    return listFrom(payload, 'patch set').map(normalizePatchset).filter(Boolean)
  }

  async latestPatchsetBizId(localId) {
    const patchsetBizId = latestMergeSourcePatchset(await this.listPatchsets(localId))
    if (!patchsetBizId) throw new Error(`Codeup merge request !${localId} has no MERGE_SOURCE patch set for a global comment`)
    return patchsetBizId
  }

  async createComment(localId, content, patchsetBizId) {
    if (!patchsetBizId) throw new Error('Codeup global comments require a patchset_biz_id')
    const { organizationId, repositoryId } = this.config
    return this.request('POST', `${repoPath(organizationId, repositoryId)}/changeRequests/${encode(localId)}/comments`,
      { body: { comment_type: 'GLOBAL_COMMENT', content, draft: false, resolved: false, patchset_biz_id: patchsetBizId } })
  }
}

export const repoPathOf = repoPath
