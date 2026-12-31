/** Pull request binding, lifecycle observation, merge-queue integration state, and terminal IM notification helpers. */
import { z } from 'zod'
import { isoTime, key, liveTicket, type Follow, type OutboundMessage, type PullDependency, type PullMergeState, type PullSync,
  type ThreadFact, type ThreadRef, type Ticket } from '../core/index.ts'
import type { Deployment } from '../deployment.ts'
import { sameName } from '../infra/text.ts'
import type { SourceContext } from './host.ts'
import { githubPage, SOURCE, UserSchema } from './github-trigger.ts'

const PullSchema = z.looseObject({
  title: z.string().optional(), state: z.string(), html_url: z.string(), user: UserSchema,
  body: z.string().nullish(), created_at: z.string().optional(),
  merged: z.boolean().optional(), merged_at: z.string().nullish(), closed_at: z.string().nullish(), auto_merge: z.unknown().optional(),
  mergeable: z.boolean().nullish(), mergeable_state: z.string().nullish(),
  base: z.looseObject({ ref: z.string(), sha: z.string().optional() }).optional(),
  head: z.looseObject({ sha: z.string(), ref: z.string(), repo: z.looseObject({ full_name: z.string() }).nullish() }),
})
export type Pull = z.infer<typeof PullSchema> & { number: number }
export const readPull = async (ctx: SourceContext, number: number, signal?: AbortSignal): Promise<Pull> =>
  ({ ...await ctx.commands.withSignal(signal).api(PullSchema, `pulls/${number}`), number })
export const pullNumber = (thread: string): number | undefined => thread.startsWith(`${SOURCE}:`) ? Number(thread.slice(SOURCE.length + 1)) || undefined : undefined
export const pullsOf = (ticket: Pick<Ticket, 'follows'>, open = false): number[] =>
  (ticket.follows ?? []).filter(item => !open || !item.closed).flatMap(item => pullNumber(item.thread) ?? [])
export const pullOf = (ticket: Pick<Ticket, 'follows'>): number | undefined => pullsOf(ticket, true).at(-1) ?? pullsOf(ticket).at(-1)
const threadOf = (number: number): string => `${SOURCE}:${number}`
const refOf = (thread: string): ThreadRef => {
  const at = thread.indexOf(':')
  return { source: thread.slice(0, Math.max(0, at)), id: thread.slice(at + 1) }
}
/** True when GitHub reports that the pull request cannot merge cleanly with its base. */
export const pullConflict = (pr: Pick<Pull, 'mergeable' | 'mergeable_state'>): boolean =>
  pr.mergeable === false || (pr.mergeable_state ?? '') === 'dirty' || (pr.mergeable_state ?? '') === 'conflict'
const KNOWN_MERGE_STATES = new Set(['clean', 'blocked', 'behind', 'dirty', 'conflict', 'unstable', 'draft', 'has_hooks'])
/** Whether GitHub reported a computed mergeability decision rather than its transient null/unknown placeholder. */
const mergeabilityKnown = (pr: Pick<Pull, 'mergeable' | 'mergeable_state'>): boolean =>
  pr.mergeable === true || pr.mergeable === false || KNOWN_MERGE_STATES.has(pr.mergeable_state ?? '')
