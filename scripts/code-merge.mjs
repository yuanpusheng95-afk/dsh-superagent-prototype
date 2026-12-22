#!/usr/bin/env node
// Evidence-gated merge for the general coding lane. Requires an APPROVED review at the current head,
// reruns the repository checks on a clean snapshot of that head, then merges with the reviewed SHA pinned.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PNPM = '/Users/zzsy/Library/pnpm/pnpm'
const GATE_COMMAND = `${PNPM} install --frozen-lockfile --prefer-offline && ${PNPM} check`
const GATE_TIMEOUT_MS = 360_000

function parseArgs(argv) {
  const numbers = []
  const options = { configDir: process.env.COPY_REVIEWER_GH_CONFIG || `${process.env.HOME}/.config/gh` }
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]
    if (value.startsWith('--')) options[value.slice(2)] = argv[++i]
    else if (/^\d+$/.test(value)) numbers.push(Number(value))
    else throw new Error(`Unknown argument: ${value}`)
  }
  if (numbers.length !== 1 || !options.repo) throw new Error('Usage: node scripts/code-merge.mjs <pr> --workdir <checked-out-head> --repo owner/name --head sha [--reviewer login] [--author login]')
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
/** Reviews still blocking the merge: only the latest substantive review of each reviewer counts after a resubmission. */
export function outstandingChangeRequests(reviews) {
  return [...latestReviewsByLogin(reviews).values()].filter(review => review.state === 'CHANGES_REQUESTED')
}
export function reviewerDecision(reviews, reviewer, head) {
  const latest = latestReviewsByLogin(reviews).get(reviewer)
  const marker = `reviewed head \`${head}\``
  if (latest?.state === 'APPROVED' && latest.commit_id === head && String(latest.body ?? '').includes(marker)) return 'approved'
  if (latest?.state === 'CHANGES_REQUESTED') return 'changes-requested'
  return 'missing'
}
export function mergeCommitIncludesHead(parents, head) {
  return Array.isArray(parents) && parents.some(parent => parent?.sha === head)
}
/** Re-check the complete evidence chain immediately before merge; returns a refusal reason or undefined when safe. */
export function preMergeError({ state, draft, headSha, mergeable, mergeableState, reviews, reviewer, reviewedHead }) {
  if (state !== 'open' || draft) return 'PR is no longer open before merge'
  if (headSha !== reviewedHead) return `PR head changed during the evidence gate; refusing to merge (${headSha})`
  if (mergeable !== true || mergeableState !== 'clean') return `PR is not cleanly mergeable before merge (${mergeableState})`
  if (outstandingChangeRequests(reviews).length > 0) return 'PR has an outstanding CHANGES_REQUESTED review before merge; refusing to merge'
  if (reviewerDecision(reviews, reviewer, reviewedHead) !== 'approved') return `PR has no valid @${reviewer} approval for ${reviewedHead} before merge`
  return undefined
}

