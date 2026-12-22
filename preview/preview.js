/* Interactive, static design preview. All data below is sample data; no network requests are made. */
const ICONS = {
  shield: 'M12 3l7 3v6c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6zM12 3v18M8.5 12.5l2.5 2.5 4.5-5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  decision: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5',
  blocked: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  review: 'M9 4h6v3H9zM7 5H5v15h14V5h-2M9 13l2 2 4-4',
  inbox: 'M4 13l2.5-8h11l2.5 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4M12 8v4l3 2',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  hash: 'M10 4L8 20M16 4l-2 16M5 9h15M4 15h15',
  pull: 'M7 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 8v8M7 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM17 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM17 16V9a2 2 0 0 0-2-2h-4M13 5l-2 2 2 2',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01',
}
const icon = (name, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ICONS.hash}"/></svg>`
const esc = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
const short = (value, n = 12) => value.length > n ? value.slice(0, n) : value
const when = iso => new Date(iso).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const tag = (text, tone = 'neutral') => `<span class="dt-tag" data-tone="${tone}">${esc(text)}</span>`

const GATE_A = { id: 'unit-regression', name: 'Regression suite', command: 'pnpm exec vitest run tests/coding-environment.spec.ts', timeoutSeconds: 180 }
const GATE_B = { id: 'typecheck', name: 'TypeScript check', command: 'pnpm exec tsc --noEmit', timeoutSeconds: 120 }
const GATE_C = { id: 'lint-all', name: 'Repository lint', command: 'pnpm run lint -- --max-warnings 0', timeoutSeconds: 120 }
const RULE_A = { id: 'regression-test', title: 'Bug fixes carry a failing-then-passing regression test', enabled: true,
  text: 'Every bug fix must include a regression test that fails on the parent commit and passes after the fix. Never delete or weaken an assertion to make a run green.' }
const RULE_B = { id: 'reason-before-rule', title: 'Every new rule cites the cases behind it', enabled: true,
  text: 'A proposed engineering rule must name the recorded cases that justify it and describe which failure it prevents.' }

const BASE_PACK = { revision: 2, createdAt: '2026-12-22T01:42:00Z', source: 'candidate', parentRevision: 1, candidateId: 'cand-rule-01',
  note: 'Approved after both linked cases passed deterministic replay.', rules: [RULE_A], gates: [GATE_A] }
const HISTORY = [
  { revision: 0, createdAt: '2026-12-01T02:10:00Z', source: 'baseline', rules: [], gates: [] },
  { revision: 1, createdAt: '2026-12-18T08:20:00Z', source: 'candidate', parentRevision: 0, candidateId: 'cand-gate-01',
    note: 'Replayed against 3/3 cases; approved by operator.', rules: [], gates: [GATE_A] },
  { revision: 2, createdAt: '2026-12-22T01:42:00Z', source: 'candidate', parentRevision: 1, candidateId: 'cand-rule-01',
    note: 'Approved after both linked cases passed deterministic replay.', rules: [RULE_A], gates: [GATE_A] },
]
const CASES = [
  { id: 'case-reject-01', kind: 'gate_rejected', title: 'Ready rejected: retry classification', createdAt: '2026-12-18T06:44:10Z',
    summary: 'Gate “Regression suite” exited 1: timeout should be classified as retryable. Ready was not recorded; Worker continued in the same Session.',
    ticketId: 'd2800acf6ca195a92de38c861179e72d', snapshot: { commit: '9f2c1a4e2b6d8c7a1bc0e5d6f7a8b9c0d1e2f3a4' },
    reason: 'gates-failed', tags: ['acceptance', 'rejected', 'unit-regression'] },
  { id: 'case-verify-01', kind: 'gate_verified', title: 'Verified: retry classification', createdAt: '2026-12-18T07:02:55Z',
    summary: 'Verified by the host at commit 7c4de82: 1 acceptance gate passed. PR #12 is ready for human review.',
    ticketId: 'd2800acf6ca195a92de38c861179e72d', snapshot: { commit: '7c4de82f6b3c1a90d2e4f8c7b6a5c4d3e2f1a0b9' },
    tags: ['acceptance', 'verified', 'unit-regression'] },
  { id: 'case-rework-01', kind: 'human_rework', title: 'Reviewer: preserve backoff ceiling', createdAt: '2026-12-18T09:16:00Z',
    summary: 'Reviewer asked to keep the 60 s backoff ceiling after the retry fix; the first version removed the cap.',
    reason: 'Behavioural regression not covered by the approved gate', ticketId: 'd2800acf6ca195a92de38c861179e72d',
    snapshot: { commit: '7c4de82f6b3c1a90d2e4f8c7b6a5c4d3e2f1a0b9' }, tags: ['review', 'rework'] },
  { id: 'case-accept-01', kind: 'human_accepted', title: 'Accepted after review', createdAt: '2026-12-18T11:05:00Z',
    summary: 'Reviewer approved the scoped change after the backoff ceiling was restored; merged without further edits.',
    ticketId: 'd2800acf6ca195a92de38c861179e72d', snapshot: { commit: 'a8e57d1b9c2f4e6d8a0b3c5d7e9f1a2b4c6d8e0f' }, tags: ['review', 'accepted'] },
]
function sampleReplay(candidate) {
  if (candidate.replay.status === 'not_run') return candidate.replay
  if (candidate.proposal.kind === 'rule') return candidate.replay
  return { status: candidate.replay.status, summary: candidate.replay.summary, results: CASES.slice(0, 3).map((item, i) => {
    const expected = item.kind === 'gate_rejected' || item.kind === 'human_rework' ? 'fail' : 'pass'
    const ok = candidate.previewReplayFailIndex !== undefined ? i !== candidate.previewReplayFailIndex : true
    return { caseId: item.id, title: item.title, expected, actual: ok ? expected : expected === 'fail' ? 'pass' : 'fail', ok,
      detail: ok ? '' : 'Gate exited 0; expected the rejected snapshot to fail.', exitCode: ok ? expected === 'pass' ? 0 : 1 : 0 }
  }) }
}

