#!/usr/bin/env node
// Merge CLI for the evidence-gated lane. It implements the subset of `gh pr merge` that the Delivery requirements use:
//   gh-merge pr merge <number> --auto --merge --match-head-commit <sha> --repo <owner/name>
//   gh-merge pr merge <number> --disable-auto --repo <owner/name>
// A Copy fix PR that exactly matches the deterministic template uses the copy-scope reviewer.
// Every other PR goes through the independent Reviewer Agent, an APPROVED review on the head, and the full repo gate.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { checkHostAcceptance } from './host-gate.mjs'

const args = process.argv.slice(2)
if (args[0] !== 'pr' || args[1] !== 'merge' || !/^\d+$/.test(args[2] ?? '')) {
  console.error('gh-merge only supports: pr merge <number> --match-head-commit <sha> --repo owner/name [--auto --merge | --disable-auto]')
  process.exit(2)
}
const number = args[2]
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
const repo = option('--repo') || process.env.DSH_SUPERAGENT_GITHUB_REPOSITORY || process.env.GITHUB_REPOSITORY
if (!repo) { console.error('gh-merge: --repo owner/name is required'); process.exit(2) }
if (args.includes('--disable-auto')) {
  console.log('gh-merge: no pending auto-merge to withdraw; the reviewer merges atomically after review.')
  process.exit(0)
}
const head = option('--match-head-commit')
if (!head) { console.error('gh-merge: --match-head-commit <sha> is required'); process.exit(2) }
const hostAcceptance = checkHostAcceptance({ prNumber: Number(number), head })
if (!hostAcceptance.verified) {
  console.error(`gh-merge: host gate not verified for PR #${number} at ${head}: ${hostAcceptance.reason}. Report ready, fix any gate failure, and retry only after the host records verified acceptance.`)
  process.exit(1)
}
console.log(`gh-merge: host acceptance verified (${hostAcceptance.acceptanceId ?? hostAcceptance.ticketId ?? 'recorded'}).`)
const here = dirname(fileURLToPath(import.meta.url))
const author = process.env.COPY_AUTOMERGE_AUTHOR || 'yuanps'
const workdir = process.env.GH_MERGE_WORKDIR || process.cwd()
const copyReviewer = join(here, 'copy-review-merge.mjs')
const copyProbe = spawnSync(process.execPath, [copyReviewer, number, '--repo', repo, '--head', head, '--author', author], { encoding: 'utf8' })
process.stdout.write(copyProbe.stdout ?? '')
process.stderr.write(copyProbe.stderr ?? '')
if (copyProbe.status !== 0) process.exit(copyProbe.status ?? 1)
if (/dry-run: PASS/.test(copyProbe.stdout ?? '')) {
  const applied = spawnSync(process.execPath, [copyReviewer, number, '--repo', repo, '--head', head, '--author', author, '--apply'], { stdio: 'inherit' })
  process.exit(applied.status ?? 1)
}
const reviewerAgent = join(here, 'reviewer-agent.mjs')
const review = spawnSync(process.execPath, [reviewerAgent, number, '--workdir', workdir, '--repo', repo, '--head', head, '--apply'], { stdio: 'inherit' })
if (review.status !== 0) process.exit(review.status ?? 1)
const codeMerge = join(here, 'code-merge.mjs')
const merged = spawnSync(process.execPath, [codeMerge, number, '--workdir', workdir, '--repo', repo, '--head', head, '--author', author], { stdio: 'inherit' })
process.exit(merged.status ?? 1)
