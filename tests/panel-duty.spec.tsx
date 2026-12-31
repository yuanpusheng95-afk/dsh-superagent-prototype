// @vitest-environment jsdom
// The Briefing (Duty Desk route): real overview → decision brief, ticket dossier, work, sources, standards, and the real main Session.
import { expect, it } from 'vitest'
import type { AcceptanceEvidence, GateEvidence } from '../src/environment/model.ts'
import { en, zh } from '../packages/dsh-superagent-client/src/locales.ts'
import { at, all, click, find, mount, remount, settle, text, usePanel } from './fixtures/panel.tsx'
import { server, ticketSummary } from './fixtures/panel-server.ts'

usePanel()
const at_duty = () => at({ page: 'duty' })
const gate = (fields: Partial<GateEvidence> = {}): GateEvidence => ({
  gateId: 'unit-regression', name: 'Regression suite', command: 'pnpm test', status: 'passed', exitCode: 0,
  startedAt: '2026-09-23T00:09:00Z', finishedAt: '2026-09-23T00:10:00Z', durationMs: 8240, stdoutTail: '', stderrTail: '',
  stdoutTruncated: false, stderrTruncated: false, ...fields,
})
const evidence = (): AcceptanceEvidence => ({
  id: 'acc-1', ticketId: 't1', assignmentId: 'a1', createdAt: '2026-09-23T00:10:00Z', startedAt: '2026-09-23T00:09:00Z',
  finishedAt: '2026-09-23T00:10:00Z', status: 'verified', commit: '7c4de82f6b3c1a90d2e4f8c7b6a5c4d3e2f1a0b9',
  gates: [gate()],
})

it('opens on the Duty Desk, shows one real decision brief from the overview, and opens its ticket dossier', async () => {
  at_duty()
  await mount()
  expect(document.querySelector('.d-nav-btn[aria-current="page"]')?.textContent).toBe(zh['duty.nav.duty'])
  expect(document.querySelector('.d-display')?.textContent).toContain('过去 24 小时，Superagent 接收了 12 条请求。')
  expect(document.querySelector('.d-display')?.textContent).toContain('现在有 2 件需要你。')
  expect(document.querySelector('.d-brief-title')?.textContent).toBe('修复回归')
  expect(text()).toContain('需要确认按钮颜色')
  expect(document.querySelector('.d-source-chip')?.textContent).toContain('GitHub')
  expect(all('.d-status-row').map(row => row.querySelector('.d-status-label')?.textContent)).toEqual(['飞书', 'GitHub', '环境包 r0'])
  expect(document.querySelector('.d-status-card')?.textContent).toContain('24h：收到 0 · 过滤 0')

  await click(zh['duty.viewDossier'])
  expect(document.querySelector('.d-h1')?.textContent).toBe('修复回归')
  expect(document.querySelector('.d-view-eyebrow')?.textContent).toContain('Policy abcdef12')
  expect(document.querySelector('.d-quote-request')?.textContent).toContain('@bot 修一下')
  expect(document.querySelector('.d-empty strong')?.textContent).toBe(zh['duty.noEvidence'])
  expect(document.querySelector('.d-side-block')?.textContent).toContain('GitHub #42')
  expect(all('.d-exec-title').map(item => item.textContent)).toEqual([zh['duty.trailCreated'],
    zh['duty.trailAssignmentStarted'].replace('{number}', '1'), zh['duty.trailReport'].replace('{state}', zh['report.progress'])])
})