async function main() {
  const { number, options } = parseArgs(process.argv.slice(2))
  const repo = options.repo
  const reviewer = options.reviewer || repo.split('/')[0]
  const author = options.author || 'yuanps'
  if (!options.head) throw new Error('--head is required')
  const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com', '--user', reviewer], {
    env: { ...process.env, GH_CONFIG_DIR: options.configDir }, encoding: 'utf8',
  }).trim()
  if (!token) throw new Error(`No GitHub token for reviewer ${reviewer}`)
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
  const decision = reviewerDecision(reviews, reviewer, pr.head.sha)
  if (decision !== 'approved') throw new Error(`PR #${number} has no APPROVED review by @${reviewer} on ${pr.head.sha} (${decision})`)
  if (!options.workdir) throw new Error('--workdir with the checked-out PR head is required')
  const temp = mkdtempSync(join(tmpdir(), 'dsh-code-gate-'))
  try {
    const head = spawnSync('git', ['-C', options.workdir, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    if (head.status !== 0 || head.stdout.trim() !== pr.head.sha) throw new Error(`Workdir ${options.workdir} is not checked out at reviewed head ${pr.head.sha}`)
    const archive = join(temp, 'source.tar')
    const packed = spawnSync('git', ['-C', options.workdir, 'archive', '--format=tar', pr.head.sha], { maxBuffer: 64 * 1024 * 1024 })
    if (packed.status !== 0) throw new Error(`Could not archive reviewed head: ${String(packed.stderr ?? '')}`)
    writeFileSync(archive, packed.stdout)
    const unpack = spawnSync('tar', ['-xf', archive, '-C', temp], { encoding: 'utf8' })
    if (unpack.status !== 0) throw new Error(`Could not extract reviewed snapshot: ${unpack.stderr}`)
    const root = temp
    if (!root || !existsSync(join(root, 'package.json'))) throw new Error('Reviewed snapshot has no package.json')
    const env = { ...process.env, PATH: `/usr/local/bin:/usr/bin:/bin:/Users/zzsy/Library/pnpm:${process.env.PATH ?? ''}`, CI: '1' }
    delete env.GIT_CONFIG_GLOBAL
    delete env.GIT_CONFIG_NOSYSTEM
    delete env.GIT_CONFIG_COUNT
    delete env.GIT_CONFIG_PARAMETERS
    const started = Date.now()
    const gate = spawnSync('/bin/sh', ['-c', GATE_COMMAND], { cwd: root, env, encoding: 'utf8', timeout: GATE_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 })
    const seconds = Math.round((Date.now() - started) / 1000)
    const output = `${gate.stdout ?? ''}\n${gate.stderr ?? ''}`.trim()
    if (gate.error) throw new Error(`Gate could not run: ${gate.error.message}`)
    if (gate.status !== 0) {
      const detail = output.slice(-3500)
      await json('POST', `/pulls/${number}/reviews`, { commit_id: pr.head.sha, event: 'REQUEST_CHANGES',
        body: `This is by an automated agent, not a human.\n\nEvidence gate failed for head \`${pr.head.sha}\`.\n\nCommand: \`${GATE_COMMAND}\`\nExit: ${gate.status ?? gate.signal} · ${seconds}s\n\n\`\`\`\n${detail}\n\`\`\`` })
      throw new Error(`Gate failed for PR #${number}; posted REQUEST_CHANGES with output tail`)
    }
    console.log(`PR #${number}: gate passed in ${seconds}s; posting evidence and merging`)
    // The gate takes about a minute. Re-check that the PR still points at the reviewed head and still has a valid approval.
    const beforeMerge = await json('GET', `/pulls/${number}`)
    const beforeReviews = await json('GET', `/pulls/${number}/reviews?per_page=100`)
    const refusal = preMergeError({ state: beforeMerge.state, draft: beforeMerge.draft, headSha: beforeMerge.head?.sha,
      mergeable: beforeMerge.mergeable, mergeableState: beforeMerge.mergeable_state, reviews: beforeReviews, reviewer, reviewedHead: pr.head.sha })
    if (refusal) throw new Error(`PR #${number}: ${refusal}`)
    const evidence = `This is by an automated agent, not a human.\n\nEvidence gate passed for head \`${pr.head.sha}\` in ${seconds}s.\n\n- Command: \`${GATE_COMMAND}\`\n- Result: exit 0\n- Reviewed head: \`${pr.head.sha}\``
    await json('POST', `/issues/${number}/comments`, { body: `${evidence}\n<!-- dsh-gate:${pr.head.sha} -->` })
    let merged
    try {
      merged = await json('PUT', `/pulls/${number}/merge`, { sha: pr.head.sha, merge_method: 'merge',
        commit_title: `${pr.title} (#${number})`, commit_message: 'Evidence-gated merge: independent review approved; repository checks passed on the reviewed head.' })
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
    console.log(`PR #${number}: Reviewer approval verified on ${pr.head.sha}; gate passed in ${seconds}s; merged as ${merged.sha}`)
    return merged.sha
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
