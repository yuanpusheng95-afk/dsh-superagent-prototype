/** Post-merge Computer Use desktop release acceptance for a deployed main commit: selects the release layer and validates exact-commit evidence. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectVerificationLayers, type VerificationPlan } from '../verification/plan.ts'

export const DESKTOP_SMOKE_MARKERS = ['简报', '工作', '来源', '标准与复盘'] as const
export const MIN_SCREENSHOT_WIDTH = 320
export const MIN_SCREENSHOT_HEIGHT = 240
const MAX_SCREENSHOT_BYTES = 50 * 1024 * 1024

export interface DesktopReleaseEvidence {
  required: boolean
  ran: boolean
  ok: boolean
  head: string
  base?: string
  changedPaths?: string[]
  runner?: 'cua'
  sessionId?: string
  cuaCalls?: number
  app?: string
  windowId?: string
  markers?: string[]
  environmentPack?: string
  evidencePath?: string
  screenshot?: string
  screenshotFormat?: ScreenshotInspection['format']
  summary?: string
  error?: string
}

export interface DesktopReleasePlan {
  required: boolean
  head: string
  base?: string
  changedPaths?: string[]
  repository?: string
  artifactDir?: string
  stagingDir?: string
  resultPath?: string
  screenshotPath?: string
  artifactResultPath?: string
  artifactScreenshotPath?: string
  summary?: string
}

export interface DesktopReleaseInput {
  head: string
  base?: string
  changedPaths: readonly string[]
  plan: VerificationPlan
  stateDir: string
  repository?: string
  stagingDir?: string
}

export interface ScreenshotInspection {
  ok: boolean
  format?: 'png' | 'jpeg' | 'webp' | 'gif'
  width?: number
  height?: number
  error?: string
}

/** True when the active verification plan selects the Computer Use desktop layer for these changed paths at post-merge release acceptance. */
export function desktopSmokeRequired(plan: VerificationPlan, changedPaths: readonly string[]): boolean {
  const layer = selectVerificationLayers(plan, { phase: 'release', changedPaths: [...changedPaths] }).find(item => item.id === 'desktop-smoke')
  return layer?.kind === 'desktop-e2e' && layer.status === 'active'
}

/** Decide whether release acceptance applies to a deployed commit and reserve its exact-commit artifact paths (without deleting existing evidence). */
export function planDesktopRelease(input: DesktopReleaseInput): DesktopReleasePlan {
  const changedPaths = [...input.changedPaths]
  const shared = { head: input.head, ...(input.base ? { base: input.base } : {}), changedPaths }
  if (!desktopSmokeRequired(input.plan, changedPaths)) {
    return { required: false, ...shared, summary: 'desktop-smoke is not selected by the verification plan for this deployed change set' }
  }
  const artifactDir = join(input.stateDir, 'release-desktop', input.head.slice(0, 12))
  const stagingDir = input.stagingDir ?? join(tmpdir(), 'dsh-superagent-desktop-release', input.head.slice(0, 12))
  mkdirSync(artifactDir, { recursive: true })
  mkdirSync(stagingDir, { recursive: true })
  return { required: true, ...shared,
    ...(input.repository ? { repository: input.repository } : {}),
    artifactDir, stagingDir,
    resultPath: join(stagingDir, 'dsh-desktop-release-result.json'),
    screenshotPath: join(stagingDir, 'dsh-desktop-release.png'),
    artifactResultPath: join(artifactDir, 'dsh-desktop-release-result.json'),
    artifactScreenshotPath: join(artifactDir, 'dsh-desktop-release.png') }
}

