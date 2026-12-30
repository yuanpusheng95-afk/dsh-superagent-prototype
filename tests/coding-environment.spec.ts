/** Host-enforced acceptance gates, evidence/case capture, and governed environment candidate replay and rollback. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GateDefinition } from '../src/environment/model.ts'
import { startRuntime, feishu, type Host } from './fixtures/host.ts'

let h: Host
beforeEach(async () => { h = await startRuntime() })
afterEach(async () => { await h.stop() })

/** Shape one fake subprocess handle like DSH's collected output. */
function result(exitCode: number, stdout = '', stderr = '') {
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  return { done: Promise.resolve({ exitCode, signal: null }), collected: { stdout: reader(stdout), stderr: reader(stderr) } }
}

/** Intercepts only the commands acceptance and replay issue; everything else remains the host fixture's own fake. */
type Outcome = { exitCode: number; stdout?: string; stderr?: string }
function installProcesses(h: Host, responses: Record<string, Outcome | Outcome[]>, dirty = '') {
  const original = vi.mocked(h.subprocess.spawn).getMockImplementation() as ((spec: unknown) => unknown) | undefined
  vi.mocked(h.subprocess.spawn).mockImplementation(((spec: unknown) => {
    const argv = [...(spec as { argv: string[] }).argv]
    if (argv[0] === 'git' && argv[1] === '-C') {
      const command = argv.slice(3).join(' ')
      if (command === 'rev-parse HEAD') return result(0, 'a'.repeat(40) + '\n') as never
      if (command === 'rev-parse --abbrev-ref HEAD') return result(0, 'agent/fix-readme\n') as never
      if (command.startsWith('status --porcelain')) return result(0, dirty) as never
      if (command.startsWith('worktree add') || command.startsWith('worktree remove')) return result(0) as never
    }
    if (argv[0] === 'sh' && argv[1] === '-c') {
      const configured = responses[argv[2]!]
      const outcome = Array.isArray(configured) ? configured.shift() ?? { exitCode: 0 } : configured ?? { exitCode: 0 }
      return result(outcome.exitCode, outcome.stdout ?? '', outcome.stderr ?? '') as never
    }
    if (!original) throw new Error(`Unexpected subprocess: ${argv.join(' ')}`)
    return original(spec) as never
  }) as never)
}

function gate(id: string, command = 'pnpm test'): GateDefinition {
  return { id, name: `${id} gate`, command, timeoutSeconds: 30 }
}

function configureGates(gates: GateDefinition[], requireGates = true) {
  const settings = h.runtime.store.settings()
  h.runtime.store.saveSettings({ ...settings, executor: { ...settings.executor, acceptance: { requireGates, gates } } })
}

async function readyTicket() {
  const accepted = await h.acceptedTicket(feishu('1', '@bot 修一下回归'))
  const directory = accepted.ticket.execution!.directory
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, '.git'), 'gitdir: fixture\n')
  return accepted
}

it('does not record a ready claim when a host gate fails, records the evidence and case, and accepts after the worker fixes it', async () => {
  configureGates([gate('unit')])
  const { ticket, sessionId } = await readyTicket()
  installProcesses(h, { 'pnpm test': { exitCode: 1, stdout: '1 failed, 2 passed\n', stderr: 'AssertionError: expected 1 to equal 2' } })

  const refused = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'All fixed.' })
  expect(refused).toMatchObject({ reported: false, notification: 'internal_only',
    acceptance: { status: 'rejected', reason: 'gates-failed', commit: 'a'.repeat(40), branch: 'agent/fix-readme',
      gates: [{ gateId: 'unit', status: 'failed', exitCode: 1, stdoutTail: '1 failed, 2 passed\n', stderrTail: 'AssertionError: expected 1 to equal 2' }] } })
  expect(refused).toMatchObject({ next: expect.stringContaining('Fix every failing acceptance gate') })
  let stored = h.runtime.store.tickets.get(ticket.id)!
  expect(stored.assignments.at(-1)!.report).toBeUndefined()
  expect(h.runtime.environment.acceptanceHistory(ticket.id)).toEqual([expect.objectContaining({ status: 'rejected', reason: 'gates-failed' })])
  expect(h.runtime.environment.cases()).toEqual([expect.objectContaining({ kind: 'gate_rejected', ticketId: ticket.id,
    snapshot: { directory: ticket.execution!.directory, commit: 'a'.repeat(40), branch: 'agent/fix-readme' } })])

  installProcesses(h, { 'pnpm test': { exitCode: 0, stdout: '3 passed\n' } })
  const accepted = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'All fixed.' })
  expect(accepted).toMatchObject({ reported: true, acceptance: { status: 'verified',
    gates: [{ gateId: 'unit', status: 'passed', exitCode: 0, stdoutTail: '3 passed\n' }] } })
  stored = h.runtime.store.tickets.get(ticket.id)!
  expect(stored.assignments.at(-1)!.report).toMatchObject({ state: 'ready', summary: expect.stringContaining('Host acceptance evidence: Verified by the host at commit aaaaaaaaaaaa: 1 acceptance gate(s) passed (unit gate).') })
  expect(h.runtime.environment.cases().map(item => item.kind)).toEqual(['gate_verified', 'gate_rejected'])
  expect(h.runtime.environment.acceptanceHistory(ticket.id).map(item => item.status)).toEqual(['rejected', 'verified'])
})

