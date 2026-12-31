import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Store } from '../src/app/store.ts'
import { SettingsSchema } from '../src/policy.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { feishuKind } from '../src/sources/feishu.ts'
import { githubKind } from '../src/sources/github.ts'
import { gitlabKind } from '../src/sources/gitlab.ts'
import { snapshot, threadSummary, ticketSummary, triggerView } from '../src/app/views/records.ts'
import { basisFacts, ticketDetail, ticketList } from '../src/app/views/tickets.ts'
import { search, threadDetail } from '../src/app/views/threads.ts'
import { TextCache } from '../src/app/cache.ts'
import { appendReview, newReview } from '../src/reviews.ts'
import { appendTesterEvidence } from '../src/app/tester.ts'
import { droppedReplies, sourcesStatus } from '../src/app/views/sources.ts'
import { overview } from '../src/app/views/overview.ts'
import { markdown, plain, preview } from '../src/app/views/text.ts'
import { policyHistory } from '../src/app/settings-history.ts'
import { settingsView } from '../src/app/views/settings.ts'
import { KV } from '../src/kv.ts'
import { feishuLink } from '../src/sources/feishu-channel.ts'
import { feishuChannel, feishuTriggerId } from '../src/sources/feishu-trigger.ts'
import { githubLink } from '../src/sources/github-channel.ts'
import { githubChannel } from '../src/sources/github-trigger.ts'
import { followupOwners, type ChannelRef, type ReportState, type Ticket } from '../src/core/index.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-views-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })
const links = (channel: ChannelRef) => (channel.source === 'feishu' ? feishuLink : githubLink)(channel.address, {})
const drop = (id: string, channel: ChannelRef, ticketId?: string) => {
  const message = { id, channel, text: id, kind: 'reply' as const, ...ticketId ? { ticketId } : {} }
  store.receipts.add(message)
  store.receipts.settle(message, 'channelGone')
}

it('names the Thread of each dropped message: the one of the Trigger its Channel answers, or the Channel\'s own', () => {
  // A Feishu Channel names its chat; the message it answers belongs to the Thread of the topic's root message.
  store.triggers.save({ id: feishuTriggerId('om_reply'), source: 'feishu', threads: [{ source: 'feishu', id: 'oc_1:om_root' }],
    actor: { source: 'feishu', id: 'ou_a' }, human: true, at: new Date().toISOString(), text: 'please', meta: {} })
  store.threads.save({ key: 'github:42', ref: { source: 'github', id: '42' }, createdAt: '', subscriptions: [], correlated: [], pending: [],
    meta: {} })
  drop('a', feishuChannel('oc_1', 'om_reply'))
  drop('b', githubChannel(42))
  // A message whose Trigger and Thread the store no longer has links nowhere.
  drop('c', feishuChannel('oc_2', 'om_gone'))
  expect(Object.fromEntries(droppedReplies({ store, links }).map(item => [item.id, item.thread])))
    .toEqual({ a: 'feishu:oc_1:om_root', b: 'github:42', c: undefined })
})

function views() {
  store.saveSettings(SettingsSchema.parse({ policy: { sources: { feishu: { allowed: [{ id: 'ou_alice', name: 'Alice' }] },
    github: { allowed: [{ id: 'alice' }] } },
    rules: [{ id: 'copy', name: 'Copy fixes', enabled: true, instruction: 'Fix copy' }] } }))
  const sources = new SourceRegistry(() => store.settings())
  sources.register(feishuKind); sources.register(githubKind)
  return { store, sources, links }
}
const at = new Date().toISOString()
/** A live ticket with no Assignment, as a follow-up's owner needs one. */
const live = (id: string) => store.tickets.save({ id, title: id, decisionId: 'd', channels: [], undelivered: [], createdAt: at,
  updatedAt: at,
  mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'listed' }, actor: { source: 'feishu', id: 'ou_alice' }, scope: '' },
  origin: { triggerId: 'e0', triggerIds: ['e0'] }, assignments: [], inputs: [] })
const message = (id: string, actor: { source: string; id: string }, human = true) => ({ id, source: actor.source,
  threads: [{ source: 'feishu', id: 'oc_1:om_root' }], actor, human, at, text: `message ${id}`, meta: {} })