const CANDIDATES = [
  { id: 'cand-typecheck', createdAt: '2026-12-22T02:15:00Z', title: 'Add closure typecheck gate', rationale: 'The retry regression was caught by tests, but a generic deletion in the runner was only caught during review. Replay shows this gate fails the pre-fix snapshot.',
    proposal: { kind: 'gate', gate: GATE_B }, caseIds: ['case-reject-01', 'case-verify-01', 'case-rework-01'], status: 'proposed',
    replay: { status: 'not_run', summary: 'Replay has not run.', results: [] } },
  { id: 'cand-rule-02', createdAt: '2026-12-22T02:20:00Z', title: 'Require evidence before adding a rule', rationale: 'Several proposals were “quality improvements” without cited failures. Tie every new constraint to recorded cases.',
    proposal: { kind: 'rule', rule: RULE_B }, caseIds: ['case-rework-01', 'case-accept-01'], status: 'proposed',
    replay: { status: 'manual', summary: 'Rules have no deterministic replay; a person must review the cited cases.', results: [] } },
  { id: 'cand-lint', createdAt: '2026-12-22T02:05:00Z', title: 'Require repository-wide lint gate', rationale: 'Attempted to replay the full lint gate against the three linked snapshots.',
    proposal: { kind: 'gate', gate: GATE_C }, caseIds: ['case-reject-01', 'case-verify-01', 'case-rework-01'], status: 'replay_failed', previewReplayFailIndex: 0,
    replay: { status: 'failed', summary: '2/3 replay cases matched expected outcomes; 1 did not.', results: [] } },
  { id: 'cand-gate-01', createdAt: '2026-12-18T08:12:00Z', title: 'Promote regression suite into the pack', rationale: 'It rejects the pre-fix snapshot and accepts the verified commit from the live Ticket.',
    proposal: { kind: 'gate', gate: GATE_A }, caseIds: ['case-reject-01', 'case-verify-01'], status: 'approved',
    replay: { status: 'passed', summary: '2/2 replay cases matched expected outcomes.', results: [] },
    decision: { action: 'approved', by: 'operator', at: '2026-12-18T08:20:00Z', note: 'Replayed against both commits.' }, appliedRevision: 1 },
  { id: 'cand-rule-01', createdAt: '2026-12-18T08:45:00Z', title: 'Require regression tests for bug fixes', rationale: 'A reviewer caught an uncovered behaviour change. Make a failing-then-passing regression test a standing Worker constraint.',
    proposal: { kind: 'rule', rule: RULE_A }, caseIds: ['case-rework-01', 'case-accept-01'], status: 'approved',
    replay: { status: 'manual', summary: 'Reviewed manually against both linked cases.', results: [] },
    decision: { action: 'approved', by: 'operator', at: '2026-12-22T01:42:00Z', note: 'Agreed team constraint.' }, appliedRevision: 2 },
]

const ui = { screen: 'environment', envTab: 'pack', caseForm: false, candidateForm: false, candidateKind: 'gate', candidates: structuredClone(CANDIDATES), pack: structuredClone(BASE_PACK), history: structuredClone(HISTORY) }
const $ = selector => document.querySelector(selector)
const app = $('#app')
const state = { toastTimer: undefined }

function showToast(text) {
  const toast = $('#toast')
  clearTimeout(state.toastTimer)
  toast.textContent = text
  toast.hidden = false
  toast.style.animation = 'none'
  void toast.offsetWidth
  toast.style.animation = ''
  state.toastTimer = setTimeout(() => { toast.hidden = true }, 3200)
}

