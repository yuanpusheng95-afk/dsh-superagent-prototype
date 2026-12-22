import { expect, it } from 'vitest'
import { parseVerdict, reviewBrief } from '../scripts/reviewer-agent.mjs'

it('accepts exactly one explicit independent-reviewer verdict line and fails closed otherwise', () => {
  expect(parseVerdict('Findings: none.\n\nVERDICT: APPROVE')).toBe('APPROVE')
  expect(parseVerdict('One blocker.\nVERDICT: REQUEST_CHANGES')).toBe('REQUEST_CHANGES')
  expect(parseVerdict('VERDICT: APPROVE\nwait, actually no')).toBeUndefined()
  expect(parseVerdict('VERDICT: APPROVE\nVERDICT: REQUEST_CHANGES')).toBeUndefined()
  expect(parseVerdict('Looks good to me')).toBeUndefined()
  expect(parseVerdict(undefined)).toBeUndefined()
})

it('gives the Reviewer Agent the linked Issue, PR description, and the exact diff', () => {
  const brief = reviewBrief({ repo: 'acme/widgets', pr: { number: 12, title: 'Fix retry classification', body: 'Fixes #7.\n\nPlease review.',
    user: { login: 'agent' }, base: { ref: 'main' }, head: { sha: 'abc123' }, additions: 4, deletions: 2 },
  issues: [{ number: 7, title: 'Retry timeouts', state: 'open', user: { login: 'owner' }, body: 'Classify provider timeout as retryable.' }],
  files: [{ filename: 'src/retry.ts', status: 'modified', additions: 4, deletions: 2, patch: '@@ -1 +1 @@\n-old\n+new' }] })
  expect(brief).toContain('PR #12')
  expect(brief).toContain('Issue #7: Retry timeouts')
  expect(brief).toContain('Classify provider timeout as retryable.')
  expect(brief).toContain('### src/retry.ts (modified, +4 -2)')
  expect(brief).toContain('+new')
  expect(brief).toContain('head: abc123')
})
