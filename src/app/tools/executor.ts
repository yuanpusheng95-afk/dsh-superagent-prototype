/** Executor Session tools for reading ticket context, acknowledging requests, managing threads, handing back out-of-scope triggers, and reporting status. */
import { z } from 'zod'
import { liveTicket, pullMergeState, unresolvedDependencies, type EngineForExecutor, type PullMergeState, type Ticket } from '../../core/index.ts'
import { IM_WORDS } from '../../infra/text.ts'
import { claimPull, pullNumber, pullOf, readPull, syncPullIntegration, type Pull, type PullIntegrationResult } from '../../sources/github-pull.ts'
import type { SourceContext } from '../../sources/host.ts'
import { readResource, type ResourceHost } from '../resources.ts'
import type { Store } from '../store.ts'
import { reportRelay, threadFollowedNotice } from '../notices.ts'
import type { Sessions } from '../sessions.ts'
import { AcknowledgementSchema, readTool, tool, type Tool } from './tool.ts'
import type { EnvironmentPack } from '../../environment/engine.ts'

export interface ExecutorToolsHost {
  readonly engine: Pick<EngineForExecutor, 'report' | 'reply' | 'markUnrelated' | 'handback' | 'followForContext'>
  readonly store: Pick<Store, 'tickets' | 'replyStatus' | 'atomic'>
  readonly sessions: Pick<Sessions, 'relay' | 'notify'>
  readonly resources: ResourceHost
  /** Host-side acceptance verification: a ready claim is only recorded when every effective gate passes. */
  readonly acceptance: Pick<EnvironmentPack, 'verifyReady'>
  /** GitHub Source context whose pull-request rules govern claiming a reported PR. */
  readonly github: SourceContext
  /** Optional independent acceptance tester; called after verified host acceptance for a ready head. */
  beginTesterTask?(input: { ticketId: string; head: string; prNumber?: number; directory?: string }): void
  sendReplies(): Promise<void>
}

