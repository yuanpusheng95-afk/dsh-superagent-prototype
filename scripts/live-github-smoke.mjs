#!/usr/bin/env node
// Live closed-loop smoke against a DEDICATED test repository. It creates one docs-only smoke Issue, then waits for the
// running superagent deployment to produce an agent-authored PR, verified host acceptance + superagent approval,
// a merged commit containing that head, Issue closure, and the merge-scoped Release. It never writes production repos.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkHostAcceptance, readReviewDecision } from './host-gate.mjs'
import { releaseTagFor } from './code-merge.mjs'

export const LIVE_SMOKE_LABEL = 'dsh-live-smoke'
export function liveSmokeIssue({ stamp, agent, repo }) {
  const marker = `<!-- ${LIVE_SMOKE_LABEL}:${stamp} -->`
  return {
    title: `[live-smoke] README smoke ${stamp}`,
    body: `@${agent ?? 'agent'} This is a docs-only live smoke request from the owner.\n\nIn README.md, under a new "## Live smoke" heading, add exactly this line:\n\n\`Live smoke ${stamp}\`\n\nDo not change any other files or behavior. Run the normal checks and open a PR; wait for host verification and review.`,
    labels: [LIVE_SMOKE_LABEL],
    marker,
    ...(agent ? { assignee: agent } : {}),
    repo,
  }
}
export function findLinkedPr(events, pulls, issueNumber, agent, since) {
  for (const event of events ?? []) {
    const number = event?.source?.issue?.number
    if (event?.event === 'cross-referenced' && event?.source?.issue?.pull_request && number) {
      const pr = pulls.find(item => item.number === number)
      if (pr) return pr
    }
  }
  return (pulls ?? []).find(pr => pr.user?.login === agent && pr.created_at >= since
    && ((pr.body ?? '').includes(`#${issueNumber}`) || (pr.title ?? '').includes(`#${issueNumber}`) || (pr.title ?? '').includes('[live-smoke]'))) ?? null
}
export function liveSmokeOptions(argv = process.argv.slice(2), env = process.env) {
  const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined }
  const flag = name => argv.includes(name)
  const repo = option('--repo') || env.LIVE_GITHUB_SMOKE_REPO
  if (!repo || !/^[^/]+\/[^/]+$/.test(repo)) throw new Error('--repo owner/name (or LIVE_GITHUB_SMOKE_REPO) is required')
  const agent = option('--agent') || env.LIVE_GITHUB_SMOKE_AGENT
  if (!agent) throw new Error('--agent <agent-login> (or LIVE_GITHUB_SMOKE_AGENT) is required')
  const db = option('--db') || env.SUPERAGENT_STATE_DB || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite')
  if (!existsSync(db)) throw new Error(`state database not found: ${db}`)
  const timeoutSeconds = Number(option('--timeout-seconds') || 1800)
  const pollSeconds = Number(option('--poll-seconds') || 15)
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || !Number.isFinite(pollSeconds) || pollSeconds <= 0) throw new Error('timeout/poll must be positive numbers')
  return { repo, agent, db, timeoutSeconds, pollSeconds, stamp: option('--stamp') || new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15),
    existingIssue: option('--issue') ? Number(option('--issue')) : undefined, dryRun: flag('--dry-run'),
    out: option('--out') || join(dirname(db), 'nightly', `live-github-smoke-${option('--stamp') || new Date().toISOString().slice(0, 10)}.json`), titlePrefix: '[live-smoke]' }
}