it('names each sender as the Policy lists it, by its id where the id is readable, and as its kind names one it does not list', () => {
  const view = snapshot(views())
  expect([view.actor({ source: 'feishu', id: 'OU_ALICE' }), view.actor({ source: 'github', id: 'alice' }), view.actor({ source: 'github',
    id: 'bob' }),
    view.actor({ source: 'feishu', id: 'ou_bob' }), view.actor({ source: 'feishu', id: 'ou_bot' }, false), view.actor({ source: 'feishu',
      id: '' })])
    .toEqual([{ source: 'feishu', id: 'OU_ALICE', name: { zh: 'Alice', en: 'Alice' } }, { source: 'github', id: 'alice',
      name: { zh: 'alice', en: 'alice' } },
      { source: 'github', id: 'bob', name: { zh: 'bob', en: 'bob' } }, { source: 'feishu', id: 'ou_bob',
        name: feishuKind.policy!.unnamed!.person },
      { source: 'feishu', id: 'ou_bot', name: feishuKind.policy!.unnamed!.bot }, { source: 'feishu', id: '' }])
  expect(view.rule('copy')).toEqual({ id: 'copy', name: 'Copy fixes' })
  expect(view.rule('gone')).toEqual({ id: 'gone', name: 'gone' })
})

it('classifies a Thread by what it is doing, and offers a filtered Trigger of a person to Eval again', () => {
  const host = views()
  store.threads.save({ key: 'feishu:oc_1:om_root', ref: { source: 'feishu', id: 'oc_1:om_root' }, createdAt: at, subscriptions: [],
    correlated: [],
    pending: ['e2'], meta: {} })
  store.triggers.save(message('e1', { source: 'feishu', id: 'ou_alice' }))
  store.triggers.save(message('e2', { source: 'feishu', id: 'ou_bob' }))
  store.triggers.save(message('e3', { source: 'feishu', id: 'ou_bot' }, false))
  for (const id of ['e1', 'e3']) store.triggers.saveDisposition(id, { filtered: { code: 'not_a_member' }, fanout: [], at })
  const view = snapshot(host)
  expect(threadSummary(view, store.threads.get('feishu:oc_1:om_root')!).stage).toBe('queued')
  const rows = ['e1', 'e2', 'e3'].map(id => triggerView(view, store.triggers.get(id)!))
  // A queued Trigger waits for Eval already, and an automated one is not offered.
  expect(rows.map(row => row.actions.requeue)).toEqual([true, false, false])
  expect(rows[0]!.actor.name).toEqual({ zh: 'Alice', en: 'Alice' })
})

it('states each Source by the first state that holds', () => {
  const host = views()
  const states = (setup: Parameters<typeof sourcesStatus>[2], health: Parameters<typeof sourcesStatus>[1] = {}) =>
    Object.fromEntries(sourcesStatus(host, health, setup).map(source => [source.id, source.state]))
  expect(states({})).toEqual({ feishu: 'starting', github: 'starting' })
  expect(states({}, { feishu: { state: 'ready', detail: '' }, history: { state: 'paused', detail: '' }, github: { state: 'error',
    detail: 'x' } }))
    .toEqual({ feishu: 'paused', github: 'error' })
  const problem = { place: 'deployment', code: 'stateDirUnset', values: {}, detail: '' } as never
  expect(states({ problem }, { feishu: { state: 'ready', detail: '' }, history: { state: 'ready', detail: '' }, github: { state: 'ready',
    detail: '' } }))
    .toEqual({ feishu: 'setup', github: 'setup' })
})

it('follows the Ticket\'s stage: a blocked Ticket a person answered since is working, with no retry, note or turn end', () => {
  const host = views()
  const blocked = { state: 'blocked' as const, summary: 'Needs the design file', at: '2026-09-22T00:01:00Z' }
  const ticket = { id: 't1', title: 'Fix', decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit' as const, policyVersion: 'v', basis: { via: 'listed' as const }, actor: { source: 'feishu',
      id: 'ou_alice' }, scope: '' },
    origin: { triggerId: 'e1', triggerIds: ['e1'] }, assignments: [{ id: 'a1', state: 'running' as const, createdAt: at, startedAt: at,
      report: blocked }],
    inputs: [] as { id: string; kind: 'trigger'; triggerId: string; at: string; human?: true }[] }
  store.tickets.save(ticket)
  const row = ticketSummary(store.tickets.get('t1')!)
  expect(row).toMatchObject({ stage: 'person', action: 'blocked', actions: { retry: true }, note: { text: 'Needs the design file',
    error: false } })
  expect(ticketDetail(host, 't1')!.assignments[0]).toMatchObject({ turnEndedAt: blocked.at })
  store.tickets.save({ ...ticket, inputs: [{ id: 'i1', kind: 'trigger', triggerId: 'e2', at: '2026-09-22T00:02:00Z', human: true }] })
  const answered = ticketSummary(store.tickets.get('t1')!)
  expect(answered).toMatchObject({ stage: 'working', actions: { retry: false } })
  expect(answered).not.toHaveProperty('note')
  expect(ticketDetail(host, 't1')!.assignments[0]).not.toHaveProperty('turnEndedAt')
})

