import { expect, it } from 'vitest'
import { addedLinesFromDiff, mutationCandidates } from '../scripts/break-check.mjs'

it('parses added lines from a unified diff', () => {
  const map = addedLinesFromDiff('+++ b/src/retry.ts\n@@ -0,0 +1,3 @@\n+one\n+two\n+three\n+++ b/tests/retry.spec.ts\n@@ -1,0 +4,1 @@\n+x\n')
  expect([...map.get('src/retry.ts') ?? []]).toEqual([1, 2, 3])
  expect([...map.get('tests/retry.spec.ts') ?? []]).toEqual([4])
})

it('offers semantic operator mutations only on added lines', () => {
  const source = 'function f(a, b, c) {\n  if (a === b && c) return 1\n  return 2\n}\n'
  const candidates = mutationCandidates(source, 'src/retry.ts', new Set([2]))
  expect(candidates.map(candidate => [candidate.line, candidate.from, candidate.to, candidate.replacement.split('\n')[1]?.trim()])).toEqual([
    [2, '&&', '||', 'if (a === b || c) return 1'],
    [2, '===', '!==', 'if (a !== b && c) return 1'],
    [2, '1', '0', 'if (a === b && c) return 0'],
  ])
  expect(mutationCandidates(source, 'src/retry.ts', new Set([4]))).toEqual([])
})

it('also mutates unary not, boolean literals and arithmetic/bitwise operators on added lines', () => {
  const source = 'function f(a, b) {\n  if (!a && b > 1) return a + b\n  return false\n}\n'
  const candidates = mutationCandidates(source, 'src/retry.ts', new Set([2, 3]))
  const forms = candidates.map(candidate => `${candidate.line}:${candidate.from}->${candidate.to}`)
  expect(forms).toEqual(expect.arrayContaining(['2:&&->||', '2:!->(remove !)', '2:>-><=', '2:+->-', '3:false->true']))
})

it('mutates string and numeric literals but never module specifiers', () => {
  const source = "import { readFileSync } from 'node:fs'\nexport const label = 'ready'\nexport const limit = 0\n"
  const candidates = mutationCandidates(source, 'src/retry.ts', new Set([1, 2, 3]))
  const forms = candidates.map(candidate => `${candidate.line}:${candidate.from}->${candidate.to}`)
  expect(forms).toEqual(expect.arrayContaining(["2:'ready'->''", '3:0->1']))
  expect(forms.some(form => form.startsWith('1:'))).toBe(false)
})