it('shows a detailed chronological execution trail across revisions, gates, independent acceptance and reviews', async () => {
  const head = '2'.repeat(40)
  const base = server.ticketDetails.t1!
  server.ticketDetails.t1 = {
    ...base,
    createdAt: '2026-09-23T00:00:00Z',
    assignments: [{ id: 'a1', state: 'ended', createdAt: '2026-09-23T00:00:30Z', startedAt: '2026-09-23T00:01:00Z',
      endedAt: '2026-09-23T01:00:00Z', report: { state: 'ready', summary: 'Ready report summary', at: '2026-09-23T00:30:00Z' } }],
    inputs: [...base.inputs, { id: 'sync-1', kind: 'merge-sync', thread: 'github:94', reason: 'dependency-merged',
      dependency: 'github:88', head: '1'.repeat(40), at: '2026-09-23T00:20:00Z', delivered: true,
      text: 'Prerequisite pull request #88 merged, so #94 must synchronize with the latest main.' }],
    acceptance: [{ ...evidence(), id: 'acc-1', createdAt: '2026-09-23T00:31:00Z', commit: head, status: 'verified',
      gates: [gate(), gate({ gateId: 'web-ui-smoke', name: 'Web UI smoke', status: 'skipped', exitCode: 0,
        skipReason: 'web-ui-smoke 未在 ready 阶段被选中（变更路径 2 个）' })] }],
    tester: [{ ticketId: 't1', head, verdict: 'pass', summary: 'Exact head verified independently.', checks: ['ran tests'], failures: [],
      at: '2026-09-23T00:32:00Z', ui: { required: true, ran: true, ok: true, head, summary: 'ui ok' } }],
    testerRuns: [{ ticketId: 't1', head: '9'.repeat(40), state: 'stalled', step: 'session', queuedAt: '2026-09-23T00:15:00Z',
      startedAt: '2026-09-23T00:16:00Z', updatedAt: '2026-09-23T00:25:00Z', finishedAt: '2026-09-23T00:25:00Z',
      error: 'tester Session did not finish within 600s' }],
    reviews: [{ id: 'rev-1', ticketId: 't1', prNumber: 94, head, verdict: 'approve',
      summary: 'Approved after independent acceptance.', findings: [], reviewer: 'superagent', sessionId: 'main-1',
      hostAcceptanceId: 'acc-1', createdAt: '2026-09-23T00:33:00Z' }],
    ended: { at: '2026-09-23T01:00:00Z', by: 'executor', outcome: 'merged' },
  }
  at({ page: 'dossier', id: 't1' })
  await mount()
  const rows = all('.d-exec-row')
  expect(rows.map(row => row.querySelector('.d-exec-title')?.textContent)).toEqual([
    '工单创建', '派工 #1 开始执行', '合并同步 · 前置 #88 已合并，待同步 main', '独立验收超时',
    'Worker 报告：就绪', '主机验收 · 主机已验证', '独立验收 · 通过', '总管审查 · 批准合并', '派工 #1 结束', '工单结束 · PR 已合并',
  ])
  const row = (title: string) => rows.find(item => item.querySelector('.d-exec-title')?.textContent === title)?.textContent ?? ''
  expect(row('合并同步 · 前置 #88 已合并，待同步 main')).toContain('#94 · 111111111111')
  expect(row('合并同步 · 前置 #88 已合并，待同步 main')).toContain('Prerequisite pull request #88 merged')
  expect(row('独立验收超时')).toContain('999999999999')
  expect(row('独立验收超时')).toContain('tester Session did not finish within 600s')
  expect(row('Worker 报告：就绪')).toContain('Ready report summary')
  expect(row('主机验收 · 主机已验证')).toContain('222222222222 · 2 个门禁（通过 1 · 已跳过 1）')
  expect(row('独立验收 · 通过')).toContain('222222222222 · 真实浏览器 UI 通过')
  expect(row('独立验收 · 通过')).toContain('Exact head verified independently.')
  expect(row('总管审查 · 批准合并')).toContain('222222222222')
  expect(row('总管审查 · 批准合并')).toContain('Approved after independent acceptance.')
})

it('shows a long attention question whole in the decision brief instead of gluing its cut preview to the fallback', async () => {
  const question = '方案 B 现在卡在 DSH 核心：`sidebar.workspaces.group.section` 扩展点需要提交到 DeepSeek Harness 并进入可安装的 DSH 构建（本仓库无法提交它，本机只有打包好的 DSH 0.3.0-rc.4）。请确认由谁按 docs/014 提交并发布这个 DSH 核心改动，以及哪个 DSH 版本会包含它。'
  server.person = [ticketSummary({
    attention: { id: 'q-long', question },
    note: { text: question.replaceAll('`', '').slice(0, 160), error: false },
  }, { stage: 'person', action: 'answer' })]
  at_duty()
  await mount()
  const why = document.querySelector('.d-brief-why')?.textContent ?? ''
  expect(why).toContain('请确认由谁按 docs/014 提交并发布这个 DSH 核心改动，以及哪个 DSH 版本会包含它。')
  expect(why).toContain(zh['duty.whyAnswer'])
  expect(why).not.toContain('以及 Worker')
})

it('keeps the first waiting Ticket as the brief and lists every other waiting Ticket with a way into its dossier', async () => {
  server.ticketDetails.t4 = { ...server.ticketDetails.t1!, id: 't4', title: '截图工具' }
  at_duty()
  await mount()
  expect(document.querySelector('.d-brief-title')?.textContent).toBe('修复回归')
  const rows = all('.d-queue-row')
  expect(rows.map(row => row.querySelector('.d-queue-title')?.textContent)).toEqual(['截图工具'])
  expect(rows[0]?.textContent).toContain('GitHub')
  expect(rows[0]?.textContent).toContain(zh['stage.failed'])
  expect(rows[0]?.textContent).toContain('LlmError: no adapter registered for provider "provider-a"')
  await click(rows[0]!)
  expect(document.querySelector('.d-h1')?.textContent).toBe('截图工具')
  expect(document.querySelector('.d-view-eyebrow')?.textContent).toContain('Policy abcdef12')
})

it('does not count a Ticket awaiting superagent review as needing you and lists it in its own Work group', async () => {
  server.tickets.open = [...server.tickets.open, ticketSummary({ id: 't5', title: '优化工作区', updatedAt: '2026-09-24T00:00:00Z' }, { stage: 'review' })]
  at_duty()
  await mount()
  expect(document.querySelector('.d-display')?.textContent).toContain('现在有 2 件需要你。')
  expect(document.querySelector('.d-kpi strong')?.textContent).toBe('2')
  expect(document.querySelector('.d-brief-title')?.textContent).toBe('修复回归')
  expect(all('.d-queue-row').map(row => row.querySelector('.d-queue-title')?.textContent)).toEqual(['截图工具'])
  await click(zh['duty.nav.work'])
  const group = all('.d-work-group').find(item => item.querySelector('.d-work-group-title')?.textContent === zh['stage.review'])
  expect(group).toBeTruthy()
  expect(group?.textContent).toContain('优化工作区')
  expect(group?.textContent).toContain(zh['stage.review'])
  expect(all('.d-filter-chip').find(item => item.textContent?.startsWith(zh['duty.groupReview']))?.textContent).toContain('1')
})

