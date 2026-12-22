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
