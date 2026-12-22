/* Design study 03 — Duty Desk. Static, interactive prototype with sample data. No network access. */
const ICONS = {
  star: 'M12 2.2l2.1 7.7 7.7 2.1-7.7 2.1L12 21.8 9.9 14.1 2.2 12l7.7-2.1z',
  shield: 'M12 3l7 3v6c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6zM8.5 12.5l2.5 2.5 4.5-5',
  pull: 'M7 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 8v8M7 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM17 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM17 16V9a2 2 0 0 0-2-2h-4M13 5l-2 2 2 2',
  chat: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-5 4V6a1 1 0 0 1 1-1z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6L6 18',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  arrowLeft: 'M19 12H5M11 6l-6 6 6 6',
  external: 'M14 4h6v6M20 4l-9 9M18 13v6H5V6h7',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4M12 8v4l3 2',
  inbox: 'M4 13l2.5-8h11l2.5 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5',
  layers: 'M12 3l8 4.5-8 4.5-8-4.5zM4 12l8 4.5 8-4.5M4 16.5L12 21l8-4.5',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  send: 'M4 12l16-8-5 16-3-6zM12 14l8-10',
  chevron: 'M9 5l7 7-7 7',
}
const icon = (name, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ICONS.shield}"/></svg>`
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
const short = (value, n = 8) => value.length > n ? value.slice(0, n) : value
const fmtTime = iso => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const fmtDay = iso => new Date(iso).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })

const TICKET = {
  id: 'd2800acf6ca195a92de38c861179e72d', title: '修复 provider 超时的重试分类', short: 'd2800acf6ca1',
  createdAt: '2026-12-22T06:12:00Z', updatedAt: '2026-12-22T08:18:00Z', source: 'GitHub #12', author: '@operator',
  pr: { number: 12, title: 'fix: classify provider timeout as retryable', additions: 42, deletions: 18, files: 4 },
  request: 'Provider 超时仍然被分类为 fatal。请改成可重试，并用回归测试覆盖这个分类；不要改变 60 秒的 backoff 上限。',
  policy: '9fbbf90a', mandate: '修复 retry 分类并添加回归测试',
}
const EVIDENCE = [
  { id: 'verify-7c4d', state: 'verified', commit: '7c4de82f6b3c1a90d2e4f8c7b6a5c4d3e2f1a0b9', at: '08:18', summary: '2 个主机门禁在干净提交上通过；ready 被接受并交给人工审查。',
    gates: [
      { name: 'Regression suite', id: 'unit-regression', command: 'pnpm exec vitest run tests/retry.spec.ts', ok: true, meta: '8240 ms · exit 0' },
      { name: 'TypeScript check', id: 'typecheck', command: 'pnpm exec tsc --noEmit', ok: true, meta: '3110 ms · exit 0' },
    ] },
  { id: 'reject-9f2c', state: 'rejected', commit: '9f2c1a4e2b6d8c7a1bc0e5d6f7a8b9c0d1e2f3a4', at: '07:41', summary: 'Worker 声称 ready，但主机门禁拒绝；ready 没有记录，Worker 留在同一 Ticket 继续修复。',
    gates: [
      { name: 'Regression suite', id: 'unit-regression', command: 'pnpm exec vitest run tests/retry.spec.ts', ok: false, meta: '7120 ms · exit 1',
        output: 'FAIL tests/retry.spec.ts > classifies provider timeouts as retryable\nAssertionError: expected false to be true' },
    ] },
]
const EXECUTION = [
  { time: '06:12', title: 'GitHub 收到明确请求', meta: 'Issue #12 · @yuanpusheng95-afk', tone: 'mint', icon: 'pull' },
  { time: '06:13', title: 'Eval 接受，创建 Ticket 与 Mandate', meta: '策略 9fbbf90a · 明确请求', tone: 'mint', icon: 'check' },
  { time: '06:14', title: 'Worker 在独立 Session / worktree 启动', meta: 'worker-d2800… · fix-retry-classification', tone: '', icon: 'layers' },
  { time: '07:41', title: '主机验收拒绝 ready', meta: '回归测试退出 1 · 未进入人工审查', tone: 'red', icon: 'x' },
  { time: '07:52', title: 'Worker 继续修复并提交新 commit', meta: 'a8e57d1 · 保留 backoff 上限', tone: 'amber', icon: 'refresh' },
  { time: '08:18', title: '主机门禁通过，回复 GitHub #12', meta: '2 gates passed · PR #12 ready for review', tone: 'mint', icon: 'check' },
]
const ACTIVITY = [
  { time: '06:12', icon: 'pull', tone: 'mint', title: 'GitHub #12：收到一个新的明确请求', desc: '@yuanpusheng95-afk 请求修复 provider 超时的重试分类', status: 'SOURCE', statusTone: 'mint', clickable: true },
  { time: '06:13', icon: 'check', tone: 'mint', title: 'Eval 接受并生成 Ticket 与授权范围', desc: '命中一条已启用的规则；Policy 9fbbf90a', status: 'ACCEPTED', statusTone: 'mint' },
  { time: '07:41', icon: 'alert', tone: 'red', title: '主机门禁拒绝了第一次 ready', desc: '回归测试退出 1；ready 未记录，Worker 留在同一 Session 继续修复', status: '1 REJECTED' },
  { time: '08:18', icon: 'shield', tone: 'amber', title: '主机门禁通过，PR #12 和证据已回复', desc: '2 个门禁在干净 commit 上通过；现在轮到你审查', status: 'NEEDS YOU', statusTone: 'mint', clickable: true },
]
const PACK = {
  revision: 2, activeSince: '2026-12-22T01:42:00Z',
  gates: [
    { id: 'unit-regression', name: 'Regression suite', command: 'pnpm exec vitest run tests/retry.spec.ts' },
    { id: 'typecheck', name: 'TypeScript check', command: 'pnpm exec tsc --noEmit' },
  ],
  rules: [{ id: 'regression-test', title: 'Bug fixes carry a failing-then-passing regression test', text: 'Every bug fix must include a regression test that fails on the parent commit and passes after the fix.' }],
  history: [
    { revision: 2, date: '2026-12-22', note: '加入回归测试约束' },
    { revision: 1, date: '2026-12-18', note: '加入两个可执行门禁' },
    { revision: 0, date: '2026-12-01', note: '空环境包' },
  ],
}
const ui = { view: 'desk', supervisor: false, messages: [], learning: 'pending', width: 'wide' }
const $ = s => document.querySelector(s)
const app = $('#app')

