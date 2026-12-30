/** Shared HTTP transport, token resolution, and trigger helpers for API-backed code-hosting Sources. */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { CliError, validItems, type Tally } from '../infra/commands.ts'
import { escapeRegExp } from '../infra/text.ts'
import { health, type Health } from './host.ts'
import { POLL_HORIZON_MS } from './poll.ts'

/** Fetch implementation used by ForgeApi; injectable in tests. */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>
/** Timeout of one hosting API request. */
export const API_TIMEOUT_MS = 30_000
/** Maximum pages one poll list reads before failing instead of silently dropping older updates. */
export const MAX_LIST_PAGES = 10

/** A user object as Gitee and GitLab return it; either `login` or `username` names the account. */
export const RawUserSchema = z.looseObject({
  id: z.union([z.number(), z.string()]).optional(),
  login: z.string().nullish(), username: z.string().nullish(), name: z.string().nullish(),
  bot: z.boolean().nullish(), type: z.string().nullish(),
})
export type RawUser = z.infer<typeof RawUserSchema>
export interface ForgeUser { login: string; bot: boolean }
/** Normalizes a Gitee or GitLab user object and marks explicit bots and `[bot]`/`_bot` accounts as non-human. */
export function userOf(raw: RawUser | null | undefined, fallback = 'ghost'): ForgeUser {
  const login = raw?.login?.trim() || raw?.username?.trim() || raw?.name?.trim() || fallback
  const bot = raw?.bot === true || /\[bot\]$/i.test(login) || /_bot$/i.test(login)
    || (typeof raw?.type === 'string' && /^(bot|service_account)$/i.test(raw.type))
  return { login, bot }
}
/** True when `text` mentions `login` as a whole account handle. */
export const mentions = (text: string, login: string): boolean =>
  !!login && new RegExp(`(?:^|[^a-zA-Z0-9_@])@${escapeRegExp(login)}(?![a-zA-Z0-9_-])`, 'i').test(text)
