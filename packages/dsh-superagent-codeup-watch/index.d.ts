import type { Context } from '@deepseek-ai/cordis'
import type { z } from 'zod'
import type { OutboundMessage, Trigger } from '../../src/core/index.ts'
import type { Commands } from '../../src/infra/commands.ts'
import type { SourceContext, SourceHost } from '../../src/sources/host.ts'
import type { ContextPart, ContextPartName, Localized, SourceKind } from '../../src/sources/kind.ts'

export const SOURCE: 'codeup'
export const DEFAULT_API_BASE: string
export type CodeupConfig = {
  organizationId: string
  repository: string
  account: string
  tokenEnv: string
  tokenFile: string
  apiBase: string
  pollSeconds: number
  failuresBeforeError: number
  observeMergeRequests: boolean
  observeComments: boolean
}
export const CodeupConfigSchema: z.ZodType<CodeupConfig>
export function configComplete(config: Partial<CodeupConfig> | undefined): boolean
export class CodeupError extends Error {
  constructor(message: string, status?: number, code?: string)
  readonly status?: number
  readonly code?: string
}
export interface CodeupAuthor { id: string; name: string; bot: boolean }
export interface CodeupMergeRequest {
  localId: number; title: string; description: string; state: string; author: CodeupAuthor
  createdAt: string; updatedAt: string; webUrl: string; sourceBranch: string; targetBranch: string
}
export interface CodeupComment {
  id: string; content: string; author: CodeupAuthor; createdAt: string; updatedAt: string
  parentId?: string; deleted?: true; path: string; line: number | null; webUrl: string
}
export interface CodeupPatchset {
  patchSetBizId: string; patchSetName: string; commitId: string; createTime: string
  relatedMergeItemType: string; versionNo: number | null; shortId: string; ref: string
}
export interface CodeupRepo { organizationId: string; repositoryId: string; repository: string; pathWithNamespace: string; webUrl: string }
export interface CodeupClient {
  readonly config: CodeupConfig & { repositoryId?: string }
  resolveRepository(): Promise<CodeupRepo>
  listMergeRequests(page?: number, perPage?: number): Promise<CodeupMergeRequest[]>
  getMergeRequest(localId: number): Promise<CodeupMergeRequest | undefined>
  listComments(localId: number): Promise<CodeupComment[]>
  listAllComments(localId: number): Promise<CodeupComment[]>
  listPatchsets(localId: number): Promise<CodeupPatchset[]>
  latestPatchsetBizId(localId: number): Promise<string>
  createComment(localId: number, content: string, patchsetBizId: string): Promise<unknown>
}
export const CodeupClient: {
  new (config: CodeupConfig & { repositoryId?: string }, options?: { fetch?: typeof fetch; env?: Record<string, string | undefined>; signal?: AbortSignal }): CodeupClient
}
export function normalizeRepository(raw: unknown): { id: string; pathWithNamespace: string; webUrl: string; defaultBranch: string } | undefined
export function normalizeMergeRequest(raw: unknown): CodeupMergeRequest | undefined
export function normalizeComment(raw: unknown): CodeupComment | undefined
export function normalizePatchset(raw: unknown): CodeupPatchset | undefined
export function latestMergeSourcePatchset(patches: readonly CodeupPatchset[]): string | undefined
export function readToken(config: Partial<CodeupConfig> | undefined, env?: Record<string, string | undefined>): Promise<string>
export function normalizeAuthor(raw: unknown): CodeupAuthor | undefined
export function codeupKey(...values: string[]): string
export function automatedBody(body: string | null | undefined): boolean
export function mentions(text: string, account: string): boolean

export function codeupChannel(organizationId: string, repositoryId: string, localId: number, url?: string, repository?: string): NonNullable<Trigger['channel']>
export function codeupThread(localId: number | string): string
export function mergeRequestUrl(mr: Pick<CodeupMergeRequest, 'localId' | 'webUrl'>, repo: Partial<CodeupRepo>): string
export function mergeRequestTrigger(mr: CodeupMergeRequest, account: string, repo: CodeupRepo): Trigger | undefined
export function mergeRequestCommentTrigger(comment: CodeupComment, mr: CodeupMergeRequest, account: string, repo: CodeupRepo): Trigger | undefined

export const codeupKind: SourceKind<CodeupConfig>
export function pollCodeupRound(ctx: SourceContext, signal: AbortSignal,
  options?: { fetch?: typeof fetch; env?: Record<string, string | undefined> }): Promise<number>
export function watchCodeup(ctx: SourceContext, signal: AbortSignal,
  options?: { fetch?: typeof fetch; env?: Record<string, string | undefined> }): Promise<void>
export function startCodeupWatch(host: SourceHost, signal: AbortSignal,
  options?: { fetch?: typeof fetch; env?: Record<string, string | undefined> }): Promise<void>
export function sendCodeup(host: Pick<SourceContext, 'commands'>, message: OutboundMessage, config: CodeupConfig): Promise<'sent' | 'gone'>
export const name: 'dsh-superagent-codeup-watch'
export const inject: ['orchestrator']
export function apply(ctx: Context): void