function toast(text) {
  const el = $('#toast')
  el.textContent = text
  el.hidden = false
  el.style.animation = 'none'
  void el.offsetWidth
  el.style.animation = ''
  clearTimeout(ui.toastTimer)
  ui.toastTimer = setTimeout(() => { el.hidden = true }, 3000)
}
function topBar() {
  const active = ui.view === 'ticket' ? 'desk' : ui.view
  const nav = [['desk', '值班台'], ['work', '工作'], ['sources', '来源'], ['standards', '标准与复盘']]
  return `<header class="d-top"><div class="d-brand"><span class="d-brand-mark">${icon('star', 15)}</span><span class="d-brand-name">Superagent</span><span class="d-divider"></span><span class="d-context">yuanpusheng95-afk / dsh-superagent-prototype</span></div>
    <nav class="d-nav" aria-label="主导航">${nav.map(([id, label]) => `<button type="button" class="d-nav-btn" aria-current="${active === id ? 'page' : 'false'}" data-action="nav" data-view="${id}">${label}${id === 'desk' ? '<span class="d-nav-count">1</span>' : ''}</button>`).join('')}</nav>
    <div class="d-top-right"><button type="button" class="d-sup-trigger" data-action="open-supervisor">${icon('star', 12)}总管</button><span class="d-on-duty"><i class="d-live-dot"></i>值班中 · 无打扰</span><span class="d-avatar" title="operator">Y</span></div></header>`
}
function mainWrap(content) { return `${topBar()}<main class="d-main"><div class="d-shell d-view">${content}</div></main>${ui.supervisor ? supervisor() : ''}` }