/** Preserves a known conflict on the same head while GitHub recomputes mergeability; a new head cannot inherit it. */
const conflictFor = (pr: Pull, previous: PullMergeState | undefined): boolean => {
  if (pullConflict(pr)) return true
  if (mergeabilityKnown(pr)) return false
  const sameHead = previous?.head === undefined || previous.head === pr.head.sha
  return sameHead && previous?.conflict === true
}
const observedMerge = (pr: Pull): boolean => pr.mergeable !== undefined || pr.mergeable_state !== undefined || pr.base !== undefined
/** Whether `other` predates `pr` by creation time, falling back to its lower pull request number. */
function predates(other: Pull, pr: Pull): boolean {
  const left = Date.parse(other.created_at ?? ''), right = Date.parse(pr.created_at ?? '')
  return Number.isFinite(left) && Number.isFinite(right) && left !== right ? left < right : other.number < pr.number
}
/** Other pull requests whose head or commit history this pull request includes, or whose branch it targets, in merge order. */
export function pullDependencies(pr: Pull, others: readonly Pull[], commits: readonly string[],
  otherCommits?: ReadonlyMap<number, readonly string[]>): number[] {
  const positions = new Map(commits.map((sha, index) => [sha, index]))
  return others.filter(other => other.number !== pr.number)
    .flatMap(other => {
      const explicitBase = !!pr.base?.ref && pr.base.ref === other.head.ref
      const direct = other.head.sha !== undefined ? positions.get(other.head.sha) : undefined
      const otherHistory = otherCommits?.get(other.number) ?? []
      // Shared history only gives direction when the other PR predates this one; an earlier PR whose head advanced after
      // this branch was created shares older commits, while a later successor shares this PR's history.
      const successor = otherHistory.includes(pr.head.sha)
      const shared = direct === undefined && !successor && predates(other, pr)
        ? otherHistory.flatMap(sha => {
            const at = positions.get(sha)
            return at === undefined ? [] : [at]
          })
        : []
      const at = direct ?? (shared.length ? Math.min(...shared) : undefined)
      return explicitBase || at !== undefined ? [{ number: other.number, explicitBase, at }] : []
    })
    .sort((a, b) => a.explicitBase === b.explicitBase
      ? (a.at ?? Number.MAX_SAFE_INTEGER) - (b.at ?? Number.MAX_SAFE_INTEGER) || a.number - b.number
      : a.explicitBase ? -1 : 1)
    .map(item => item.number)
}
const CommitSchema = z.looseObject({ sha: z.string() })
/** Reads a pull request's commit SHAs for ancestry-based stack detection; an unavailable list simply yields none. */
export async function pullCommits(ctx: SourceContext, number: number, signal?: AbortSignal): Promise<string[]> {
  try {
    const commits = await ctx.commands.withSignal(signal).pages(CommitSchema, `pulls/${number}/commits?per_page=100`)
    return commits.map(item => item.sha)
  } catch { return [] }
}
/** Finds the open ticket that follows a pull request as its own, for resolving prerequisite status. */
function ticketForPull(ctx: SourceContext, number: number): Ticket | undefined {
  const thread = threadOf(number)
  return ctx.tickets.open().find(ticket => ticket.follows?.some(item => item.thread === thread && item.own && !item.closed))
}
/**
 * Combines the observed pull request with existing queue state: clears a stale sync request when the head moved,
 * keeps an unresolved dependency request while the same head waits, and creates conflict or dependency-close requests.
 */