function tabButton(name, label, count) {
  return `<button type="button" role="tab" aria-selected="${ui.envTab === name}" aria-label="${label}" class="dt-subtab" data-action="tab" data-tab="${name}">${label}${count !== undefined ? `<span class="dt-env-tab-count">${count}</span>` : ''}</button>`
}
function emptyState(iconName, title, hint, action = '') {
  return `<div class="dt-env-empty"><span class="dt-env-empty-icon">${icon(iconName, 18)}</span><div class="dt-env-empty-copy"><div class="dt-env-empty-title">${title}</div>${hint ? `<div class="dt-env-empty-hint">${hint}</div>` : ''}</div>${action ? `<div class="dt-env-empty-action">${action}</div>` : ''}</div>`
}
function gateCard(gate) {
  return `<article class="dt-env-item dt-env-gate"><div class="dt-env-item-head"><span class="dt-env-item-icon">${icon('shield', 15)}</span><span class="dt-env-item-title">${esc(gate.name)}</span>${tag(gate.id, 'neutral')}<span class="dt-env-item-side">${icon('clock', 13)}${gate.timeoutSeconds} 秒</span></div><pre class="dt-env-code">${esc(gate.command)}</pre></article>`
}
function caseCard(item) {
  const tone = item.kind === 'gate_verified' || item.kind === 'human_accepted' ? 'success' : item.kind === 'human_rework' ? 'warning' : 'danger'
  const label = { gate_rejected: '门禁拒绝', gate_verified: '门禁通过', human_rework: '人工返工', human_accepted: '人工接受' }[item.kind]
  return `<article class="dt-env-item dt-env-case"><div class="dt-env-item-head">${tag(label, tone)}<span class="dt-env-item-title">${esc(item.title)}</span><span class="dt-env-item-side">${when(item.createdAt)}</span></div><p class="dt-env-text">${esc(item.summary)}</p><div class="dt-env-meta">${item.ticketId ? `<span><span class="dt-env-meta-label">工单</span><code class="dt-env-inline-code">${short(item.ticketId, 10)}</code></span>` : ''}${item.snapshot ? `<span><span class="dt-env-meta-label">快照</span><code class="dt-env-inline-code">${short(item.snapshot.commit, 12)}</code></span>` : ''}${item.reason ? `<span><span class="dt-env-meta-label">原因</span>${esc(item.reason)}</span>` : ''}${item.tags.map(t => tag(t, 'quiet')).join('')}</div></article>`
}
function replayResult(result) {
  return `<div class="dt-env-replay-result" data-ok="${result.ok}"><span class="dt-env-replay-icon">${icon(result.ok ? 'decision' : 'blocked', 14)}</span><span class="dt-env-replay-title">${esc(result.title)}</span><span class="dt-env-replay-expect">预期 ${result.expected === 'pass' ? '通过' : '失败'} · 实际 ${result.actual === 'pass' ? '通过' : result.actual === 'fail' ? '失败' : '无法回放'}</span>${!result.ok ? `<span class="dt-env-replay-detail">${esc(result.detail)}</span>` : ''}</div>`
}
function candidateCard(candidate) {
  const final = candidate.status === 'approved' || candidate.status === 'rejected'
  const tone = candidate.status === 'approved' ? 'success' : candidate.status === 'rejected' ? 'danger' : candidate.status === 'replay_passed' ? 'info' : candidate.status === 'replay_failed' ? 'warning' : 'neutral'
  const label = { proposed: '待处理', replay_passed: '回放通过', replay_failed: '回放未通过', approved: '已批准', rejected: '已拒绝' }[candidate.status]
  const proposal = candidate.proposal
  const replayReady = proposal.kind === 'rule' ? candidate.replay.status !== 'not_run' : candidate.status === 'replay_passed'
  const replay = sampleReplay(candidate)
  const canMark = !final && (proposal.kind === 'gate' || candidate.replay.status === 'not_run')
  const actions = final ? '' : `<div class="dt-env-actions">${canMark ? `<button class="dt-btn dt-btn-outline dt-btn-sm" data-action="replay" data-id="${candidate.id}" type="button">${icon(proposal.kind === 'rule' ? 'review' : 'refresh', 14)}${proposal.kind === 'rule' ? '标记已审阅' : '回放'}</button>` : ''}${replayReady ? `<button class="dt-btn dt-btn-primary dt-btn-sm" data-action="approve" data-id="${candidate.id}" type="button">${icon('decision', 14)}批准</button>` : ''}<button class="dt-btn dt-btn-ghost dt-btn-sm" data-action="reject" data-id="${candidate.id}" type="button">拒绝</button></div>`
  const replayBlock = candidate.replay.status === 'not_run' ? '' : `<div class="dt-env-replay"><div class="dt-env-replay-head"><span>回放结果</span><span class="dt-env-muted">${candidate.replay.status === 'passed' ? '通过' : candidate.replay.status === 'failed' ? '未通过' : '待人工审阅'} · ${replay.results.length} 个案例</span></div>${replay.results.length ? replay.results.map(replayResult).join('') : `<p class="dt-hint">${proposal.kind === 'rule' ? '规则没有确定性回放。人工审阅后决定是否批准。' : esc(replay.summary)}</p>`}</div>`
  return `<article class="dt-env-item dt-env-candidate"><div class="dt-env-item-head dt-env-candidate-head"><span class="dt-env-type-mark" data-kind="${proposal.kind}">${icon(proposal.kind === 'rule' ? 'shield' : 'decision', 15)}</span><div class="dt-env-candidate-title"><div class="dt-env-item-title">${esc(candidate.title)}</div><div class="dt-env-meta">${tag(label, tone)}<span>${proposal.kind === 'rule' ? '工程约束（规则）' : '可执行门禁'} · <code class="dt-env-inline-code">${proposal.kind === 'rule' ? proposal.rule.id : proposal.gate.id}</code></span><span>关联 ${candidate.caseIds.length} 个案例</span><span>${when(candidate.createdAt)}</span></div></div>${actions}</div><p class="dt-env-text">${esc(candidate.rationale)}</p>${proposal.kind === 'rule' ? `<blockquote class="dt-env-quote">${esc(proposal.rule.text)}</blockquote>` : `<pre class="dt-env-code">${esc(proposal.gate.command)}</pre>`}${replayBlock}${candidate.decision ? `<div class="dt-env-meta dt-env-decision"><span>决定 · ${esc(candidate.decision.by)} · ${when(candidate.decision.at)}</span>${candidate.decision.note ? `<span>${esc(candidate.decision.note)}</span>` : ''}${candidate.appliedRevision !== undefined ? `<span>→ r${candidate.appliedRevision}</span>` : ''}</div>` : ''}</article>`
}
function field(label, control, hint = '') {
  return `<div class="dt-field"><span class="dt-field-head"><span>${label}</span>${hint ? `<span class="dt-info" title="${esc(hint)}" role="img" aria-label="说明">${icon('alert', 14)}</span>` : ''}</span>${control}</div>`
}
function selectButton(kind, current, action) {
  return `<div class="dt-segmented" role="group" aria-label="${action === 'case-kind' ? '案例类型' : '候选类型'}"><button type="button" class="dt-segment" aria-selected="${current === kind.value}" data-action="${action}" data-value="${kind.value}">${kind.label}</button></div>`
}
function appHead(active) {
  return `<div class="preview-shell-head"><div><div class="preview-crumb">工作区 <span>/</span> <b>Superagent</b></div><h2>Superagent</h2></div><span class="preview-flag">${icon('shield', 14)} 设计预览 · 示例数据</span></div>
  <div class="preview-shell-tabs">${['概览', '来源', '触发', '评估', '执行', '设置'].map(name => `<span ${name === active ? 'data-active="true"' : ''}>${name}</span>`).join('')}</div>`
}

