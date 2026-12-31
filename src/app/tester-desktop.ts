/** Post-merge Computer Use desktop release acceptance for a deployed main commit: selects the release layer and validates exact-commit evidence. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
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
  format?: 'png' | 'webp'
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
  const resultPath = join(stagingDir, 'dsh-desktop-release-result.json')
  const screenshotPath = join(stagingDir, 'dsh-desktop-release.png')
  // Each attempt must produce fresh evidence: never reuse staging artifacts left by an earlier failed attempt.
  rmSync(resultPath, { force: true })
  rmSync(screenshotPath, { force: true })
  return { required: true, ...shared,
    ...(input.repository ? { repository: input.repository } : {}),
    artifactDir, stagingDir, resultPath, screenshotPath,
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
const PNG_COLOR_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
function validPngColorType(colorType: number, bitDepth: number): boolean {
  if (colorType === 0) return [1, 2, 4, 8, 16].includes(bitDepth)
  if (colorType === 2 || colorType === 4 || colorType === 6) return bitDepth === 8 || bitDepth === 16
  return false
}
function inspectPng(bytes: Buffer): ScreenshotInspection {
  if (bytes.length < 8 + 25 + 12) return failed('PNG is truncated')
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let sawHeader = false
  const imageChunks: Buffer[] = []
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
      bitDepth = bytes[dataStart + 8]!
      colorType = bytes[dataStart + 9]!
      if (!validPngColorType(colorType, bitDepth)) return failed(`PNG IHDR has unsupported color type ${colorType} / bit depth ${bitDepth}`)
      if (bytes[dataStart + 10] !== 0 || bytes[dataStart + 11] !== 0) return failed('PNG IHDR compression or filter method is invalid')
      if (bytes[dataStart + 12] !== 0) return failed('interlaced PNG screenshots are not supported')
      sawHeader = true
    } else if (type === 'IDAT') imageChunks.push(bytes.subarray(dataStart, dataEnd))
    else if (type === 'IEND') { sawEnd = true; offset = dataEnd + 4; break }
    offset = dataEnd + 4
  }
  if (!sawHeader) return failed('PNG has no IHDR header')
  if (!imageChunks.length) return failed('PNG has no IDAT image data')
  if (!sawEnd) return failed('PNG is missing its IEND chunk')
  if (offset !== bytes.length) return failed('PNG has trailing bytes')
  const dimensions = validDimensions('png', width, height)
  if (!dimensions.ok) return dimensions
  const channels = PNG_COLOR_CHANNELS[colorType]!
  const expectedBytes = height * (1 + Math.ceil(width * channels * bitDepth / 8))
  let pixels: Buffer
  try { pixels = inflateSync(Buffer.concat(imageChunks)) } catch (error) {
    return failed(`PNG IDAT compressed image data is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (pixels.length !== expectedBytes) return failed(`PNG pixel data length ${pixels.length} does not match ${width}x${height} (${expectedBytes} bytes expected)`)
  return dimensions
}
function parseVp8Chunk(bytes: Buffer, dataStart: number, length: number): { ok: true; width: number; height: number } | { ok: false; error: string } {
  if (length < 14) return { ok: false, error: 'WebP VP8 frame is too short for a key frame header and partition data' }
  if (bytes[dataStart + 3] !== 0x9d || bytes[dataStart + 4] !== 0x01 || bytes[dataStart + 5] !== 0x2a) return { ok: false, error: 'WebP VP8 start code is missing' }
  const tag = bytes[dataStart]! | (bytes[dataStart + 1]! << 8) | (bytes[dataStart + 2]! << 16)
  if ((tag & 1) !== 0) return { ok: false, error: 'WebP VP8 first frame is not a key frame' }
  const firstPartition = (tag >>> 5) & 0x7ffff
  if (firstPartition < 2 || length < 10 + firstPartition) return { ok: false, error: 'WebP VP8 frame partition data is missing or truncated' }
  const width = bytes.readUInt16LE(dataStart + 6) & 0x3fff
  const height = bytes.readUInt16LE(dataStart + 8) & 0x3fff
  return { ok: true, width, height }
}
function parseVp8lChunk(bytes: Buffer, dataStart: number, length: number): { ok: true; width: number; height: number } | { ok: false; error: string } {
  if (length < 10) return { ok: false, error: 'WebP VP8L frame is too short for a lossless header and image data' }
  if (bytes[dataStart] !== 0x2f) return { ok: false, error: 'WebP VP8L signature is missing' }
  const bits = bytes.readUInt32LE(dataStart + 1)
  const width = (bits & 0x3fff) + 1
  const height = ((bits >>> 14) & 0x3fff) + 1
  return { ok: true, width, height }
}
function inspectWebp(bytes: Buffer): ScreenshotInspection {
  if (bytes.length < 20) return failed('WebP is truncated')
  const riffSize = bytes.readUInt32LE(4)
  if (riffSize + 8 !== bytes.length) return failed('WebP RIFF length does not match the file size')
  if (bytes.toString('ascii', 8, 12) !== 'WEBP') return failed('WebP RIFF signature is missing')
  let offset = 12
  let canvas: { width: number; height: number } | undefined
  let frame: { width: number; height: number } | undefined
  let sawImageFrame = false
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('ascii', offset, offset + 4)
    const length = bytes.readUInt32LE(offset + 4)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const paddedEnd = dataEnd + (length & 1)
    if (dataEnd > bytes.length || paddedEnd > bytes.length) return failed(`WebP ${type} chunk is truncated`)
    if (type === 'VP8X') {
      if (length < 10) return failed('WebP VP8X header is truncated')
      canvas = { width: 1 + bytes.readUIntLE(dataStart + 4, 3), height: 1 + bytes.readUIntLE(dataStart + 7, 3) }
    } else if (type === 'VP8 ') {
      const parsed = parseVp8Chunk(bytes, dataStart, length)
      if (!parsed.ok) return failed(parsed.error)
      frame ??= { width: parsed.width, height: parsed.height }
      sawImageFrame = true
    } else if (type === 'VP8L') {
      const parsed = parseVp8lChunk(bytes, dataStart, length)
      if (!parsed.ok) return failed(parsed.error)
      frame ??= { width: parsed.width, height: parsed.height }
      sawImageFrame = true
    } else if (type === 'ANMF') {
      // Animated WebP frames wrap a VP8/VP8L bitstream after a 16-byte frame header.
      if (length < 16 + 12) return failed('WebP ANMF frame is truncated')
      const innerType = bytes.toString('ascii', dataStart + 16, dataStart + 20)
      const innerLength = bytes.readUInt32LE(dataStart + 20)
      if (dataStart + 24 + innerLength > dataEnd) return failed('WebP ANMF inner frame is truncated')
      const parsed = innerType === 'VP8 ' ? parseVp8Chunk(bytes, dataStart + 24, innerLength)
        : innerType === 'VP8L' ? parseVp8lChunk(bytes, dataStart + 24, innerLength) : { ok: false as const, error: `unsupported WebP ANMF inner chunk ${innerType}` }
      if (!parsed.ok) return failed(parsed.error)
      frame ??= { width: parsed.width, height: parsed.height }
      sawImageFrame = true
    }
    offset = paddedEnd
  }
  if (offset !== bytes.length) return failed('WebP has a truncated or trailing chunk')
  if (!sawImageFrame) return failed('WebP has no image frame data (header-only files are invalid)')
  const dims = canvas ?? frame!
  return validDimensions('webp', dims.width, dims.height)
}

/** Validate screenshot bytes as a complete PNG or WebP raster image of meaningful dimensions; header-only or arbitrary files are rejected. */
export function inspectScreenshotBytes(bytes: Buffer): ScreenshotInspection {
  if (bytes.length === 0) return failed('screenshot is empty')
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return inspectPng(bytes)
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return inspectWebp(bytes)
  return failed('screenshot is not a complete PNG or WebP image with supported frame data')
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
export function finalizeDesktopRelease(plan: DesktopReleasePlan, options: { cuaCalls: number; sessionId?: string; exportArtifacts?: boolean }): DesktopReleaseEvidence {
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
  if (options.exportArtifacts === false) exported = { resultPath: plan.resultPath, screenshotPath: plan.screenshotPath }
  else {
    try { exported = exportDesktopReleaseArtifacts(plan) } catch (error) {
      return fail(`Desktop release acceptance artifacts could not be copied into state: ${error instanceof Error ? error.message : String(error)}`)
    }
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