function deskView() {
  return `<section class="d-hero"><div><div class="d-kicker"><i class="d-live-dot"></i>On duty · 08:30</div><h1 class="d-display">你离开的 8 小时里，<br><em>3 件事向前走了。</em></h1><p class="d-lede">只有 1 件需要你。其余的，总管和 Worker 已经处理好了。</p></div><div class="d-hero-side"><button type="button" class="d-ask" data-action="open-supervisor">${icon('star', 15)}问问总管</button><span class="d-away">NO NOTIFICATIONS SENT · QUIET BY DEFAULT</span></div></section>
  <article class="d-brief"><div class="d-brief-main"><div class="d-brief-top"><span class="d-signal"><i></i>NEEDS YOU · 1</span><span class="d-source-chip">${icon('pull', 13)}GitHub #12</span><span class="d-age">2 小时前 · 等你审查</span></div><h2 class="d-brief-title">修复 provider 超时的重试分类</h2><p class="d-brief-why"><strong>主机门禁已通过，PR #12 在等你审查。</strong> Worker 提交了 1 个 commit，并保留了覆盖 backoff 上限的回归测试。</p><div class="d-facts"><div class="d-fact"><span class="d-fact-label">Who asked</span><span class="d-fact-value">@yuanpusheng95-afk · 明确请求</span></div><div class="d-fact"><span class="d-fact-label">Delivered</span><span class="d-fact-value">PR #12 · +42 / −18 · 4 files</span></div><div class="d-fact"><span class="d-fact-label">Verified</span><span class="d-fact-value" data-tone="success">2 gates passed · 1 rework</span></div></div><div class="d-brief-actions"><button type="button" class="d-btn d-btn-primary" data-action="open-ticket">看看工单档案 ${icon('arrow', 15)}</button><button type="button" class="d-btn d-btn-outline" data-action="github">${icon('external', 14)}在 GitHub 审查 PR #12</button><button type="button" class="d-btn d-btn-quiet" data-action="later">稍后处理</button></div></div><aside class="d-brief-aside"><div class="d-aside-label">${icon('star', 13)}总管按语</div><p class="d-aside-quote">“改动很小，retry 分类有了回归测试。请重点看 backoff 上限——上一次人工返工，就是为了保住它。”</p><div class="d-aside-foot">基于主机回执与 1 次人工返修 · 未代你批准</div></aside></article>
  <div class="d-lower"><section><div class="d-section-head"><h2 class="d-section-title">在你离开时</h2><span class="d-section-meta">6 EVENTS · 1 STORY</span></div><div class="d-activity-list">${ACTIVITY.map(item => `<button type="button" class="d-act-row" ${item.clickable ? 'data-clickable="true" data-action="open-ticket"' : ''}><span class="d-act-time">${item.time}</span><span class="d-act-marker" data-tone="${item.tone}">${icon(item.icon, 12)}</span><span class="d-act-body"><span class="d-act-title">${esc(item.title)}</span><span class="d-act-desc" style="display:block">${esc(item.desc)}</span></span><span class="d-act-status"${item.statusTone ? ` data-tone="${item.statusTone}"` : ''}>${item.status}</span></button>`).join('')}</div></section>
  <aside><div class="d-status-card"><div class="d-status-card-title"><i class="d-live-dot"></i>值班状态</div><div class="d-status-list"><div class="d-status-row"><i class="d-status-dot"></i><div class="d-status-body"><div class="d-status-label">GitHub</div><div class="d-status-detail">正常 · 每 60 秒轮询 · 允许名单 1 人</div></div><button type="button" class="d-status-link" data-action="nav" data-view="sources">来源</button></div><div class="d-status-row"><i class="d-status-dot" data-tone="off"></i><div class="d-status-body"><div class="d-status-label">飞书</div><div class="d-status-detail">未启用 · 等待配置机器人</div></div></div><div class="d-status-row"><i class="d-status-dot"></i><div class="d-status-body"><div class="d-status-label">环境包 r2</div><div class="d-status-detail">2 个门禁 · 1 条规则 · 2 个案例</div></div><button type="button" class="d-status-link" data-action="nav" data-view="standards">标准</button></div></div><div class="d-learn-line">${icon('star', 14)}<span>1 次人工返修，已长出 1 条规则候选。 <button type="button" data-action="nav" data-view="standards">看看</button></span></div></div></aside></div>
  <div class="d-bottom-line">QUIET BY DEFAULT · ATTENTION IS THE SCARCE RESOURCE</div>`
}

