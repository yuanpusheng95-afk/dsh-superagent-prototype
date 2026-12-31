import { expect, it } from 'vitest'
import { nightlyBranchName, nightlyPushEnvironment } from '../src/app/nightly-publication.ts'

it('names the nightly publication branch from date and exact head', () => {
  expect(nightlyBranchName('2026-12-24', 'abcdef0123456789abcdef0123456789abcdef01')).toBe('nightly/2026-12-24-abcdef01')
})

it('pushes Nightly branches with the owner token so the agent approval satisfies last-push protection', () => {
  const env = nightlyPushEnvironment({ PATH: '/usr/bin', GH_TOKEN: 'agent-token' }, '/owner/gh-config', 'owner-token')
  expect(env).toMatchObject({ GH_CONFIG_DIR: '/owner/gh-config', GH_TOKEN: 'owner-token' })
  expect(nightlyPushEnvironment({ PATH: '/usr/bin', GH_TOKEN: 'agent-token' }, '/owner/gh-config', ''))
    .toMatchObject({ GH_CONFIG_DIR: '/owner/gh-config', GH_TOKEN: 'agent-token' })
})

it('publishes only nightly files to a new branch, pushes it, and opens a PR without advancing main', async () => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { publishNightlyBranch } = await import('../src/app/nightly-publication.ts')
  const dir = mkdtempSync(join(tmpdir(), 'nightly-publish-'))
  try {
    const root = join(dir, 'repo'); const remote = join(dir, 'remote.git'); const state = join(dir, 'state'); const record = join(dir, 'gh-records.json')
    execFileSync('git', ['init', '--bare', remote]); mkdirSync(root); execFileSync('git', ['init', '-b', 'main', root])
    execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']); execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com'])
    writeFileSync(join(root, 'LESSONS.md'), '# old lessons\n'); writeFileSync(join(root, 'OTHER.md'), 'old other\n'); mkdirSync(join(root, 'tests'))
    execFileSync('git', ['-C', root, 'add', '.']); execFileSync('git', ['-C', root, 'commit', '-m', 'base']); execFileSync('git', ['-C', root, 'remote', 'add', 'origin', remote])
    execFileSync('git', ['-C', root, 'push', 'origin', 'main']); const base = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    writeFileSync(join(root, 'LESSONS.md'), '# old lessons\n\n## 2026-12-24\n\n### New lesson\n')
    writeFileSync(join(root, 'tests/new.spec.ts'), 'export {}\n'); writeFileSync(join(root, 'OTHER.md'), 'user dirty change\n')
    const gh = join(dir, 'gh.mjs'); writeFileSync(gh, `#!${process.execPath}\nimport fs from 'node:fs'; const a=process.argv.slice(2); if(a[0]==='auth'&&a[1]==='token'){console.log(a[a.indexOf('--user')+1]==='agent-bot'?'agent-token':'owner-token')} else if(a[0]==='api'){const i=a.indexOf('--input'); fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({token:process.env.GH_TOKEN,args:a,payload:JSON.parse(fs.readFileSync(a[i+1],'utf8'))})); console.log(JSON.stringify({html_url:'https://example.test/pr/1',number:1}))} else process.exit(2)\n`); chmodSync(gh, 0o755)
    const pushEnv = join(dir, 'push-env.json')
    const gitWrapper = join(dir, 'git-wrapper.mjs')
    writeFileSync(gitWrapper, `#!${process.execPath}\nimport { spawnSync } from 'node:child_process'; import fs from 'node:fs'; const a=process.argv.slice(2); if(a.includes('push')) fs.writeFileSync(${JSON.stringify(pushEnv)}, JSON.stringify({ token: process.env.GH_TOKEN ?? null, config: process.env.GH_CONFIG_DIR ?? null })); const r=spawnSync('/usr/bin/git', a, { stdio: 'inherit', env: process.env }); process.exit(r.status ?? 1)\n`)
    chmodSync(gitWrapper, 0o755)
    const result = await publishNightlyBranch({ root, stateDir: state, date: '2026-12-24', files: ['LESSONS.md', 'tests/new.spec.ts'], repo: 'owner/repo', agentLogin: 'agent-bot', sessionId: 'nightly-session', ghBin: gh, gitBin: gitWrapper, env: { ...process.env, HOME: dir, GH_TOKEN: 'agent-token' } })
    expect(result).toMatchObject({ ok: true, prNumber: 1, prUrl: 'https://example.test/pr/1' })
    expect(result.branch).toMatch(/^nightly\/2026-12-24-/)
    expect(execFileSync('git', ['-C', remote, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' }).trim()).toBe(base)
    expect(execFileSync('git', ['-C', remote, 'show', `refs/heads/${result.branch}:LESSONS.md`], { encoding: 'utf8' })).toContain('New lesson')
    expect(execFileSync('git', ['-C', remote, 'show', `refs/heads/${result.branch}:OTHER.md`], { encoding: 'utf8' })).toBe('old other\n')
    expect(JSON.parse(readFileSync(pushEnv, 'utf8'))).toEqual({ token: 'agent-token', config: join(dir, '.config', 'gh') })
    expect(JSON.parse(readFileSync(record, 'utf8')).token).toBe('agent-token')
    expect(JSON.parse(readFileSync(record, 'utf8')).payload).toMatchObject({ head: result.branch, base: 'main' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('falls back to the GitHub Git Data API when git push cannot reach origin', async () => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { publishNightlyBranch } = await import('../src/app/nightly-publication.ts')
  const dir = mkdtempSync(join(tmpdir(), 'nightly-publish-api-'))
  try {
    const root = join(dir, 'repo'); const state = join(dir, 'state'); const record = join(dir, 'gh-api.jsonl')
    mkdirSync(root); execFileSync('git', ['init', '-b', 'main', root]); execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']); execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com'])
    writeFileSync(join(root, 'LESSONS.md'), '# old\n'); mkdirSync(join(root, 'tests')); execFileSync('git', ['-C', root, 'add', '.']); execFileSync('git', ['-C', root, 'commit', '-m', 'base'])
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'file:///definitely/missing/nightly-api-remote.git'])
    writeFileSync(join(root, 'LESSONS.md'), '# old\n\n### API fallback\n'); writeFileSync(join(root, 'tests/nightly-api-fallback.spec.ts'), 'export {}\n')
    const gh = join(dir, 'gh.mjs'); writeFileSync(gh, `#!${process.execPath}\nimport fs from 'node:fs'; const a=process.argv.slice(2); if(a[0]==='auth'&&a[1]==='token'){console.log('fake-token')} else if(a[0]==='api'){const m=a.indexOf('--method'), method=m>=0?a[m+1]:'GET', path=a[m+2], i=a.indexOf('--input'), body=i>=0?JSON.parse(fs.readFileSync(a[i+1],'utf8')):undefined; if(method!=='GET') fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({method,path,body})+'\\n'); let out={}; if(path.endsWith('/git/ref/heads/main')) out={object:{sha:'1111111111111111111111111111111111111111'}}; else if(path.includes('/git/commits/')) out={tree:{sha:'2222222222222222222222222222222222222222'}}; else if(path.endsWith('/git/blobs')) out={sha:'3333333333333333333333333333333333333333'}; else if(path.endsWith('/git/trees')) out={sha:'4444444444444444444444444444444444444444'}; else if(path.endsWith('/git/commits')) out={sha:'5555555555555555555555555555555555555555'}; else if(path.endsWith('/pulls')) out={html_url:'https://example.test/pr/2',number:2}; console.log(JSON.stringify(out))} else process.exit(2)\n`); chmodSync(gh, 0o755)
    const result = await publishNightlyBranch({ root, stateDir: state, date: '2026-12-24', files: ['LESSONS.md', 'tests/nightly-api-fallback.spec.ts'], repo: 'owner/repo', agentLogin: 'agent-bot', ghBin: gh, env: { ...process.env, HOME: dir } })
    expect(result).toMatchObject({ ok: true, branch: 'nightly/2026-12-24-55555555', commit: '5555555555555555555555555555555555555555', prNumber: 2 })
    const calls = readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string; path: string; body?: { tree?: { path?: string }[]; head?: string } })
    expect(calls.some(call => call.path.endsWith('/git/trees') && call.body?.tree?.map(entry => entry.path).includes('tests/nightly-api-fallback.spec.ts'))).toBe(true)
    expect(calls.some(call => call.path.endsWith('/pulls') && call.body?.head === 'nightly/2026-12-24-55555555')).toBe(true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