it('does not show a follow-up that reached a ticket as waiting for an Eval, though an older version queued it', () => {
  const host = views()
  live('t1')
  store.triggers.save(message('f1', { source: 'feishu', id: 'ou_alice' }))
  store.triggers.saveDisposition('f1', { fanout: ['t1'], at })
  store.triggers.save(message('f2', { source: 'feishu', id: 'ou_bob' }))
  store.triggers.saveDisposition('f2', { fanout: ['t1'], requeued: true, at })
  store.threads.save({ key: 'feishu:oc_1:om_root', ref: { source: 'feishu', id: 'oc_1:om_root' }, createdAt: at, subscriptions: ['t1'],
    correlated: [],
    pending: ['f1'], meta: {} })
  const view = snapshot(host)
  expect(threadSummary(view, store.threads.get('feishu:oc_1:om_root')!)).toMatchObject({ stage: 'subscribed', pending: 0 })
  expect(triggerView(view, store.triggers.get('f1')!).disposition.queued).toBe(false)
  // One a person sent to Eval again waits for it.
  store.threads.save({ ...store.threads.get('feishu:oc_1:om_root')!, pending: ['f1', 'f2'] })
  expect(threadSummary(snapshot(host), store.threads.get('feishu:oc_1:om_root')!)).toMatchObject({ stage: 'queued', pending: 1 })
})

const load = { running: 0, queued: 0 }
const problems = (host: ReturnType<typeof views>, health: Parameters<typeof overview>[1] = {}) =>
  overview(host, health, 'v1', load).problems

it('lists only Tickets waiting on a person as needing you, not a Ticket awaiting superagent review', () => {
  const host = views()
  const ticket = (id: string, report: ReportState): Ticket => ({ id, title: id, decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'listed' }, actor: { source: 'feishu', id: 'ou_alice' }, scope: '' },
    origin: { triggerId: `e-${id}`, triggerIds: [`e-${id}`] }, inputs: [],
    assignments: [{ id: `a-${id}`, state: 'running', createdAt: at, report: { state: report, summary: `${id} says`, at } }] })
  store.tickets.save(ticket('review', 'ready'))
  store.tickets.save(ticket('blocked', 'blocked'))
  store.tickets.save(ticket('failed', 'failed'))
  // A ready Ticket is waiting for the superagent's review, not for a person.
  store.tickets.save({ ...ticket('answer', 'waiting'), attention: { id: 'q', question: 'Which colour?' } })
  store.tickets.save(ticket('working', 'progress'))
  const view = overview(host, {}, 'v1', load)
  expect(view.person.map(item => item.id).sort()).toEqual(['answer', 'blocked', 'failed'])
  expect(view.executor.idle).toBe(0)
})

it('marks a cut preview with an ellipsis while keeping the full attention question on the Ticket', () => {
  const host = views()
  const question = '方案 B 现在卡在 DSH 核心：`sidebar.workspaces.group.section` 扩展点需要提交到 DeepSeek Harness 并进入可安装的 DSH 构建（本仓库无法提交它，本机只有打包好的 DSH 0.3.0-rc.4）。请确认由谁按 docs/014 提交并发布这个 DSH 核心改动，以及哪个 DSH 版本会包含它。'
  const answer = (id: string, attention: string): Ticket => ({ id, title: id, decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'listed' }, actor: { source: 'feishu', id: 'ou_alice' }, scope: '' },
    origin: { triggerId: `e-${id}`, triggerIds: [`e-${id}`] }, inputs: [], assignments: [], attention: { id: `q-${id}`, question: attention } })
  store.tickets.save(answer('long', question))
  store.tickets.save(answer('short', 'Which colour?'))
  const long = ticketSummary(store.tickets.get('long')!)
  expect(long.note?.text).toHaveLength(160)
  expect(long.note?.text.endsWith('…')).toBe(true)
  expect(long.attention?.question).toBe(question)
  expect(ticketSummary(store.tickets.get('short')!).note?.text).toBe('Which colour?')
  expect(preview('0123456789abcdef', 10)).toBe('012345678…')
})