function mergeState(pr: Pull, previous: PullMergeState | undefined, at: string, options: {
  dependsOn?: PullDependency[]
  dependencyJustResolved?: PullDependency
} = {}): PullMergeState | undefined {
  if (!observedMerge(pr) && !previous) return undefined
  const head = pr.head.sha
  const known = mergeabilityKnown(pr)
  const conflict = conflictFor(pr, previous)
  const sameHead = previous?.head === undefined || previous.head === head
  const headChanged = previous?.head !== undefined && previous.head !== head
  let sync: PullSync | undefined = !headChanged && previous?.sync ? previous.sync : undefined
  // A transient unknown response must not erase an established conflict or its sync request; a known clean result clears it.
  if (sync?.reason === 'conflict' && known && !conflict) sync = undefined
  if (!sync && conflict) sync = { reason: 'conflict', at, ...(head ? { head } : {}), ...(pr.base?.sha ? { baseSha: pr.base.sha } : {}) }
  // Resolution of a prerequisite only requires synchronization when it affects the currently observed head.
  if (!sync && !headChanged && options.dependencyJustResolved?.resolved) sync = {
    reason: options.dependencyJustResolved.resolved.outcome === 'merged' ? 'dependency-merged' : 'dependency-closed',
    at, ...(head ? { head } : {}), ...(pr.base?.sha ? { baseSha: pr.base.sha } : {}), dependency: options.dependencyJustResolved.thread }
  const dependsOn = options.dependsOn ?? previous?.dependsOn
  const mergeable = known || !sameHead ? pr.mergeable : previous?.mergeable ?? pr.mergeable
  const mergeableState = known || !sameHead ? pr.mergeable_state : previous?.mergeableState ?? pr.mergeable_state
  return {
    ...(head ? { head } : {}), ...(pr.base?.ref ? { baseRef: pr.base.ref } : previous?.baseRef ? { baseRef: previous.baseRef } : {}),
    ...(pr.base?.sha ? { baseSha: pr.base.sha } : previous?.baseSha ? { baseSha: previous.baseSha } : {}),
    ...(mergeable !== undefined ? { mergeable } : {}),
    ...(mergeableState ? { mergeableState } : {}),
    ...(conflict ? { conflict: true } : {}),
    ...(dependsOn?.length ? { dependsOn } : {}),
    ...(sync ? { sync } : {}), observedAt: at,
  }
}
/** Records a basic mergeability observation for every open ticket following `pr`, preserving dependency state. */
function observeMergeState(ctx: SourceContext, pr: Pull): void {
  if (!observedMerge(pr)) return
  const thread = threadOf(pr.number)
  const at = new Date().toISOString()
  for (const ticket of ctx.tickets.open()) {
    const follow = ticket.follows?.find(item => item.thread === thread && !item.closed)
    if (!follow) continue
    const merge = mergeState(pr, follow.merge, at)
    if (merge) ctx.tickets.pullObserved(ticket.id, { source: SOURCE, id: String(pr.number) }, merge)
  }
}
export interface PullIntegrationResult {
  ticket?: Ticket
  merge?: PullMergeState
  /** Unmerged prerequisite pull request numbers, in merge order. */
  waiting: number[]
  conflict: boolean
  sync?: PullSync
}
/**
 * Synchronizes a ticket's merge-queue state from the live pull request: detects stacked prerequisites from commit
 * ancestry and explicit base branches, resolves closed prerequisites, and wakes the worker when it must sync with main.
 * A failure reading another pull request leaves its persisted dependency unresolved rather than pretending it merged.
 */
