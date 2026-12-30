#!/usr/bin/env node
// Break-check: make a small semantic mutation in a changed production expression and require the PR's changed tests
// to fail on at least one mutant. This complements red-check (changed tests fail on the old code).
import ts from 'typescript'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TEST_FILE, parseTestFailureCount } from './red-check.mjs'

const PNPM = '/Users/zzsy/Library/pnpm/pnpm'
const PRODUCTION_SOURCE = /^(?:src|packages\/[^/]+\/src)\/(?:.*\/)?[^/]+\.(?:ts|tsx)$/
const FLIP = new Map([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, '!=='], [ts.SyntaxKind.ExclamationEqualsEqualsToken, '==='],
  [ts.SyntaxKind.EqualsEqualsToken, '!='], [ts.SyntaxKind.ExclamationEqualsToken, '=='],
  [ts.SyntaxKind.LessThanToken, '>='], [ts.SyntaxKind.GreaterThanToken, '<='],
  [ts.SyntaxKind.LessThanEqualsToken, '>'], [ts.SyntaxKind.GreaterThanEqualsToken, '<'],
  [ts.SyntaxKind.AmpersandAmpersandToken, '||'], [ts.SyntaxKind.BarBarToken, '&&'],
  [ts.SyntaxKind.PlusToken, '-'], [ts.SyntaxKind.MinusToken, '+'],
  [ts.SyntaxKind.AsteriskToken, '/'], [ts.SyntaxKind.SlashToken, '*'],
  [ts.SyntaxKind.AmpersandToken, '|'], [ts.SyntaxKind.BarToken, '&'],
  [ts.SyntaxKind.QuestionQuestionToken, '||'],
])

/** Map production file path -> added line numbers in the new file from a `--unified=0` diff. */
export function addedLinesFromDiff(diff) {
  const result = new Map()
  let file
  let nextLine = 0
  for (const line of String(diff ?? '').split('\n')) {
    if (line.startsWith('+++ b/')) { file = line.slice(6); result.set(file, new Set()); continue }
    if (line.startsWith('@@')) {
      const match = /\+(\d+)(?:,(\d+))?/.exec(line)
      nextLine = match ? Number(match[1]) : 0
      continue
    }
    if (!file || line.startsWith('---')) continue
    if (line.startsWith('+')) { result.get(file).add(nextLine); nextLine++ }
    else if (line.startsWith(' ')) nextLine++
  }
  return result
}

/** Semantic operator mutations on added lines of a production TypeScript file. */
export function mutationCandidates(source, fileName, addedLines) {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const candidates = []
  const push = (line, start, end, to, replacement) => candidates.push({ line, start, end, from: source.slice(start, end), to, replacement })
  const visit = (node, moduleSyntax = false) => {
    const nextModuleSyntax = moduleSyntax || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isExternalModuleReference(node)
    if (ts.isBinaryExpression(node)) {
      const token = node.operatorToken
      const line = sourceFile.getLineAndCharacterOfPosition(token.getStart(sourceFile)).line + 1
      if (addedLines.has(line) && FLIP.has(token.kind)) {
        const start = token.getStart(sourceFile), end = token.getEnd()
        push(line, start, end, FLIP.get(token.kind), source.slice(0, start) + FLIP.get(token.kind) + source.slice(end))
      }
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const start = node.getStart(sourceFile)
      const line = sourceFile.getLineAndCharacterOfPosition(start).line + 1
      if (addedLines.has(line)) push(line, start, start + 1, '(remove !)', source.slice(0, start) + source.slice(start + 1))
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      const start = node.getStart(sourceFile), end = node.getEnd()
      const line = sourceFile.getLineAndCharacterOfPosition(start).line + 1
      if (addedLines.has(line)) {
        const to = node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true'
        push(line, start, end, to, source.slice(0, start) + to + source.slice(end))
      }
    }
    // Do not mutate module specifiers: a module-resolution error is not useful evidence that a test caught behavior.
    if (!nextModuleSyntax && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
      const start = node.getStart(sourceFile), end = node.getEnd()
      const line = sourceFile.getLineAndCharacterOfPosition(start).line + 1
      if (addedLines.has(line)) push(line, start, end, "''", source.slice(0, start) + "''" + source.slice(end))
    }
    if (!nextModuleSyntax && node.kind === ts.SyntaxKind.NumericLiteral) {
      const start = node.getStart(sourceFile), end = node.getEnd()
      const line = sourceFile.getLineAndCharacterOfPosition(start).line + 1
      if (addedLines.has(line)) {
        const to = String(Number(node.text) === 0 ? 1 : 0)
        push(line, start, end, to, source.slice(0, start) + to + source.slice(end))
      }
    }
    ts.forEachChild(node, child => visit(child, nextModuleSyntax))
  }
  visit(sourceFile, false)
  return candidates
}