function packPanel() {
  const gates = ui.pack.gates, rules = ui.pack.rules
  return `<div class="dt-env-panel" role="tabpanel">
    <div class="dt-env-section-head"><div><div class="dt-env-section-title">已批准门禁</div><p class="dt-hint">主机在 Worker 报告 ready 时逐个运行；失败会退回给 Worker，不会进入人工审查。</p></div>${tag(gates.length ? '已启用' : '未配置', gates.length ? 'success' : 'neutral')}</div>
    ${gates.length ? `<div class="dt-env-stack">${gates.map(gateCard).join('')}</div>` : emptyState('shield', '还没有生效的验收门禁', '从返工或验收案例出发，在「候选与回放」中提出一条门禁；回放通过并经人工批准后才会生效。', `<button class="dt-btn dt-btn-outline dt-btn-sm" data-action="propose" type="button">${icon('plus', 14)}提出门禁候选</button>`)}
    <div class="dt-env-section-head"><div><div class="dt-env-section-title">已批准约束</div><p class="dt-hint">经人工批准的工程约束会注入新 Worker 的提示词；它们不会扩大 Policy 授予的授权范围。</p></div></div>
    ${rules.length ? `<div class="dt-env-stack">${rules.map(rule => `<article class="dt-env-item"><div class="dt-env-item-head"><span class="dt-env-item-icon">${icon('review', 15)}</span><span class="dt-env-item-title">${esc(rule.title)}</span>${tag(rule.id, 'neutral')}</div><p class="dt-env-text">${esc(rule.text)}</p></article>`).join('')}</div>` : emptyState('review', '还没有已批准的工程约束', '当某类失误需要成为长期约束时，提出一条规则候选，经人工审阅后加入环境包。')}
  </div>`
}
function casesPanel() {
  const form = ui.caseForm ? `<form class="dt-env-form" data-form="case" onsubmit="return false">
    <div class="dt-env-form-head"><div><div class="dt-env-form-title">记录人工案例</div><p class="dt-hint">记录一次人工复核的返工或接受结论；关联工单时自动使用最新验收的 commit 作为回放快照。</p></div></div>
    <div class="dt-env-form-grid">${field('案例类型', selectButton({ value: 'human_rework', label: '人工返工' }, 'human_rework', 'case-kind'))}${field('工单 ID（可选）', '<div class="dt-input"><input placeholder="例如 4c2a…" aria-label="工单 ID"></div>', '填工单 ID 可把案例绑定到已有验收证据。')}</div>
    <div class="dt-env-form-grid">${field('标题', '<div class="dt-input"><input placeholder="一句话说明这个案例" aria-label="标题"></div>')}${field('标签', '<div class="dt-input"><input placeholder="rework review test" aria-label="标签"></div>')}</div>
    ${field('摘要', '<textarea class="dt-textarea" rows="2" placeholder="发生了什么、哪里不合格或为什么可以接受"></textarea>')}
    ${field('原因（可选）', '<div class="dt-input"><input placeholder="例如：遗漏了回归测试" aria-label="原因"></div>')}
    <div class="dt-env-form-actions"><button class="dt-btn dt-btn-outline dt-btn-md" type="button" data-action="toggle-case-form">取消</button><button class="dt-btn dt-btn-primary dt-btn-md" type="button" data-action="save-case">保存案例</button></div>
  </form>` : ''
  return `<div class="dt-env-panel" role="tabpanel">${form}
    <div class="dt-env-section-head"><div><div class="dt-env-section-title">验收与返工案例</div><p class="dt-hint">门禁失败、门禁通过和人工复核都会积累成可回放的证据；回放需要准确的 commit 快照。</p></div></div>
    <div class="dt-env-stack">${CASES.map(caseCard).join('')}</div>
  </div>`
}
function candidateForm() {
  if (!ui.candidateForm) return ''
  const rule = ui.candidateKind === 'rule'
  const kind = `<button type="button" class="dt-segment" aria-selected="${rule}" data-action="candidate-kind" data-value="rule">工程约束（规则）</button><button type="button" class="dt-segment" aria-selected="${!rule}" data-action="candidate-kind" data-value="gate">可执行门禁</button>`
  const fields = rule
    ? field('规则正文', `<textarea class="dt-textarea" rows="3" placeholder="写清必须做什么、何时适用，以及不能拿什么换取例外。"></textarea>`, '写清必须做什么、何时适用。') 
    : `<div class="dt-env-form-grid">${field('命令', '<textarea class="dt-textarea dt-mono" rows="3" placeholder="pnpm exec tsc --noEmit"></textarea>', '以工单目录为工作目录执行；不要包含密钥。')}${field('超时 / 秒', '<div class="dt-input"><input type="number" value="120" aria-label="超时"></div>')}</div>`
  const picks = CASES.slice(0, 3).map((item, index) => `<label class="dt-env-pick" data-picked="${index < 2}"><input type="checkbox" ${index < 2 ? 'checked' : ''}><span class="dt-env-pick-body"><span class="dt-env-pick-title">${esc(item.title)}</span><span class="dt-env-pick-meta">${{ gate_rejected: '门禁拒绝', gate_verified: '门禁通过', human_rework: '人工返工', human_accepted: '人工接受' }[item.kind]} · ${short(item.snapshot.commit, 10)}</span></span></label>`).join('')
  return `<form class="dt-env-form" data-form="candidate" onsubmit="return false">
    <div class="dt-env-form-head"><div><div class="dt-env-form-title">提出候选</div><p class="dt-hint">候选不会立即生效。门禁必须先对关联案例回放；规则需要人工审阅。</p></div><div class="dt-segmented" role="group" aria-label="候选类型">${kind}</div></div>
    <div class="dt-env-form-grid">${field('标题', '<div class="dt-input"><input placeholder="一句话说明提案" aria-label="标题"></div>')}${field('规则 / 门禁 id', '<div class="dt-input"><input class="dt-mono" placeholder="regression-test" aria-label="规则或门禁 id"></div>', '小写字母、数字和连字符。')}</div>
    ${field('名称', '<div class="dt-input"><input placeholder="给团队看的简短名称" aria-label="名称"></div>')}
    ${fields}
    ${field('依据', '<textarea class="dt-textarea" rows="2" placeholder="这条提案从哪些案例得出？它要阻止哪类失误？"></textarea>', '引用具体失败或返工。')}
    <div class="dt-field"><span class="dt-field-head"><span>选择相关案例</span><span class="dt-count">2</span></span><div class="dt-env-case-picker">${picks}</div></div>
    <div class="dt-env-form-actions"><button class="dt-btn dt-btn-outline dt-btn-md" type="button" data-action="toggle-candidate-form">取消</button><button class="dt-btn dt-btn-primary dt-btn-md" type="button" data-action="save-candidate">提交候选</button></div>
  </form>`
}
function candidatesPanel() {
  return `<div class="dt-env-panel" role="tabpanel">${candidateForm()}
    <div class="dt-env-section-head"><div><div class="dt-env-section-title">规则与门禁候选</div><p class="dt-hint">从案例出发提出规则或门禁；先回放，再决定，批准后生成新的不可变版本。</p></div></div>
    <div class="dt-env-stack">${ui.candidates.map(candidateCard).join('')}</div>
  </div>`
}
function historyPanel() {
  return `<div class="dt-env-panel" role="tabpanel"><div class="dt-env-section-head"><div><div class="dt-env-section-title">环境包版本历史</div><p class="dt-hint">每次批准或回滚都会发布新版本，旧版本保留。回滚复制旧版本的规则和门禁，不改写历史。</p></div></div>
    <div class="dt-env-history">${ui.history.slice().reverse().map(revision => {
      const active = revision.revision === ui.pack.revision
      const source = { baseline: '基线', candidate: '候选批准', rollback: '回滚' }[revision.source]
      return `<article class="dt-env-history-item" ${active ? 'data-active="true"' : ''}><span class="dt-env-history-rev">r${revision.revision}</span><div class="dt-env-history-body"><div class="dt-env-item-head"><span class="dt-env-item-title">${source}</span>${active ? tag('当前生效', 'info') : ''}${revision.rollbackOf !== undefined ? `<span class="dt-env-muted">复制 r${revision.rollbackOf}</span>` : ''}</div><div class="dt-env-meta"><span>${when(revision.createdAt)}</span><span>规则 ${revision.rules.length}</span><span>门禁 ${revision.gates.length}</span>${revision.candidateId ? `<span>candidate <code class="dt-env-inline-code">${short(revision.candidateId, 8)}</code></span>` : ''}</div>${revision.rules.length ? `<div class="dt-env-history-detail">${revision.rules.map(r => tag(r.title, 'neutral')).join('')}</div>` : ''}${revision.gates.length ? `<div class="dt-env-history-detail">${revision.gates.map(g => tag(g.name, 'neutral')).join('')}</div>` : ''}${revision.note ? `<p class="dt-env-text dt-env-muted">${esc(revision.note)}</p>` : ''}</div>${!active ? `<div class="dt-env-history-action"><button class="dt-btn dt-btn-outline dt-btn-sm" type="button" data-action="rollback" data-revision="${revision.revision}">回滚到这个版本</button></div>` : ''}</article>`
    }).join('')}</div></div>`
}
function environmentPage() {
  const pack = ui.pack
  const pending = ui.candidates.filter(c => c.status !== 'approved' && c.status !== 'rejected').length
  const tabCounts = { cases: CASES.length, candidates: ui.candidates.length, history: ui.history.length }
  const action = ui.envTab === 'pack' ? `<button class="dt-btn dt-btn-outline dt-btn-sm" data-action="propose" type="button">${icon('plus', 14)}提出候选</button>`
    : ui.envTab === 'cases' ? `<button class="dt-btn dt-btn-outline dt-btn-sm" data-action="toggle-case-form" type="button">${icon(ui.caseForm ? 'close' : 'plus', 14)}${ui.caseForm ? '收起表单' : '记录人工案例'}</button>`
      : ui.envTab === 'candidates' ? `<button class="dt-btn dt-btn-outline dt-btn-sm" data-action="toggle-candidate-form" type="button">${icon(ui.candidateForm ? 'close' : 'plus', 14)}${ui.candidateForm ? '收起表单' : '提出候选'}</button>` : ''
  return `${appHead('设置')}
  <div class="dt-settings"><nav class="dt-settings-nav" aria-label="设置"><button type="button" class="dt-settings-link">来源</button><button type="button" class="dt-settings-link">评估</button><button type="button" class="dt-settings-link">执行</button><button type="button" class="dt-settings-link" aria-current="page">环境工程</button><button type="button" class="dt-settings-link">提示词</button><button type="button" class="dt-settings-link">部署</button></nav>
  <div class="dt-settings-body"><h2 class="dt-settings-title">环境工程</h2>
  <div class="dt-env"><section class="dt-env-hero" aria-label="生效环境包"><div class="dt-env-hero-main"><div class="dt-env-kicker">当前生效的环境包</div><div class="dt-env-hero-line"><span class="dt-env-revision">r${pack.revision}</span>${tag(pack.source === 'candidate' ? '候选批准' : pack.source === 'rollback' ? '回滚' : '基线', pack.source === 'rollback' ? 'warning' : 'info')}${pack.rollbackOf !== undefined ? `<span class="dt-env-muted">复制 r${pack.rollbackOf}</span>` : ''}</div><p class="dt-env-hero-hint">这里保存已由人批准的工程约束和可执行门禁。它们约束后续 Worker，并与验收证据、返工案例一起形成可回滚的环境版本。</p></div><div class="dt-env-metrics"><div class="dt-env-metric"><span class="dt-env-metric-value">${pack.rules.length}</span><span class="dt-env-metric-label">规则</span></div><div class="dt-env-metric"><span class="dt-env-metric-value">${pack.gates.length}</span><span class="dt-env-metric-label">门禁</span></div><div class="dt-env-metric"><span class="dt-env-metric-value">${CASES.length}</span><span class="dt-env-metric-label">案例</span></div><div class="dt-env-metric"><span class="dt-env-metric-value">${pending}</span><span class="dt-env-metric-label">待审候选</span></div></div></section>
  <div class="dt-env-tabbar"><div class="dt-subtabs dt-env-tabs" role="tablist" aria-label="环境工程">${tabButton('pack', '生效包')}${tabButton('cases', '案例库', tabCounts.cases)}${tabButton('candidates', '候选与回放', tabCounts.candidates)}${tabButton('history', '版本历史', tabCounts.history)}</div>${action}</div>
  ${{ pack: packPanel, cases: casesPanel, candidates: candidatesPanel, history: historyPanel }[ui.envTab]()}
  </div></div></div>`
}