it('shows refined review phases, who each waits for, and the same state in the Ticket dossier', async () => {
  const head = (letter: string) => letter.repeat(40)
  const reviewTicket = (id: string, title: string, action: 'acceptance-queued' | 'acceptance-running' | 'acceptance-timeout' | 'acceptance-failed' | 'acceptance-result' | 'review' | 'revision' | 'confirm',
    review: { phase: typeof action; head?: string; prNumber?: number }, updatedAt: string) =>
    ({ ...ticketSummary({ id, title, summary: `${title} summary`, updatedAt }, { stage: 'review', action }), review })
  server.tickets.open = [
    reviewTicket('r-review', '等待审查', 'review', { phase: 'review', head: head('a'), prNumber: 90 }, '2026-09-25T08:00:00Z'),
    reviewTicket('r-queued', '验收排队中', 'acceptance-queued', { phase: 'acceptance-queued', head: head('b'), prNumber: 86 }, '2026-09-25T07:00:00Z'),
    reviewTicket('r-revision', 'Worker 修订', 'revision', { phase: 'revision', head: head('c'), prNumber: 87 }, '2026-09-25T06:00:00Z'),
    reviewTicket('r-failed', '验收未通过', 'acceptance-failed', { phase: 'acceptance-failed', head: head('e'), prNumber: 88 }, '2026-09-25T04:00:00Z'),
    reviewTicket('r-timeout', '验收超时', 'acceptance-timeout', { phase: 'acceptance-timeout', head: head('f'), prNumber: 89 }, '2026-09-25T03:00:00Z'),
    reviewTicket('r-confirm', '本地确认', 'confirm', { phase: 'confirm', head: head('0'), prNumber: 85 }, '2026-09-25T02:00:00Z'),
    reviewTicket('r-running', '验收运行中', 'acceptance-running', { phase: 'acceptance-running', head: head('7'), prNumber: 91 }, '2026-09-25T01:00:00Z'),
    reviewTicket('r-result', '验收结果', 'acceptance-result', { phase: 'acceptance-result', head: head('8'), prNumber: 92 }, '2026-09-25T00:00:00Z'),
  ]
  const confirmRow = server.tickets.open.find(row => row.id === 'r-confirm')!
  server.ticketDetails['r-confirm'] = { ...server.ticketDetails.t1!, id: confirmRow.id, title: confirmRow.title, stage: 'review',
    action: 'confirm', review: confirmRow.review, summary: confirmRow.summary, updatedAt: confirmRow.updatedAt }
  at({ page: 'work' })
  await mount()
  await click(all('.d-filter-chip').find(item => item.textContent?.startsWith('审查与验收'))!)
  expect(all('.d-work-group-title').map(item => item.textContent)).toEqual([
    '等待本地确认', '验收结果待总管处理', '独立验收超时', '独立验收未通过',
    '等待 Worker 修订', '独立验收运行中', '独立验收排队中', '等待总管审查',
  ])
  const rows = all('.d-ticket-row')
  expect(rows.map(row => [row.querySelector('.d-ticket-title')?.textContent, row.querySelector('.d-pill')?.textContent])).toEqual([
    ['本地确认', '等待本地确认'],
    ['验收结果', '验收结果待总管处理'],
    ['验收超时', '独立验收超时'],
    ['验收未通过', '独立验收未通过'],
    ['Worker 修订', '等待 Worker 修订'],
    ['验收运行中', '独立验收运行中'],
    ['验收排队中', '独立验收排队中'],
    ['等待审查', '等待总管审查'],
  ])
  const rowText = (title: string) => rows.find(row => row.querySelector('.d-ticket-title')?.textContent === title)?.textContent ?? ''
  expect(rowText('本地确认')).toContain('总管已通过审查，等待你本地构建/重启确认后合并')
  expect(rowText('验收结果')).toContain('独立验收 tester 已通过，等待总管处理验收结果并审查合并 · 888888888888')
  expect(rowText('验收超时')).toContain('独立验收 tester 超时、卡住或未能启动，等待总管退回 Worker 修订')
  expect(rowText('验收未通过')).toContain('独立验收 tester 未通过当前提交，等待总管退回 Worker 修订')
  expect(rowText('Worker 修订')).toContain('总管已要求修改，等待 Worker 修订并重新报告 ready')
  expect(rowText('验收运行中')).toContain('独立验收 tester 正在验证当前提交 · 777777777777')
  expect(rowText('验收排队中')).toContain('独立验收 tester 尚未开始，排队等待调度 · bbbbbbbbbbbb')
  expect(rowText('等待审查')).toContain('等待总管审查当前提交 · aaaaaaaaaaaa')
  expect(rowText('本地确认')).toContain('本地确认 summary')

  await click(rows.find(row => row.querySelector('.d-ticket-title')?.textContent === '本地确认')!)
  expect(document.querySelector('.d-title-row .d-pill')?.textContent).toBe('等待本地确认')
  expect(document.querySelector('.d-sub')?.textContent).toContain('总管已通过审查，等待你本地构建/重启确认后合并')

  at({ page: 'work' })
  await remount(en)
  await click(all('.d-filter-chip').find(item => item.textContent?.startsWith('Review & acceptance'))!)
  expect(all('.d-work-group-title').map(item => item.textContent)).toEqual([
    'Awaiting local confirmation', 'Acceptance result pending', 'Acceptance timed out', 'Acceptance failed',
    'Awaiting Worker revision', 'Acceptance running', 'Queued for acceptance', 'Awaiting superagent review',
  ])
  const englishRows = all('.d-ticket-row')
  expect(englishRows.map(row => row.querySelector('.d-pill')?.textContent)).toEqual([
    'Awaiting local confirmation', 'Acceptance result pending', 'Acceptance timed out', 'Acceptance failed',
    'Awaiting Worker revision', 'Acceptance running', 'Queued for acceptance', 'Awaiting superagent review',
  ])
  expect(englishRows.find(row => row.querySelector('.d-ticket-title')?.textContent === '验收排队中')?.textContent)
    .toContain('The independent acceptance tester has not started; queued for scheduling · bbbbbbbbbbbb')
  expect(englishRows.find(row => row.querySelector('.d-ticket-title')?.textContent === '验收运行中')?.textContent)
    .toContain('The independent acceptance tester is verifying the current head · 777777777777')
  expect(englishRows.find(row => row.querySelector('.d-ticket-title')?.textContent === '验收结果')?.textContent)
    .toContain('The independent acceptance tester passed; waiting for the supervisor to process the result, review and merge · 888888888888')
  expect(englishRows.find(row => row.querySelector('.d-ticket-title')?.textContent === '本地确认')?.textContent)
    .toContain('Superagent approved; waiting for your local build/restart confirmation before merge')
})