function ticketView() {
  const gateRows = record => record.gates.map(gate => `<div class="d-gate-row" data-ok="${gate.ok}"><span class="d-gate-icon">${icon(gate.ok ? 'check' : 'x', 11)}</span><div><div class="d-gate-name">${esc(gate.name)} <code>${gate.id}</code></div><div class="d-gate-command">${esc(gate.command)}</div>${!gate.ok && gate.output ? `<pre class="d-gate-output">${esc(gate.output)}</pre>` : ''}</div><span class="d-gate-status">${esc(gate.meta)}</span></div>`).join('')
  const evidence = EVIDENCE.map(record => `<article class="d-evidence" data-state="${record.state}"><div class="d-evidence-head"><span class="d-evidence-badge">${icon(record.state === 'verified' ? 'check' : 'x', 12)}${record.state === 'verified' ? 'VERIFIED BY HOST' : 'READY REJECTED BY HOST'}</span><span class="d-pill" data-tone="${record.state === 'verified' ? 'ok' : 'error'}">${short(record.commit, 12)}</span><span class="d-evidence-time">${record.at}</span></div><p class="d-evidence-summary">${esc(record.summary)}</p><div class="d-gate-list">${gateRows(record)}</div></article>`).join('')
  return `<div class="d-view-head"><button type="button" class="d-back" data-action="nav" data-view="desk">${icon('arrowLeft', 14)}值班台</button><div class="d-view-eyebrow"><span>GITHUB #12</span><span>·</span><span>TICKET · ${TICKET.short}</span><span>·</span><span>POLICY ${TICKET.policy}</span></div><div class="d-title-row"><h1 class="d-h1">${esc(TICKET.title)}</h1><span class="d-pill" data-tone="wait"><i></i>等待人工审查</span></div><p class="d-sub">主机已经确认交付物满足验收门禁。现在的下一步是你：检查 PR #12 的改动并决定是否合并。</p><div class="d-meta-row"><span>${icon('pull', 12)} GitHub #12</span><span>${icon('user', 12)} ${TICKET.author} · 明确请求</span><span>${icon('shield', 12)} Mandate：${esc(TICKET.mandate)}</span><span>${icon('clock', 12)} 更新于 08:18</span></div></div>
  <div class="d-dossier-grid"><main><section class="d-section"><div class="d-section-heading"><h2>要求与授权</h2><span>SOURCE REQUEST</span></div><p class="d-quote-request">“${esc(TICKET.request)}”</p><p class="d-quote-source">来自 GitHub Issue #12 · @yuanpusheng95-afk · 由 Eval 判定为明确请求，Policy ${TICKET.policy} 允许。</p></section>
  <section class="d-section"><div class="d-section-heading"><h2>主机验收证据</h2><span>2 RECORDS · NEWEST FIRST</span></div>${evidence}<p class="d-summary-text">人工返修记录：Reviewer 要求保留 60 秒 backoff 上限。Worker 在同一个 Ticket 继续修复，新提交重新通过主机门禁后才回到你的审查队列。</p></section></main>
  <aside class="d-side-stack"><div class="d-side-block"><div class="d-side-label">Deliverable</div><a class="d-deliverable" href="#" data-action="github"><div class="d-deliverable-top">${icon('pull', 16)} PR #12</div><div class="d-deliverable-title">${esc(TICKET.pr.title)}</div><div class="d-deliverable-meta"><span class="up">+${TICKET.pr.additions}</span><span class="down">−${TICKET.pr.deletions}</span><span>${TICKET.pr.files} files</span><span>2 commits</span></div></a></div>
  <div class="d-side-block"><div class="d-side-label">Execution trail</div><div class="d-exec-list">${EXECUTION.map(row => `<div class="d-exec-row" data-tone="${row.tone}"><span class="d-exec-mark">${icon(row.icon, 10)}</span><div><div class="d-exec-title">${esc(row.title)}</div><div class="d-exec-meta">${row.time} · ${esc(row.meta)}</div></div></div>`).join('')}</div></div></aside></div>`
}