it('lists an Eval past its deadline, and as dsh-superagent\'s own errors only parts no Source or Policy sync reports', () => {
  const host = views()
  const evaluating = { id: 'e1', threadKey: 'github:1', triggerIds: ['t1'], strength: 'explicit' as const, actor: { source: 'github',
    id: 'alice' },
    basis: { via: 'addressed' as const, addressed: 'mention' as const }, policyVersion: 'v1', startedAt: '2026-01-01T00:00:00Z',
    deadline: '2026-01-01T00:02:00Z' }
  store.threads.save({ key: 'github:1', ref: { source: 'github', id: '1' }, createdAt: at, subscriptions: [], correlated: [], pending: [],
    evaluating, meta: {} })
  const error = (detail: string) => ({ state: 'error' as const, detail })
  const health = { relay: error('relay failing'), reply: error('reply failing'), feishu: error('socket closed'),
    history: error('read failed'),
    'sync:feishu': error('sync failed'), evals: error('unavailable'), launch: { state: 'ready' as const, detail: '' } }
  const found = problems(host, health)
  expect(found).toContainEqual({ kind: 'eval-overdue', thread: expect.objectContaining({ key: 'github:1', stage: 'evaluating' }) })
  // Effects are dsh-superagent's own; a Source shows its parts and its Policy sync, and the Evals are listed one by one.
  expect(found.filter(item => item.kind === 'runtime-error')).toEqual([{ kind: 'runtime-error', name: 'relay', detail: 'relay failing' },
    { kind: 'runtime-error', name: 'reply', detail: 'reply failing' }])
  expect(found.filter(item => item.kind === 'source-error').map(item => item.source.health.name)).toEqual(['feishu', 'history'])
})

it('says no Source runs when every Source is off, and states a Source missing or off', () => {
  const host = views()
  expect(problems(host).map(item => item.kind)).not.toContain('no-source')
  const settings = store.settings()
  store.saveSettings({ ...settings, sources: { feishu: { enabled: false, config: {} }, github: { enabled: false, config: {} },
    jira: { enabled: true, config: { site: 'acme' } } } })
  expect(problems(host).map(item => item.kind)).toContain('no-source')
  expect(Object.fromEntries(sourcesStatus(host, {}, {}).map(source => [source.id, [source.state, source.installed]])))
    .toEqual({ feishu: ['off', true], github: ['off', true], jira: ['missing', false] })
})

it('sends text without HTML, entity-encoded tags included, and with images named', () => {
  const text = '<div>Hello <b>there</b></div> &lt;script&gt;alert(1)&lt;/script&gt; <!-- note --> ![shot](https://x/y.png) [Image: diagram]'
  expect(plain(text)).toBe('Hello there alert(1) [image] [image]')
  expect(markdown(`**Fix** ${text}\n\n- one`)).toBe('**Fix** Hello there alert(1)  [image] [image]\n\n- one')
  expect(plain('[the docs](https://example.com) and `code` &amp; more')).toBe('the docs and code & more')
})

it('words each settings save by what it changed from the one before, and nothing after a gap in the history', () => {
  const host = views()
  const first = store.settings()
  const allowed = (entries: { id: string; name?: string }[]) => ({ ...first.policy, sources: { ...first.policy.sources,
    feishu: { ...first.policy.sources.feishu!, allowed: entries } } })
  const alice = { id: 'ou_alice', name: 'Alice Liu' }, bob = { id: 'ou_bob', name: 'Bob' }
  store.saveSettings({ ...first, policy: allowed([alice, bob, { id: 'ou_carol' }]), paused: true,
    sources: { ...first.sources, feishu: { enabled: false, config: {} } },
    executor: { ...first.executor, directory: '/srv/work', prepare: 'npm ci', blockedCommands: ['rm', 'curl'] } })
  const second = store.settings()
  store.saveSettings({ ...second, policy: allowed([alice, { id: 'ou_carol' }]), paused: false, sources: { ...second.sources,
    feishu: { enabled: true, config: {} } } })
  const changes = (revision: number) => policyHistory(store, host.sources, 'v').items.find(item => item.revision === revision)!.changes
  const revision = store.get(KV.settings.revision)!
  expect(changes(revision - 1)).toEqual([
    { code: 'sourceRowsAdded', source: 'feishu', part: true, field: 'allowed', items: ['Bob', 'ou_carol'] },
    { code: 'sourceRowsChanged', source: 'feishu', part: true, field: 'allowed', items: ['Alice Liu'] },
    { code: 'paused' }, { code: 'executionDirectory', from: '', to: '/srv/work' }, { code: 'prepareCommand' },
    { code: 'blockedCommands', from: '', to: 'rm curl' }, { code: 'sourceDisabled', source: 'feishu' }])
  expect(changes(revision)).toEqual([{ code: 'sourceRowsRemoved', source: 'feishu', part: true, field: 'allowed', items: ['Bob'] },
    { code: 'resumed' }, { code: 'sourceEnabled', source: 'feishu' }])
  // A save whose predecessor is missing from the history has nothing to compare with.
  store.delete(KV.settings.version(revision))
  store.saveSettings({ ...store.settings(), paused: true })
  expect(changes(revision + 1)).toBeNull()
})