it('splits the Review & acceptance bucket into phase sections and lets the user filter by phase', async () => {
  const reviewTicket = (id: string, title: string, phase: 'acceptance-queued' | 'acceptance-running' | 'revision' | 'review', updatedAt: string) =>
    ({ ...ticketSummary({ id, title, summary: `${title} summary`, updatedAt }, { stage: 'review', action: phase }),
      review: { phase, head: 'c'.repeat(40), prNumber: 99 } })
  server.tickets.open = [
    reviewTicket('r-queued', '排队工单', 'acceptance-queued', '2026-09-25T04:00:00Z'),
    reviewTicket('r-running', '运行工单', 'acceptance-running', '2026-09-25T03:00:00Z'),
    reviewTicket('r-review', '审查工单', 'review', '2026-09-25T02:00:00Z'),
    reviewTicket('r-revision', '修订工单', 'revision', '2026-09-25T01:00:00Z'),
  ]
  at({ page: 'work' })
  await mount()
  await click(all('.d-filter-chip').find(item => item.textContent?.startsWith('审查与验收'))!)
  expect(all('.d-work-group-title').map(item => item.textContent)).toEqual([
    '等待 Worker 修订', '独立验收运行中', '独立验收排队中', '等待总管审查',
  ])
  expect(all('.d-work-group-count').map(item => item.textContent)).toEqual(['1 个 Ticket', '1 个 Ticket', '1 个 Ticket', '1 个 Ticket'])

  const phaseChips = all('.d-filter-subrow .d-filter-chip')
  expect(phaseChips.map(item => item.textContent)).toEqual([
    '全部审查阶段4', '等待 Worker 修订1', '独立验收运行中1', '独立验收排队中1', '等待总管审查1',
  ])
  await click(phaseChips.find(item => item.textContent?.startsWith('独立验收运行中'))!)
  expect(all('.d-work-group-title').map(item => item.textContent)).toEqual(['独立验收运行中'])
  expect(all('.d-ticket-title').map(item => item.textContent)).toEqual(['运行工单'])
  expect(all('.d-filter-subrow .d-filter-chip').find(item => item.textContent?.startsWith('独立验收运行中'))?.getAttribute('aria-pressed')).toBe('true')

  await click(all('.d-filter-subrow .d-filter-chip').find(item => item.textContent?.startsWith('全部审查阶段'))!)
  expect(all('.d-ticket-title').map(item => item.textContent)).toEqual(['修订工单', '运行工单', '排队工单', '审查工单'])
  await click(all('.d-filter-chip').find(item => item.textContent?.startsWith('运行中'))!)
  expect(all('.d-filter-subrow').length).toBe(0)
})

it('leaves the calm brief unchanged when nothing waits for a person', async () => {
  server.person = []
  at_duty()
  await mount()
  expect(document.querySelector('.d-brief-calm .d-brief-title')?.textContent).toBe(zh['duty.quietTitle'])
  expect(document.querySelector('.d-queue')).toBeNull()
})

it('shows pull request dependency order and sync requirement on the dossier', async () => {
  const t1 = server.ticketDetails.t1!
  server.ticketDetails.t1 = { ...t1, stage: 'working', action: 'conflict',
    merge: { thread: 'github:94', mergeable: false, mergeableState: 'dirty', conflict: true,
      dependsOn: [{ thread: 'github:88' }],
      sync: { reason: 'conflict', at: '2026-12-31T00:00:00.000Z', head: 'h94' }, observedAt: '2026-12-31T00:00:00.000Z' } }
  at({ page: 'dossier', id: 't1' })
  await mount()
  expect(document.querySelector('.d-h1')?.textContent).toBe('修复回归')
  expect(text()).toContain(zh.mergeQueue)
  expect(text()).toContain('#94 · dirty')
  expect(text()).toContain(`${zh.mergeSync} · ${zh['mergeSync.conflict']}`)
  expect(text()).toContain(`${zh.mergeOrder} · #88 (${zh.mergePending})`)
  await remount(en)
  expect(text()).toContain(en.mergeQueue)
  expect(text()).toContain(`${en.mergeSync} · ${en['mergeSync.conflict']}`)
  expect(text()).toContain(`${en.mergeOrder} · #88 (${en.mergePending})`)
})