const AUTOMATED_AGENT_PREFIX = 'This is by an automated agent, not a human.'
/** True for bodies written by automated agents or the merge lane, which never count as human follow-ups. */
export function automatedNotice(body: string | null | undefined): boolean {
  const text = (body ?? '').trim()
  return text.startsWith(AUTOMATED_AGENT_PREFIX) || /(?:^|\n)<!-- dsh-(?:gate|superagent-approval):[^>]*-->\s*$/.test(text)
}
/** Normalizes a configured host URL without trailing slashes or default ports. */
export function normalizeHost(host: string): string {
  const trimmed = host.trim()
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch { return trimmed.replace(/\/+$/, '') }
}
/** Builds the API root under a configured web host, for example `https://gitee.com/api/v5/`. */
export function apiBase(host: string, suffix: string): string {
  const url = new URL(normalizeHost(host))
  const path = url.pathname.replace(/\/+$/, '')
  const base = path.endsWith(suffix) ? path : `${path}${suffix}`
  return `${url.origin}${base}/`
}
/** Resolves an API token from an explicit token file or from the configured environment variable; never logs the token. */
export async function resolveApiToken(config: { tokenEnv: string; tokenFile: string }, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const file = config.tokenFile.trim()
  if (file) {
    const path = file === '~' ? homedir() : file.startsWith('~/') ? join(homedir(), file.slice(2)) : file
    let text: string
    try { text = await readFile(path, 'utf8') } catch (error) {
      throw new CliError(`Cannot read the API token file ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const token = text.trim()
    if (!token) throw new CliError(`The API token file ${path} is empty`)
    return token
  }
  const name = config.tokenEnv.trim()
  return name ? env[name]?.trim() || undefined : undefined
}
/** True when an upstream API answered that the target is permanently gone or locked. */
export const goneError = (error: unknown): boolean => error instanceof CliError
  && (error.code === 404 || error.code === 410 || (error.code === 403 && /locked/i.test(error.message)))
/** Returns a bounded poll cursor not older than the polling horizon. */
export function pollSince(stored: string | undefined, started: string): string {
  const horizon = new Date(Date.parse(started) - POLL_HORIZON_MS).toISOString()
  return new Date(Math.max(Date.parse(stored ?? started), Date.parse(horizon))).toISOString()
}
/** Returns an error health once `failures` consecutive polls fail, or undefined so a single network interruption stays quiet. */
export function pollFailure(failures: number, threshold: number, error: unknown): Health | undefined {
  return failures >= threshold ? health('error', 'pollFailures', { count: String(failures), error: String(error) }) : undefined
}
export interface ForgeApiOptions { baseUrl: string; headers: Record<string, string>; fetch?: FetchLike; timeoutMs?: number }
export interface ApiRequestOptions {
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  signal?: AbortSignal
}
/**
 * Token-authenticated JSON client shared by Gitee and GitLab. Error messages include the method, path, and HTTP status
 * (with the API's message) but never request headers, so tokens do not reach logs or health details.
 */
export class ForgeApi {
  readonly base: string
  private readonly headers: Record<string, string>
  private readonly fetchImpl: FetchLike
  private readonly timeoutMs: number
  constructor(options: ForgeApiOptions) {
    this.base = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`
    this.headers = { Accept: 'application/json', ...options.headers }
    this.fetchImpl = options.fetch ?? (globalThis.fetch.bind(globalThis) as FetchLike)
    this.timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS
  }
  url(path: string, query: Record<string, string | number | boolean | undefined> = {}): URL {
    const url = new URL(path.replace(/^\/+/, ''), this.base)
    for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(name, String(value))
    return url
  }
  async request<T>(schema: z.ZodType<T>, method: string, path: string, options: ApiRequestOptions = {}): Promise<T> {
    const url = this.url(path, options.query)
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs)
    const headers = { ...this.headers }
    const init: RequestInit = { method, headers, signal }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }
    let response: Response
    try { response = await this.fetchImpl(url, init) } catch (error) {
      if (options.signal?.aborted) throw error
      throw new CliError(`${method} ${url.pathname} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    const text = await response.text()
    if (!response.ok) {
      let detail = text.trim()
      try {
        const parsed = JSON.parse(text) as { message?: unknown; error?: unknown; error_description?: unknown }
        const nested = parsed.error && typeof parsed.error === 'object' && 'message' in parsed.error ? parsed.error.message : undefined
        const message = typeof parsed.message === 'string' ? parsed.message
          : typeof parsed.error === 'string' ? parsed.error : typeof nested === 'string' ? nested
            : typeof parsed.error_description === 'string' ? parsed.error_description : ''
        if (message) detail = message
      } catch { /* Keep the plain-text response body. */ }
      const message = detail ? `: ${detail.slice(0, 500)}` : ''
      throw new CliError(`${method} ${url.pathname} failed with HTTP ${response.status}${message}`, response.status)
    }
    if (response.status === 204 || !text.trim()) return schema.parse(undefined)
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new CliError(`${method} ${url.pathname} returned invalid JSON (HTTP ${response.status})`, response.status) }
    return schema.parse(parsed)
  }
}
export interface ListSinceOptions<T> {
  path: string
  since: string
  updatedAt: (item: T) => string | null | undefined
  query?: Record<string, string | number | boolean | undefined>
  maxPages?: number
  perPage?: number
  signal?: AbortSignal
  tally?: Tally
}
/**
 * Reads descending-updated pages (the ordering both Gitee and GitLab list endpoints support) and returns the items at or
 * after `since`. It stops at a short page or once a descending page falls entirely before `since`, and fails rather than
 * silently dropping old updates when more than `maxPages` pages remain.
 */
export async function listSince<T>(api: ForgeApi, schema: z.ZodType<T>, options: ListSinceOptions<T>): Promise<T[]> {
  const perPage = options.perPage ?? 100
  const maxPages = options.maxPages ?? MAX_LIST_PAGES
  const sinceMs = Date.parse(options.since)
  const items: T[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= maxPages; page++) {
    const listed = await api.request(z.array(z.unknown()), 'GET', options.path, {
      query: { ...options.query, per_page: perPage, page }, signal: options.signal })
    if (!listed.length) return items
    const valid = validItems(schema, listed, options.tally)
    for (const item of valid) {
      const at = Date.parse(options.updatedAt(item) ?? '')
      if (Number.isFinite(at) && at < sinceMs) continue
      const id = (item as { id?: unknown }).id
      const key = id === undefined || id === null ? undefined : String(id)
      if (key !== undefined) { if (seen.has(key)) continue; seen.add(key) }
      items.push(item)
    }
    if (listed.length < perPage) return items
    const times = valid.map(item => Date.parse(options.updatedAt(item) ?? '')).filter(Number.isFinite)
    const first = times[0], last = times[times.length - 1]
    if (first !== undefined && last !== undefined && first >= last && last < sinceMs) return items
  }
  throw new Error(`More than ${maxPages} pages of updates since ${options.since} on ${options.path}; increase polling frequency`)
}