it('records an explicitly skipped gate separately from passed and failed gates', async () => {
  configureGates([gate('unit', 'pnpm unit'), gate('ui', 'pnpm ui')])
  const { ticket, sessionId } = await readyTicket()
  installProcesses(h, {
    'pnpm unit': { exitCode: 0, stdout: '3 passed\n' },
    'pnpm ui': { exitCode: 0, stdout: 'ui smoke not applicable\nDSH_GATE_RESULT {"status":"skipped","reason":"web-ui-smoke is not selected for 2 changed path(s) at ready phase"}\n' },
  })
  const accepted = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Documented only.' })
  expect(accepted).toMatchObject({ reported: true, acceptance: { status: 'verified',
    gates: [
      { gateId: 'unit', status: 'passed', exitCode: 0 },
      { gateId: 'ui', status: 'skipped', exitCode: 0, skipReason: 'web-ui-smoke is not selected for 2 changed path(s) at ready phase' },
    ] } })
  expect(h.runtime.store.tickets.get(ticket.id)!.assignments.at(-1)!.report).toMatchObject({
    state: 'ready', summary: expect.stringContaining('Host acceptance evidence: Verified by the host at commit aaaaaaaaaaaa: 1 acceptance gate(s) passed (unit gate); 1 skipped (ui gate).') })
  const record = h.runtime.environment.latestAcceptance(ticket.id)!
  expect(record.gates.map(item => [item.gateId, item.status])).toEqual([['unit', 'passed'], ['ui', 'skipped']])
  expect(h.runtime.environment.cases().map(item => item.kind)).toEqual(['gate_verified'])
})