it('renders accepted and rejected host evidence, commit and gate receipts in the dossier', async () => {
  server.ticketDetails.t1 = { ...server.ticketDetails.t1!, acceptance: [evidence(), {
    ...evidence(), id: 'acc-0', createdAt: '2026-09-23T00:05:00Z', status: 'rejected', reason: 'gates-failed', commit: '9f2c1a4e2b6d8c7a1bc0e5d6f7a8b9c0d1e2f3a4',
    gates: [gate({ status: 'failed', exitCode: 1, stderrTail: 'AssertionError: expected false to be true', durationMs: 7120 })],
  }] }
  at({ page: 'dossier', id: 't1' })
  await mount()
  expect(all('.d-evidence-badge').map(item => item.textContent)).toEqual(['主机已验证', 'ready 被主机拒绝'])
  expect(all('.d-evidence-time').length).toBe(2)
  expect(document.querySelector('.d-evidence')?.textContent).toContain('7c4de82f6b3c')
  expect(document.querySelector('.d-evidence[data-state="rejected"]')?.textContent).toContain('AssertionError: expected false to be true')
  expect(document.querySelector('.d-evidence[data-state="rejected"]')?.textContent).toContain('Regression suite')
  expect(document.querySelector('.d-evidence[data-state="rejected"]')?.textContent).toContain('退出码 1')
})

it('renders a skipped host gate with its localized reason instead of a failure', async () => {
  server.ticketDetails.t1 = { ...server.ticketDetails.t1!, acceptance: [{ ...evidence(), id: 'acc-skip',
    gates: [gate({ gateId: 'web-ui-smoke', name: 'Web UI smoke: isolated DSH Web when Verification Plan selects it',
      command: 'node scripts/ui-smoke-gate.mjs', status: 'skipped', exitCode: 0, durationMs: 12,
      skipReason: 'web-ui-smoke is not selected for 2 changed path(s) at ready phase' })] }] }
  at({ page: 'dossier', id: 't1' })
  await mount()
  const row = document.querySelector('.d-gate-row[data-skipped="true"]')
  expect(row).not.toBeNull()
  expect(row?.getAttribute('data-ok')).toBe('false')
  expect(row?.textContent).toContain('已跳过')
  expect(row?.textContent).toContain('Web UI 冒烟测试：由验证计划选中时运行隔离的 DSH Web')
  expect(row?.textContent).toContain('web-ui-smoke 未在 ready 阶段被选中（变更路径 2 个）')
  expect(row?.textContent).not.toContain('web-ui-smoke is not selected for 2 changed path(s) at ready phase')
  expect(row?.textContent).toContain('node scripts/ui-smoke-gate.mjs')
  expect(document.querySelector('.d-gate-row[data-skipped="true"] .d-gate-status')?.textContent).toBe('已跳过 · 12 ms · 退出码 0')
})

