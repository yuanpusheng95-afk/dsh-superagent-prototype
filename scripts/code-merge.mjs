#!/usr/bin/env node
// Mechanical evidence-gated merge. It requires an approved superagent review and verified host acceptance for the
// exact PR head, re-runs the repository check on a fresh snapshot, then merges with the reviewed SHA pinned.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkHostAcceptance, readReviewDecision } from './host-gate.mjs'

const PNPM = '/Users/zzsy/Library/pnpm/pnpm'
const GATE_COMMAND = `${PNPM} install --frozen-lockfile --prefer-offline && ${PNPM} check`
const GATE_TIMEOUT_MS = 360_000
const GH = process.env.GH_MERGE_GH_CLI || '/usr/local/bin/gh'

function parseArgs(argv) {
  const numbers = []
  const options = { configDir: process.env.COPY_REVIEWER_GH_CONFIG || `${process.env.HOME}/.config/gh` }
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]
    if (value.startsWith('--')) options[value.slice(2)] = argv[++i]
    else if (/^\d+$/.test(value)) numbers.push(Number(value))
    else throw new Error(`Unknown argument: ${value}`)
  }
  if (numbers.length !== 1 || !options.repo) throw new Error('Usage: node scripts/code-merge.mjs <pr> --repo owner/name --head sha [--workdir path] [--author login]')
  return { number: numbers[0], options }
}

function latestReviewsByLogin(reviews) {
  const latest = new Map()
  for (const review of [...reviews].filter(review => review.state && review.state !== 'PENDING' && review.state !== 'COMMENTED')
    .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)))) {
    latest.set(review.user?.login ?? '', review)
  }
  return latest
}
/** Human or automated GitHub reviews still blocking this merge; only the latest substantive review of each reviewer counts. */
export function outstandingChangeRequests(reviews) {
  return [...latestReviewsByLogin(reviews).values()].filter(review => review.state === 'CHANGES_REQUESTED')
}
export function mergeCommitIncludesHead(parents, head) {
  return Array.isArray(parents) && parents.some(parent => parent?.sha === head)
}
/** Re-check the evidence chain immediately before merge; returns a refusal reason or undefined when safe. */
export function preMergeError({ state, draft, headSha, mergeable, mergeableState, reviews, reviewedHead, reviewApproved }) {
  if (state !== 'open' || draft) return 'PR is no longer open before merge'
  if (headSha !== reviewedHead) return `PR head changed during the evidence gate; refusing to merge (${headSha})`
  if (mergeable !== true || mergeableState !== 'clean') return `PR is not cleanly mergeable before merge (${mergeableState})`
  if (outstandingChangeRequests(reviews).length > 0) return 'PR has an outstanding CHANGES_REQUESTED review before merge; refusing to merge'
  if (!reviewApproved) return `PR has no approved superagent review for ${reviewedHead} before merge`
  return undefined
}