/** Copy validated staging evidence into the durable state directory; the Computer Use sandbox may only write temp roots. */
function exportDesktopReleaseArtifacts(plan: DesktopReleasePlan): { resultPath?: string; screenshotPath?: string } {
  if (!plan.artifactDir || !plan.artifactResultPath || !plan.artifactScreenshotPath) return {}
  if (!plan.resultPath || !plan.screenshotPath || !existsSync(plan.resultPath) || !existsSync(plan.screenshotPath)) return {}
  mkdirSync(plan.artifactDir, { recursive: true })
  copyFileSync(plan.resultPath, plan.artifactResultPath)
  copyFileSync(plan.screenshotPath, plan.artifactScreenshotPath)
  return { resultPath: plan.artifactResultPath, screenshotPath: plan.artifactScreenshotPath }
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}
function failed(error: string): ScreenshotInspection { return { ok: false, error } }
function validDimensions(format: NonNullable<ScreenshotInspection['format']>, width: number, height: number): ScreenshotInspection {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return failed(`${format} image has invalid dimensions (${width}x${height})`)
  if (width < MIN_SCREENSHOT_WIDTH || height < MIN_SCREENSHOT_HEIGHT) return failed(`${format} screenshot is too small (${width}x${height}; expected at least ${MIN_SCREENSHOT_WIDTH}x${MIN_SCREENSHOT_HEIGHT})`)
  return { ok: true, format, width, height }
}
function inspectPng(bytes: Buffer): ScreenshotInspection {
  if (bytes.length < 8 + 25 + 12) return failed('PNG is truncated')
  let offset = 8
  let width = 0
  let height = 0
  let sawHeader = false
  let imageBytes = 0
  let sawEnd = false
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) return failed(`PNG ${type} chunk is truncated`)
    if (crc32(bytes.subarray(offset + 4, dataEnd)) !== bytes.readUInt32BE(dataEnd)) return failed(`PNG ${type} chunk CRC mismatch`)
    if (!sawHeader) {
      if (type !== 'IHDR' || length !== 13) return failed('PNG must start with a 13-byte IHDR chunk')
      width = bytes.readUInt32BE(dataStart)
      height = bytes.readUInt32BE(dataStart + 4)
      sawHeader = true
    } else if (type === 'IDAT') imageBytes += length
    else if (type === 'IEND') { sawEnd = true; offset = dataEnd + 4; break }
    offset = dataEnd + 4
  }
  if (!sawHeader) return failed('PNG has no IHDR header')
  if (!imageBytes) return failed('PNG has no IDAT image data')
  if (!sawEnd) return failed('PNG is missing its IEND chunk')
  if (offset !== bytes.length) return failed('PNG has trailing bytes')
  return validDimensions('png', width, height)
}
function inspectJpeg(bytes: Buffer): ScreenshotInspection {
  let offset = 2
  let width = 0
  let height = 0
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) return failed('JPEG marker is invalid')
    while (offset < bytes.length && bytes[offset] === 0xff) offset++
    if (offset >= bytes.length) break
    const marker = bytes[offset++]!
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9) break
    if (offset + 2 > bytes.length) return failed('JPEG segment is truncated')
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) return failed('JPEG segment length is invalid')
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return failed('JPEG frame header is truncated')
      height = bytes.readUInt16BE(offset + 3)
      width = bytes.readUInt16BE(offset + 5)
    }
    if (marker === 0xda) {
      if (!width || !height) return failed('JPEG has no frame dimensions before scan data')
      const eoi = bytes.lastIndexOf(Buffer.from([0xff, 0xd9]))
      if (eoi < offset + length) return failed('JPEG is missing its EOI marker')
      return validDimensions('jpeg', width, height)
    }
    offset += length
  }
  return failed('JPEG has no scan data')
}
function inspectWebp(bytes: Buffer): ScreenshotInspection {
  if (bytes.length < 20) return failed('WebP is truncated')
  const riffSize = bytes.readUInt32LE(4)
  if (riffSize + 8 > bytes.length) return failed('WebP RIFF length exceeds file size')
  const chunk = bytes.toString('ascii', 12, 16)
  let width = 0
  let height = 0
  if (chunk === 'VP8X') {
    if (bytes.length < 30) return failed('WebP VP8X header is truncated')
    width = 1 + bytes.readUIntLE(24, 3)
    height = 1 + bytes.readUIntLE(27, 3)
  } else if (chunk === 'VP8 ') {
    if (bytes.length < 30) return failed('WebP VP8 frame header is truncated')
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return failed('WebP VP8 start code is missing')
    width = bytes.readUInt16LE(26) & 0x3fff
    height = bytes.readUInt16LE(28) & 0x3fff
  } else if (chunk === 'VP8L') {
    if (bytes.length < 25) return failed('WebP VP8L header is truncated')
    if (bytes[20] !== 0x2f) return failed('WebP VP8L signature is missing')
    const bits = bytes.readUInt32LE(21)
    width = (bits & 0x3fff) + 1
    height = ((bits >>> 14) & 0x3fff) + 1
  } else return failed(`WebP chunk ${chunk || '(missing)'} is not supported`)
  return validDimensions('webp', width, height)
}
function inspectGif(bytes: Buffer): ScreenshotInspection {
  if (bytes.length < 13) return failed('GIF is truncated')
  const width = bytes.readUInt16LE(6)
  const height = bytes.readUInt16LE(8)
  return validDimensions('gif', width, height)
}

