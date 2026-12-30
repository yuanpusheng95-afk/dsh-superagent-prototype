#!/usr/bin/env node
// Magpie-style red evidence: a regression test added or changed by a PR must fail as a real test on the base code,
// not merely fail to compile/import. Only then can the same test file be evidence for the change.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TEST_FILE = /(^|\/)(tests?|__tests__)\/.*\.(spec|test)\.[cm]?[jt]sx?$/
const PNPM = '/Users/zzsy/Library/pnpm/pnpm'

export function parseTestFailureCount(output) {
  const clean = String(output ?? '').replace(/\x1b\[[0-9;]*m/g, '')
  const tests = clean.match(/\bTests\s+(\d+)\s+failed\b/)
  if (tests) return Number(tests[1])
  if (/\bTests\s+no tests\b/.test(clean)) return 0
  const files = clean.match(/\bTest Files\s+(\d+)\s+failed\b/)
  return files ? Number(files[1]) : 0
}

function git(cwd, args, options = {}) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options })
}

function testFiles(workdir, base, head) {
  const diff = git(workdir, ['diff', '--name-only', '--diff-filter=ACMR', `${base}...${head}`])
  if (diff.status !== 0) throw new Error(`red-check could not diff ${base}...${head}: ${diff.stderr || diff.stdout}`)
  return diff.stdout.split('\n').map(line => line.trim()).filter(Boolean).filter(path => TEST_FILE.test(path))
}

async function main() {
  const args = process.argv.slice(2)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const workdir = option('--workdir'), base = option('--base'), head = option('--head')
  if (!workdir || !base || !head) throw new Error('Usage: node scripts/red-check.mjs --workdir <repo> --base <sha> --head <sha>')
  const files = testFiles(workdir, base, head)
  if (!files.length) {
    console.log('red-check: no added or modified test files to verify')
    console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason: 'no added or modified test files to verify' })}`)
    return
  }
  const temp = mkdtempSync(join(tmpdir(), 'dsh-red-check-'))
  const baseDir = join(temp, 'base')
  let added = false
  try {
    const add = git(workdir, ['worktree', 'add', '--detach', baseDir, base])
    if (add.status !== 0) throw new Error(`red-check could not check out base ${base}: ${add.stderr || add.stdout}`)
    added = true
    const safeFiles = []
    for (const file of files) {
      const shown = git(workdir, ['show', `${head}:${file}`])
      if (shown.status !== 0) continue
      const normalized = normalize(file)
      if (isAbsolute(file) || normalized.startsWith('..')) throw new Error(`red-check refused unsafe path ${file}`)
      const target = join(baseDir, normalized)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, shown.stdout)
      safeFiles.push(file)
    }
    if (!safeFiles.length) {
      console.log('red-check: only deleted test files changed; nothing to red-check')
      console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason: 'only deleted test files changed; nothing to red-check' })}`)
      return
    }
    const env = { ...process.env, CI: '1', PATH: `/usr/local/bin:/usr/bin:/bin:/Users/zzsy/Library/pnpm:${process.env.PATH ?? ''}` }
    delete env.GIT_CONFIG_GLOBAL
    delete env.GIT_CONFIG_NOSYSTEM
    delete env.GIT_CONFIG_COUNT
    delete env.GIT_CONFIG_PARAMETERS
    const quoted = safeFiles.map(file => `'${file.replaceAll("'", "'\\''")}'`).join(' ')
    const command = `${PNPM} install --frozen-lockfile --prefer-offline && ${PNPM} exec vitest run ${quoted}`
    const result = spawnSync('/bin/sh', ['-c', command], { cwd: baseDir, env, encoding: 'utf8', timeout: 360_000, maxBuffer: 32 * 1024 * 1024 })
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
    const failures = parseTestFailureCount(output)
    if (result.error) throw new Error(`red-check could not run the base tests: ${result.error.message}`)
    if (result.status === 0 || failures === 0) {
      throw new Error(`red-check failed: changed test files did not fail a real test on base ${base} (exit ${result.status ?? result.signal}; compile/import errors do not count).\n${output.slice(-3000)}`)
    }
    console.log(`red-check passed: ${failures} test(s) failed on base ${base} with the changed/added tests; head tests must pass in the repository gate (${safeFiles.join(', ')}).`)
  } finally {
    if (added) git(workdir, ['worktree', 'remove', '--force', baseDir])
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
