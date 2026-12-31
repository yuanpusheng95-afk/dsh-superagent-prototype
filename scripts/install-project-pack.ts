#!/usr/bin/env node
/** Install a host-owned project pack into a superagent state directory. */
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { installProjectPack, readProjectPack } from '../src/app/project-pack.ts'

const args = process.argv.slice(2)
let source: string | undefined
let stateDir = process.env.SUPERAGENT_STATE_DIR ?? join(homedir(), '.dsh', 'state', 'superagent-prototype')
let check = false
for (let index = 0; index < args.length; index++) {
  const arg = args[index]!
  if (arg === '--') continue
  else if (arg === '--check') check = true
  else if (arg === '--state-dir') {
    const value = args[++index]
    if (!value) throw new Error('--state-dir needs a directory')
    stateDir = resolve(value)
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: pnpm project-pack:install -- <pack-file-or-directory> [--state-dir <dir>] [--check]')
    process.exit(0)
  } else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
  else if (!source) source = resolve(arg)
  else throw new Error(`unexpected argument: ${arg}`)
}
if (!source) throw new Error('Usage: pnpm project-pack:install -- <pack-file-or-directory> [--state-dir <dir>] [--check]')
if (!existsSync(source)) throw new Error(`project pack source not found: ${source}`)
const sourceFile = statSync(source).isDirectory() ? join(source, 'pack.json') : source
const pack = readProjectPack(sourceFile)
if (check) {
  console.log(`project-pack: v${pack.version} ${pack.id} is valid (${pack.verification.layers.length} verification layer(s), ${Object.keys(pack.recipes).length} recipe(s))`)
} else {
  const installed = installProjectPack(source, stateDir)
  console.log(`project-pack: installed ${pack.id} into ${installed.packPath} from ${dirname(sourceFile)}`)
}