/** Validate screenshot bytes as a real raster image of meaningful dimensions; arbitrary non-image files are rejected. */
export function inspectScreenshotBytes(bytes: Buffer): ScreenshotInspection {
  if (bytes.length === 0) return failed('screenshot is empty')
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return inspectPng(bytes)
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return inspectJpeg(bytes)
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return inspectWebp(bytes)
  if (bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')) return inspectGif(bytes)
  return failed('screenshot is not a recognized PNG, JPEG, WebP or GIF image')
}

/** Read and validate the screenshot file retained as release acceptance evidence. */
export function inspectScreenshotFile(path: string): ScreenshotInspection {
  let stat: ReturnType<typeof statSync>
  try { stat = statSync(path) } catch (error) { return failed(`screenshot could not be read: ${error instanceof Error ? error.message : String(error)}`) }
  if (!stat.isFile()) return failed('screenshot is not a regular file')
  if (stat.size <= 0) return failed('screenshot is empty')
  if (stat.size > MAX_SCREENSHOT_BYTES) return failed(`screenshot is too large (${stat.size} bytes)`)
  let bytes: Buffer
  try { bytes = readFileSync(path) } catch (error) { return failed(`screenshot could not be read: ${error instanceof Error ? error.message : String(error)}`) }
  const inspected = inspectScreenshotBytes(bytes)
  return inspected.ok ? inspected : failed(`${path}: ${inspected.error}`)
}

/**
 * Validate the Computer Use desktop smoke recorded for a deployed commit. A pass requires at least one real
 * `cua_run_code` call from the trusted session log, a valid raster screenshot, and result JSON bound to the exact deployed head.
 */
export function finalizeDesktopRelease(plan: DesktopReleasePlan, options: { cuaCalls: number; sessionId?: string }): DesktopReleaseEvidence {
  const shared = { head: plan.head, ...(plan.base ? { base: plan.base } : {}), ...(plan.changedPaths ? { changedPaths: plan.changedPaths.slice(0, 200) } : {}) }
  if (!plan.required) return { required: false, ran: false, ok: true, ...shared, summary: plan.summary ?? 'desktop-smoke is not selected by the verification plan for this deployed change set' }
  const fail = (error: string): DesktopReleaseEvidence => {
    const evidencePath = plan.resultPath && existsSync(plan.resultPath) ? plan.resultPath : undefined
    const screenshot = plan.screenshotPath && existsSync(plan.screenshotPath) ? plan.screenshotPath : undefined
    return {
      required: true, ran: options.cuaCalls > 0 || !!evidencePath || !!(plan.artifactResultPath && existsSync(plan.artifactResultPath)),
      ok: false, ...shared, runner: 'cua',
      ...(options.sessionId ? { sessionId: options.sessionId } : {}), cuaCalls: options.cuaCalls,
      ...(evidencePath ? { evidencePath } : {}),
      ...(screenshot ? { screenshot } : {}),
      summary: 'Computer Use desktop release acceptance did not produce valid evidence', error,
    }
  }
  if (!Number.isFinite(options.cuaCalls) || options.cuaCalls <= 0) return fail('Computer Use tool (cua_run_code) was not invoked; desktop release acceptance cannot pass without actually operating the deployed app')
  if (!plan.resultPath || !plan.screenshotPath) return fail('Desktop release acceptance artifact paths were not prepared')
  if (!existsSync(plan.resultPath)) return fail(`Desktop release acceptance evidence was not written: ${plan.resultPath}`)
  let result: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(readFileSync(plan.resultPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('Desktop release acceptance result JSON must be an object')
    result = parsed as Record<string, unknown>
  } catch (error) {
    return fail(`Could not parse desktop release acceptance result ${plan.resultPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (result.ok !== true) return fail(typeof result.error === 'string' && result.error ? result.error : 'Computer Use desktop smoke reported failure')
  if (result.head !== plan.head) return fail(`Desktop release acceptance result head ${String(result.head ?? '(missing)')} does not match ${plan.head}`)
  if (result.runner !== 'cua') return fail('Desktop release acceptance result runner must be "cua"')
  if (typeof result.repository !== 'string' || !result.repository.trim() || plan.repository && result.repository !== plan.repository) {
    return fail(`Desktop release acceptance result repository must equal ${plan.repository ?? 'the current repository'}`)
  }
  const markers = Array.isArray(result.markers) ? result.markers.filter((marker): marker is string => typeof marker === 'string' && !!marker.trim()) : []
  const missing = DESKTOP_SMOKE_MARKERS.filter(marker => !markers.includes(marker))
  if (missing.length) return fail(`Desktop release acceptance AX markers missing: ${missing.join(', ')}`)
  if (typeof result.environmentPack !== 'string' || !result.environmentPack.trim()) return fail('Desktop release acceptance result must record the observed Environment Pack status')
  if (result.restored !== true) return fail('Desktop release acceptance did not confirm that the original app view/conversation was restored')
  if (!existsSync(plan.screenshotPath)) return fail(`Desktop release acceptance screenshot was not saved: ${plan.screenshotPath}`)
  const screenshot = inspectScreenshotFile(plan.screenshotPath)
  if (!screenshot.ok) return fail(`Desktop release acceptance screenshot is not a valid image: ${screenshot.error}`)
  let exported: { resultPath?: string; screenshotPath?: string }
  try { exported = exportDesktopReleaseArtifacts(plan) } catch (error) {
    return fail(`Desktop release acceptance artifacts could not be copied into state: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!exported.resultPath || !exported.screenshotPath) return fail('Desktop release acceptance result or screenshot was not available to export')
  return { required: true, ran: true, ok: true, ...shared, runner: 'cua',
    ...(options.sessionId ? { sessionId: options.sessionId } : {}), cuaCalls: options.cuaCalls,
    ...(typeof result.app === 'string' && result.app ? { app: result.app } : {}),
    ...(typeof result.windowId === 'string' && result.windowId ? { windowId: result.windowId } : {}),
    markers, environmentPack: result.environmentPack.trim(), evidencePath: exported.resultPath, screenshot: exported.screenshotPath,
    screenshotFormat: screenshot.format,
    summary: `Computer Use observed ${typeof result.app === 'string' && result.app ? result.app : 'the desktop app'}${typeof result.windowId === 'string' && result.windowId ? ` (${result.windowId})` : ''}; Environment Pack ${result.environmentPack.trim()}` }
}