function acceptanceScreen() {
  const gateRows = [GATE_A, { id: 'typecheck', name: 'TypeScript check', command: 'pnpm exec tsc --noEmit', timeoutSeconds: 120 }].map((g, i) => `<div class="dt-acceptance-row"><div class="dt-acceptance-row-head">${field('门禁 id', `<div class="dt-input"><input class="dt-mono" value="${g.id}" aria-label="门禁 id"></div>`)}${field('显示名称', `<div class="dt-input"><input value="${g.name}" aria-label="显示名称"></div>`)}${field('超时 / 秒', `<div class="dt-input"><input type="number" value="${g.timeoutSeconds}" aria-label="超时"></div>`)}<button class="dt-btn dt-btn-ghost dt-btn-sm" type="button" aria-label="移除这条门禁" title="移除这条门禁">${icon('trash', 15)}</button></div><div class="dt-acceptance-row-command">${field('执行命令（在工单目录用 sh -c 运行）', `<textarea class="dt-textarea dt-mono" rows="2">${esc(g.command)}</textarea>`, '退出码 0 表示通过；不要包含密钥。')}</div></div>`).join('')
  return `${appHead('设置')}
  <div class="dt-settings"><nav class="dt-settings-nav"><button class="dt-settings-link" type="button">来源</button><button class="dt-settings-link" type="button">评估</button><button class="dt-settings-link" type="button" aria-current="page">执行</button><button class="dt-settings-link" type="button">环境工程</button><button class="dt-settings-link" type="button">提示词</button><button class="dt-settings-link" type="button">部署</button></nav><div class="dt-settings-body"><h2 class="dt-settings-title">执行</h2>
  <div class="dt-form dt-block"><h2 class="dt-block-title">${icon('settings', 17)} 执行环境</h2><p class="dt-hint">每个工单在独立目录执行；下面的验收门禁由主机在记录 ready 前运行。</p>
  <section class="dt-section"><h3 class="dt-section-title"><span class="dt-section-name">验收门禁</span></h3><p class="dt-hint">主机在记录 Worker 的 ready 报告前，在已提交且干净的执行目录里运行这些命令；任一失败就不记录 ready，并把证据返回给 Worker。</p><label class="dt-acceptance-switch"><input type="checkbox" checked> 必须有验收门禁</label><p class="dt-hint">打开后，没有任何门禁时 Worker 的 ready 报告会被拒绝。</p><div class="dt-acceptance-list">${gateRows}</div><div class="dt-acceptance-toolbar"><button class="dt-btn dt-btn-outline dt-btn-sm" type="button">${icon('plus', 15)} 添加验收门禁</button></div></section>
  <div class="dt-acceptance-toolbar"><button class="dt-btn dt-btn-outline dt-btn-sm" type="button">${icon('plus', 15)} 添加执行变量</button><span class="dt-hint">保存后会重新运行部署检查。</span></div></div></div></div>`
}