export function executorTools(host: ExecutorToolsHost, ticket: Ticket): Tool[] {
  const ticketId = ticket.id
  return [
    readTool('Read one page of a resource of this ticket that the resource parameter lists. Follow next_offset, and next_resource where a page names one.',
      true, (resource, offset, limit, signal) => readResource(host.resources, resource, offset, limit, ticketId, signal)),
    tool({
      name: 'orchestrator_ack',
      description: 'Acknowledge one original human request before substantial work, as the replies section says; it posts as a reply to that message.',
      schema: z.object({
        trigger_id: z.string(),
        text: AcknowledgementSchema.describe(`At most ${IM_WORDS} words; Markdown is supported.`),
      }).strict(),
      execute: async args => {
        const reply = host.engine.reply({ purpose: 'acknowledgement', ticketId, triggerId: args.trigger_id, text: args.text })
        if (reply.status !== 'sent') await host.sendReplies()
        return { trigger_id: args.trigger_id, acknowledgement: host.store.replyStatus(reply.id)!, reused: reply.reused }
      },
    }),
    tool({
      name: 'orchestrator_thread_unrelated',
      description: 'Stop following an attached thread that is not about this ticket, as the work section says; its own threads cannot be dropped.',
      schema: z.object({
        thread: z.string().min(1).describe('The thread key, which trigger/<id> of one of its messages shows as thread, such as feishu:<chat>:<root> or github:<number>.'),
        reason: z.string().trim().min(1).max(300).describe('One sentence on why the thread is not about this ticket.'),
      }).strict(),
      execute: async args => { host.engine.markUnrelated(ticketId, args.thread, args.reason); return { removed: true, thread: args.thread } },
    }),
    tool({
      name: 'orchestrator_thread_follow',
      description: 'Follow a related thread, such as an Issue or another PR, for context only.',
      schema: z.object({
        thread: z.string().describe('Thread key, such as github:<number>.'),
        reason: z.string().trim().min(1).max(300).describe('How it relates, in one sentence.'),
      }).strict(),
      execute: async args => host.store.atomic(() => {
        const at = args.thread.indexOf(':')
        if (at < 1 || at === args.thread.length - 1) throw new Error('A thread key is <source>:<id>, such as github:<number>')
        const followed = host.engine.followForContext(ticketId, { source: args.thread.slice(0, at), id: args.thread.slice(at + 1) })
        if (followed) host.sessions.notify(...threadFollowedNotice(ticketId, args.thread, args.reason))
        return { followed, thread: args.thread }
      }),
    }),
    tool({
      name: 'orchestrator_trigger_handback',
      description: 'Hand back a message that asks for work beyond this ticket or for another one, for a fresh assessment; once per message. queued is false while another ticket still decides it, and for a message that was never this ticket\'s to decide, such as a bot\'s, which is assessed without it.',
      schema: z.object({
        trigger_id: z.string().min(1),
        reason: z.string().trim().min(1).max(300).describe('One sentence on what it asks for beyond this ticket.'),
      }).strict(),
      execute: async args => ({ trigger_id: args.trigger_id, queued: host.engine.handback(ticketId, args.trigger_id, args.reason) }),
    }),
    tool({
      name: 'orchestrator_report',
      description: 'Report progress, ready, blocked, failed or dropped, as the work and handoff sections say.',
      schema: z.object({
        state: z.enum(['progress', 'ready', 'blocked', 'failed', 'dropped']),
        summary: z.string().min(1),
        human_action: z.string().trim().min(1).max(1000).nullish().describe('One concrete question for a person, also with state=progress; omit to keep the pending one, null to clear it.'),
        question_for_trigger_id: z.string().optional().describe('With human_action: the human message that raised the question, which is asked where that person wrote.'),
        pr_number: z.number().int().positive().nullish().describe(`The ticket's PR: its source PR, or one by ${host.github.deployment.github.login} from a branch named after this ticket (DSH_SUPERAGENT_NAME).`),
        reply_to_trigger_id: z.string().optional().describe('The explicit human question this report answers; never for ordinary progress.'),
      }).strict(),
      execute: async (args, signal) => {
        const current = host.store.tickets.get(ticketId)
        if (!current || !liveTicket(current)) throw new Error('Ticket ended (PR was closed or work finished); do not resume it')
        const pull = args.pr_number != null ? await readPull(host.github, args.pr_number, signal) : undefined
        const prNumber = args.pr_number ?? pullOf(current)
        const mergeOf = (ticket: Ticket | undefined, number: number | undefined): PullMergeState | undefined =>
          number != null ? ticket?.follows?.find(item => item.thread === `github:${number}` && !item.closed)?.merge
            : ticket ? pullMergeState(ticket) : undefined
        let activePull: Pull | undefined = pull
        let integration: PullIntegrationResult | undefined
        let integrationError: string | undefined
        if (args.state === 'ready' && prNumber != null) {
          try {
            activePull ??= await readPull(host.github, prNumber, signal)
            integration = await syncPullIntegration(host.github, ticketId, activePull, { signal })
          } catch (error) { integrationError = error instanceof Error ? error.message : String(error) }
        }
        const beforeGates = host.store.tickets.get(ticketId) ?? current
        const recorded = mergeOf(beforeGates, prNumber)
        const merge = integration?.merge ?? recorded
        const conflict = integration ? integration.conflict : !!merge?.conflict
        const waiting = integration ? integration.waiting
          : unresolvedDependencies(merge).flatMap(item => pullNumber(item.thread) ?? [])
        const sync = integration ? integration.sync : merge?.sync
        const pullNumberFor = activePull?.number ?? prNumber ?? pullOf(current)
        const report = (summary: string) => ({ state: args.state, summary,
          ...(args.human_action !== undefined ? { question: args.human_action } : {}),
          ...(args.question_for_trigger_id ? { askedBy: args.question_for_trigger_id } : {}),
          ...(args.reply_to_trigger_id ? { answers: args.reply_to_trigger_id } : {}) })
        if (args.state === 'ready') {
          // A conflicting, stacked, or out-of-sync pull request must not spend host acceptance, tester, or review effort.
          if (conflict) {
            return { reported: false, notification: 'internal_only', conflict: true, pull_number: pullNumberFor,
              ...(merge ? { merge } : {}),
              next: 'The pull request conflicts with its base branch. Rebase the ticket branch onto the latest main, resolve every conflict, push the updated branch, then call orchestrator_report with state="ready" again.' }
          }
          if (sync) {
            return { reported: false, notification: 'internal_only', sync, pull_number: pullNumberFor,
              ...(merge ? { merge } : {}),
              next: 'The pull request must synchronize with the latest main before acceptance and review. Rebase, resolve conflicts, push a new head, then report ready again.' }
          }
          if (waiting.length) {
            // Record the worker's ready state and the dependency order, but defer host gates, tester and review until the prerequisites merge.
            const deferred = host.store.atomic(() => {
              const refused = pull && claimPull(host.github, ticketId, pull)
              if (refused) throw new Error(refused)
              const updated = host.engine.report(ticketId, report(args.summary))
              return { reported: true, notification: 'internal_only', ...(updated.attention ? { attention: updated.attention } : {}) }
            })
            if (activePull && merge) {
              const bound = host.store.tickets.get(ticketId)?.follows?.find(item => item.thread === `github:${activePull.number}` && !item.closed)
              if (!bound?.merge) host.github.tickets.pullObserved(ticketId, { source: 'github', id: String(activePull.number) }, merge)
            }
            return { ...deferred, deferred: { waiting_for: waiting },
              next: `Waiting for prerequisite pull request(s) ${waiting.map(number => `#${number}`).join(', ')} to merge. Host acceptance, independent acceptance, and review are deferred until they merge and you synchronize with main; do not expect review on this head.` }
          }
          // Without a confirmed integration state from GitHub, fail closed instead of treating an unreadable PR as clean.
          if (integrationError) {
            return { reported: false, notification: 'internal_only', integration_unavailable: true, error: integrationError,
              ...(pullNumberFor != null ? { pull_number: pullNumberFor } : {}),
              next: 'Could not confirm the pull request integration state from GitHub. Host acceptance, independent acceptance and review were not started; wait for GitHub reads to recover, then report ready again.' }
          }
        }
        // A worker's ready state is a claim, not an established result: verify the committed worktree with the host's gates first.
        // Only a rejected claim stops here; non-ready states keep their existing behavior.
        let verification: Awaited<ReturnType<EnvironmentPack['verifyReady']>> | undefined
        if (args.state === 'ready') {
          const assignment = current.assignments.at(-1)
          if (!assignment || assignment.state !== 'running') throw new Error('Ready acceptance requires a running Assignment')
          verification = await host.acceptance.verifyReady({ ticketId, assignmentId: assignment.id, summary: args.summary,
            ...(activePull ? { pullRequest: { number: activePull.number, url: activePull.html_url } } : {}) }, signal)
          if (verification.status === 'rejected') {
            // Do not record ready, relay it, or ask a human to review it; the worker gets the failing gates as the tool result.
            return { reported: false, notification: 'internal_only', acceptance: verification,
              next: 'Fix every failing acceptance gate, follow the environment constraints, then call orchestrator_report with state="ready" again.' }
          }
          // Polling may have recorded a new conflict, sync request or prerequisite while host gates ran; never overwrite it with the earlier snapshot.
          const afterGates = host.store.tickets.get(ticketId)
          const latestMerge = mergeOf(afterGates, prNumber)
          const latestWaiting = unresolvedDependencies(latestMerge).flatMap(item => pullNumber(item.thread) ?? [])
          if (latestMerge?.conflict) {
            return { reported: false, notification: 'internal_only', conflict: true, pull_number: pullNumberFor, merge: latestMerge,
              acceptance: verification,
              next: 'The pull request conflicts with its base branch. Rebase the ticket branch onto the latest main, resolve every conflict, push the updated branch, then call orchestrator_report with state="ready" again.' }
          }
          if (latestMerge?.sync) {
            return { reported: false, notification: 'internal_only', sync: latestMerge.sync, pull_number: pullNumberFor,
              merge: latestMerge, acceptance: verification,
              next: 'The pull request must synchronize with the latest main before acceptance and review. Rebase, resolve conflicts, push a new head, then report ready again.' }
          }
          if (latestWaiting.length) {
            const deferred = host.store.atomic(() => {
              const refused = pull && claimPull(host.github, ticketId, pull)
              if (refused) throw new Error(refused)
              const updated = host.engine.report(ticketId, report(args.summary))
              return { reported: true, notification: 'internal_only', ...(updated.attention ? { attention: updated.attention } : {}) }
            })
            return { ...deferred, deferred: { waiting_for: latestWaiting }, acceptance: verification,
              next: `Waiting for prerequisite pull request(s) ${latestWaiting.map(number => `#${number}`).join(', ')} to merge. Host acceptance, independent acceptance, and review are deferred until they merge and you synchronize with main; do not expect review on this head.` }
          }
        }
        const summary = verification?.status === 'verified' && verification.message
          ? `${args.summary}\n\nHost acceptance evidence: ${verification.message}` : args.summary
        // Claim the PR, record the report, and queue the relay atomically so a rejected PR claim or invalid report leaves no partial state, and a recorded report always reaches the main Session.
        const result = host.store.atomic(() => {
          const refused = pull && claimPull(host.github, ticketId, pull)
          if (refused) throw new Error(refused)
          const updated = host.engine.report(ticketId, report(summary))
          const relay = reportRelay(updated, report(summary))
          if (relay) host.sessions.relay(relay.id, relay.text)
          const notification = relay ? 'orchestrator' : 'internal_only'
          return { reported: true, notification, ...(updated.attention ? { attention: updated.attention } : {}),
            ...(verification ? { acceptance: verification } : {}) }
        })
        if (args.state === 'ready' && activePull && merge) {
          // Persist the snapshot only when the newly bound PR had no observed state; a poll-written conflict/sync always wins.
          const bound = host.store.tickets.get(ticketId)?.follows?.find(item => item.thread === `github:${activePull.number}` && !item.closed)
          if (!bound?.merge) host.github.tickets.pullObserved(ticketId, { source: 'github', id: String(activePull.number) }, merge)
        }
        if (args.state === 'ready' && verification?.status === 'verified' && verification.commit) {
          host.beginTesterTask?.({ ticketId, head: verification.commit,
            ...(verification.pullRequest ? { prNumber: verification.pullRequest.number } : {}),
            ...(current.execution?.directory ? { directory: current.execution.directory } : {}) })
        }
        return result
      },
    }),
  ]
}
