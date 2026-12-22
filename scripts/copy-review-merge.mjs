#!/usr/bin/env node
// Independent reviewer/merger for the low-risk copy-fix pilot.
// It never checks out or executes pull-request code: all evidence comes from GitHub API reads.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const COPY_SCOPE = 'this wording change only; preserve all meaning and change nothing else.'

/** Parse the deliberate, deterministic copy-fix template used by the repository owner's Issues. */
export function parseCopyIssue(body) {
  if (typeof body !== 'string') return undefined
  const file = body.match(/\bin\s+`([^`\n]+)`\s*:/)?.[1]
  const match = body.match(/(?:^|\n)Change:\s*\n((?:>[^\n]*(?:\n|$))+?)\s*to:\s*\n((?:>[^\n]*(?:\n|$))+?)\s*Scope:/)
  if (!file || !match) return undefined
  const unquote = block => block.split('\n').filter(line => line.startsWith('>')).map(line => line.replace(/^> ?/, '')).join('\n').trim()
  const from = unquote(match[1])
  const to = unquote(match[2])
  const tail = body.slice((match.index ?? 0) + match[0].length - 'Scope:'.length)
  if (!tail.startsWith(`Scope: ${COPY_SCOPE}`)) return undefined
  if (!/^(?:README|docs\/[^/]+)\.md$/i.test(file) || file.startsWith('.github/')) return undefined
  if (!from || !to || from === to || from.includes('\n') || to.includes('\n')) return undefined
  return { file, from, to, scope: COPY_SCOPE }
}

/** Return the only permitted result: exactly one literal occurrence replaced, every other character untouched. */
export function applyCopyChange(text, spec) {
  if (typeof text !== 'string' || !spec) return undefined
  const pieces = text.split(spec.from)
  if (pieces.length !== 2) return undefined
  return pieces[0] + spec.to + pieces[1]
}

/** Verify that a PR's base-to-head content is exactly one requested copy substitution. */
export function verifyCopyChange(baseText, headText, spec) {
  const expected = applyCopyChange(baseText, spec)
  return expected !== undefined && expected === headText
}

function parseArgs(argv) {
  const numbers = []
  const options = { apply: false, configDir: process.env.COPY_REVIEWER_GH_CONFIG || `${process.env.HOME}/.config/gh` }
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]
    if (value === '--apply') options.apply = true
    else if (value.startsWith('--')) { options[value.slice(2)] = argv[++i] }
    else if (/^\d+$/.test(value)) numbers.push(Number(value))
    else throw new Error(`Unknown argument: ${value}`)
  }
  if (!numbers.length) throw new Error('Usage: node scripts/copy-review-merge.mjs <pr>... --repo owner/name [--apply] [--author login] [--reviewer login]')
  if (!options.repo) throw new Error('--repo owner/name is required')
  return { numbers, options }
}

function main() {
  const { numbers, options } = parseArgs(process.argv.slice(2))
  const repo = options.repo
  const [owner] = repo.split('/')
  const reviewer = options.reviewer || owner
  const author = options.author || 'yuanps'
  const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com', '--user', reviewer], {
    env: { ...process.env, GH_CONFIG_DIR: options.configDir }, encoding: 'utf8',
  }).trim()
  if (!token) throw new Error(`No GitHub token for reviewer ${reviewer}`)
  return run({ repo, owner, reviewer, author, token, numbers, apply: options.apply, expectedHead: options.head })
}

async function run({ repo, owner, reviewer, author, token, numbers, apply, expectedHead }) {
  const base = `https://api.github.com/repos/${repo}`
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }
  async function api(method, path, body, accept = headers.Accept) {
    const response = await fetch(`${base}${path}`, { method, headers: { ...headers, Accept: accept },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
    return text
  }
  const json = async (method, path, body) => JSON.parse(await api(method, path, body) || '{}')
  const raw = (path, ref) => api('GET', `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`, undefined,
    'application/vnd.github.raw+json')
  const results = []
  for (const number of numbers) {
    const outcome = await reviewOne({ number, repo, owner, reviewer, author, api, json, raw, apply, expectedHead })
    results.push(outcome)
    console.log(`#${number}: ${outcome}`)
  }
  return results
}

async function reviewOne({ number, repo, owner, reviewer, author, api, json, raw, apply, expectedHead }) {
  const pr = await json('GET', `/pulls/${number}`)
  if (pr.state !== 'open' || pr.draft) return 'skip: PR is not open and non-draft'
  if (expectedHead && pr.head?.sha !== expectedHead) return `skip: PR head ${shortSha(pr.head?.sha)} does not match reviewed commit ${shortSha(expectedHead)}`
  if (pr.base?.ref !== 'main') return 'skip: PR does not target main'
  if (pr.user?.login !== author) return `skip: PR author ${pr.user?.login} is not ${author}`
  if (pr.mergeable !== true || !['clean', 'unstable'].includes(pr.mergeable_state)) return `skip: not cleanly mergeable (${pr.mergeable_state})`
  const files = await json('GET', `/pulls/${number}/files?per_page=100`)
  if (files.length !== 1) return `skip: ${files.length} files changed, copy lane allows exactly one`
  const file = files[0]
  if (file.status !== 'modified' || file.additions !== 1 || file.deletions !== 1) return 'skip: not a one-line modification'
  const refs = [...new Set([...(pr.body ?? '').matchAll(/#(\d+)\b/g)].map(match => Number(match[1])))]
  if (refs.length !== 1) return `skip: PR must cite exactly one source Issue, found ${refs.join(', ') || 'none'}`
  const issueNumber = refs[0]
  const issue = await json('GET', `/issues/${issueNumber}`)
  if (issue.pull_request) return 'skip: cited number is a pull request'
  if (issue.state !== 'open') return 'skip: source Issue is not open'
  if (issue.user?.login !== owner) return `skip: source Issue author ${issue.user?.login} is not the repository owner ${owner}`
  if (!/^Copy fix:/i.test(issue.title ?? '')) return 'skip: source Issue title is not a Copy fix title'
  const spec = parseCopyIssue(issue.body)
  if (!spec) return 'skip: source Issue is not in the exact copy-fix template'
  if (spec.file !== file.filename) return `skip: changed file ${file.filename} differs from Issue file ${spec.file}`
  const prBase = await raw(spec.file, pr.base.sha)
  const prHead = await raw(spec.file, pr.head.sha)
  if (!verifyCopyChange(prBase, prHead, spec)) return 'skip: head file is not exactly base with the requested one-line substitution'
  const mainRef = await json('GET', '/git/ref/heads/main')
  const mainSha = mainRef.object?.sha
  if (!mainSha) return 'skip: could not read main'
  const mainText = await raw(spec.file, mainSha)
  const expectedMain = applyCopyChange(mainText, spec)
  if (expectedMain === undefined) return 'skip: main no longer contains exactly one requested occurrence'
  const reviews = await json('GET', `/pulls/${number}/reviews?per_page=100`)
  if (reviews.some(review => review.state === 'CHANGES_REQUESTED')) return 'blocked: a reviewer requested changes'
  const evidence = [
    'Automated copy-scope review passed.',
    '',
    `- Source: #${issueNumber} by the repository owner; exact copy-fix template`,
    `- File: \`${spec.file}\`; one modified line (1 addition, 1 deletion)`,
    `- Change: \`${spec.from}\` → \`${spec.to}\``,
    `- Reviewed head: \`${pr.head.sha}\``,
    `- Base: \`${mainSha}\`; mergeable_state=${pr.mergeable_state}`,
    '- The PR adds no other content and modifies no other file.',
    '',
    `Reviewer: @${reviewer} (copy-scope lane)`,
  ].join('\n')
  if (!apply) return `dry-run: PASS for PR #${number} (head ${pr.head.sha.slice(0, 10)}, merge then close #${issueNumber})`
  await api('POST', `/pulls/${number}/reviews`, { event: 'APPROVE', body: evidence })
  const merged = await json('PUT', `/pulls/${number}/merge`, { sha: pr.head.sha, merge_method: 'merge',
    commit_title: `${pr.title} (#${number})`, commit_message: 'Copy-scope review passed; merged by the independent reviewer.' })
  if (!merged.merged) return `merged=false: ${merged.message ?? 'GitHub refused the merge'}`
  const mergedText = await raw(spec.file, merged.sha)
  if (mergedText !== expectedMain) {
    return `WARNING merged ${merged.sha.slice(0, 10)} but main content is not the expected copy-only result; inspect before closing #${issueNumber}`
  }
  await api('POST', `/issues/${issueNumber}/comments`, { body:
    `Automated copy-scope review passed and PR #${number} was merged in ${merged.sha}. The single requested wording change is on main; no other file or text was changed.` })
  await json('PATCH', `/issues/${issueNumber}`, { state: 'closed', state_reason: 'completed' })
  return `merged as ${merged.sha.slice(0, 10)}; closed Issue #${issueNumber}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(results => {
    if (process.argv.includes('--apply') && results.some(result => !result.startsWith('merged as'))) process.exitCode = 1
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
}

function shortSha(value) {
  return typeof value === 'string' ? value.slice(0, 10) : 'missing'
}
