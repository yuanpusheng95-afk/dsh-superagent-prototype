import { expect, it } from 'vitest'
import { githubRepositoryFromRemote, parseDesktopReleaseArgs } from '../scripts/desktop-release-acceptance.mjs'

it('parses release acceptance CLI arguments and derives owner/name from a GitHub remote', () => {
  expect(githubRepositoryFromRemote('git@github.com:acme/widgets.git')).toBe('acme/widgets')
  expect(githubRepositoryFromRemote('https://github.com/acme/widgets')).toBe('acme/widgets')
  expect(githubRepositoryFromRemote('https://example.test/acme/widgets.git')).toBeUndefined()
  const args = parseDesktopReleaseArgs(['--base', 'abc123', '--changed-paths', 'a.ts, b.ts', '--state-dir', '/tmp/state',
    '--staging-dir', '/tmp/stage', '--repository', 'acme/widgets'])
  expect(args).toMatchObject({ base: 'abc123', head: 'HEAD', changedPaths: ['a.ts', 'b.ts'], stateDir: '/tmp/state',
    stagingDir: '/tmp/stage', repository: 'acme/widgets' })
})
