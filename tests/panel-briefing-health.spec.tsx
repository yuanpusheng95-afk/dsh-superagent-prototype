// @vitest-environment jsdom
// Briefing runtime health & effectiveness: real health items with routes plus persisted quality-loop counts.
import { expect, it } from 'vitest'
import { en, zh } from '../packages/dsh-superagent-client/src/locales.ts'
import { at, all, click, mount, remount, usePanel } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()

const scenario = () => {
  server.runtimeHealth = [
    { kind: 'ticket-stalled', tone: 'error', action: 'failed', ticket: { id: 't1', title: '修复回归' }, detail: 'LlmError: no adapter' },
    { kind: 'gate-rejected', tone: 'error', ticket: { id: 't1', title: '修复回归' }, reason: 'gates-failed', gates: { total: 2, failed: 1 } },
    { kind: 'ticket-review', tone: 'warning', ticket: { id: 't5', title: '优化工作区' }, review: { phase: 'acceptance', head: 'a'.repeat(40), prNumber: 85 } },
    { kind: 'source-error', tone: 'error', source: { id: 'feishu', title: { zh: '飞书', en: 'Feishu' },
      health: [{ name: 'feishu', state: 'error', detail: 'socket closed' }] } },
    { kind: 'nightly-failed', tone: 'error', run: { startedAt: '2026-12-28T03:17:00.000Z', date: '2026-12-28', error: 'review failed' } },
    { kind: 'nightly-unpublished', tone: 'warning', run: { startedAt: '2026-12-27T03:17:00.000Z', date: '2026-12-27', error: 'git push timed out' } },
  ]
  server.effectiveness = { windowDays: 7, tickets: { opened: 5, merged: 3, openNow: 2 }, assignments: { total: 8, rework: 2 },
    gates: { verified: 4, rejected: 1, passed: 11, failed: 1, skipped: 2 }, reviews: { approved: 4, changesRequested: 1 },
    nightly: { reports: 3, lessons: 6, ruleCandidates: 2, gateCandidates: 1, testCandidates: 2 } }
  server.ticketDetails.t5 = { ...server.ticketDetails.t1!, id: 't5', title: '优化工作区' }
}

it('renders runtime health problems prominently and compact persisted effectiveness metrics', async () => {
  scenario()
  at({ page: 'duty' })
  await mount()
  expect(document.querySelector('.d-health')).not.toBeNull()
  expect(document.querySelector('.d-health .d-section-title')?.textContent).toBe('运行健康与有效性')
  const rows = all('.d-health-row')
  expect(rows.map(row => `${row.getAttribute('data-kind')}:${row.getAttribute('data-tone')}`)).toEqual([
    'ticket-stalled:error', 'gate-rejected:error', 'ticket-review:warning',
    'source-error:error', 'nightly-failed:error', 'nightly-unpublished:warning',
  ])
  expect(rows[0]?.textContent).toContain('修复回归')
  expect(rows[0]?.textContent).toContain('Worker 执行失败，等待处理')
  expect(rows[0]?.textContent).toContain('LlmError: no adapter')
  expect(rows[1]?.textContent).toContain('1/2 个门禁失败')
  expect(rows[2]?.textContent).toContain('优化工作区')
  expect(rows[2]?.textContent).toContain('等待独立验收')
  expect(rows[2]?.textContent).toContain('独立验收 tester 正在验证当前提交 · aaaaaaaaaaaa')
  expect(rows[3]?.textContent).toContain('飞书')
  expect(rows[3]?.textContent).toContain('socket closed')
  expect(rows[4]?.textContent).toContain('Nightly 运行失败 · 2026-12-28')
  expect(rows[4]?.textContent).toContain('review failed')
  expect(rows[5]?.textContent).toContain('Nightly 未发布 · 2026-12-27')
  expect(rows[5]?.textContent).toContain('git push timed out')
  expect(document.querySelector('.d-health-panel .d-count')?.textContent).toBe('6 个问题')
  expect(document.querySelector('.d-health-panel .d-count')?.getAttribute('data-tone')).toBe('error')
  expect(all('.d-health-row .d-health-action').map(button => button.textContent)).toEqual([
    '查看工单', '查看工单', '查看工单', '查看来源', '查看夜间复盘', '查看夜间复盘',
  ])
  const metrics = document.querySelector('.d-effectiveness-panel')?.textContent ?? ''
  expect(metrics).toContain('近 7 天')
  expect(metrics).toContain('5 新建')
  expect(metrics).toContain('3 合并')
  expect(metrics).toContain('2 打开中')
  expect(metrics).toContain('8 次')
  expect(metrics).toContain('2 次返工')
  expect(metrics).toContain('4 通过')
  expect(metrics).toContain('1 拒绝')
  expect(metrics).toContain('11 通过')
  expect(metrics).toContain('1 失败')
  expect(metrics).toContain('2 跳过')
  expect(metrics).toContain('4 批准')
  expect(metrics).toContain('1 要求修改')
  expect(metrics).toContain('6 条经验')
  expect(metrics).toContain('3 条候选')
  expect(metrics).toContain('2 条测试候选')
  expect(metrics).toContain('只统计已保存的工单、派工、验收、审查与夜间复盘记录')
  await remount(en)
  expect(all('.d-health-row')[2]?.textContent).toContain('Awaiting independent acceptance')
  expect(all('.d-health-row')[2]?.textContent).toContain('The independent acceptance tester is verifying the current head · aaaaaaaaaaaa')
})