function evidenceItem(status, time, commit, message, gates) {
  const ok = status === 'verified'
  return `<li><div class="dt-env-item-head">${tag(ok ? '已验证' : '已拒绝', ok ? 'success' : 'danger')}<span class="dt-env-item-side">${time} · <code class="dt-env-inline-code">${short(commit, 12)}</code></span></div><p class="dt-env-text">${esc(message)}</p><div class="dt-env-replay">${gates.map(g => `<div class="dt-env-replay-result" data-ok="${g.ok}"><span class="dt-env-replay-icon">${icon(g.ok ? 'decision' : 'blocked', 14)}</span><span class="dt-env-replay-title">${esc(g.name)}</span><span class="dt-env-replay-expect">${g.ok ? '通过' : '失败'} · ${g.ms}ms · ${esc(g.command)}</span>${!g.ok && g.output ? `<span class="dt-env-replay-detail"><pre class="dt-mono" style="margin:0;white-space:pre-wrap">${esc(g.output)}</pre></span>` : ''}</div>`).join('')}</div></li>`
}
function ticketScreen() {
  return `${appHead('执行')}
  <div class="preview-ticket-banner"><div><h3 class="preview-ticket-title">Fix retry classification for provider timeouts</h3><div class="preview-ticket-meta">${tag('等待人工审查', 'info')}${tag('明确请求', 'neutral')}<span>GitHub #12</span><span>更新于 12 月 18 日 15:02</span></div></div><button class="dt-btn dt-btn-outline dt-btn-md" type="button">${icon('pull', 16)} 打开 PR #12</button></div>
  <div class="preview-ticket-grid"><section class="dt-env-panel"><div class="dt-env-section-head"><div><div class="dt-env-section-title">主机验收证据 <span class="dt-count">2</span></div><p class="dt-hint">最近 2 次验收记录，按时间倒序。只有通过门禁的 ready 才成为人工审查项。</p></div></div><ul class="dt-list" style="margin:0"><li class="dt-env-item">${evidenceItem('verified', '15:02', '7c4de82f6b3c', 'Verified by the host at commit 7c4de82: 1 acceptance gate passed (Regression suite).', [{ name: 'Regression suite', ok: true, ms: 8240, command: 'pnpm exec vitest run tests/coding-environment.spec.ts' }])}</li><li class="dt-env-item">${evidenceItem('rejected', '14:41', '9f2c1a4e2b6d', 'Acceptance gate “Regression suite” exited 1. Fix the failure and report ready again; ready was not recorded.', [{ name: 'Regression suite', ok: false, ms: 7120, command: 'pnpm exec vitest run tests/coding-environment.spec.ts', output: 'FAIL tests/retry.spec.ts > classifies provider timeouts as retryable\nAssertionError: expected false to be true' }])}</li></ul></section>
  <aside class="preview-ticket-side"><h3>这次工作需要你决定</h3><p class="dt-hint">PR 已满足主机门禁。请检查代码差异、回归测试是否保留了正确行为，再由人合并。</p><div class="dt-env-meta">${tag('不自动合并', 'neutral')}${tag('回归测试 · 已通过', 'success')}</div><button class="dt-btn dt-btn-outline dt-btn-sm" type="button" style="align-self:flex-start">${icon('review', 14)} 查看 PR 审查清单</button></aside></div>`
}