export async function syncPullIntegration(ctx: SourceContext, ticketId: string, pr: Pull, options: {
  signal?: AbortSignal; others?: Iterable<Pull>; commits?: readonly string[]; commitsByPull?: ReadonlyMap<number, readonly string[]>
  at?: string
} = {}): Promise<PullIntegrationResult> {
  const ticket = ctx.tickets.get(ticketId)
  const thread = threadOf(pr.number)
  const previous = ticket?.follows?.find(item => item.thread === thread)?.merge
  const at = options.at ?? new Date().toISOString()
  const others = new Map<number, Pull>()
  if (options.others) {
    for (const other of options.others) if (other.number !== pr.number) others.set(other.number, other)
  } else {
    // A live ready report passes no cached pulls: scan every open ticket's PR so stacked prerequisites are found now.
    for (const current of ctx.tickets.open()) for (const number of pullsOf(current, true)) {
      if (number === pr.number || others.has(number)) continue
      try { others.set(number, await readPull(ctx, number, options.signal)) } catch { /* keep it unresolved if it was a persisted prerequisite */ }
    }
  }
  const previousDeps = previous?.dependsOn ?? []
  for (const dep of previousDeps) {
    const number = pullNumber(dep.thread)
    if (!number || number === pr.number || others.has(number)) continue
    try { others.set(number, await readPull(ctx, number, options.signal)) } catch { /* unknown stays unresolved */ }
  }
  // Known PR threads retain their last observed head after close, so a branch still carrying a closed prerequisite can be resolved.
  for (const known of ctx.threads.subscribed(SOURCE)) {
    const number = Number(known.meta.number)
    if (!number || number === pr.number || others.has(number) || typeof known.meta.headSha !== 'string') continue
    const closed = known.meta.prState === 'closed'
    others.set(number, {
      number, title: typeof known.meta.title === 'string' ? known.meta.title : '', state: closed ? 'closed' : 'open',
      html_url: typeof known.meta.url === 'string' ? known.meta.url : '', user: { login: typeof known.meta.prAuthor === 'string' ? known.meta.prAuthor : '' },
      head: { sha: known.meta.headSha, ref: typeof known.meta.headRef === 'string' ? known.meta.headRef : '',
        repo: { full_name: ctx.deployment.repository } },
      ...(closed ? { merged: known.meta.merged === true,
        ...(typeof known.meta.mergedAt === 'string' ? { merged_at: known.meta.mergedAt } : {}),
        ...(typeof known.meta.closedAt === 'string' ? { closed_at: known.meta.closedAt } : {}) } : {}),
    } as Pull)
  }
  const candidates = [...others.values()].filter(other => other.number !== pr.number && !other.merged)
  let commitsByPull = options.commitsByPull
  if (!commitsByPull) {
    const map = new Map<number, readonly string[]>()
    map.set(pr.number, options.commits ?? (candidates.length ? await pullCommits(ctx, pr.number, options.signal) : []))
    for (const other of candidates) map.set(other.number, await pullCommits(ctx, other.number, options.signal))
    commitsByPull = map
  }
  const commits = commitsByPull.get(pr.number) ?? options.commits ?? []
  const detected = pullDependencies(pr, candidates, commits, commitsByPull)
  // Flatten transitive prerequisites from other open tickets so the recorded merge order is earliest first.
  const ordered: number[] = []
  const seen = new Set<number>([pr.number])
  const visit = (number: number) => {
    if (seen.has(number)) return
    seen.add(number)
    const owner = ticketForPull(ctx, number)
    const ownThread = threadOf(number)
    for (const dep of owner?.follows?.find(item => item.thread === ownThread)?.merge?.dependsOn ?? []) {
      const earlier = pullNumber(dep.thread)
      if (earlier) visit(earlier)
    }
    ordered.push(number)
  }
  for (const dep of previousDeps) { const number = pullNumber(dep.thread); if (number) visit(number) }
  for (const number of detected) visit(number)
  const dependsOn: PullDependency[] = ordered.map(number => {
    const depThread = threadOf(number)
    const prior = previousDeps.find(item => item.thread === depThread)
    const depPr = others.get(number)
    let resolved = prior?.resolved
    if (depPr && (depPr.state === 'closed' || depPr.merged)) {
      resolved = { at: isoTime(depPr.merged_at ?? depPr.closed_at ?? at), outcome: depPr.merged ? 'merged' : 'closed' }
    }
    return { thread: depThread, ...(resolved ? { resolved } : {}) }
  })
  const newlyResolved = dependsOn.filter(dep => dep.resolved && !previousDeps.some(item => item.thread === dep.thread && item.resolved))
  const conflict = conflictFor(pr, previous)
  const merge = mergeState(pr, previous, at, { dependsOn: dependsOn.length ? dependsOn : undefined,
    dependencyJustResolved: newlyResolved.at(-1) })
  const updated = merge ? ctx.tickets.pullObserved(ticketId, { source: SOURCE, id: String(pr.number) }, merge) : undefined
  const sync = merge?.sync
  return { ...(updated ? { ticket: updated } : {}), ...(merge ? { merge } : {}), conflict,
    waiting: dependsOn.filter(dep => !dep.resolved).flatMap(dep => pullNumber(dep.thread) ?? []), ...(sync ? { sync } : {}) }
}
/** True when the PR was opened by the agent account from a branch in the configured repository (not a fork). */
export const agentPull = (pr: { user: { login: string }; head?: { repo?: { full_name: string } | null } | null },
  deployment: Pick<Deployment, 'github' | 'repository'>): boolean =>
  sameName(pr.user.login, deployment.github.login) && sameName(pr.head?.repo?.full_name ?? '', deployment.repository)