function workView() {
  const row = (iconName, tone, title, sub, side, time, active) => `<button type="button" class="d-ticket-row" data-action="open-ticket"><span class="d-act-marker" data-tone="${tone}">${icon(iconName, 12)}</span><div class="d-ticket-main"><div class="d-ticket-title">${esc(title)}</div><div class="d-ticket-sub">${esc(sub)}</div></div><div class="d-ticket-side"><span class="d-pill" data-tone="${tone === 'mint' ? 'ok' : tone === 'amber' ? 'wait' : tone === 'red' ? 'error' : 'plain'}">${side}</span><span class="d-ticket-time">${time}</span></div></button>`
  return `<div class="d-view-head"><div class="d-view-eyebrow"><span>WORK · ONE REPOSITORY</span></div><h1 class="d-h1">工作</h1><p class="d-sub">每一件被授权的工作都有一个 Ticket。这里显示的是它们此刻在等谁，而不是所有运行日志。</p></div>
  <section class="d-work-group"><div class="d-work-group-head"><span class="d-work-group-title">需要你</span><span class="d-work-group-count">1 TICKET</span></div>${row('pull', 'amber', TICKET.title, 'PR #12 已通过主机门禁，等待你的审查', '等待审查', '08:18')}</section>
  <section class="d-work-group"><div class="d-work-group-head"><span class="d-work-group-title">运行中</span><span class="d-work-group-count">1 TICKET</span></div>${row('layers', 'mint', '更新环境约束文档', 'Worker 正在独立目录中修改 docs/009-coding-environment.md', '执行中', '刚刚')}</section>
  <section class="d-work-group"><div class="d-work-group-head"><span class="d-work-group-title">安静完成</span><span class="d-work-group-count">2 TICKETS</span></div>${row('check', '', '修正 README 文案', 'PR #5 已交付；等待审查', '已完成', '昨天')}${row('check', '', '失败门禁重试', '门禁通过后已交付 PR #12', '已交付', '昨天')}</section>`
}

function sourcesView() {
  return `<div class="d-view-head"><div class="d-view-eyebrow"><span>SOURCES & POLICY</span></div><h1 class="d-h1">来源</h1><p class="d-sub">人和 agent 都不需要守着入口。允许来源上的请求会被接收、过滤或送交 Eval；只有被授权的工作才会成为 Ticket。</p></div>
  <div class="d-source-list"><div class="d-source-row"><span class="d-source-mark">${icon('pull', 16)}</span><div><div class="d-source-name">GitHub <span class="d-pill" data-tone="plain">dsh-superagent-prototype</span></div><p class="d-source-desc">仅轮询这个仓库的 Issue 与评论。明确 @ 智能体的请求交给 Eval；@yuanpusheng95-afk 在允许名单中。轮询间隔 60 秒。</p></div><span class="d-source-state"><i></i>正常 · 2 分钟前轮询</span></div>
  <div class="d-source-row"><span class="d-source-mark">${icon('chat', 16)}</span><div><div class="d-source-name">飞书 <span class="d-pill" data-tone="plain">可选来源</span></div><p class="d-source-desc">启用后只接受白名单内成员在配置群里 @ 机器人的消息；来源身份不跨平台映射。当前部署未配置飞书机器人。</p></div><span class="d-source-state" data-tone="off"><i></i>未启用</span></div></div>
  <p class="d-summary-text">这份部署的 Policy 允许 GitHub 上 @yuanpusheng95-afk 的明确请求；其他来源的触发不会进入同一张票，也不会继承这个人的身份。</p>`
}