it('names a listed bot as the Policy lists it, and gives a bot\'s Mandate a basis fact of its own', () => {
  store.saveSettings(SettingsSchema.parse({ policy: { sources: { feishu: { allowed: [], bots: [{ id: 'cli_review', name: '评审机器人' }] } } } }))
  const sources = new SourceRegistry(() => store.settings())
  sources.register(feishuKind)
  const view = snapshot({ store, sources, links })
  expect(view.actor({ source: 'feishu', id: 'cli_review' }, false).name).toEqual({ zh: '评审机器人', en: '评审机器人' })
  expect(basisFacts({ via: 'bot', sender: '评审机器人', addressed: 'mention', observation: { mode: 'auto' } }, view.rule).facts)
    .toEqual([{ name: 'sender', value: '评审机器人' }, { name: 'bot' }, { name: 'addressed', value: 'mention' }, { name: 'mode', value: 'auto' }])
})

it('shows a follow-up that reached a ticket as delivered, the tickets that handed a Trigger back with why, and the Threads a ticket follows for context', () => {
  const host = views()
  live('t1')
  store.threads.save({ key: 'feishu:oc_1:om_root', ref: { source: 'feishu', id: 'oc_1:om_root' }, createdAt: at, subscriptions: ['t1'],
    correlated: [],
    pending: [], meta: {} })
  store.triggers.save(message('f1', { source: 'feishu', id: 'ou_alice' }))
  store.triggers.saveDisposition('f1', { fanout: ['t1'], at })
  store.triggers.save(message('f2', { source: 'feishu', id: 'ou_alice' }))
  store.triggers.saveDisposition('f2', { fanout: ['t1'], requeued: true, handbacks: [{ ticketId: 't1', reason: 'Asks for a new feature', at }], at })
  const view = snapshot(host)
  expect(triggerView(view, store.triggers.get('f1')!).disposition).toMatchObject({ delivered: true, queued: false, handbacks: [] })
  // A Trigger handed back goes to Eval as any message on its Thread; the Ticket that handed it back is named by its title once it has one.
  expect(triggerView(view, store.triggers.get('f2')!).disposition).toMatchObject({ delivered: false,
    handbacks: [{ ticketId: 't1', title: 't1', reason: 'Asks for a new feature' }] })
  store.threads.save({ key: 'github:7', ref: { source: 'github', id: '7' }, createdAt: at, subscriptions: ['t1'], context: ['t1'],
    correlated: [], pending: [], meta: {} })
  expect(threadDetail(host, 'github:7', undefined, 50)?.context).toEqual(['t1'])
  store.tickets.save({ id: 't1', title: 'Fix', decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'listed' }, actor: { source: 'feishu', id: 'ou_alice' }, scope: '' },
    origin: { triggerId: 'e1', triggerIds: ['e1'] }, assignments: [],
    inputs: [{ id: 'i1', kind: 'trigger', triggerId: 'f1', at }, { id: 'i2', kind: 'trigger', triggerId: 'f2', at }] })
  const page = ticketDetail(host, 't1')!
  expect(Object.fromEntries(page.threads.map(thread => [thread.key, !!thread.context]))).toEqual({ 'feishu:oc_1:om_root': false,
    'github:7': true })
  expect(page.inputs.map(input => input.kind === 'trigger' && input.trigger?.handback)).toEqual([{ reason: 'Asks for a new feature', at },
    undefined])
  expect(triggerView(snapshot(host), store.triggers.get('f2')!).disposition.handbacks[0]?.title).toBe('Fix')
})