function render() {
  app.innerHTML = ui.screen === 'environment' ? environmentPage() : ui.screen === 'acceptance' ? acceptanceScreen() : ticketScreen()
  const titles = { environment: 'superagent / 设置 / 环境工程', acceptance: 'superagent / 设置 / 执行 / 验收门禁', ticket: 'superagent / 执行 / Ticket · 验收证据' }
  $('#window-title').textContent = titles[ui.screen]
  document.querySelectorAll('#screen-switch button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.screen === ui.screen)))
}

app.addEventListener('click', event => {
  const target = event.target.closest('[data-action]')
  if (!target) return
  const action = target.dataset.action
  if (action === 'tab') { ui.envTab = target.dataset.tab; render(); return }
  if (action === 'propose') { ui.envTab = 'candidates'; ui.candidateForm = true; render(); return }
  if (action === 'toggle-case-form') { ui.caseForm = !ui.caseForm; render(); return }
  if (action === 'toggle-candidate-form') { ui.candidateForm = !ui.candidateForm; render(); return }
  if (action === 'candidate-kind') { ui.candidateKind = target.dataset.value; render(); return }
  if (action === 'case-kind') {
    target.parentElement.querySelectorAll('.dt-segment').forEach(seg => seg.setAttribute('aria-selected', String(seg === target)))
    return
  }
  if (action === 'save-case') { ui.caseForm = false; render(); showToast('预览：人工案例已保存（示例交互）'); return }
  if (action === 'save-candidate') { ui.candidateForm = false; render(); showToast('预览：候选已提交，等待回放（示例交互）'); return }
  const candidate = ui.candidates.find(item => item.id === target.dataset.id)
  if (action === 'replay' && candidate) {
    if (candidate.proposal.kind === 'rule') {
      candidate.replay = { status: 'manual', summary: 'Rules have no deterministic replay; a person must review the cited cases.', results: [] }
      showToast('预览：规则候选已标记为待人工审阅')
    } else {
      candidate.status = 'replay_passed'
      candidate.previewReplayOk = true
      candidate.replay = { status: 'passed', summary: '3/3 replay cases matched expected outcomes.', results: [] }
      showToast('预览：回放通过，3/3 个案例符合预期')
    }
    render(); return
  }
  if (action === 'approve' && candidate) {
    candidate.status = 'approved'; candidate.decision = { action: 'approved', by: 'operator', at: new Date().toISOString(), note: 'Approved in preview.' }
    candidate.appliedRevision = ui.pack.revision + 1
    showToast('预览：候选已批准，将发布新的环境包版本')
    render(); return
  }
  if (action === 'reject' && candidate) {
    candidate.status = 'rejected'; candidate.decision = { action: 'rejected', by: 'operator', at: new Date().toISOString(), note: 'Rejected in preview.' }
    showToast('预览：候选已拒绝，环境包保持不变')
    render(); return
  }
  if (action === 'rollback') showToast(`预览：将复制 r${target.dataset.revision} 为新的生效版本（示例交互）`)
})
document.querySelectorAll('#screen-switch button').forEach(button => button.addEventListener('click', () => { ui.screen = button.dataset.screen; render() }))
document.querySelectorAll('#theme-switch button').forEach(button => button.addEventListener('click', () => {
  document.documentElement.dataset.theme = button.dataset.theme
  document.querySelectorAll('#theme-switch button').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
}))
document.querySelectorAll('#width-switch button').forEach(button => button.addEventListener('click', () => {
  $('#stage').dataset.width = button.dataset.width
  document.querySelectorAll('#width-switch button').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
}))
render()