function git(cwd, args, options = {}) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options })
}

async function main() {
  const args = process.argv.slice(2)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const workdir = option('--workdir'), base = option('--base'), head = option('--head')
  if (!workdir || !base || !head) throw new Error('Usage: node scripts/break-check.mjs --workdir <repo> --base <sha> --head <sha>')
  const changed = git(workdir, ['diff', '--name-only', '--diff-filter=ACMR', `${base}...${head}`])
  if (changed.status !== 0) throw new Error(`break-check could not diff changed files: ${changed.stderr || changed.stdout}`)
  const changedPaths = changed.stdout.split('\n').map(line => line.trim()).filter(Boolean)
  const tests = changedPaths.filter(path => TEST_FILE.test(path))
  const production = changedPaths.filter(path => PRODUCTION_SOURCE.test(path) && !TEST_FILE.test(path))
  if (!tests.length || !production.length) {
    console.log('break-check: no changed test + production source pair to mutation-check')
    console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason: 'no changed test + production source pair to mutation-check' })}`)
    return
  }
  const diff = git(workdir, ['diff', '--unified=0', `${base}...${head}`, '--', ...production])
  if (diff.status !== 0) throw new Error(`break-check could not read production diff: ${diff.stderr || diff.stdout}`)
  const added = addedLinesFromDiff(diff.stdout)
  const candidates = []
  for (const file of production) {
    const lines = added.get(file)
    if (!lines?.size) continue
    const source = git(workdir, ['show', `${head}:${file}`])
    if (source.status !== 0) continue
    for (const candidate of mutationCandidates(source.stdout, file, lines)) candidates.push({ ...candidate, file, original: source.stdout })
  }
  if (!candidates.length) {
    console.log('break-check: no supported semantic operator on an added production line')
    console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason: 'no supported semantic operator on an added production line' })}`)
    return
  }
  const temp = mkdtempSync(join(tmpdir(), 'dsh-break-check-'))
  const dir = join(temp, 'repo')
  let addedWorktree = false
  try {
    const add = git(workdir, ['worktree', 'add', '--detach', dir, head])
    if (add.status !== 0) throw new Error(`break-check could not check out head: ${add.stderr || add.stdout}`)
    addedWorktree = true
    const env = { ...process.env, CI: '1', PATH: `/usr/local/bin:/usr/bin:/bin:/Users/zzsy/Library/pnpm:${process.env.PATH ?? ''}` }
    for (const name of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS']) delete env[name]
    const install = spawnSync('/bin/sh', ['-c', `${PNPM} install --frozen-lockfile --prefer-offline`], { cwd: dir, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 16 * 1024 * 1024 })
    if (install.status !== 0) throw new Error(`break-check could not install dependencies: ${(install.stderr || install.stdout || '').slice(-1500)}`)
    const quoted = tests.map(file => `'${file.replaceAll("'", "'\\''")}'`).join(' ')
    const limit = Math.min(candidates.length, 10)
    for (let index = 0; index < limit; index++) {
      const candidate = candidates[index]
      const target = join(dir, candidate.file)
      writeFileSync(target, candidate.replacement)
      const run = spawnSync('/bin/sh', ['-c', `${PNPM} exec vitest run ${quoted}`], { cwd: dir, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 24 * 1024 * 1024 })
      const failures = parseTestFailureCount(`${run.stdout ?? ''}\n${run.stderr ?? ''}`)
      writeFileSync(target, candidate.original)
      if (failures > 0) {
        console.log(`break-check passed: changing ${candidate.file}:${candidate.line} from "${candidate.from}" to "${candidate.to}" broke ${failures} test(s) in ${tests.join(', ')}`)
        return
      }
    }
    throw new Error(`break-check failed: none of ${limit} semantic mutation(s) in changed production lines ${production.join(', ')} were detected by the changed tests ${tests.join(', ')}`)
  } finally {
    if (addedWorktree) git(workdir, ['worktree', 'remove', '--force', dir])
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
