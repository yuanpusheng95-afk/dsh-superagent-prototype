import { expect, it } from 'vitest'
import { applyCopyChange, parseCopyIssue, verifyCopyChange } from '../scripts/copy-review-merge.mjs'

const issueBody = (file: string, from: string, to: string) => `@yuanps Please make this small wording correction in \`${file}\`:

Change:
> ${from}

to:
> ${to}

Scope: this wording change only; preserve all meaning and change nothing else. Commit and open a pull request against \`main\`, then reply here with the pull request link and a short summary.`

it('reads only the exact copy-fix template and extracts one literal substitution', () => {
  expect(parseCopyIssue(issueBody('README.md', 'When someone allowed asks the agent for work',
    'When someone who is allowed asks the agent for work'))).toEqual({
    file: 'README.md', from: 'When someone allowed asks the agent for work',
    to: 'When someone who is allowed asks the agent for work',
    scope: 'this wording change only; preserve all meaning and change nothing else.',
  })
  expect(parseCopyIssue(issueBody('docs/009-coding-environment.md', 'A Worker saying `ready` is a claim, not a verified result.',
    'A Worker reporting `ready` is a claim, not a verified result.'))?.file).toBe('docs/009-coding-environment.md')
  expect(parseCopyIssue(issueBody('src/app/runtime.ts', 'old', 'new'))).toBeUndefined()
  expect(parseCopyIssue(issueBody('README.md', 'same', 'same'))).toBeUndefined()
  expect(parseCopyIssue(issueBody('README.md', 'old', 'new').replace('this wording change only; preserve all meaning and change nothing else.',
    'anything else'))).toBeUndefined()
  expect(parseCopyIssue('Change: anything')).toBeUndefined()
  expect(parseCopyIssue(undefined)).toBeUndefined()
})

it('accepts only the result where one literal occurrence changed and every other character stayed identical', () => {
  const spec = parseCopyIssue(issueBody('README.md', 'old phrase', 'new phrase'))!
  const base = 'Title\n\nThe old phrase stays inside this sentence.\n\nEnd.\n'
  const head = 'Title\n\nThe new phrase stays inside this sentence.\n\nEnd.\n'
  expect(applyCopyChange(base, spec)).toBe(head)
  expect(verifyCopyChange(base, head, spec)).toBe(true)
  expect(verifyCopyChange(base, head + '\n', spec)).toBe(false)
  expect(verifyCopyChange(base.replace('Title', 'Changed'), head, spec)).toBe(false)
  expect(verifyCopyChange(base, head.replace('End.', 'Different.'), spec)).toBe(false)
  expect(applyCopyChange('old phrase old phrase', spec)).toBeUndefined()
  expect(applyCopyChange('no match here', spec)).toBeUndefined()
  expect(applyCopyChange(base, undefined)).toBeUndefined()
})