function ghToken(repo, env = process.env) {
  const owner = repo.split('/')[0]
  if (env.GH_TOKEN) return env.GH_TOKEN
  return execFileSync('gh', ['auth', 'token', '--hostname', 'github.com', '--user', owner], { env: { ...env, GH_CONFIG_DIR: env.CODING_LANE_GH_CONFIG || join(homedir(), '.config', 'gh') }, encoding: 'utf8' }).trim()
}
function client(repo, env = process.env) {
  const token = ghToken(repo, env)
  return async (method, path, body) => {
    const response = await fetch(`https://api.github.com${path.startsWith('/') ? path : `/${path}`}`, {
      method, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    let parsed
    try { parsed = text ? JSON.parse(text) : undefined } catch { parsed = text }
    if (!response.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${response.status} ${String(parsed?.message ?? parsed ?? '').slice(0, 300)}`)
    return { data: parsed, headers: response.headers }
  }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function runLiveSmoke(options, { api = client(options.repo), now = () => Date.now(), pause = sleep } = {}) {
  const startedAt = new Date(now()).toISOString()
  let issue
  if (options.existingIssue) {
    issue = (await api('GET', `/repos/${options.repo}/issues/${options.existingIssue}`)).data
  } else {
    const plan = liveSmokeIssue({ stamp: options.stamp, agent: options.agent, repo: options.repo })
    issue = (await api('POST', `/repos/${options.repo}/issues`, { title: plan.title, body: plan.body, labels: plan.labels })).data
  }
  if (!issue?.number) throw new Error('GitHub did not return an issue number')
  const deadline = now() + options.timeoutSeconds * 1000
  const read = async path => {
    for (;;) {
      try { return await api('GET', path) } catch (error) {
        if (now() > deadline || !/fetch failed|HTTP 5\d\d|HTTP 429/.test(String(error?.message ?? error))) throw error
        await pause(options.pollSeconds * 1000)
      }
    }
  }
  let pr
  for (;;) {
    const pulls = (await read(`/repos/${options.repo}/pulls?state=all&sort=created&direction=desc&per_page=100`)).data
    const events = (await read(`/repos/${options.repo}/issues/${issue.number}/timeline?per_page=100`)).data
    pr = findLinkedPr(events, pulls, issue.number, options.agent, startedAt)
    if (pr) break
    if (now() > deadline) throw new Error(`timed out waiting for an agent-authored PR linked to issue #${issue.number}`)
    await pause(options.pollSeconds * 1000)
  }
  for (;;) {
    pr = (await read(`/repos/${options.repo}/pulls/${pr.number}`)).data
    if (pr.state === 'closed' && pr.merged_at) break
    if (pr.state === 'closed' && !pr.merged_at) throw new Error(`live smoke PR #${pr.number} closed without merge`)
    if (now() > deadline) throw new Error(`timed out waiting for PR #${pr.number} to merge`)
    await pause(options.pollSeconds * 1000)
  }
  if (pr.user?.login !== options.agent) throw new Error(`PR #${pr.number} author ${pr.user?.login} != expected agent ${options.agent}`)
  const files = (await read(`/repos/${options.repo}/pulls/${pr.number}/files?per_page=100`)).data
  if (!files.some(file => file.filename === 'README.md' && String(file.patch ?? '').includes('Live smoke '))) throw new Error(`PR #${pr.number} did not change README.md with the smoke marker`)
  const mergeCommit = (await read(`/repos/${options.repo}/commits/${pr.merge_commit_sha}`)).data
  if (!mergeCommit.parents?.some(parent => parent.sha === pr.head.sha)) throw new Error(`merge commit ${pr.merge_commit_sha} does not include reviewed head ${pr.head.sha}`)
  const closedIssue = (await read(`/repos/${options.repo}/issues/${issue.number}`)).data
  if (closedIssue.state !== 'closed') throw new Error(`Issue #${issue.number} was not closed`)
  const acceptance = checkHostAcceptance({ prNumber: pr.number, head: pr.head.sha, dbPath: options.db })
  if (!acceptance.verified) throw new Error(`local host acceptance failed: ${acceptance.reason}`)
  const review = readReviewDecision({ ticketId: acceptance.ticketId, head: pr.head.sha, prNumber: pr.number, dbPath: options.db })
  if (!review.approved) throw new Error(`local superagent review failed: ${review.reason}`)
  const tag = releaseTagFor(pr.merge_commit_sha, pr.merged_at)
  let release
  for (;;) {
    try { release = (await read(`/repos/${options.repo}/releases/tags/${tag}`)).data; break } catch (error) {
      if (now() > deadline) throw new Error(`release ${tag} not found: ${error.message}`)
      await pause(options.pollSeconds * 1000)
    }
  }
  return { ok: true, repo: options.repo, agent: options.agent, issue: { number: issue.number, url: issue.html_url }, pr: { number: pr.number, url: pr.html_url, head: pr.head.sha, mergeCommit: pr.merge_commit_sha, mergedAt: pr.merged_at }, acceptance, review, release: { tag: release.tag_name, url: release.html_url } }
}

async function main() {
  const options = liveSmokeOptions()
  if (options.dryRun) {
    const plan = liveSmokeIssue({ stamp: options.stamp, agent: options.agent, repo: options.repo })
    console.log(JSON.stringify({ dryRun: true, repo: options.repo, agent: options.agent, issue: plan, expectedEvidence: ['PR authored by agent', 'README.md smoke marker', 'host acceptance verified', 'superagent review approved', 'merge commit includes PR head', 'Issue closed', 'merge-scoped Release'] }, null, 2))
    return
  }
  const result = await runLiveSmoke(options)
  mkdirSync(dirname(options.out), { recursive: true })
  writeFileSync(options.out, JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result, null, 2))
  console.log(`live GitHub smoke: ok → ${options.out}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 })
}