it('localizes built-in gate titles, statuses, acceptance summaries and review verdicts while keeping raw commands, output and stored review text', async () => {
  const rawCommand = 'export CI=true; pnpm install --frozen-lockfile --prefer-offline && pnpm check'
  const rawOutput = 'build failed\nDSH_GATE_RESULT {"status":"failed","reason":"boom"}'
  const englishMessage = 'Acceptance gate "Repository check: install, tests, typecheck, build" exited with 1. Fix the failure and report ready again; ready was not recorded.'
  const verifiedMessage = 'Verified by the host at commit 7c4de82f6b3c: 1 acceptance gate(s) passed (Repository check: install, tests, typecheck, build), 1 skipped (Web UI smoke: isolated DSH Web when Verification Plan selects it).'
  const review = (fields: { id: string; verdict: 'approve' | 'request_changes'; summary: string; createdAt: string }) => ({
    ...fields, ticketId: 't1', prNumber: 37, head: 'a'.repeat(40), findings: [], reviewer: 'superagent' as const,
    sessionId: 'master', hostAcceptanceId: 'acc-verified',
  })
  server.ticketDetails.t1 = { ...server.ticketDetails.t1!, acceptance: [{
    ...evidence(), id: 'acc-verified', createdAt: '2026-09-23T00:10:00Z', status: 'verified', message: verifiedMessage,
    gates: [
      gate({ gateId: 'repo-check', name: 'Repository check: install, tests, typecheck, build', command: 'pnpm check', status: 'passed', exitCode: 0, durationMs: 8240 }),
      gate({ gateId: 'web-ui-smoke', name: 'Web UI smoke: isolated DSH Web when Verification Plan selects it',
        command: 'node scripts/ui-smoke-gate.mjs', status: 'skipped', exitCode: 0, durationMs: 12,
        skipReason: 'web-ui-smoke is not selected for 2 changed path(s) at ready phase' }),
    ],
  }, {
    ...evidence(), id: 'acc-rejected', createdAt: '2026-09-23T00:05:00Z', status: 'rejected', reason: 'gates-failed',
    commit: '9f2c1a4e2b6d8c7a1bc0e5d6f7a8b9c0d1e2f3a4', message: englishMessage,
    gates: [gate({ gateId: 'repo-check', name: 'Repository check: install, tests, typecheck, build', command: rawCommand,
      status: 'failed', exitCode: 1, durationMs: 1200, stdoutTail: rawOutput })],
  }], reviews: [
    review({ id: 'rev-approve', verdict: 'approve', summary: 'Approved summary stays verbatim.', createdAt: '2026-09-23T00:11:00Z' }),
    review({ id: 'rev-changes', verdict: 'request_changes', summary: '请补充回归测试。', createdAt: '2026-09-23T00:09:00Z' }),
  ] }
  at({ page: 'dossier', id: 't1' })
  await mount()
  const verified = document.querySelector('.d-evidence[data-state="verified"]')!
  const rejected = document.querySelector('.d-evidence[data-state="rejected"]')!
  expect(verified.querySelector('.d-evidence-summary')?.textContent).toBe('主机已在提交 7c4de82f6b3c 验证通过：1 个门禁通过，1 个跳过')
  expect(rejected.querySelector('.d-evidence-summary')?.textContent).toBe('验收门禁“仓库检查：安装、测试、类型检查、构建”未通过（退出码 1）。修复后重新报告 ready；本次 ready 未记录。')
  expect(text()).not.toContain('Verified by the host')
  expect(text()).not.toContain('Acceptance gate "Repository check')
  const passed = verified.querySelector('.d-gate-row')!
  expect(passed.querySelector('.d-gate-name')?.textContent).toContain('仓库检查：安装、测试、类型检查、构建')
  expect(passed.querySelector('.d-gate-name')?.textContent).toContain('repo-check')
  expect(passed.querySelector('.d-gate-name')?.textContent).not.toContain('Repository check: install')
  expect(passed.querySelector('.d-gate-status')?.textContent).toBe('通过 · 8240 ms · 退出码 0')
  expect(passed.querySelector('.d-gate-command')?.textContent).toBe('pnpm check')
  const skipped = verified.querySelector('.d-gate-row[data-skipped="true"]')!
  expect(skipped.querySelector('.d-gate-name')?.textContent).toContain('Web UI 冒烟测试：由验证计划选中时运行隔离的 DSH Web')
  expect(skipped.querySelector('.d-gate-status')?.textContent).toBe('已跳过 · 12 ms · 退出码 0')
  expect(skipped.querySelector('.d-gate-output')?.textContent).toBe('web-ui-smoke 未在 ready 阶段被选中（变更路径 2 个）')
  const failed = rejected.querySelector('.d-gate-row')!
  expect(failed.querySelector('.d-gate-status')?.textContent).toBe('失败 · 1200 ms · 退出码 1')
  expect(failed.querySelector('.d-gate-command')?.textContent).toBe(rawCommand)
  expect(failed.querySelector('.d-gate-output')?.textContent).toBe(rawOutput)
  expect(failed.querySelector('.d-gate-output')?.textContent).toContain('DSH_GATE_RESULT {"status":"failed","reason":"boom"}')
  const badges = all('.d-evidence-badge').map(item => item.textContent)
  expect(badges).toContain('批准合并')
  expect(badges).toContain('要求修改')
  expect(text()).toContain('Approved summary stays verbatim.')
  expect(text()).toContain('请补充回归测试。')
  expect(all('.d-exec-title').map(item => item.textContent)).toContain('总管审查 · 批准合并')

  await remount(en)
  const verifiedEn = document.querySelector('.d-evidence[data-state="verified"]')!
  const rejectedEn = document.querySelector('.d-evidence[data-state="rejected"]')!
  expect(verifiedEn.querySelector('.d-evidence-summary')?.textContent).toBe('Verified by the host at commit 7c4de82f6b3c: 1 gate(s) passed, 1 skipped')
  expect(rejectedEn.querySelector('.d-evidence-summary')?.textContent).toBe('Acceptance gate "Repository check: install, tests, typecheck, build" failed (exit 1). Fix the failure and report ready again; ready was not recorded.')
  expect(verifiedEn.querySelector('.d-gate-row .d-gate-name')?.textContent).toContain('Repository check: install, tests, typecheck, build')
  expect(verifiedEn.querySelector('.d-gate-row .d-gate-status')?.textContent).toBe('passed · 8240 ms · exit 0')
  expect(verifiedEn.querySelector('.d-gate-row[data-skipped="true"] .d-gate-name')?.textContent)
    .toContain('Web UI smoke: isolated DSH Web when Verification Plan selects it')
  expect(verifiedEn.querySelector('.d-gate-row[data-skipped="true"] .d-gate-output')?.textContent)
    .toBe('web-ui-smoke is not selected for 2 changed path(s) at ready phase')
  expect(rejectedEn.querySelector('.d-gate-row .d-gate-status')?.textContent).toBe('failed · 1200 ms · exit 1')
  expect(rejectedEn.querySelector('.d-gate-row .d-gate-command')?.textContent).toBe(rawCommand)
  expect(rejectedEn.querySelector('.d-gate-row .d-gate-output')?.textContent).toBe(rawOutput)
  expect(all('.d-evidence-badge').map(item => item.textContent)).toEqual(expect.arrayContaining(['Approved to merge', 'Changes requested']))
  expect(text()).toContain('Approved summary stays verbatim.')
  expect(text()).toContain('请补充回归测试。')
})