/** True when a branch belongs to the ticket: its last path segment is the ticket's short name, such as `agent/<name>`. */
export const ticketBranch = (ticket: Pick<Ticket, 'execution'>, ref: string): boolean =>
  !!ticket.execution?.name && ref.split('/').at(-1) === ticket.execution.name
const AUTO_MERGE_ON: ThreadFact = { label: { zh: '自动合并', en: 'Auto-merge' }, value: { zh: '已开启', en: 'on' } }

/**
 * Validates and binds an open PR to a ticket when the PR is either the ticket's origin PR or an agent-authored PR on the ticket's branch, enforcing that one PR binds to at most one open ticket.
 * Returns an error message when binding is rejected, or undefined when the PR is bound or when the PR is not open (which is not an error).
 */
export function claimPull(ctx: SourceContext, ticketId: string, pr: Pull): string | undefined {
  const ticket = ctx.tickets.get(ticketId)
  if (!ticket || !liveTicket(ticket)) return 'Ticket ended because its PR was closed'
  const source = ctx.triggers.get(ticket.origin.triggerId)
  const started = source?.source === SOURCE && source.meta.isPr === true && source.meta.number === pr.number
  const opened = agentPull(pr, ctx.deployment) && ticketBranch(ticket, pr.head.ref)
  if (!started && !opened) {
    const { login } = ctx.deployment.github
    return `PR does not belong to this ticket: use the source PR or a PR by ${login} from a branch whose last path segment is DSH_SUPERAGENT_NAME; omit pr_number when no PR exists`
  }
  const owner = ctx.tickets.open().find(item => pullsOf(item, true).includes(pr.number))
  if (owner && owner.id !== ticketId) return 'PR already belongs to another active ticket'
  const follow = ticket.follows?.find(item => item.thread === `${SOURCE}:${pr.number}`)
  if (pr.state === 'open' && (!follow || follow.closed || (opened && !follow.own))) bind(ctx, ticketId, pr, opened)
  return undefined
}
/**
 * Reconciles a polled PR's open/merged/closed state and auto-merge fact with any bound or branch-matching ticket.
 * An open agent PR auto-binds to the single open ticket on its branch unless that ticket already follows another open PR
 * (which only the Executor's report changes).
 * @returns whether the PR has ended.
 */
export async function observePull(ctx: SourceContext, pr: Pull): Promise<boolean> {
  const ended = pr.state === 'closed' || !!pr.merged
  if (ended) closePull(ctx, pr)
  else {
    const candidates = agentPull(pr, ctx.deployment) ? ctx.tickets.open().filter(ticket => ticketBranch(ticket, pr.head.ref)) : []
    const ticket = candidates.length === 1 ? candidates[0]! : undefined
    // A PR the ticket followed until it closed, and that is open again, is followed again.
    const reopened = ticket?.follows?.some(item => item.thread === `${SOURCE}:${pr.number}` && item.closed)
    if (ticket && (reopened || pullsOf(ticket, true).every(number => number === pr.number))) claimPull(ctx, ticket.id, pr)
    observeMergeState(ctx, pr)
  }
  ctx.threads.patch(`github:${pr.number}`, { number: pr.number, isPr: true, url: pr.html_url, prAuthor: pr.user.login,
    prState: pr.state, merged: !!pr.merged, headSha: pr.head.sha, headRef: pr.head.ref,
    ...(pr.base?.ref ? { baseRef: pr.base.ref } : {}), ...(pr.base?.sha ? { baseSha: pr.base.sha } : {}),
    ...(pr.merged_at ? { mergedAt: pr.merged_at } : {}), ...(pr.closed_at ? { closedAt: pr.closed_at } : {}) })
  ctx.threads.describe(`github:${pr.number}`, { facts: { autoMerge: !ended && pr.auto_merge != null ? AUTO_MERGE_ON : null } })
  return ended
}
function bind(ctx: SourceContext, ticketId: string, pr: Pull, own: boolean): void {
  ctx.atomic(() => {
    ctx.tickets.bindThread(ticketId, { source: SOURCE, id: String(pr.number) }, own)
    ctx.threads.patch(`github:${pr.number}`, { number: pr.number, isPr: true, url: pr.html_url, prAuthor: pr.user.login })
  })
}
/**
 * Reports a merged or closed PR once to the open tickets that follow it, whose end the core decides.
 * Their subscription to the PR stays so a later human comment there resumes the ticket.
 */
