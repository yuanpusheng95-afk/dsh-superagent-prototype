#!/usr/bin/env node
// Mechanical evidence-gated merge. It requires an approved superagent review and verified host acceptance for the
// exact PR head, re-runs the repository check on a fresh snapshot, then merges with the reviewed SHA pinned.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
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
/** Unique, merge-scoped release tag used as release provenance for a verified merge. */
export function releaseTagFor(sha, mergedAt) {
  const date = String(mergedAt ?? '').slice(0, 10).replaceAll('-', '') || 'unknown-date'
  return `dsh-${date}-${String(sha ?? '').slice(0, 8)}`
}
/**
 * Login whose GitHub APPROVED review mirrors the DSH superagent decision. GitHub rejects a review from the PR author's
 * own account, so an owner-authored PR (such as a nightly publication PR) is mirrored by the agent account instead.
 */
export function approvalMirrorLogin({ prAuthor, owner, agent }) {
  if (prAuthor !== owner) return owner
  return agent && agent !== prAuthor ? agent : undefined
}
const TEST_FILE = /(?:^|\/)[^/]+\.(?:spec|test)\.(?:ts|tsx)$/
const PRODUCTION_SOURCE = /^src\/(?:.*\/)?[^/]+\.(?:ts|tsx)$/

/** Refusal reason when production source changed without any changed test file, or undefined when the scope is allowed. */
function testScopeError(changedPaths) {
  const paths = changedPaths.map(path => String(path).replaceAll('\\', '/').replace(/^\.\//, ''))
  const production = paths.filter(path => PRODUCTION_SOURCE.test(path) && !TEST_FILE.test(path))
  if (production.length === 0 || paths.some(path => TEST_FILE.test(path))) return undefined
  return `PR changes production source (${production.join(', ')}) without adding or modifying a test file (*.spec.ts, *.spec.tsx, *.test.ts, *.test.tsx); refusing to merge`
}

/** Re-check the evidence chain immediately before merge; returns a refusal reason or undefined when safe. */
export function preMergeError({ state, draft, headSha, mergeable, mergeableState, reviews, reviewedHead, reviewApproved, changedPaths }) {
  if (state !== 'open' || draft) return 'PR is no longer open before merge'
  if (headSha !== reviewedHead) return `PR head changed during the evidence gate; refusing to merge (${headSha})`
  // `blocked` is expected while branch protection waits for the mirrored approval this script posts next.
  if (mergeable !== true || mergeableState === 'dirty' || mergeableState === 'draft') return `PR is not cleanly mergeable before merge (${mergeableState})`
  if (outstandingChangeRequests(reviews).length > 0) return 'PR has an outstanding CHANGES_REQUESTED review before merge; refusing to merge'
  if (!reviewApproved) return `PR has no approved superagent review for ${reviewedHead} before merge`
  if (changedPaths !== undefined) {
    if (!Array.isArray(changedPaths)) return 'PR changed paths are unavailable before merge; refusing to merge without test-scope evidence'
    const scopeError = testScopeError(changedPaths)
    if (scopeError) return scopeError
  }
  return undefined
}

async function main() {
  const { number, options } = parseArgs(process.argv.slice(2))
  const repo = options.repo
  const author = options.author || 'yuanps'
  if (!options.head) throw new Error('--head is required')
  const owner = repo.split('/')[0]
  const tokenFor = login => {
    try {
      return execFileSync(GH, ['auth', 'token', '--hostname', 'github.com', '--user', login], {
        env: { ...process.env, GH_CONFIG_DIR: options.configDir }, encoding: 'utf8',
      }).trim()
    } catch { return '' }
  }
  const token = tokenFor(owner)
  if (!token) throw new Error(`No GitHub token for reviewer/merger ${owner}`)
  const base = `https://api.github.com/repos/${repo}`
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  async function json(method, path, body, authToken = token) {
    const requestHeaders = { ...headers, Authorization: `Bearer ${authToken}` }
    let lastError
    for (let attempt = 0; attempt < 3; attempt++) {
      let response
      try {
        response = await fetch(`${base}${path}`, { method, headers: requestHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
  const review = readReviewDecision({ ticketId: hostAcceptance.ticketId, head: options.head, prNumber: number })
  if (!review.approved) throw new Error(`No approved superagent review for PR #${number} at ${options.head}: ${review.reason}`)
  let pr = await json('GET', `/pulls/${number}`)
  // GitHub computes mergeability asynchronously after pushes or protection changes; a transient unknown is not a refusal.
  for (let attempt = 0; attempt < 8 && (pr.mergeable === null || pr.mergeable === undefined || pr.mergeable_state === 'unknown'); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    pr = await json('GET', `/pulls/${number}`)
  }
  if (pr.state !== 'open' || pr.draft) throw new Error(`PR #${number} is not open and non-draft`)
  if (pr.base?.ref !== 'main') throw new Error(`PR #${number} does not target main`)
  if (pr.user?.login !== author && !hostAcceptance.sourcePr) throw new Error(`PR #${number} author ${pr.user?.login} is not ${author}`)
  const mirrorLogin = approvalMirrorLogin({ prAuthor: pr.user?.login, owner, agent: author })
  if (!mirrorLogin) throw new Error(`PR #${number} is authored by ${pr.user?.login} and no other GitHub account is available to mirror the superagent approval`)
  const mirrorToken = mirrorLogin === owner ? token : tokenFor(mirrorLogin)
  if (!mirrorToken) throw new Error(`No GitHub token for approval mirror account ${mirrorLogin} on PR #${number}`)
  if (pr.head?.sha !== options.head) throw new Error(`PR #${number} head ${pr.head?.sha} is not the reviewed commit ${options.head}`)
  if (pr.mergeable !== true || pr.mergeable_state === 'dirty' || pr.mergeable_state === 'draft') throw new Error(`PR #${number} is not cleanly mergeable (${pr.mergeable_state})`)
  if (!pr.changed_files) throw new Error(`PR #${number} changes no files`)
  const reviews = await json('GET', `/pulls/${number}/reviews?per_page=100`)
  if (outstandingChangeRequests(reviews).length > 0) throw new Error(`PR #${number} has an outstanding CHANGES_REQUESTED review`)
  const workdir = options.workdir || hostAcceptance.directory
  if (!workdir) throw new Error('No ticket workdir is available for the reviewed snapshot')
  if (typeof pr.base?.sha !== 'string' || typeof pr.head?.sha !== 'string') throw new Error(`Could not determine changed paths for PR #${number}; refusing to merge`)
  const diff = spawnSync('git', ['-C', workdir, 'diff', '--name-only', `${pr.base.sha}...${pr.head.sha}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (diff.error || diff.status !== 0) {
    throw new Error(`Could not determine changed paths for PR #${number}; refusing to merge: ${(diff.stderr || diff.stdout || diff.error?.message || '').slice(-1200)}`)
  }
  const changedPaths = diff.stdout.split('\n').map(line => line.trimEnd()).filter(Boolean)
  if (typeof pr.base?.sha === 'string') {
    const red = spawnSync(process.execPath, [fileURLToPath(new URL('./red-check.mjs', import.meta.url)),
      '--workdir', workdir, '--base', pr.base.sha, '--head', pr.head.sha], { encoding: 'utf8', timeout: 480_000, maxBuffer: 32 * 1024 * 1024 })
    if (red.stdout) process.stdout.write(red.stdout)
    if (red.stderr) process.stderr.write(red.stderr)
    if (red.status !== 0) throw new Error(`Red-test evidence failed for PR #${number}; nothing was merged.\n${(red.stderr || red.stdout || '').slice(-2500)}`)
    const broken = spawnSync(process.execPath, [fileURLToPath(new URL('./break-check.mjs', import.meta.url)),
      '--workdir', workdir, '--base', pr.base.sha, '--head', pr.head.sha], { encoding: 'utf8', timeout: 480_000, maxBuffer: 32 * 1024 * 1024 })
    if (broken.stdout) process.stdout.write(broken.stdout)
    if (broken.stderr) process.stderr.write(broken.stderr)
    if (broken.status !== 0) throw new Error(`Break-check evidence failed for PR #${number}; nothing was merged.\n${(broken.stderr || broken.stdout || '').slice(-2500)}`)
  }
  const temp = mkdtempSync(join(tmpdir(), 'dsh-code-gate-'))
  const worktree = join(temp, 'repo')
  let added = false
  try {
    const head = spawnSync('git', ['-C', workdir, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    if (head.status !== 0 || head.stdout.trim() !== pr.head.sha) throw new Error(`Workdir ${workdir} is not checked out at reviewed head ${pr.head.sha}`)
    const add = spawnSync('git', ['-C', workdir, 'worktree', 'add', '--detach', worktree, pr.head.sha], { encoding: 'utf8' })
    if (add.status !== 0) throw new Error(`Could not create merged-result gate worktree: ${add.stderr ?? add.stdout}`)
    added = true
    const fetch = spawnSync('git', ['-C', worktree, 'fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main'], {
      encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
    })
    if (fetch.status !== 0) throw new Error(`Could not fetch latest main for the merged-result gate: ${(fetch.stderr || fetch.stdout || '').slice(-1200)}`)
    const mainSha = spawnSync('git', ['-C', worktree, 'rev-parse', 'refs/remotes/origin/main'], { encoding: 'utf8' }).stdout.trim()
    if (!/^[0-9a-f]{40}$/.test(mainSha)) throw new Error('Could not determine current main for the merged-result gate')
    const merge = spawnSync('git', ['-C', worktree, '-c', 'user.name=dsh-superagent-gate', '-c', 'user.email=dsh-superagent-gate@localhost',
      'merge', '--no-edit', mainSha], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (merge.status !== 0) throw new Error(`PR #${number} does not merge cleanly with current main ${mainSha}: ${(merge.stderr || merge.stdout || '').slice(-1500)}`)
    if (!existsSync(join(worktree, 'package.json'))) throw new Error('Merged-result snapshot has no package.json')
    const env = { ...process.env, PATH: `/usr/local/bin:/usr/bin:/bin:/Users/zzsy/Library/pnpm:${process.env.PATH ?? ''}`, CI: '1' }
    delete env.GIT_CONFIG_GLOBAL
    delete env.GIT_CONFIG_NOSYSTEM
    delete env.GIT_CONFIG_COUNT
    delete env.GIT_CONFIG_PARAMETERS
    const started = Date.now()
    const gate = spawnSync('/bin/sh', ['-c', GATE_COMMAND], { cwd: worktree, env, encoding: 'utf8', timeout: GATE_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 })
    const seconds = Math.round((Date.now() - started) / 1000)
    const output = `${gate.stdout ?? ''}\n${gate.stderr ?? ''}`.trim()
    if (gate.error) throw new Error(`Gate could not run: ${gate.error.message}`)
    if (gate.status !== 0) throw new Error(`Merged-result repository gate failed for PR #${number} with main ${mainSha}; nothing was merged.\n${output.slice(-3000)}`)
    console.log(`PR #${number}: mechanical gate passed in ${seconds}s; rechecking evidence before merge`)
    const beforeMerge = await json('GET', `/pulls/${number}`)
    const currentMain = await json('GET', '/git/ref/heads/main')
    if (currentMain.object?.sha !== mainSha) throw new Error(`main moved from ${mainSha} to ${currentMain.object?.sha} during the merged-result gate; refusing to merge the stale result`)
    const beforeReviews = await json('GET', `/pulls/${number}/reviews?per_page=100`)
    const freshHost = checkHostAcceptance({ prNumber: number, head: options.head })
    const freshReview = freshHost.verified ? readReviewDecision({ ticketId: freshHost.ticketId, head: options.head, prNumber: number }) : { approved: false }
    const refusal = preMergeError({ state: beforeMerge.state, draft: beforeMerge.draft, headSha: beforeMerge.head?.sha,
      mergeable: beforeMerge.mergeable, mergeableState: beforeMerge.mergeable_state, reviews: beforeReviews,
      reviewedHead: pr.head.sha, reviewApproved: freshHost.verified && freshReview.approved === true, changedPaths })
    if (refusal) throw new Error(`PR #${number}: ${refusal}`)
    const approvalMarker = `<!-- dsh-superagent-approval:${review.reviewId} -->`
    const alreadyApproved = beforeReviews.some(item => item.user?.login === mirrorLogin && item.state === 'APPROVED'
      && item.commit_id === pr.head.sha && String(item.body ?? '').includes(approvalMarker))
    if (!alreadyApproved) {
      await json('POST', `/pulls/${number}/reviews`, { commit_id: pr.head.sha, event: 'APPROVE',
        body: `This is by an automated agent, not a human.\n\nMirror of DSH superagent review ${review.reviewId}: approved reviewed head \`${pr.head.sha}\`. Host acceptance ${freshHost.acceptanceId} verified; merged-result repository gate passed in ${seconds}s.\n\n${approvalMarker}` }, mirrorToken)
    }
    const statusContext = 'dsh/superagent-evidence'
    await json('POST', `/statuses/${pr.head.sha}`, { state: 'success', context: statusContext,
      description: `superagent ${review.reviewId}; host ${freshHost.acceptanceId}; merged-result gate passed`,
      target_url: `https://github.com/${repo}/pull/${number}` })
    const evidence = `This is by an automated agent, not a human.\n\nSuperagent review ${review.reviewId} approved head \`${pr.head.sha}\`. Host acceptance ${freshHost.acceptanceId} verified. Merged-result repository gate passed in ${seconds}s.\n\n- Command: \`${GATE_COMMAND}\`\n- Reviewed head: \`${pr.head.sha}\`\n- Tested merge with main: \`${mainSha}\`\n- Host acceptance: \`${freshHost.acceptanceId}\`\n- GitHub status: \`${statusContext}\` = success`
    await json('POST', `/issues/${number}/comments`, { body: `${evidence}\n<!-- dsh-gate:${pr.head.sha} -->` })
    let merged, mergeError
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        merged = await json('PUT', `/pulls/${number}/merge`, { sha: pr.head.sha, merge_method: 'merge',
          commit_title: `${pr.title} (#${number})`, commit_message: 'Superagent-reviewed merge: host acceptance verified, superagent approval recorded for this head, and repository checks passed.' })
        mergeError = undefined
        break
      } catch (error) {
        mergeError = error
        // A response can be lost after GitHub already merged; only treat it as success when GitHub confirms this head is merged.
        const after = await json('GET', `/pulls/${number}`)
        if (after.merged === true && after.head?.sha === pr.head.sha && after.merge_commit_sha) { merged = { merged: true, sha: after.merge_commit_sha }; mergeError = undefined; break }
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)))
      }
    }
    if (!merged) throw mergeError ?? new Error(`GitHub did not confirm a merge for PR #${number}`)
    if (!merged.merged) throw new Error(`GitHub refused merge: ${merged.message ?? 'unknown reason'}`)
    const mergedPr = await json('GET', `/pulls/${number}`)
    if (mergedPr.merged !== true || mergedPr.head?.sha !== pr.head.sha || mergedPr.merge_commit_sha !== merged.sha) {
      throw new Error(`Merge evidence mismatch for PR #${number}: reviewed ${pr.head.sha}, merged PR head ${mergedPr.head?.sha}, merge commit ${mergedPr.merge_commit_sha}, reported ${merged.sha}`)
    }
    const mergeCommit = await json('GET', `/git/commits/${merged.sha}`)
    if (!mergeCommitIncludesHead(mergeCommit.parents, pr.head.sha)) throw new Error(`Merge commit ${merged.sha} does not include reviewed head ${pr.head.sha} as a parent`)
    const releaseTag = releaseTagFor(merged.sha, mergedPr.merged_at)
    try {
      let exists = false
      try { await json('GET', `/releases/tags/${releaseTag}`); exists = true }
      catch (error) { if (!(error instanceof Error && /: 404 /.test(error.message))) throw error }
      if (!exists) {
        await json('POST', '/releases', { tag_name: releaseTag, target_commitish: merged.sha,
          name: `DSH superagent merge ${merged.sha.slice(0, 8)}`, prerelease: false, draft: false, generate_release_notes: false,
          body: `This is by an automated agent, not a human.\n\nRelease provenance for merged PR #${number}: ${pr.title}\n\n- Superagent review: \`${review.reviewId}\` (approved head \`${pr.head.sha}\`)\n- Host acceptance: \`${freshHost.acceptanceId}\`\n- Tested merge with main: \`${mainSha}\`\n- Merged commit: \`${merged.sha}\`\n- PR: https://github.com/${repo}/pull/${number}\n- Required status: \`${statusContext}\` = success\n- Gates: red-check, break-check and merged-result repository gate passed` })
        console.log(`PR #${number}: created release ${releaseTag} at ${merged.sha}`)
      }
    } catch (error) {
      console.error(`PR #${number} merged, but creating release provenance failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (freshHost.sourceIssue && freshHost.sourceIssue !== number) {
      try {
        const issue = await json('GET', `/issues/${freshHost.sourceIssue}`)
        if (issue.state === 'open' && !issue.pull_request) await json('PATCH', `/issues/${freshHost.sourceIssue}`, { state: 'closed', state_reason: 'completed' })
      } catch (error) {
        console.error(`PR #${number} merged, but closing source Issue #${freshHost.sourceIssue} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    console.log(`PR #${number}: superagent review ${review.reviewId} and host acceptance ${freshHost.acceptanceId} verified on ${pr.head.sha}; gate passed in ${seconds}s; merged as ${merged.sha}`)
    return merged.sha
  } finally {
    if (added) spawnSync('git', ['-C', workdir, 'worktree', 'remove', '--force', worktree], { encoding: 'utf8' })
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