it('localizes timed_out and error gate statuses and their acceptance summaries', async () => {
  server.ticketDetails.t1 = { ...server.ticketDetails.t1!, acceptance: [{
    ...evidence(), id: 'acc-timeout', createdAt: '2026-09-23T00:06:00Z', status: 'rejected', reason: 'gates-failed',
    message: 'Acceptance gate "Break-check..." timed out after 600s.', gates: [gate({ gateId: 'break-check',
      name: 'Break-check: changed tests detect mutations of added production operators', status: 'timed_out', exitCode: null, durationMs: 600000 })],
  }, {
    ...evidence(), id: 'acc-error', createdAt: '2026-09-23T00:05:00Z', status: 'rejected', reason: 'gate-error',
    message: 'Acceptance gate "repo-check" could not run: spawn ENOENT', gates: [gate({ gateId: 'repo-check',
      name: 'Repository check: install, tests, typecheck, build', status: 'error', exitCode: null, durationMs: 50, message: 'spawn ENOENT' })],
  }] }
  at({ page: 'dossier', id: 't1' })
  await mount()
  const [timeoutEvidence, errorEvidence] = all('.d-evidence')
  expect(timeoutEvidence?.querySelector('.d-gate-status')?.textContent).toBe('超时 · 600000 ms')
  expect(timeoutEvidence?.querySelector('.d-gate-output')?.textContent).toBe('超时')
  expect(timeoutEvidence?.querySelector('.d-evidence-summary')?.textContent)
    .toBe('验收门禁“破坏性检查：变更的测试必须能检测新增生产代码运算符的变异”超时。修复后重新报告 ready；本次 ready 未记录。')
  expect(errorEvidence?.querySelector('.d-gate-status')?.textContent).toBe('出错 · 50 ms')
  expect(errorEvidence?.querySelector('.d-gate-output')?.textContent).toBe('spawn ENOENT')
  expect(errorEvidence?.querySelector('.d-evidence-summary')?.textContent)
    .toBe('验收门禁“仓库检查：安装、测试、类型检查、构建”无法运行。修复后重新报告 ready；本次 ready 未记录。')
})

it('localizes a not-git acceptance summary while preserving the raw git error detail', async () => {
  server.ticketDetails.t1 = { ...server.ticketDetails.t1!, acceptance: [{
    ...evidence(), id: 'acc-not-git', status: 'rejected', reason: 'not-git', gates: [],
    message: 'Acceptance requires a git worktree with a committed revision: fatal: not a git repository (or any parent)',
  }] }
  at({ page: 'dossier', id: 't1' })
  await mount()
  const summary = document.querySelector('.d-evidence-summary')?.textContent ?? ''
  expect(summary).toContain('验收需要包含已提交修订的 Git 工作树。')
  expect(summary).toContain('fatal: not a git repository (or any parent)')
  await remount(en)
  expect(document.querySelector('.d-evidence-summary')?.textContent)
    .toContain('Acceptance requires a git worktree with a committed revision. fatal: not a git repository (or any parent)')
})

it('keeps unknown operator-defined gate names and skip reasons as written', async () => {
  server.ticketDetails.t1 = { ...server.ticketDetails.t1!, acceptance: [{ ...evidence(), id: 'acc-custom',
    gates: [gate({ gateId: 'custom-lint', name: 'Custom Lint Gate', command: 'pnpm run lint',
      status: 'skipped', exitCode: 0, skipReason: 'operator says skip' })] }] }
  at({ page: 'dossier', id: 't1' })
  await mount()
  const row = document.querySelector('.d-gate-row[data-skipped="true"]')
  expect(row?.querySelector('.d-gate-name')?.textContent).toContain('Custom Lint Gate')
  expect(row?.querySelector('.d-gate-output')?.textContent).toBe('operator says skip')
})

it('localizes built-in gate names in the Standards guards list and keeps custom names', async () => {
  const pack = { revision: 1, createdAt: '2026-09-23T00:00:00Z', source: 'candidate' as const, rules: [], gates: [
    { id: 'break-check', name: 'Break-check: changed tests detect mutations of added production operators', command: 'node scripts/break-check.mjs', timeoutSeconds: 600 },
    { id: 'custom-lint', name: 'Custom Lint Gate', command: 'pnpm run lint', timeoutSeconds: 30 },
  ] }
  server.environment = { pack, history: [pack], cases: [], candidates: [] }
  at({ page: 'standards' })
  await mount()
  expect(all('.d-guard-name').map(item => item.textContent)).toEqual([
    '破坏性检查：变更的测试必须能检测新增生产代码运算符的变异', 'Custom Lint Gate',
  ])
  await remount(en)
  expect(all('.d-guard-name').map(item => item.textContent)).toEqual([
    'Break-check: changed tests detect mutations of added production operators', 'Custom Lint Gate',
  ])
})

it('keeps work, sources and standards on real endpoints and embeds Settings in the new shell without legacy tabs', async () => {
  at_duty()
  await mount()
  await click(zh['duty.nav.work'])
  expect(document.querySelector('.d-h1')?.textContent).toBe(zh['duty.workTitle'])
  expect(all('.d-ticket-title').map(item => item.textContent)).toEqual(['修复回归', '旧工单'])
  await click(zh['duty.nav.sources'])
  expect(all('.d-source-name').map(item => item.querySelector('.d-pill')?.textContent)).toEqual(['出错', '运行中'])
  expect(text()).toContain('socket closed')
  await click(zh['duty.nav.standards'])
  expect(document.querySelector('.d-h1')?.textContent).toBe(zh['duty.standardsTitle'])
  expect(text()).toContain(zh['duty.noProposalTitle'])
  expect(text()).toContain(zh['duty.noGuards'])
  await click(zh['duty.nav.nightly'])
  expect(document.querySelector('.d-h1')?.textContent).toBe(zh['duty.nightlyTitle'])
  expect(text()).toContain(zh['duty.nightlyRunsTitle'])
  expect(text()).toContain('2026-12-24')
  expect(text()).toContain('# Nightly reflection')
  await click(find(zh['duty.nightlyRunNow'], 'button'))
  expect(server.requests.some(request => request.path === 'nightly/run' && request.method === 'POST')).toBe(true)
  await click(find(zh['duty.openNightlySession'], 'button'))
  expect(server.opened).toContain('nightly-session-1')

  await click(find(zh['tab.settings'], '.d-nav-btn'))
  expect(document.querySelector('.d-nav-btn[aria-current="page"]')?.textContent).toBe(zh['tab.settings'])
  expect(document.querySelector('.dt-page')).toBeNull()
  expect(all('[role="tab"]').map(item => item.textContent)).not.toContain(zh['tab.overview'])
  expect(document.querySelector('.dt-settings-title')?.textContent).toBe(zh['settingsGroup.source'])
  await click(find(zh['settingsGroup.environment'], '.dt-settings-link'))
  expect(document.querySelector('.dt-settings-title')?.textContent).toBe(zh['settingsGroup.environment'])
  await click(find(zh['duty.nav.duty'], '.d-nav-btn'))
  expect(document.querySelector('.d-nav-btn[aria-current="page"]')?.textContent).toBe(zh['duty.nav.duty'])
})