it('rejects uncommitted work before running any gate, and requires a gate configuration when requireGates is on', async () => {
  configureGates([gate('unit')])
  const first = await readyTicket()
  installProcesses(h, {}, ' M README.md\n?? scratch.txt\n')
  const dirty = await h.runTool(first.sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done.' })
  expect(dirty).toMatchObject({ reported: false, acceptance: { status: 'rejected', reason: 'dirty-worktree', dirty: ['M README.md', '?? scratch.txt'], gates: [] } })
  expect(h.runtime.store.tickets.get(first.ticket.id)!.assignments.at(-1)!.report).toBeUndefined()
  const dirtyCase = h.runtime.environment.cases()[0]!
  expect(dirtyCase).toMatchObject({ kind: 'gate_rejected', reason: 'dirty-worktree' })
  expect(dirtyCase.snapshot).toBeUndefined()

  configureGates([], true)
  const second = await h.acceptedTicket(feishu('2', '@bot 再修一个'))
  const missing = await h.runTool(second.sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done.' })
  expect(missing).toMatchObject({ reported: false, acceptance: { status: 'rejected', reason: 'gates-required', gates: [] } })
})

it('preserves legacy unverified ready reports when no gate is configured and requireGates is off', async () => {
  const { ticket, sessionId } = await readyTicket()
  const accepted = await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done.' })
  expect(accepted).toMatchObject({ reported: true, acceptance: { status: 'unverified', reason: 'no-gates', gates: [] } })
  expect(h.runtime.store.tickets.get(ticket.id)!.assignments.at(-1)!.report).toMatchObject({ state: 'ready', summary: 'Done.' })
  expect(h.runtime.environment.cases()).toEqual([])
})

it('replays a gate candidate against rejected and verified commits, approves it into a new pack revision, and rolls a rule back', async () => {
  configureGates([gate('unit')])
  const { ticket, sessionId } = await readyTicket()
  installProcesses(h, { 'pnpm test': { exitCode: 1, stderr: 'one failure' } })
  await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Try one.' })
  installProcesses(h, { 'pnpm test': { exitCode: 0 } })
  await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Try two.' })
  const [verifiedCase, rejectedCase] = h.runtime.environment.cases()
  expect([verifiedCase!.kind, rejectedCase!.kind]).toEqual(['gate_verified', 'gate_rejected'])

  // The candidate gate fails on the rejected snapshot and passes on the verified snapshot.
  installProcesses(h, { 'pnpm run check': [{ exitCode: 1, stderr: 'regression reproduced' }, { exitCode: 0, stdout: 'regression fixed' }] })
  const gateCandidate = h.runtime.environment.createCandidate({ title: 'Add regression lint gate', rationale: 'The failed snapshot must keep failing this check.',
    proposal: { kind: 'gate', gate: gate('lint', 'pnpm run check') }, caseIds: [rejectedCase!.id, verifiedCase!.id] })
  const replayed = await h.runtime.environment.replayCandidate(gateCandidate.id)
  expect(replayed).toMatchObject({ status: 'replay_passed', replay: { status: 'passed', results: [
    expect.objectContaining({ caseId: rejectedCase!.id, expected: 'fail', actual: 'fail', ok: true }),
    expect.objectContaining({ caseId: verifiedCase!.id, expected: 'pass', actual: 'pass', ok: true }) ] } })
  // Replay must not approve the candidate; a person does that explicitly.
  expect(h.runtime.environment.active().gates).toEqual([])
  const approved = h.runtime.environment.approveCandidate(gateCandidate.id, 'operator', 'Replay covers both commits.')
  expect(approved.pack).toMatchObject({ revision: 1, source: 'candidate', parentRevision: 0, gates: [expect.objectContaining({ id: 'lint' })] })
  expect(h.runtime.environment.effectiveGates().map(item => item.id)).toEqual(['unit', 'lint'])
  expect(h.runtime.environment.active().revision).toBe(1)

  const ruleCandidate = h.runtime.environment.createCandidate({ title: 'Keep the regression test', rationale: 'A landed bug fix should add a regression test.',
    proposal: { kind: 'rule', rule: { id: 'regression-test', title: 'Regression test', text: 'Every bug fix must include a regression test that fails before the fix.', enabled: true } },
    caseIds: [rejectedCase!.id, verifiedCase!.id] })
  expect((await h.runtime.environment.replayCandidate(ruleCandidate.id)).replay.status).toBe('manual')
  h.runtime.environment.approveCandidate(ruleCandidate.id, 'operator', 'Agreed team constraint.')
  expect(h.runtime.environment.active()).toMatchObject({ revision: 2, rules: [expect.objectContaining({ id: 'regression-test' })] })
  expect(h.runtime.environment.rulePrompt()).toContain('Every bug fix must include a regression test')

  const rolled = h.runtime.environment.rollback(1, 'operator', 'Rule caused noise.')
  expect(rolled).toMatchObject({ revision: 3, source: 'rollback', rollbackOf: 1, parentRevision: 2, rules: [], gates: [expect.objectContaining({ id: 'lint' })] })
  expect(h.runtime.environment.rulePrompt()).toBe('')
  expect(h.runtime.environment.history().map(item => item.revision)).toEqual([0, 1, 2, 3])
  // The snapshot case remains tied to the original ticket; manual human cases take their snapshot from the latest evidence.
  const manual = h.runtime.environment.recordManualCase({ ticketId: ticket.id, kind: 'human_rework', title: 'Reviewer asked for clearer test name',
    summary: 'Reviewer renamed the regression test.', reason: 'Naming', tags: ['review'] })
  expect(manual).toMatchObject({ kind: 'human_rework', snapshot: { directory: ticket.execution!.directory, commit: 'a'.repeat(40) } })
})

it('exposes environment state read and manual-case capture through the management API', async () => {
  expect(await h.api('GET', 'environment')).toMatchObject({ status: 200, body: { pack: { revision: 0, rules: [], gates: [] }, history: [expect.objectContaining({ revision: 0 })], cases: [], candidates: [] } })
  const created = await h.api('POST', 'environment/cases', { kind: 'human_accepted', title: 'Accepted within scope', summary: 'Reviewer accepted.', tags: ['review'] })
  expect(created).toMatchObject({ status: 200, body: { kind: 'human_accepted', title: 'Accepted within scope' } })
  expect(await h.api('GET', 'environment')).toMatchObject({ status: 200, body: { cases: [expect.objectContaining({ title: 'Accepted within scope' })] } })
  const invalid = await h.api('POST', 'environment/candidates', { title: 'Bad rule', rationale: 'x', proposal: { kind: 'rule', rule: { id: 'Bad Id', title: 'x', text: 'x' } } })
  expect(invalid.status).toBe(400)
})
