export interface NightlyOptions {
  date: string; db: string; outDir: string; repo: string; digest: string
  since?: string; until?: string; cutover?: string; reflection?: string
  skipReflection: boolean; stageCandidates: boolean; manifest: string; liveRepo?: string; liveAgent?: string; liveTimeoutSeconds: number
}
export function nightlyOptions(argv?: string[], env?: Record<string, string | undefined>, now?: Date): NightlyOptions
export function nightlyCommands(options: NightlyOptions): { name: 'review' | 'reflection' | 'live-github-smoke'; args: string[]; timeoutMs: number }[]