it('describes Gitee and GitLab Sources on their own Duty Sources cards in both languages', async () => {
  const row = (id: 'gitee' | 'gitlab', title: { zh: string; en: string }): NonNullable<typeof server.sourceStatuses>[number] => ({
    id, title, installed: true, enabled: true, state: 'ready', health: [{ name: id, state: 'ready', detail: '' }],
    stats: { received: 0, filtered: 0, lastAt: '' }, filtered: [], dropped: [],
  })
  server.sourceStatuses = [row('gitee', { zh: 'Gitee', en: 'Gitee' }), row('gitlab', { zh: 'GitLab', en: 'GitLab' })]
  at({ page: 'sources' })
  await mount()
  expect(all('.d-source-desc').map(item => item.textContent)).toEqual([zh['duty.sourceDesc.gitee'], zh['duty.sourceDesc.gitlab']])
  expect(text()).not.toContain(zh['duty.sourceDesc.generic'])
  await remount(en)
  expect(all('.d-source-desc').map(item => item.textContent)).toEqual([en['duty.sourceDesc.gitee'], en['duty.sourceDesc.gitlab']])
  expect(text()).not.toContain(en['duty.sourceDesc.generic'])
})

it('keeps stop and retry available on the new ticket dossier', async () => {
  at({ page: 'dossier', id: 't1' })
  await mount()
  await click(zh.stop)
  expect(server.requests.some(request => request.path.endsWith('/stop'))).toBe(false)
  await click(zh.confirm)
  expect(server.requests.some(request => request.path === 'tickets/t1/stop' && request.method === 'POST')).toBe(true)
})

it('asks the supervisor through the real main Session', async () => {
  at_duty()
  await mount()
  await click(find(zh['duty.supervisor'], 'button'))
  expect(server.opened).toEqual(['master'])
})

it('replays and approves an environment gate candidate from Standards & learning', async () => {
  const baseline = { revision: 0, createdAt: '2026-09-23T00:00:00Z', source: 'baseline' as const, rules: [], gates: [] }
  const candidate = { id: 'cand-1', createdAt: '2026-09-23T00:02:00Z', updatedAt: '2026-09-23T00:02:00Z', title: 'Add lint gate',
    rationale: 'Catch this regression class.', proposal: { kind: 'gate' as const, gate: { id: 'lint', name: 'Lint', command: 'pnpm run lint', timeoutSeconds: 30 } },
    caseIds: ['case-r', 'case-v'], status: 'proposed' as const, replay: { status: 'not_run' as const, summary: 'Replay has not run.', results: [] } }
  server.environment = { pack: baseline, history: [baseline], cases: [], candidates: [candidate] }
  at({ page: 'standards' })
  await mount()
  expect(document.querySelector('.d-proposal h2')?.textContent).toBe('Add lint gate')
  expect(text()).toContain('pnpm run lint')
  await click(zh.envReplay)
  await settle()
  expect(server.environment.candidates[0]!.status).toBe('replay_passed')
  await click(zh['duty.approvePublish'].replace('{revision}', '1'))
  await settle()
  expect(server.environment.pack.revision).toBe(1)
  expect(server.environment.pack.gates.map(gate => gate.id)).toEqual(['lint'])
  expect(text()).toContain(zh['duty.noProposalTitle'])
  expect(text()).toContain('正在保护 main · r1')
})

it('filters the Work list by lifecycle group without losing the ended ticket', async () => {
  at({ page: 'work' })
  await mount()
  expect(all('.d-ticket-title').map(item => item.textContent)).toEqual(['修复回归', '旧工单'])
  const ended = all('.d-filter-chip').find(item => item.textContent?.startsWith(zh['duty.groupEnded']))
  expect(ended).toBeTruthy()
  await click(ended!)
  expect(all('.d-ticket-title').map(item => item.textContent)).toEqual(['旧工单'])
})

it('shows nightly publication failure in the trigger history instead of hiding it behind a green run', async () => {
  const run = server.nightly.runs[0]!
  server.nightly.runs[0] = { ...run, publication: { ok: false, error: 'git push timed out' } }
  try {
    at({ page: 'nightly' })
    await mount()
    expect(text()).toContain(zh['duty.nightlyPublishFailed'])
    expect(text()).toContain('git push timed out')
  } finally { server.nightly.runs[0] = run }
})
