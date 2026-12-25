import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startRuntime, type Host, feishu } from './fixtures/host.ts'

let h: Host
beforeEach(async () => { h = await startRuntime() })
afterEach(async () => { await h.stop() })

it('records request_changes in the real runtime and leaves a Worker note that can resume the ticket', async () => {
  const { ticket } = await h.acceptedTicket(feishu('31', '@bot please make a change'))
  const head = 'a'.repeat(40)
  const now = '2026-12-22T12:00:00.000Z'
  const assignment = ticket.assignments.at(-1)!
  h.runtime.environment.recordAcceptance({
    id: 'accept-1', ticketId: ticket.id, assignmentId: assignment.id, createdAt: now, startedAt: now, finishedAt: now,
    status: 'verified', commit: head, pullRequest: { number: 1, url: 'https://example.test/pull/1' },
    gates: [{ gateId: 'repo-check', name: 'repo-check', command: 'pnpm check', status: 'passed', exitCode: 0, startedAt: now, finishedAt: now,
      durationMs: 1, stdoutTail: '', stderrTail: '', stdoutTruncated: false, stderrTruncated: false }],
  }, h.runtime.store.tickets.get(ticket.id))
  vi.spyOn(h.runtime.environment, 'effectiveGates').mockReturnValue([{ id: 'repo-check', name: 'repo-check', command: 'pnpm check', timeoutSeconds: 60 }])
  vi.spyOn(h.runtime.commands, 'api').mockImplementation((async (_schema: unknown, path: string) => path === 'pulls/1'
    ? { number: 1, state: 'open', draft: false, title: 'Test PR', user: { login: 'agent-bot' }, head: { sha: head }, base: { ref: 'main' } }
    : {}) as never)

  await expect(h.runTool(h.runtime.masterId, 'orchestrator_review', {
    ticket_id: ticket.id, head, verdict: 'request_changes', summary: 'The regression test is missing.',
    findings: [{ path: 'src/feature.ts', line: 7, message: 'Add a test that fails without this fix.' }],
  })).resolves.toMatchObject({ recorded: true, verdict: 'request_changes', worker_notified: true })
  await h.runtime.idle()
  const updated = h.runtime.store.tickets.get(ticket.id)!
  expect(updated.inputs.some(input => input.kind === 'note' && input.text?.includes('Superagent review requested changes'))).toBe(true)
  expect(updated.inputs.some(input => input.kind === 'note' && input.text?.includes('src/feature.ts:7'))).toBe(true)
  expect(h.runtime.store.get(`review-record:${ticket.id}`)).toMatchObject([{ head, verdict: 'request_changes', sessionId: h.runtime.masterId }])
})

it('adds and removes the governance tools on the already-decorated main Session when their components enable or disable them after startup', async () => {
  // The standalone review and merge components start after the Runtime is ready, once the main Session was decorated.
  const plain = await startRuntime(undefined, { governanceTools: false })
  try {
    const sessionTools = plain.tools.get(plain.runtime.masterId)!
    const names = () => new Set(sessionTools.keys())
    const route = sessionTools.get('orchestrator_route')
    expect(names().has('orchestrator_review')).toBe(false)
    expect(names().has('orchestrator_merge_pr')).toBe(false)
    const stopReview = plain.runtime.startReviewTool()
    expect(names().has('orchestrator_review')).toBe(true)
    expect(names().has('orchestrator_merge_pr')).toBe(false)
    expect(sessionTools.get('orchestrator_route')).toBe(route)
    const stopMerge = plain.runtime.startMergeTool()
    expect(names().has('orchestrator_merge_pr')).toBe(true)
    expect(sessionTools.get('orchestrator_route')).toBe(route)
    stopReview()
    expect(names().has('orchestrator_review')).toBe(false)
    expect(names().has('orchestrator_merge_pr')).toBe(true)
    stopMerge()
    expect(names().has('orchestrator_merge_pr')).toBe(false)
    expect(sessionTools.get('orchestrator_route')).toBe(route)
  } finally { await plain.stop() }
})
