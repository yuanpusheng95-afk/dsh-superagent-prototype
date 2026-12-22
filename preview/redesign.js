/* Redesign study 02 — static interactive prototype. Sample data only; no network requests. */
const ICONS = {
  shield: 'M12 3l7 3v6c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6zM8.5 12.5l2.5 2.5 4.5-5',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4M12 8v4l3 2',
  layer: 'M12 3l8 4.5-8 4.5-8-4.5zM4 12l8 4.5 8-4.5M4 16.5L12 21l8-4.5',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  review: 'M9 4h6v3H9zM7 5H5v15h14V5h-2M9 13l2 2 4-4',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  inbox: 'M4 13l2.5-8h11l2.5 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01',
  terminal: 'M4 5h16v14H4zM7 9l3 3-3 3M13 15h4',
}
const icon = (name, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ICONS.check}"/></svg>`
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
const short = (value, n = 8) => value.length > n ? value.slice(0, n) : value
const fmtTime = iso => new Date(iso).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmtDay = iso => new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })
const fmtClock = iso => { const date = new Date(iso); return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}` }
const chip = (text, tone = '') => `<span class="r-chip"${tone ? ` data-tone="${tone}"` : ''}>${esc(text)}</span>`

const GATE_REGRESSION = { id: 'unit-regression', name: 'Regression suite', command: 'pnpm exec vitest run tests/coding-environment.spec.ts', timeoutSeconds: 180 }
const GATE_TYPES = { id: 'typecheck', name: 'TypeScript check', command: 'pnpm exec tsc --noEmit', timeoutSeconds: 120 }
const GATE_DOCS = { id: 'docs-links', name: 'Documentation links', command: 'pnpm run check:docs', timeoutSeconds: 90 }
const RULE_TEST = { id: 'regression-test', title: 'Bug fixes carry a failing-then-passing regression test',
  text: 'Every bug fix must include a regression test that fails on the parent commit and passes after the fix. Never delete or weaken an assertion to make a run green.' }
const RULE_RATIONALE = { id: 'reason-before-rule', title: 'Every new rule cites the cases behind it',
  text: 'A proposed engineering rule must name the recorded cases that justify it and describe which failure it prevents.' }
const TICKET = { id: 'd2800acf6ca195a92de38c861179e72d', title: 'Fix retry classification for provider timeouts', short: 'd2800acf6ca1' }

const SAMPLE = {
  pack: { revision: 2, createdAt: '2026-12-22T01:42:00Z', source: 'candidate', candidateId: 'cand-rule-01', note: 'Approved after both linked cases passed review.', rules: [RULE_TEST], gates: [GATE_REGRESSION, GATE_TYPES] },
  history: [
    { revision: 0, createdAt: '2026-12-01T02:10:00Z', source: 'baseline', rules: [], gates: [], note: 'Start from an empty pack. Ready claims without gates stay unverified.' },
    { revision: 1, createdAt: '2026-12-18T08:20:00Z', source: 'candidate', candidateId: 'cand-gate-01', rules: [], gates: [GATE_REGRESSION, GATE_TYPES],
      note: 'Replayed against three cases; approved by operator.', candidateTitle: 'Add executable host checks' },
    { revision: 2, createdAt: '2026-12-22T01:42:00Z', source: 'candidate', candidateId: 'cand-rule-01', rules: [RULE_TEST], gates: [GATE_REGRESSION, GATE_TYPES],
      note: 'Agreed team constraint after one human-requested rework.', candidateTitle: 'Require regression tests for fixes' },
  ],
  cases: [
    { id: 'case-reject-01', ticket: TICKET, kind: 'gate_rejected', at: '2026-12-18T06:44:10Z', commit: '9f2c1a4e2b6d8c7a1bc0e5d6f7a8b9c0d1e2f3a4',
      title: 'Ready rejected by host', summary: 'Regression suite exited 1: expected provider timeout to be classified as retryable. Ready was not recorded; the Worker continued in the same Session.',
      tags: ['acceptance', 'unit-regression'] },
    { id: 'case-verify-01', ticket: TICKET, kind: 'gate_verified', at: '2026-12-18T07:02:55Z', commit: '7c4de82f6b3c1a90d2e4f8c7b6a5c4d3e2f1a0b9',
      title: 'Verified by host', summary: '2 gates passed on a clean committed worktree. PR #12 became ready for human review.', tags: ['acceptance', 'unit-regression', 'typecheck'] },
    { id: 'case-rework-01', ticket: TICKET, kind: 'human_rework', at: '2026-12-18T09:16:00Z', commit: '7c4de82f6b3c1a90d2e4f8c7b6a5c4d3e2f1a0b9',
      title: 'Reviewer requested rework', summary: 'Keep the 60 s backoff ceiling after the fix; the first version removed the cap.', reason: 'Behavioural regression not covered by the approved gates.', tags: ['review', 'rework'] },
    { id: 'case-accept-01', ticket: TICKET, kind: 'human_accepted', at: '2026-12-18T11:05:00Z', commit: 'a8e57d1b9c2f4e6d8a0b3c5d7e9f1a2b4c6d8e0f',
      title: 'Accepted after review', summary: 'Reviewer approved the scoped change after the backoff ceiling was restored; merged without further edits.', tags: ['review', 'accepted'] },
  ],
  candidates: [
    { id: 'cand-doclinks', createdAt: '2026-12-22T02:15:00Z', title: 'Require documentation links to resolve', typeLabel: 'GATE',
      rationale: 'Two recent docs PRs shipped broken internal links. The pre-fix snapshot fails this command; the verified snapshot passes it.',
      proposal: { kind: 'gate', gate: GATE_DOCS }, caseIds: ['case-reject-01', 'case-verify-01', 'case-rework-01'], status: 'replay_passed',
      replay: { status: 'passed', summary: '3/3 receipts matched expected outcomes.', results: [
        { caseId: 'case-reject-01', title: 'Ready rejected by host', commit: '9f2c1a4e', expected: 'fail', actual: 'fail', ok: true },
        { caseId: 'case-verify-01', title: 'Verified by host', commit: '7c4de82f', expected: 'pass', actual: 'pass', ok: true },
        { caseId: 'case-rework-01', title: 'Reviewer requested rework', commit: '7c4de82f', expected: 'fail', actual: 'fail', ok: true },
      ] } },
    { id: 'cand-lint', createdAt: '2026-12-22T02:05:00Z', title: 'Require repository-wide lint gate', typeLabel: 'GATE',
      rationale: 'Try a repository-wide lint check against the linked snapshots to see whether it catches the same class of mistake.',
      proposal: { kind: 'gate', gate: { id: 'lint-all', name: 'Repository lint', command: 'pnpm run lint -- --max-warnings 0', timeoutSeconds: 120 } },
      caseIds: ['case-reject-01', 'case-verify-01', 'case-rework-01'], status: 'replay_failed',
      replay: { status: 'failed', summary: '2/3 receipts matched; 1 did not.', results: [
        { caseId: 'case-reject-01', title: 'Ready rejected by host', commit: '9f2c1a4e', expected: 'fail', actual: 'pass', ok: false, detail: 'Gate exited 0; expected the rejected snapshot to fail.' },
        { caseId: 'case-verify-01', title: 'Verified by host', commit: '7c4de82f', expected: 'pass', actual: 'pass', ok: true },
        { caseId: 'case-rework-01', title: 'Reviewer requested rework', commit: '7c4de82f', expected: 'fail', actual: 'fail', ok: true },
      ] } },
    { id: 'cand-rule', createdAt: '2026-12-22T02:20:00Z', title: 'Require evidence before adding a rule', typeLabel: 'RULE',
      rationale: 'Several proposals were “quality improvements” without cited failures. Tie every new constraint to recorded cases.',
      proposal: { kind: 'rule', rule: RULE_RATIONALE }, caseIds: ['case-rework-01', 'case-accept-01'], status: 'proposed',
      replay: { status: 'manual', summary: 'Rules have no deterministic replay; a person must review the cited cases.', results: [] } },
    { id: 'cand-e2e', createdAt: '2026-12-22T02:31:00Z', title: 'Add smoke gate for worker launch', typeLabel: 'GATE',
      rationale: 'A Worker should prove the smoke journey still works after retry changes. Run the proposed command against the recorded snapshots before deciding.',
      proposal: { kind: 'gate', gate: { id: 'e2e-smoke', name: 'Worker smoke journey', command: 'pnpm exec playwright test tests/retry-smoke.spec.ts', timeoutSeconds: 240 } },
      caseIds: ['case-reject-01', 'case-verify-01'], status: 'proposed', replay: { status: 'not_run', summary: 'Replay has not run.', results: [] } },
  ],
}
const ui = {
  tab: 'guardrails', selected: 'cand-doclinks', drawer: false, drawerKind: 'gate', caseFilter: 'all', previewTheme: 'light', width: 'wide',
  pack: structuredClone(SAMPLE.pack), history: structuredClone(SAMPLE.history), cases: structuredClone(SAMPLE.cases), candidates: structuredClone(SAMPLE.candidates),
}
const $ = selector => document.querySelector(selector)
const app = $('#app')
const drawerRoot = $('#drawer-root')
const toastTimer = { value: undefined }
const pending = () => ui.candidates.filter(item => item.status !== 'approved' && item.status !== 'rejected')
const selectedCandidate = () => pending().find(item => item.id === ui.selected) ?? pending()[0]

function toast(text) {
  const el = $('#toast')
  clearTimeout(toastTimer.value)
  el.textContent = text
  el.hidden = false
  el.style.animation = 'none'
  void el.offsetWidth
  el.style.animation = ''
  toastTimer.value = setTimeout(() => { el.hidden = true }, 3000)
}

function rail() {
  return `<aside class="r-rail" aria-label="Superagent 导航">
    <div class="r-brand"><span class="r-brand-mark">${icon('layer', 16)}</span><span>Superagent</span></div>
    <div><div class="r-nav-label">Workspace</div><nav class="r-nav" aria-label="工作区">
      <button type="button">${icon('search', 15)}概览</button>
      <button type="button">${icon('inbox', 15)}工作<span class="r-nav-dot" aria-hidden="true"></span></button>
      <button type="button" aria-current="page">${icon('shield', 15)}环境</button>
      <button type="button">${icon('book', 15)}案例簿</button>
    </nav></div>
    <div><div class="r-nav-label">System</div><nav class="r-nav" aria-label="系统">
      <button type="button">${icon('history', 15)}版本与回滚</button>
      <button type="button">${icon('settings', 15)}设置</button>
    </nav></div>
    <div class="r-rail-space"></div>
    <div class="r-workspace"><span class="r-workspace-label">Repository</span><span class="r-workspace-name">yuanpusheng95-afk / dsh-superagent-prototype</span><span class="r-workspace-meta"><i></i>main · local agent</span></div>
  </aside>`
}
function tabs() {
  const items = [
    { id: 'guardrails', label: '护栏', count: ui.pack.gates.length + ui.pack.rules.length },
    { id: 'review', label: '待审', count: pending().length, attention: pending().length > 0 },
    { id: 'cases', label: '案例簿', count: ui.cases.length },
    { id: 'releases', label: '版本', count: ui.history.length },
  ]
  return `<div class="r-subnav"><div class="r-tabs" role="tablist" aria-label="环境工程">${items.map(item =>
    `<button type="button" role="tab" class="r-tab" aria-selected="${ui.tab === item.id}" aria-label="${item.label}" data-action="tab" data-tab="${item.id}">${item.label}<span class="r-tab-count"${item.attention ? ' data-attention="true"' : ''}>${item.count}</span></button>`).join('')}</div><span class="r-subnav-status"><i class="r-live-dot"></i>ACTIVE r${ui.pack.revision} · ENFORCED BY HOST</span></div>`
}
function pageHead() {
  return `<header class="r-pagehead"><div><div class="r-eyebrow">ENVIRONMENT <span>·</span> MAIN</div><h2 class="r-title">环境工程</h2><p class="r-sub">Worker 不能自说 <code>ready</code>：只有主机在干净提交上跑完全部门禁，工作才会交到人手里。让每次返工成为下一版可验证的护栏。</p></div><div class="r-head-actions"><button type="button" class="r-btn r-btn-quiet" data-action="go-releases">${icon('history', 15)}版本与回滚</button><button type="button" class="r-btn r-btn-primary" data-action="open-drawer">${icon('plus', 15)}提出变更</button></div></header>`
}

function guardrailsView() {
  const gateRows = ui.pack.gates.map((gate, index) => `<div class="r-ledger-row"><span class="r-index">${String(index + 1).padStart(2, '0')}</span><div class="r-row-body"><div class="r-row-line"><span class="r-row-name">${esc(gate.name)}</span><span class="r-row-id">${esc(gate.id)}</span></div><pre class="r-command"><span aria-hidden="true">$ </span>${esc(gate.command)}</pre></div><span class="r-row-status"><i class="r-live-dot"></i>${gate.timeoutSeconds}s · host-run</span></div>`).join('')
  const ruleRows = ui.pack.rules.map((rule, index) => `<div class="r-ledger-row"><span class="r-index">${String(index + 1).padStart(2, '0')}</span><div class="r-row-body"><div class="r-row-line"><span class="r-row-name">${esc(rule.title)}</span><span class="r-row-id">${esc(rule.id)}</span></div><p class="r-rule-text">${esc(rule.text)}</p></div><span class="r-row-status" data-tone="muted">injected at start</span></div>`).join('')
  return `<div class="r-sec-head"><div><h3 class="r-sec-title">Executable checks</h3><p class="r-sec-hint">Worker 调用 <code>orchestrator_report ready</code> 时，主机在干净、已提交的目录里按顺序运行。</p></div><span class="r-sec-mark">${ui.pack.gates.length} GATES</span></div><div class="r-ledger">${gateRows}</div>
  <div class="r-sec-head"><div><h3 class="r-sec-title">Approved constraints</h3><p class="r-sec-hint">经人批准的工程约束进入新的 Worker Session；它们约束做法，但不扩大授权范围。</p></div><span class="r-sec-mark">${ui.pack.rules.length} RULES</span></div><div class="r-ledger">${ruleRows}</div>`
}

function queueList() {
  const list = pending()
  if (!list.length) return `<div class="r-empty"><span class="r-empty-mark">${icon('check', 15)}</span><div><strong>All clear.</strong>没有待审的环境候选。</div></div>`
  return `<div class="r-q-list">${list.map(item => {
    const label = { not_run: '待回放', passed: '回放通过', failed: '回放未通过', manual: '待人工审阅' }[item.replay.status]
    const tone = item.replay.status === 'passed' ? 'success' : item.replay.status === 'failed' ? 'danger' : item.replay.status === 'manual' ? 'info' : ''
    return `<button type="button" class="r-q-item" aria-selected="${item.id === selectedCandidate()?.id}" data-action="select-candidate" data-id="${item.id}"><span class="r-q-type">${item.typeLabel} · ${item.replay.status === 'manual' ? 'MANUAL REVIEW' : item.replay.status === 'not_run' ? 'NEEDS REPLAY' : item.replay.status.toUpperCase()}</span><span class="r-q-title">${esc(item.title)}</span><span class="r-q-meta"><span><i class="r-q-dot"${tone ? ` data-tone="${tone}"` : ''}></i>${label}</span><span>关联 ${item.caseIds.length} 个案例</span><span>${fmtTime(item.createdAt)}</span></span></button>`
  }).join('')}</div>`
}
function receiptsTable(item) {
  const r = item.replay
  if (r.status === 'not_run') return `<div class="r-receipts"><div class="r-receipts-head"><span class="r-receipts-title">Replay receipts</span><span class="r-receipts-summary">NOT RUN</span></div><p class="r-rule-text">尚未回放。回放会在独立的临时 worktree 中重跑所选案例的精确 commit；被拒的快照必须失败，通过的快照必须通过。</p></div>`
  if (r.status === 'manual') return `<div class="r-receipts"><div class="r-receipts-head"><span class="r-receipts-title">Review evidence</span><span class="r-receipts-summary">${item.caseIds.length} LINKED CASES</span></div><p class="r-rule-text">${esc(r.summary)}</p></div>`
  const results = r.results || []
  const passed = results.filter(x => x.ok).length
  return `<div class="r-receipts"><div class="r-receipts-head"><span class="r-receipts-title">Replay receipts</span><span class="r-receipts-summary">${passed}/${results.length} MATCHED</span></div><div class="r-receipt-head"><span></span><span>Case snapshot</span><span>Expected</span><span>Observed</span></div>${results.map(result => `<div class="r-receipt-row" data-ok="${result.ok}"><span class="r-receipt-icon">${icon(result.ok ? 'check' : 'x', 12)}</span><span class="r-receipt-body"><span class="r-receipt-name">${esc(result.title)} <span class="r-receipts-summary">· ${esc(result.commit)}</span></span>${!result.ok && result.detail ? `<span class="r-receipt-detail">${esc(result.detail)}</span>` : ''}</span><span class="r-outcome r-expected" data-value="${result.expected}">${result.expected === 'pass' ? 'PASS' : 'FAIL'}</span><span class="r-outcome r-observed" data-value="${result.actual}">${result.actual === 'pass' ? 'PASS' : result.actual === 'fail' ? 'FAIL' : 'N/A'}</span></div>`).join('')}</div>`
}
function detailActions(item) {
  if (item.replay.status === 'not_run') return `<button type="button" class="r-btn r-btn-outline" data-action="reject" data-id="${item.id}">拒绝</button><button type="button" class="r-btn r-btn-primary" data-action="replay" data-id="${item.id}">${icon('refresh', 15)}开始回放</button>`
  if (item.replay.status === 'failed') return `<span class="r-detail-note">回放未通过，不能批准这个候选。</span><button type="button" class="r-btn r-btn-quiet" data-action="reject" data-id="${item.id}">拒绝</button><button type="button" class="r-btn r-btn-outline" data-action="replay" data-id="${item.id}">${icon('refresh', 15)}重新回放</button>`
  const manual = item.proposal.kind === 'rule'
  return `<span class="r-detail-note">${manual ? '规则无确定性回放。人工审阅后批准。' : '批准后发布为新的不可变版本，并立即用于新 Worker。'}</span><button type="button" class="r-btn r-btn-danger" data-action="reject" data-id="${item.id}">拒绝</button><button type="button" class="r-btn r-btn-primary" data-action="approve" data-id="${item.id}">${icon('check', 15)}批准并发布 r${ui.pack.revision + 1}</button>`
}
function reviewDetail() {
  const item = selectedCandidate()
  if (!item) return `<div class="r-q-detail"><div class="r-empty"><span class="r-empty-mark">${icon('check', 15)}</span><div><strong>Review queue is empty.</strong>下一个候选会出现在这里。</div></div></div>`
  const replay = { not_run: ['待回放', ''], passed: ['回放通过', 'success'], failed: ['回放未通过', 'warn'], manual: ['待人工审阅', 'info'] }[item.replay.status]
  const proposal = item.proposal.kind === 'rule'
    ? `<div class="r-proposal"><span class="r-proposal-label">Proposed rule</span><blockquote class="r-proposal-quote">${esc(item.proposal.rule.text)}</blockquote></div>`
    : `<div class="r-proposal"><span class="r-proposal-label">Proposed host gate · ${item.proposal.gate.timeoutSeconds}s</span><pre class="r-proposal-code">${esc(item.proposal.gate.command)}</pre></div>`
  return `<div class="r-q-detail"><div class="r-detail-head"><div><h3 class="r-detail-title">${esc(item.title)}</h3><div class="r-detail-meta">${chip(replay[0], replay[1])}${chip(item.proposal.kind === 'rule' ? 'RULE' : 'GATE', 'mono')}${chip(item.caseIds.length + ' linked cases', 'mono')}${chip('candidate ' + item.id, 'mono')}</div></div></div><p class="r-rationale">${esc(item.rationale)}</p>${proposal}${receiptsTable(item)}<div class="r-detail-actions">${detailActions(item)}</div></div>`
}
function reviewView() {
  return `<div class="r-queue">${queueList()}${reviewDetail()}</div>`
}

function casebookView() {
  const allowed = { all: null, gates: ['gate_rejected', 'gate_verified'], human: ['human_rework', 'human_accepted'] }[ui.caseFilter]
  const list = ui.cases.filter(item => !allowed || allowed.includes(item.kind))
  const kindMeta = {
    gate_rejected: { tone: 'danger', icon: 'x', label: 'Gate rejected' },
    gate_verified: { tone: 'success', icon: 'check', label: 'Gate verified' },
    human_rework: { tone: 'warn', icon: 'review', label: 'Human rework' },
    human_accepted: { tone: 'success', icon: 'check', label: 'Human accepted' },
  }
  return `<div class="r-sec-head"><div><h3 class="r-sec-title">Casebook <span class="r-sec-mark">· 同一工单的完整证据链</span></h3><p class="r-sec-hint">每次门禁与人工决定都保留精确 commit；这些就是以后回放候选约束的样例集。</p></div><div class="r-filters" role="group" aria-label="案例筛选"><button class="r-filter" type="button" aria-pressed="${ui.caseFilter === 'all'}" data-action="case-filter" data-filter="all">全部 ${ui.cases.length}</button><button class="r-filter" type="button" aria-pressed="${ui.caseFilter === 'gates'}" data-action="case-filter" data-filter="gates">门禁</button><button class="r-filter" type="button" aria-pressed="${ui.caseFilter === 'human'}" data-action="case-filter" data-filter="human">人工</button></div></div>
  <div class="r-case-group"><div class="r-case-head"><h3 class="r-case-head-title">${esc(TICKET.title)}</h3><span class="r-case-head-meta">${short(TICKET.id, 12)} · ${list.length} EVENTS</span></div>
  <ol class="r-timeline">${list.map(item => { const meta = kindMeta[item.kind]; return `<li class="r-event"><span class="r-event-time">${fmtClock(item.at)}</span><span class="r-event-marker" data-tone="${meta.tone}">${icon(meta.icon, 12)}</span><div class="r-event-body"><div class="r-event-title">${esc(item.title)}</div><p class="r-event-summary">${esc(item.summary)}</p><div class="r-event-meta">${chip(meta.label, meta.tone)}<span>${short(item.commit, 10)}</span>${item.reason ? `<span>${esc(item.reason)}</span>` : ''}${item.tags.map(tag => `<span>#${esc(tag)}</span>`).join('')}</div></div></li>` }).join('')}</ol></div>`
}

function releasesView() {
  const sourceLabel = { baseline: 'Baseline', candidate: 'Candidate approved', rollback: 'Rollback' }
  return `<div class="r-sec-head"><div><h3 class="r-sec-title">Releases</h3><p class="r-sec-hint">批准与回滚都向前发布新版本；旧版本从不被改写。</p></div><span class="r-sec-mark">IMMUTABLE HISTORY</span></div>
  <div class="r-release-list">${ui.history.slice().reverse().map(rev => { const active = rev.revision === ui.pack.revision; return `<div class="r-release-row"${active ? ' data-active="true"' : ''}><div class="r-release-id">r${rev.revision}</div><div class="r-release-body"><div class="r-release-line"><span class="r-release-title">${sourceLabel[rev.source]}</span>${active ? chip('ACTIVE', 'info') : ''}${rev.candidateId ? chip('candidate ' + rev.candidateId, 'mono') : ''}</div><div class="r-release-meta"><span>${fmtDay(rev.createdAt)}</span><span>${rev.gates.length} gates</span><span>${rev.rules.length} rules</span></div>${rev.note ? `<p class="r-release-note">${esc(rev.note)}</p>` : ''}<div class="r-release-items">${rev.rules.map(r => chip(r.title)).join('')}${rev.gates.map(g => chip(g.name)).join('')}</div></div><div class="r-release-action">${active ? '' : `<button type="button" class="r-btn r-btn-outline r-btn-sm" data-action="rollback" data-revision="${rev.revision}">回滚到此版本</button>`}</div></div>` }).join('')}</div>`
}

function drawer() {
  if (!ui.drawer) { drawerRoot.innerHTML = ''; return }
  const rule = ui.drawerKind === 'rule'
  const kinds = `<div class="r-kind-toggle" role="group" aria-label="候选类型"><button type="button" aria-selected="${rule}" data-action="drawer-kind" data-kind="rule">规则</button><button type="button" aria-selected="${!rule}" data-action="drawer-kind" data-kind="gate">可执行门禁</button></div>`
  const extra = rule
    ? `<div class="r-field"><label class="r-field-label" for="r-rule-text">规则正文 <span class="r-field-note">what must always hold</span></label><textarea class="r-textarea" id="r-rule-text" rows="4" placeholder="每个修复都必须带一个在父提交上失败、修复后通过的回归测试。"></textarea></div>`
    : `<div class="r-form-grid"><div class="r-field"><label class="r-field-label" for="r-command">命令 <span class="r-field-note">run with sh -c</span></label><textarea class="r-textarea r-mono" id="r-command" rows="3" placeholder="pnpm exec tsc --noEmit"></textarea></div><div class="r-field"><label class="r-field-label" for="r-timeout">超时 / 秒</label><input class="r-input" id="r-timeout" type="number" value="120"></div></div>`
  const picks = ui.cases.slice(0, 3).map((item, i) => `<label class="r-pick"><input type="checkbox" name="r-case" value="${item.id}" ${i < 2 ? 'checked' : ''}><span class="r-pick-copy"><span class="r-pick-title">${esc(item.title)}</span><span class="r-pick-meta">${item.kind.replace('_', ' ').toUpperCase()} · ${short(item.commit, 8)}</span></span></label>`).join('')
  drawerRoot.innerHTML = `<div class="r-scrim" data-action="close-drawer"><section class="r-drawer" role="dialog" aria-modal="true" aria-labelledby="r-drawer-title" onclick="event.stopPropagation()"><div class="r-drawer-head"><div><div class="r-drawer-kicker">NEW PROPOSAL</div><h2 class="r-drawer-title" id="r-drawer-title">提出一条可验证的改进</h2><p class="r-drawer-sub">先写清要防止的失败，再把它变成一条可执行门禁或一条 Worker 约束。批准前不会生效。</p></div><button type="button" class="r-detail-close" data-action="close-drawer" aria-label="关闭">${icon('x', 16)}</button></div><div class="r-drawer-body"><div class="r-field"><span class="r-field-label">类型</span>${kinds}</div><div class="r-field"><label class="r-field-label" for="r-title">标题</label><input class="r-input" id="r-title" placeholder="例如：门禁失败必须在原工单继续修复"></div><div class="r-form-grid"><div class="r-field"><label class="r-field-label" for="r-name">名称</label><input class="r-input" id="r-name" placeholder="给团队看的短名称"></div><div class="r-field"><label class="r-field-label" for="r-id">ID</label><input class="r-input r-mono" id="r-id" placeholder="regression-test"></div></div>${extra}<div class="r-field"><label class="r-field-label" for="r-rationale">依据 <span class="r-field-note">cite cases, not taste</span></label><textarea class="r-textarea" id="r-rationale" rows="2" placeholder="这条提案从哪些真实返工得出？它要阻止哪类失误？"></textarea></div><div class="r-field"><span class="r-field-label">相关案例 <span class="r-field-note">used by deterministic replay</span></span><div class="r-picker">${picks}</div></div></div><div class="r-drawer-foot"><button type="button" class="r-btn r-btn-quiet" data-action="close-drawer">取消</button><button type="button" class="r-btn r-btn-primary" data-action="submit-drawer">${icon('arrow', 15)}提交候选</button></div></section></div>`
}
function render() {
  const content = ui.tab === 'guardrails' ? guardrailsView() : ui.tab === 'review' ? reviewView() : ui.tab === 'cases' ? casebookView() : releasesView()
  app.innerHTML = `<div class="r-app">${rail()}<main class="r-main">${pageHead()}${tabs()}<section class="r-view" role="tabpanel">${content}</section></main></div>`
  drawer()
}

function approve(id) {
  const item = pending().find(c => c.id === id)
  if (!item) return
  const revision = ui.pack.revision + 1
  const now = new Date().toISOString()
  ui.pack = { ...ui.pack, revision, createdAt: now, source: 'candidate', parentRevision: ui.pack.revision, candidateId: item.id,
    note: item.proposal.kind === 'rule' ? 'Approved after human review.' : 'Replay receipts matched expected outcomes; approved by operator.',
    rules: item.proposal.kind === 'rule' ? [...ui.pack.rules, item.proposal.rule] : ui.pack.rules,
    gates: item.proposal.kind === 'gate' ? [...ui.pack.gates, item.proposal.gate] : ui.pack.gates }
  ui.history.push({ revision, createdAt: now, source: 'candidate', candidateId: item.id, rules: [...ui.pack.rules], gates: [...ui.pack.gates],
    note: ui.pack.note, candidateTitle: item.title })
  item.status = 'approved'; item.appliedRevision = revision; item.decision = { action: 'approved', by: 'operator', at: now, note: item.replay.summary }
  ui.selected = pending()[0]?.id ?? ''
  render(); toast(`已批准并发布 r${revision} · ${item.title}`)
}
function replay(id) {
  const item = pending().find(c => c.id === id)
  if (!item || item.proposal.kind === 'rule') return
  if (item.id === 'cand-lint') { toast('回放仍未通过：被拒绝的快照没有被该门禁捕获'); return }
  item.status = 'replay_passed'
  item.replay = { status: 'passed', summary: '2/2 receipts matched expected outcomes.', results: [
    { caseId: 'case-reject-01', title: 'Ready rejected by host', commit: '9f2c1a4e', expected: 'fail', actual: 'fail', ok: true },
    { caseId: 'case-verify-01', title: 'Verified by host', commit: '7c4de82f', expected: 'pass', actual: 'pass', ok: true },
  ] }
  render(); toast('回放通过：2/2 个案例符合预期')
}
function submitDrawer() {
  const title = $('#r-title')?.value.trim() || ''
  const name = $('#r-name')?.value.trim() || ''
  const id = $('#r-id')?.value.trim() || ''
  const rationale = $('#r-rationale')?.value.trim() || ''
  if (!title || !name || !id || !rationale) { toast('请先填写标题、名称、ID 和依据（示例表单）'); return }
  const selectedCases = [...document.querySelectorAll('input[name="r-case"]:checked')].map(el => el.value)
  const now = new Date().toISOString()
  const proposal = ui.drawerKind === 'rule'
    ? { kind: 'rule', rule: { id, title: name, text: $('#r-rule-text')?.value.trim() || rationale, enabled: true } }
    : { kind: 'gate', gate: { id, name, command: $('#r-command')?.value.trim() || 'pnpm test', timeoutSeconds: Math.max(1, Number($('#r-timeout')?.value) || 120) } }
  const candidate = { id: `cand-${Date.now().toString(36)}`, createdAt: now, title, rationale, proposal, caseIds: selectedCases, status: 'proposed',
    typeLabel: ui.drawerKind === 'rule' ? 'RULE' : 'GATE', replay: { status: ui.drawerKind === 'rule' ? 'manual' : 'not_run',
      summary: ui.drawerKind === 'rule' ? 'Rules have no deterministic replay; a person must review the cited cases.' : 'Replay has not run.', results: [] } }
  ui.candidates.unshift(candidate)
  ui.drawer = false; ui.tab = 'review'; ui.selected = candidate.id
  render(); toast('候选已提交，等待回放与人工决定')
}

document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]')
  if (!target) return
  const action = target.dataset.action
  if (action === 'tab') { ui.tab = target.dataset.tab; render(); return }
  if (action === 'go-releases') { ui.tab = 'releases'; render(); return }
  if (action === 'open-drawer') { ui.drawer = true; ui.drawerKind = 'gate'; render(); return }
  if (action === 'close-drawer') { if (target.classList.contains('r-scrim') && event.target !== target) return; ui.drawer = false; render(); return }
  if (action === 'drawer-kind') { ui.drawerKind = target.dataset.kind; render(); return }
  if (action === 'submit-drawer') { submitDrawer(); return }
  if (action === 'select-candidate') { ui.selected = target.dataset.id; render(); return }
  if (action === 'replay') { replay(target.dataset.id); return }
  if (action === 'approve') { approve(target.dataset.id); return }
  if (action === 'reject') {
    const item = pending().find(c => c.id === target.dataset.id)
    if (item) { item.status = 'rejected'; item.decision = { action: 'rejected', by: 'operator', at: new Date().toISOString(), note: 'Rejected in preview.' }; ui.selected = pending()[0]?.id ?? ''; render(); toast('已拒绝候选，环境包保持不变') }
    return
  }
  if (action === 'case-filter') { ui.caseFilter = target.dataset.filter; render(); return }
  if (action === 'rollback') { toast(`预览：将复制 r${target.dataset.revision} 并发布为新的生效版本`); return }
})
document.addEventListener('keydown', event => { if (event.key === 'Escape' && ui.drawer) { ui.drawer = false; render() } })
document.querySelectorAll('#theme-switch button').forEach(button => button.addEventListener('click', () => {
  document.documentElement.dataset.theme = button.dataset.theme
  document.querySelectorAll('#theme-switch button').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
}))
document.querySelectorAll('#width-switch button').forEach(button => button.addEventListener('click', () => {
  $('#stage').dataset.width = button.dataset.width
  document.querySelectorAll('#width-switch button').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
}))
render()