it('names a bot\'s Mandate as a bot once the Policy no longer lists it', () => {
  const host = views()
  const mandate = { strength: 'inferred' as const, policyVersion: 'v', basis: { via: 'bot' as const,
    observation: { mode: 'auto' as const } },
    actor: { source: 'feishu', id: 'cli_removed' }, scope: '' }
  store.tickets.save({ id: 't1', title: 'Fix', decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at, mandate,
    origin: { triggerId: 'e1', triggerIds: ['e1'] }, assignments: [], inputs: [] })
  expect(ticketDetail(host, 't1')!.mandate.actor).toEqual({ source: 'feishu', id: 'cli_removed', name: feishuKind.policy!.unnamed!.bot })
})

it('offers a person to send a follow-up to Eval while a ticket decides it, or once nothing did', () => {
  const host = views()
  live('t1')
  store.threads.save({ key: 'feishu:oc_1:om_root', ref: { source: 'feishu', id: 'oc_1:om_root' }, createdAt: at, subscriptions: ['t1'],
    correlated: [],
    pending: [], meta: {} })
  store.triggers.save(message('f1', { source: 'feishu', id: 'ou_alice' }))
  store.triggers.saveDisposition('f1', { fanout: ['t1'], at })
  const row = () => triggerView(snapshot(host), store.triggers.get('f1')!)
  expect(row()).toMatchObject({ actions: { requeue: true }, disposition: { delivered: true } })
  // A ticket that ended after its worker had it leaves it to nobody: a person may still send it to Eval.
  store.tickets.save({ ...store.tickets.get('t1')!, ended: { at, by: 'executor', reason: 'done', outcome: 'completed' } })
  expect(row()).toMatchObject({ actions: { requeue: true }, disposition: { delivered: false } })
  // Not once its worker acknowledged it, which took it up; a stop on it decided only the ticket's work.
  store.triggers.saveDisposition('f1', { fanout: ['t1'], acked: ['t1'], at })
  expect(row().actions.requeue).toBe(false)
  store.decisions.save({ id: 'stop', evalId: 'e', threadKey: 'feishu:oc_1:om_root', triggerIds: ['f1'], policyVersion: 'v', at, kind: 'stop',
    reason: [{ code: 'humanStop' }], strength: 'explicit', ticketId: 't1' })
  store.triggers.saveDisposition('f1', { fanout: ['t1'], decisionId: 'stop', at })
  expect(row().actions.requeue).toBe(true)
  // So once the stop ended the ticket, which let go of the message, as the Engine records it.
  store.triggers.saveDisposition('f1', { fanout: [], decisionId: 'stop', at })
  expect(row().actions.requeue).toBe(true)
  // Once sent, it waits for the Eval.
  store.threads.save({ ...store.threads.get('feishu:oc_1:om_root')!, pending: ['f1'] })
  store.triggers.saveDisposition('f1', { fanout: ['t1'], requeued: true, at })
  expect(row()).toMatchObject({ actions: { requeue: false }, disposition: { queued: true } })
})

it('reads each ticket a page\'s follow-ups reached once, and nothing for a message no ticket can decide', () => {
  const host = views()
  live('t1')
  store.threads.save({ key: 'feishu:oc_1:om_root', ref: { source: 'feishu', id: 'oc_1:om_root' }, createdAt: at, subscriptions: ['t1'],
    correlated: [], pending: [], meta: {} })
  for (const id of ['f1', 'f2', 'f3']) {
    store.triggers.save(message(id, { source: 'feishu', id: 'ou_alice' }))
    store.triggers.saveDisposition(id, { fanout: ['t1'], at })
  }
  const view = snapshot(host)
  const tickets = vi.spyOn(store.tickets, 'get')
  expect(['f1', 'f2', 'f3'].map(id => triggerView(view, store.triggers.get(id)!).disposition.delivered)).toEqual([true, true, true])
  expect(tickets).toHaveBeenCalledOnce()
  tickets.mockRestore()
  // A message the ticket handed back is decided by no ticket, which needs no read.
  store.triggers.saveDisposition('f3', { fanout: ['t1'], handbacks: [{ ticketId: 't1', reason: 'Another change', at }], at })
  const records = { tickets: { get: vi.fn() }, threads: { get: vi.fn() }, triggers: store.triggers }
  expect(followupOwners(store.triggers.get('f3')!, records)).toEqual([])
  expect([records.tickets.get, records.threads.get].map(read => read.mock.calls.length)).toEqual([0, 0])
})