async function main() {
  const { number, options } = parseArgs(process.argv.slice(2))
  const repo = options.repo
  const author = options.author || 'yuanps'
  if (!options.head) throw new Error('--head is required')
  const token = execFileSync(GH, ['auth', 'token', '--hostname', 'github.com', '--user', repo.split('/')[0]], {
    env: { ...process.env, GH_CONFIG_DIR: options.configDir }, encoding: 'utf8',
  }).trim()
  if (!token) throw new Error(`No GitHub token for reviewer/merger ${repo.split('/')[0]}`)
  const base = `https://api.github.com/repos/${repo}`
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }
  async function json(method, path, body) {
    let lastError
    for (let attempt = 0; attempt < 3; attempt++) {
      let response
      try {
        response = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(45_000) })
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : ''
        lastError = new Error(`${method} ${path}: fetch failed${cause}`)
        if (attempt < 2) { await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1))); continue }
        throw lastError
      }
      const text = await response.text()
      if (response.ok) return text ? JSON.parse(text) : {}
      if (response.status >= 500 && attempt < 2) { await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1))); continue }
      throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
    }
    throw lastError
  }
  const hostAcceptance = checkHostAcceptance({ prNumber: number, head: options.head })
  if (!hostAcceptance.verified) throw new Error(`Host acceptance is not verified for PR #${number} at ${options.head}: ${hostAcceptance.reason}`)
  const review = readReviewDecision({ ticketId: hostAcceptance.ticketId, head: options.head })
  if (!review.approved) throw new Error(`No approved superagent review for PR #${number} at ${options.head}: ${review.reason}`)
  const pr = await json('GET', `/pulls/${number}`)
  if (pr.state !== 'open' || pr.draft) throw new Error(`PR #${number} is not open and non-draft`)
  if (pr.base?.ref !== 'main') throw new Error(`PR #${number} does not target main`)
  if (pr.user?.login !== author) throw new Error(`PR #${number} author ${pr.user?.login} is not ${author}`)
  if (pr.head?.sha !== options.head) throw new Error(`PR #${number} head ${pr.head?.sha} is not the reviewed commit ${options.head}`)
  if (pr.mergeable !== true || pr.mergeable_state !== 'clean') throw new Error(`PR #${number} is not cleanly mergeable (${pr.mergeable_state})`)
  if (!pr.changed_files) throw new Error(`PR #${number} changes no files`)
  if ((pr.additions ?? 0) + (pr.deletions ?? 0) >= 200) throw new Error(`PR #${number} changes ${pr.additions}+${pr.deletions} lines; evidence-gated auto-merge requires fewer than 200 changed lines`)
  const reviews = await json('GET', `/pulls/${number}/reviews?per_page=100`)
  if (outstandingChangeRequests(reviews).length > 0) throw new Error(`PR #${number} has an outstanding CHANGES_REQUESTED review`)
  const workdir = options.workdir || hostAcceptance.directory
  if (!workdir) throw new Error('No ticket workdir is available for the reviewed snapshot')
  const temp = mkdtempSync(join(tmpdir(), 'dsh-code-gate-'))
  try {
    const head = spawnSync('git', ['-C', workdir, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    if (head.status !== 0 || head.stdout.trim() !== pr.head.sha) throw new Error(`Workdir ${workdir} is not checked out at reviewed head ${pr.head.sha}`)
    const archive = join(temp, 'source.tar')
    const packed = spawnSync('git', ['-C', workdir, 'archive', '--format=tar', pr.head.sha], { maxBuffer: 64 * 1024 * 1024 })
    if (packed.status !== 0) throw new Error(`Could not archive reviewed head: ${String(packed.stderr ?? '')}`)
    writeFileSync(archive, packed.stdout)
    const unpack = spawnSync('tar', ['-xf', archive, '-C', temp], { encoding: 'utf8' })
    if (unpack.status !== 0) throw new Error(`Could not extract reviewed snapshot: ${unpack.stderr}`)
    if (!existsSync(join(temp, 'package.json'))) throw new Error('Reviewed snapshot has no package.json')
    const env = { ...process.env, PATH: `/usr/local/bin:/usr/bin:/bin:/Users/zzsy/Library/pnpm:${process.env.PATH ?? ''}`, CI: '1' }
    delete env.GIT_CONFIG_GLOBAL
    delete env.GIT_CONFIG_NOSYSTEM
    delete env.GIT_CONFIG_COUNT
    delete env.GIT_CONFIG_PARAMETERS
    const started = Date.now()
    const gate = spawnSync('/bin/sh', ['-c', GATE_COMMAND], { cwd: temp, env, encoding: 'utf8', timeout: GATE_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 })
    const seconds = Math.round((Date.now() - started) / 1000)
    const output = `${gate.stdout ?? ''}\n${gate.stderr ?? ''}`.trim()
    if (gate.error) throw new Error(`Gate could not run: ${gate.error.message}`)
    if (gate.status !== 0) throw new Error(`Repository gate failed for PR #${number}; nothing was merged.\n${output.slice(-3000)}`)
    console.log(`PR #${number}: mechanical gate passed in ${seconds}s; rechecking evidence before merge`)
    const beforeMerge = await json('GET', `/pulls/${number}`)
    const beforeReviews = await json('GET', `/pulls/${number}/reviews?per_page=100`)
    const freshHost = checkHostAcceptance({ prNumber: number, head: options.head })
    const freshReview = freshHost.verified ? readReviewDecision({ ticketId: freshHost.ticketId, head: options.head }) : { approved: false }
    const refusal = preMergeError({ state: beforeMerge.state, draft: beforeMerge.draft, headSha: beforeMerge.head?.sha,
      mergeable: beforeMerge.mergeable, mergeableState: beforeMerge.mergeable_state, reviews: beforeReviews,
      reviewedHead: pr.head.sha, reviewApproved: freshHost.verified && freshReview.approved === true })
    if (refusal) throw new Error(`PR #${number}: ${refusal}`)
    const evidence = `This is by an automated agent, not a human.\n\nSuperagent review ${review.reviewId} approved head \`${pr.head.sha}\`. Host acceptance ${freshHost.acceptanceId} verified. Mechanical repository gate passed in ${seconds}s.\n\n- Command: \`${GATE_COMMAND}\`\n- Reviewed head: \`${pr.head.sha}\`\n- Host acceptance: \`${freshHost.acceptanceId}\``
    await json('POST', `/issues/${number}/comments`, { body: `${evidence}\n<!-- dsh-gate:${pr.head.sha} -->` })
    let merged
    try {
      merged = await json('PUT', `/pulls/${number}/merge`, { sha: pr.head.sha, merge_method: 'merge',
        commit_title: `${pr.title} (#${number})`, commit_message: 'Superagent-reviewed merge: host acceptance verified, superagent approval recorded for this head, and repository checks passed.' })
    } catch (error) {
      // A response can be lost after GitHub already merged; only treat it as success when GitHub confirms this head is merged.
      const after = await json('GET', `/pulls/${number}`)
      if (after.merged === true && after.head?.sha === pr.head.sha && after.merge_commit_sha) merged = { merged: true, sha: after.merge_commit_sha }
      else throw error
    }
    if (!merged.merged) throw new Error(`GitHub refused merge: ${merged.message ?? 'unknown reason'}`)
    const mergedPr = await json('GET', `/pulls/${number}`)
    if (mergedPr.merged !== true || mergedPr.head?.sha !== pr.head.sha || mergedPr.merge_commit_sha !== merged.sha) {
      throw new Error(`Merge evidence mismatch for PR #${number}: reviewed ${pr.head.sha}, merged PR head ${mergedPr.head?.sha}, merge commit ${mergedPr.merge_commit_sha}, reported ${merged.sha}`)
    }
    const mergeCommit = await json('GET', `/git/commits/${merged.sha}`)
    if (!mergeCommitIncludesHead(mergeCommit.parents, pr.head.sha)) throw new Error(`Merge commit ${merged.sha} does not include reviewed head ${pr.head.sha} as a parent`)
    console.log(`PR #${number}: superagent review ${review.reviewId} and host acceptance ${freshHost.acceptanceId} verified on ${pr.head.sha}; gate passed in ${seconds}s; merged as ${merged.sha}`)
    return merged.sha
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}