import { expect, it } from 'vitest'
import { hostAcceptanceVerdict } from '../scripts/host-gate.mjs'

const gate = { id: 'repo-check', command: 'pnpm check' }
const head = 'reviewed-head'
const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'acceptance-1', ticketId: 'ticket-1', status: 'verified', commit: head, pullRequest: { number: 11 }, gates: [{ gateId: 'repo-check', status: 'passed', command: 'pnpm check' }],
  ...overrides,
})

it('requires a verified host acceptance for this PR and head covering every active gate', () => {
  expect(hostAcceptanceVerdict([record()], [gate], 11, head, 4)).toMatchObject({ verified: true, acceptanceId: 'acceptance-1' })
  expect(hostAcceptanceVerdict([], [gate], 11, head, 4).verified).toBe(false)
})

it('fails closed on a different PR, a different head, a failed gate, a stale gate command, or a missing active gate', () => {
  expect(hostAcceptanceVerdict([record({ pullRequest: { number: 12 } })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record({ commit: 'old-head' })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record({ status: 'rejected' })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record({ gates: [{ gateId: 'repo-check', status: 'failed', command: 'pnpm check' }] })], [gate], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record()], [{ id: 'repo-check', command: 'pnpm check --new' }], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record()], [gate, { id: 'extra', command: 'true' }], 11, head, 4).verified).toBe(false)
  expect(hostAcceptanceVerdict([record()], [], 11, head, 4).verified).toBe(false)
})

import { reviewDecisionForHead } from '../scripts/host-gate.mjs'

it('accepts only the latest superagent review for the exact head', () => {
  const history = [
    { id: 'r1', head: 'old-head', verdict: 'request_changes', sessionId: 'master', summary: 'Fix it' },
    { id: 'r2', head: 'new-head', verdict: 'request_changes', sessionId: 'master', summary: 'Still missing tests' },
    { id: 'r3', head: 'new-head', verdict: 'approve', sessionId: 'master', summary: 'Now complete' },
  ]
  expect(reviewDecisionForHead(history, 'new-head')).toMatchObject({ verdict: 'approve', reviewId: 'r3' })
  expect(reviewDecisionForHead(history, 'old-head')).toMatchObject({ verdict: 'request_changes', reviewId: 'r1' })
  expect(reviewDecisionForHead(history, 'unknown-head')).toBeUndefined()
  expect(reviewDecisionForHead([...history, { id: 'r4', head: 'new-head', verdict: 'request_changes', sessionId: 'master', summary: 'Regression' }], 'new-head')).toMatchObject({ verdict: 'request_changes' })
})