function standardsView() {
  const approved = ui.learning === 'approved'
  return `<div class="d-view-head"><div class="d-view-eyebrow"><span>STANDARDS & LEARNING</span></div><h1 class="d-h1">标准与复盘</h1><p class="d-sub">这里不是每天的首页。它只做一件事：把值得保留的返工经验，变成下一版经过证据验证的护栏。</p></div>
  <div class="d-learn-grid"><div>${approved
    ? `<div class="d-proposal"><div class="d-proposal-top">${icon('check', 13)}已批准并发布 · r${PACK.revision + 1}</div><h2>规则已加入环境包</h2><p class="d-proposal-rationale">新的 Worker Session 将收到这条约束；旧的 Ticket 保留其接受时的授权与证据，不会被追溯改写。</p><div class="d-proposal-actions"><button type="button" class="d-btn d-btn-outline" data-action="nav" data-view="ticket">查看 Ticket 证据</button></div></div>`
    : `<div class="d-proposal"><div class="d-proposal-top">${icon('star', 13)}总管的提议 <span class="d-pill" data-tone="wait" style="margin-left:auto">等待你决定</span></div><h2>让返工经验成为长期约束</h2><p class="d-proposal-rationale">过去 24 小时有 1 次人工返修来自“修复 retry 分类时差点删掉 backoff 上限”。你可以在回放案例里看到同一条规则在返修前后的两次表现。</p><blockquote class="d-rule-quote">“行为变更修复必须保留现有的 backoff 上限，并用一个在父提交上失败的回归测试覆盖它。”</blockquote><div class="d-replay-box"><div class="d-replay-head"><span class="d-replay-title">审阅依据</span><span class="d-replay-meta">2 HUMAN CASES · 已核查</span></div><div class="d-replay-row"><span class="d-replay-icon">${icon('check', 11)}</span><span class="d-replay-name">Reviewer requested rework · 7c4de82</span><span class="d-replay-outcome"><b>REWORK</b> · 保留了上限要求</span></div><div class="d-replay-row"><span class="d-replay-icon">${icon('check', 11)}</span><span class="d-replay-name">Accepted after review · a8e57d1</span><span class="d-replay-outcome"><b>ACCEPTED</b> · 上限已恢复</span></div></div><div class="d-proposal-actions"><button type="button" class="d-btn d-btn-quiet" data-action="dismiss-proposal">暂时不要</button><button type="button" class="d-btn d-btn-primary" data-action="approve-proposal">${icon('check', 14)}批准并发布 r${PACK.revision + 1}</button></div></div>`}
  <p class="d-summary-text">规则没有确定性回放。它必须由人依据具体案例批准；门禁候选才运行在独立 worktree 中，对被拒快照必须失败、对通过快照必须通过。</p></div>
  <aside class="d-side-stack"><div><div class="d-side-label">正在保护 main · r${approved ? PACK.revision + 1 : PACK.revision}</div><div class="d-guard-list">${PACK.gates.map(g => `<div class="d-guard-row"><div><span class="d-guard-name">${g.name}</span><span class="d-guard-id">${g.id} · ${g.command}</span></div><span class="d-guard-kind">GATE</span></div>`).join('')}<div class="d-guard-row"><div><span class="d-guard-name">回归测试约束</span><span class="d-guard-id">regression-test · Worker prompt</span></div><span class="d-guard-kind">RULE</span></div>${approved ? `<div class="d-guard-row"><div><span class="d-guard-name">保留 backoff 上限</span><span class="d-guard-id">backoff-ceiling · Worker prompt</span></div><span class="d-guard-kind">RULE</span></div>` : ''}</div></div>
  <div><div class="d-side-label">最近发布</div><div class="d-version-list">${PACK.history.map(v => `<div class="d-version-row"><span class="d-version-id">r${v.revision}</span><span class="d-version-text">${v.note}</span><span class="d-version-date">${v.date}</span></div>`).join('')}</div></div></aside></div>`
}

