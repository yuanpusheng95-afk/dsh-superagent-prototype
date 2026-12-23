import { expect, it } from 'vitest'
import { buildPlist, LABEL } from '../scripts/install-nightly.mjs'

it('builds a daily launchd plist with the nightly runner, sanitized PATH and explicit repo', () => {
  const plist = buildPlist({
    hour: 3, minute: 17, node: '/usr/local/bin/node', repo: 'acme/widgets', db: '/tmp/state/orchestrator.sqlite',
    outDir: '/tmp/state/nightly', agentBin: '/usr/local/bin/codex', ghConfig: '/tmp/gh', logDir: '/tmp/state/nightly',
    path: '/usr/local/bin:/usr/bin:/bin',
  })
  expect(plist).toContain(`<key>Label</key><string>${LABEL}</string>`)
  expect(plist).toContain('scripts/nightly-run.mjs')
  expect(plist).toContain('<key>Hour</key><integer>3</integer><key>Minute</key><integer>17</integer>')
  expect(plist).toContain('<key>RunAtLoad</key><false/>')
  expect(plist).toContain('<key>SUPERAGENT_REPOSITORY</key><string>acme/widgets</string>')
  expect(plist).not.toContain('worker-bin')
})

it('rejects invalid schedule fields', () => {
  const base = { node: 'node', repo: 'a/b', db: '/tmp/x', outDir: '/tmp', agentBin: 'codex', ghConfig: '/tmp/gh', logDir: '/tmp', path: '/usr/bin' }
  expect(() => buildPlist({ ...base, hour: 24, minute: 0 })).toThrow('--hour must be an integer 0..23')
  expect(() => buildPlist({ ...base, hour: 3, minute: 60 })).toThrow('--minute must be an integer 0..59')
})

it('passes optional dedicated live-smoke repo and agent to the LaunchAgent environment', () => {
  const base = { hour: 3, minute: 17, node: '/usr/local/bin/node', repo: 'acme/widgets', db: '/tmp/state/orchestrator.sqlite', outDir: '/tmp/out',
    agentBin: '/usr/local/bin/codex', ghConfig: '/tmp/gh', logDir: '/tmp/out', path: '/usr/bin' }
  const plist = buildPlist({ ...base, liveRepo: 'acme/smoke', liveAgent: 'agent-bot' })
  expect(plist).toContain('<key>LIVE_GITHUB_SMOKE_REPO</key><string>acme/smoke</string>')
  expect(plist).toContain('<key>LIVE_GITHUB_SMOKE_AGENT</key><string>agent-bot</string>')
  expect(buildPlist(base)).not.toContain('LIVE_GITHUB_SMOKE_REPO')
})