function closePull(ctx: SourceContext, pr: Pull): void {
  const at = pr.merged_at ?? pr.closed_at ?? new Date().toISOString()
  const closedAt = isoTime(at)
  const outcome: 'merged' | 'closed' = pr.merged ? 'merged' : 'closed'
  const closed = threadOf(pr.number)
  // Resolve every successor's prerequisite and queue its synchronization input before the closed PR's own ticket settles.
  for (const ticket of ctx.tickets.open()) {
    for (const follow of ticket.follows ?? []) {
      if (follow.thread === closed || follow.closed || !follow.merge?.dependsOn?.some(item => item.thread === closed && !item.resolved)) continue
      const merge = follow.merge
      const dependsOn = merge.dependsOn!.map(item => item.thread === closed ? { ...item, resolved: { at: closedAt, outcome } } : item)
      const updated: PullMergeState = { ...merge, dependsOn, sync: {
        reason: outcome === 'merged' ? 'dependency-merged' : 'dependency-closed', at: closedAt,
        ...(merge.head ? { head: merge.head } : {}), ...(merge.baseSha ? { baseSha: merge.baseSha } : {}), dependency: closed,
      }, observedAt: closedAt }
      ctx.tickets.pullObserved(ticket.id, refOf(follow.thread), updated)
    }
  }
  if (!ctx.tickets.open().some(ticket => pullsOf(ticket, true).includes(pr.number))) return
  ctx.tickets.threadClosed({ source: SOURCE, id: String(pr.number) }, outcome, at)
}
/**
 * Builds idempotent outbound notices for IM conversations when a ticket ends with its PR (selecting the last-closed PR it
 * opened, else the last one it followed). The notice language follows the ticket's source request: Chinese when it contains
 * Han characters and no kana, otherwise English.
 */
export function pullEndNotices(ticket: Ticket, request: string, repository: string): OutboundMessage[] {
  const outcome = ticket.ended?.outcome
  const follows = (ticket.follows ?? []).filter(item => item.closed && pullNumber(item.thread) !== undefined)
  const latest = (items: Follow[]) => items.sort((a, b) => b.closed!.at.localeCompare(a.closed!.at))[0]
  const follow = latest(follows.filter(item => item.own)) ?? latest(follows)
  if ((outcome !== 'merged' && outcome !== 'closed') || !follow) return []
  const number = pullNumber(follow.thread)!
  const url = githubPage(repository, number, true)
  const chinese = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request)
  const text = chinese
    ? outcome === 'merged' ? `[PR #${number}](${url}) 已合并。` : `[PR #${number}](${url}) 已关闭，未合并。`
    : outcome === 'merged' ? `[PR #${number}](${url}) has merged.` : `[PR #${number}](${url}) was closed without merging.`
  // GitHub timelines and linked issues already show the merge or closure, so GitHub channels are skipped.
  return ticket.channels.filter(channel => channel.source !== SOURCE).map(channel => ({
    id: key('pr-terminal', String(number), channel.source, JSON.stringify(channel.address), outcome), channel, text, kind: 'notice', ticketId: ticket.id }))
}