it('routes health items to their Ticket dossier, Sources and Nightly report, plus the Work view', async () => {
  scenario()
  at({ page: 'duty' })
  await mount()
  expect(all('.d-health-row')).toHaveLength(6)
  await click(all('.d-health-row[data-kind="ticket-stalled"] .d-health-action')[0]!)
  expect(document.querySelector('.d-h1')?.textContent).toBe('修复回归')
  at({ page: 'duty' }); await remount()
  await click(all('.d-health-row[data-kind="ticket-review"] .d-health-action')[0]!)
  expect(document.querySelector('.d-h1')?.textContent).toBe('优化工作区')
  at({ page: 'duty' }); await remount()
  await click(all('.d-health-row[data-kind="source-error"] .d-health-action')[0]!)
  expect(document.querySelector('.d-h1')?.textContent).toBe('来源')
  at({ page: 'duty' }); await remount()
  await click(all('.d-health-row[data-kind="nightly-failed"] .d-health-action')[0]!)
  expect(document.querySelector('.d-h1')?.textContent).toBe('夜间复盘')
  at({ page: 'duty' }); await remount()
  await click(all('.d-health .d-section-head .d-status-link')[0]!)
  expect(document.querySelector('.d-h1')?.textContent).toBe('工作')
})

it('keeps a healthy runtime quiet and shows zero persisted counts without estimating missing records', async () => {
  server.runtimeHealth = []
  server.effectiveness = { windowDays: 7, tickets: { opened: 0, merged: 0, openNow: 0 }, assignments: { total: 0, rework: 0 },
    gates: { verified: 0, rejected: 0, passed: 0, failed: 0, skipped: 0 }, reviews: { approved: 0, changesRequested: 0 },
    nightly: { reports: 0, lessons: 0, ruleCandidates: 0, gateCandidates: 0, testCandidates: 0 } }
  at({ page: 'duty' })
  await mount()
  expect(document.querySelector('.d-health')).not.toBeNull()
  expect(document.querySelector('.d-health .d-health-note')?.textContent).toBe('独立验收已启用：UI 改动会先经过真实浏览器验收，再进入审查与合并。')
  expect(all('.d-health-row')).toHaveLength(0)
  expect(document.querySelector('.d-health-clear')?.textContent).toContain('当前没有运行问题。')
  expect(document.querySelector('.d-health-panel .d-count')?.textContent).toBe('一切正常')
  expect(document.querySelector('.d-health-panel .d-count')?.getAttribute('data-tone')).toBe('ok')
  const metrics = document.querySelector('.d-effectiveness-panel')?.textContent ?? ''
  expect(metrics).toContain('0 新建')
  expect(metrics).toContain('0 次返工')
  expect(metrics).toContain('0 条经验')
  expect(metrics).not.toContain('测试候选')
})

it('shows the independent acceptance note directly below the health section heading in both languages', async () => {
  scenario()
  at({ page: 'duty' })
  await mount()
  const section = document.querySelector('.d-health')!
  const note = section.querySelector('.d-health-note')
  expect(note?.tagName).toBe('P')
  expect(note?.textContent).toBe('独立验收已启用：UI 改动会先经过真实浏览器验收，再进入审查与合并。')
  expect(note?.textContent).toBe(zh['duty.healthAcceptanceNote'])
  expect(note?.previousElementSibling).toBe(section.querySelector('.d-section-head'))
  expect(note?.nextElementSibling).toBe(section.querySelector('.d-health-grid'))
  await remount(en)
  const english = document.querySelector('.d-health .d-health-note')
  expect(english?.textContent).toBe('Independent acceptance is enabled: UI changes run real-browser acceptance before review and merge.')
  expect(english?.textContent).toBe(en['duty.healthAcceptanceNote'])
  expect(english?.previousElementSibling).toBe(document.querySelector('.d-health .d-section-head'))
  expect(english?.nextElementSibling).toBe(document.querySelector('.d-health .d-health-grid'))
})
