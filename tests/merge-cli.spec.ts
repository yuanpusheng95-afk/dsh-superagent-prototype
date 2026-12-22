import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runMechanicalMerge } from '../src/app/merge-cli.ts'

it('reports success only from the CLI exit status and returns its output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-merge-cli-'))
  try {
    const ok = join(dir, 'ok.sh'), fail = join(dir, 'fail.sh')
    writeFileSync(ok, '#!/bin/sh\necho "merged as abc"\nexit 0\n')
    writeFileSync(fail, '#!/bin/sh\necho "gate failed"\nexit 1\n')
    chmodSync(ok, 0o755); chmodSync(fail, 0o755)
    await expect(runMechanicalMerge({ cli: ok, prNumber: 15, head: 'a'.repeat(40), repo: 'acme/widgets' }))
      .resolves.toMatchObject({ merged: true, exitCode: 0, output: 'merged as abc\n' })
    await expect(runMechanicalMerge({ cli: fail, prNumber: 15, head: 'a'.repeat(40), repo: 'acme/widgets' }))
      .resolves.toMatchObject({ merged: false, exitCode: 1, output: 'gate failed\n' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('fails closed when the merge CLI is missing', async () => {
  await expect(runMechanicalMerge({ cli: '/definitely/missing/gh-merge', prNumber: 1, head: 'a'.repeat(40), repo: 'acme/widgets' }))
    .resolves.toMatchObject({ merged: false, exitCode: null, error: expect.stringContaining('not found') })
})