it('marks a Source configured only when a visible configuration field differs from its kind defaults', () => {
  store.saveSettings(SettingsSchema.parse({}))
  const sources = new SourceRegistry(() => store.settings())
  sources.register(githubKind); sources.register(gitlabKind)
  const card = (id: string) => settingsView(store, sources, {}, {}, directory).sources.find(source => source.id === id)!
  // Default configuration, including GitLab's non-empty default host, is unconfigured.
  expect(card('github').configured).toBe(false)
  expect(card('gitlab').configured).toBe(false)
  // An advanced-only change does not make a Source configured.
  store.saveSettings(SettingsSchema.parse({ sources: { github: { enabled: true, config: { pollSeconds: 120 } } } }))
  expect(card('github').configured).toBe(false)
  // A visible configuration field does, whether a repository, project or host.
  store.saveSettings(SettingsSchema.parse({ sources: { github: { enabled: true, config: { repository: 'acme/widgets' } },
    gitlab: { enabled: true, config: { host: 'https://gitlab.example.com' } } } }))
  expect(card('github').configured).toBe(true)
  expect(card('gitlab').configured).toBe(true)
  store.saveSettings(SettingsSchema.parse({ sources: { gitlab: { enabled: true, config: { project: 'group/app' } } } }))
  expect(card('gitlab').configured).toBe(true)
})

