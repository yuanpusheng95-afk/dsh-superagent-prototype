import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { finalizeTesterDesktop, planTesterDesktop } from '../src/app/tester-desktop.ts'
import type { TesterChangeSet } from '../src/app/tester-ui.ts'

const head = 'a'.repeat(40)
const change = (overrides: Partial<TesterChangeSet> = {}): TesterChangeSet => ({
  ok: true, head, base: 'b'.repeat(40), changedPaths: ['src/app/runtime.ts'],
  uiRequired: false, desktopRequired: true, ...overrides,
})

it('plans and validates a head-bound Computer Use desktop smoke with screenshot and AX markers', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'tester-desktop-'))
  try {
    const plan = planTesterDesktop(change(), { ticketId: 'ticket-abcdef012345', stateDir, repository: 'acme/widgets' })
    expect(plan).toMatchObject({ required: true, head, repository: 'acme/widgets' })
    expect(plan.resultPath).toContain(join('dsh-superagent-tester-desktop', 'ticket-abcdef012', 'aaaaaaaaaaaa'))
    expect(finalizeTesterDesktop(plan, 0)).toMatchObject({ required: true, ran: false, ok: false,
      error: expect.stringContaining('cua_run_code') })
    writeFileSync(plan.screenshotPath!, Buffer.from('browser-pixels'))
    const result = { ok: true, head, runner: 'cua', app: 'DeepSeek Harness', windowId: 'window-1', repository: 'acme/widgets',
      markers: ['简报', '工作', '来源', '标准与复盘', 'acme/widgets'], environmentPack: 'r11 active', restored: true, error: null }
    writeFileSync(plan.resultPath!, JSON.stringify(result))
    const finalized = finalizeTesterDesktop(plan, 1)
    expect(finalized).toMatchObject({ required: true, ran: true, ok: true, runner: 'cua', head, environmentPack: 'r11 active' })
    expect(finalized.evidencePath).toContain(join('tester-desktop', 'ticket-abcdef012', 'aaaaaaaaaaaa'))
    expect(finalized.screenshot).toContain(join('tester-desktop', 'ticket-abcdef012', 'aaaaaaaaaaaa'))
    writeFileSync(plan.resultPath!, JSON.stringify({ ...result, head: 'c'.repeat(40) }))
    expect(finalizeTesterDesktop(plan, 1)).toMatchObject({ ok: false, error: expect.stringContaining('does not match') })
    writeFileSync(plan.resultPath!, JSON.stringify({ ...result, markers: ['简报', '工作'], restored: false }))
    expect(finalizeTesterDesktop(plan, 1)).toMatchObject({ ok: false, error: expect.stringContaining('AX markers missing') })
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
})

it('does not plan or require desktop evidence when the verification plan does not select it', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'tester-desktop-none-'))
  try {
    const plan = planTesterDesktop(change({ desktopRequired: false }), { ticketId: 'ticket-1', stateDir, repository: 'acme/widgets' })
    expect(plan).toMatchObject({ required: false, head })
    expect(plan.resultPath).toBeUndefined()
    expect(finalizeTesterDesktop(plan, 0)).toMatchObject({ required: false, ran: false, ok: true, head })
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
})