function supervisorMessages() {
  const messages = ui.messages
  return `<section class="d-supervisor" role="dialog" aria-modal="true" aria-label="环境总管"><div class="d-sup-head"><div class="d-sup-id"><span class="d-sup-orb">${icon('star', 16)}</span><div><div class="d-sup-name">总管</div><div class="d-sup-state"><i class="d-live-dot"></i>在岗 · 可以处理请求</div></div></div><button type="button" class="d-sup-close" data-action="close-supervisor" aria-label="关闭总管">${icon('x', 15)}</button></div><div class="d-sup-body" id="d-sup-body"><div class="d-msg"><span class="d-msg-avatar">${icon('star', 13)}</span><div class="d-msg-bubble"><strong>你不在时：</strong>GitHub 收到 2 条新请求。1 条已经由 Worker 交付到 PR #12，等你审查；另 1 条被 Policy 过滤，因为发起人不在允许名单。</div></div><div class="d-sup-summary"><div class="d-sup-summary-title">值班摘要</div><div class="d-sup-summary-row"><span>需要你处理</span><b>1 件 · 审查 PR #12</b></div><div class="d-sup-summary-row"><span>自动交付</span><span>1 件</span></div><div class="d-sup-summary-row"><span>被策略过滤</span><span>1 条</span></div><div class="d-sup-summary-row"><span>运行中</span><span>0 件</span></div></div><div class="d-sup-actions"><button type="button" class="d-sup-chip" data-action="sup-ask" data-question="gate">解释这次门禁为何拒绝</button><button type="button" class="d-sup-chip" data-action="sup-ask" data-question="rule">把这个返工变成规则</button><button type="button" class="d-sup-chip" data-action="sup-ask" data-question="feishu">飞书现在为什么没消息？</button></div>${messages.map(m => `<div class="d-msg" data-role="${m.role}">${m.role === 'supervisor' ? `<span class="d-msg-avatar">${icon('star', 13)}</span>` : ''}<div class="d-msg-bubble">${m.text}</div></div>`).join('')}</div><div class="d-sup-compose"><div class="d-sup-input-wrap"><input id="d-sup-input" aria-label="跟总管说…" placeholder="跟总管说… 问状态、要解释或下指令"></div><button type="button" class="d-sup-send" data-action="send-supervisor" aria-label="发送">${icon('arrow', 15)}</button></div></section>`
}
function supervisor() { return `<div class="d-scrim" data-action="scrim">${supervisorMessages()}</div>` }
function render() {
  const view = ui.view === 'desk' ? deskView() : ui.view === 'ticket' ? ticketView() : ui.view === 'work' ? workView() : ui.view === 'sources' ? sourcesView() : standardsView()
  app.innerHTML = `<div class="d-app">${mainWrap(view)}</div>`
  const titles = { desk: 'superagent / 值班台', ticket: 'superagent / 工单档案', work: 'superagent / 工作', sources: 'superagent / 来源', standards: 'superagent / 标准与复盘' }
  const title = $('#window-title'); if (title) title.textContent = titles[ui.view]
  const body = $('#d-sup-body'); if (body) body.scrollTop = body.scrollHeight
}
function openSupervisor() { ui.supervisor = true; render() }
const canned = {
  gate: '第一次 ready 被主机拒绝：<strong>Regression suite</strong> 在 <code>9f2c1a4</code> 上退出 1，超时仍被分类为 fatal。主机没有记录 ready，Worker 留在同一个 Ticket 和 Session 继续修复；直到 <code>7c4de82</code> 两个门禁通过，才进入你的审查队列。',
  rule: '我把这次返修整理成了一条规则候选：“行为变更修复必须保留现有的 backoff 上限，并用回归测试覆盖。”它在「标准与复盘」等你批准，不会自动生效。',
  feishu: '这个部署里的飞书来源未启用。启用后它和 GitHub 一样只接受配置群里允许成员的请求，来源身份不会跨平台映射；当前只有 GitHub 的请求在进来。',
}
document.addEventListener('click', event => {
  const t = event.target.closest('[data-action]')
  if (!t) return
  const action = t.dataset.action
  if (action === 'nav') { ui.view = t.dataset.view; ui.supervisor = false; render(); return }
  if (action === 'open-ticket') { ui.view = 'ticket'; render(); return }
  if (action === 'open-supervisor') { openSupervisor(); return }
  if (action === 'close-supervisor') { ui.supervisor = false; render(); return }
  if (action === 'scrim') { if (event.target === t) { ui.supervisor = false; render() } return }
  if (action === 'sup-ask') {
    const q = t.dataset.question
    const qtext = { gate: '解释一下，这次主机门禁为什么拒绝？', rule: '把这次返工变成一条规则候选。', feishu: '飞书现在为什么没有消息？' }[q]
    ui.messages.push({ role: 'user', text: qtext }, { role: 'supervisor', text: canned[q] })
    render(); return
  }
  if (action === 'send-supervisor') {
    const input = $('#d-sup-input'); const text = input?.value.trim(); if (!text) return
    ui.messages.push({ role: 'user', text: esc(text) }, { role: 'supervisor', text: '收到。正式版本里，这句话会发给 main Session；静态原型只演示对话形态。' })
    render(); return
  }
  if (action === 'approve-proposal') { ui.learning = 'approved'; render(); toast('已批准并发布为 r3：保留 backoff 上限'); return }
  if (action === 'dismiss-proposal') { toast('已保留为候选；r2 没有改动'); return }
  if (action === 'github') { event.preventDefault(); toast('静态预览：会打开 GitHub PR #12'); return }
  if (action === 'later') { toast('已标记稍后处理；它仍然只在需要你时出现'); return }
})
document.addEventListener('keydown', event => { if (event.key === 'Escape' && ui.supervisor) { ui.supervisor = false; render() } })
document.querySelectorAll('#theme-switch button').forEach(button => button.addEventListener('click', () => {
  document.documentElement.dataset.theme = button.dataset.theme
  document.querySelectorAll('#theme-switch button').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
}))
document.querySelectorAll('#width-switch button').forEach(button => button.addEventListener('click', () => {
  $('#stage').dataset.width = button.dataset.width
  document.querySelectorAll('#width-switch button').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
}))
render()