it('refines a ready Ticket by tester queue, live run, stall, result, reviewer, Worker revision and local confirmation', () => {
  let liveHead: string | undefined
  const host = { ...views(), testerEnabled: () => true, testerActive: (_ticketId: string, head: string) => liveHead === head }
  const disabled = { ...views(), testerEnabled: () => false }
  const head = 'a'.repeat(40), nextHead = 'b'.repeat(40)
  const pr = { number: 85, url: 'https://github.com/acme/widgets/pull/85' }
  const now = Date.now()
  const ago = (ms: number) => new Date(now - ms).toISOString()
  const mandate = { strength: 'explicit' as const, policyVersion: 'v', basis: { via: 'listed' as const },
    actor: { source: 'feishu', id: 'ou_alice' }, scope: '' }
  const ticket = (reportAt: string): Ticket => ({ id: 't1', title: 'Refine Work', decisionId: 'd', channels: [], assignments: [{ id: 'a1',
    state: 'running', createdAt: ago(100_000), startedAt: ago(100_000), report: { state: 'ready', summary: 'PR updated', at: reportAt } }], inputs: [],
    undelivered: [], createdAt: ago(100_000), updatedAt: ago(100_000), mandate, origin: { triggerId: 'e0', triggerIds: ['e0'] },
    execution: { name: 'refine-work', directory: '/w/t1', assignment: '' }, follows: [{ thread: 'github:85', own: true }] })
  const acceptance = (id: string, commit: string, at: string) => ({ id, ticketId: 't1', assignmentId: 'a1', createdAt: at,
    startedAt: at, finishedAt: at, status: 'verified' as const, commit, pullRequest: pr, gates: [] })
  const row = () => ticketList(host, 'review', 0, 20).items.find(item => item.id === 't1')!
  const rowDisabled = () => ticketList(disabled, 'review', 0, 20).items.find(item => item.id === 't1')!
  const saveRun = (run: Record<string, unknown>) => {
    const runs = ((store.get('tester-run:t1') ?? []) as Record<string, unknown>[]).filter(item => item.head !== run.head)
    runs.push(run)
    store.set('tester-run:t1', runs)
  }

  store.threads.save({ key: 'github:85', ref: { source: 'github', id: '85' }, createdAt: ago(100_000), subscriptions: ['t1'], correlated: [],
    pending: [], meta: { number: 85, isPr: true, facts: {} } })
  store.tickets.save(ticket(ago(5_000)))
  store.set(KV.environment.acceptance('t1'), [acceptance('acc1', head, ago(6_000))])
  expect(row()).toMatchObject({ stage: 'review', action: 'acceptance-queued', review: { phase: 'acceptance-queued', head, prNumber: 85 } })
  expect(search(host, 'Refine Work', new TextCache(0)).tickets[0]).toMatchObject({ action: 'acceptance-queued',
    review: { phase: 'acceptance-queued', head, prNumber: 85 } })

  // An unstarted ready submission past the queue grace is exposed, instead of staying queued or claiming to verify.
  store.tickets.save(ticket(ago(2 * 60_000)))
  expect(row()).toMatchObject({ action: 'acceptance-timeout', review: { phase: 'acceptance-timeout', head } })

  // Queued runs stay queued until they exceed the scheduling grace; a live process signal is not needed for queued.
  store.tickets.save(ticket(ago(5_000)))
  saveRun({ ticketId: 't1', head, state: 'queued', step: 'queued', queuedAt: ago(2_000), updatedAt: ago(2_000) })
  expect(row()).toMatchObject({ action: 'acceptance-queued', review: { phase: 'acceptance-queued', head } })
  saveRun({ ticketId: 't1', head, state: 'queued', step: 'queued', queuedAt: ago(2 * 60_000), updatedAt: ago(2 * 60_000) })
  expect(row()).toMatchObject({ action: 'acceptance-timeout', review: { phase: 'acceptance-timeout', head } })

  // Running is shown only with a live task in this process within its persisted deadline.
  const running = { ticketId: 't1', head, state: 'running', step: 'session', queuedAt: ago(10_000), startedAt: ago(9_000),
    updatedAt: ago(1_000), deadlineAt: ago(-60_000) }
  saveRun(running)
  liveHead = head
  expect(row()).toMatchObject({ action: 'acceptance-running', review: { phase: 'acceptance-running', head, prNumber: 85 } })
  liveHead = undefined
  expect(row()).toMatchObject({ action: 'acceptance-timeout', review: { phase: 'acceptance-timeout', head } })
  liveHead = head
  saveRun({ ...running, deadlineAt: ago(1_000) })
  expect(row()).toMatchObject({ action: 'acceptance-timeout', review: { phase: 'acceptance-timeout', head } })

  liveHead = undefined
  appendTesterEvidence(store, { ticketId: 't1', head, verdict: 'fail', summary: 'Acceptance tester failed: tester Session did not finish within 600s',
    checks: [], failures: ['tester Session did not finish within 600s'], at: ago(8_000), error: 'tester Session did not finish within 600s' })
  expect(row()).toMatchObject({ action: 'acceptance-timeout', review: { phase: 'acceptance-timeout', head } })
  appendTesterEvidence(store, { ticketId: 't1', head, verdict: 'fail', summary: 'Missing edge case', checks: [], failures: ['empty input'], at: ago(7_000) })
  expect(row()).toMatchObject({ action: 'acceptance-failed', review: { phase: 'acceptance-failed', head } })
  appendTesterEvidence(store, { ticketId: 't1', head, verdict: 'pass', summary: 'Verified', checks: ['ran scenario'], failures: [], at: ago(6_000) })
  expect(row()).toMatchObject({ action: 'acceptance-result', review: { phase: 'acceptance-result', head } })

  appendReview(store, newReview({ ticketId: 't1', prNumber: 85, head, verdict: 'request_changes', summary: 'Fix the edge case',
    sessionId: 'master', hostAcceptanceId: 'acc1', createdAt: ago(5_000) }))
  expect(row()).toMatchObject({ action: 'revision', review: { phase: 'revision', head } })

  // Worker reports ready again on a new head: the old review and run for the previous head no longer describe it.
  store.tickets.save(ticket(ago(2_000)))
  store.set(KV.environment.acceptance('t1'), [acceptance('acc1', head, ago(6_000)), acceptance('acc2', nextHead, ago(3_000))])
  expect(row()).toMatchObject({ action: 'acceptance-queued', review: { phase: 'acceptance-queued', head: nextHead, prNumber: 85 } })
  expect(rowDisabled()).toMatchObject({ action: 'review', review: { phase: 'review', head: nextHead } })
  appendTesterEvidence(store, { ticketId: 't1', head: nextHead, verdict: 'pass', summary: 'Verified', checks: [], failures: [], at: ago(1_000) })
  expect(row()).toMatchObject({ action: 'acceptance-result', review: { phase: 'acceptance-result', head: nextHead } })

  appendReview(store, newReview({ ticketId: 't1', prNumber: 85, head: nextHead, verdict: 'approve', summary: 'Approved',
    sessionId: 'master', hostAcceptanceId: 'acc2', createdAt: ago(500) }))
  expect(row()).toMatchObject({ action: 'confirm', review: { phase: 'confirm', head: nextHead, prNumber: 85 } })

  // A conflicting PR leaves the review pipeline for the Working conflict state while the Worker rebases.
  store.tickets.save({ ...ticket(ago(2_000)), follows: [{ thread: 'github:85', own: true, merge: { conflict: true, observedAt: ago(100) } }] })
  expect(row()).toBeUndefined()
  expect(ticketList(host, 'working', 0, 20).items.find(item => item.id === 't1')).toMatchObject({
    stage: 'working', action: 'conflict', merge: { conflict: true } })
  store.tickets.save(ticket(ago(2_000)))
  expect(row()).toMatchObject({ action: 'confirm', review: { phase: 'confirm', head: nextHead } })
})
