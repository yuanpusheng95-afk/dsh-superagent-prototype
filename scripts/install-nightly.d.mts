export const LABEL: string
export function buildPlist(options: {
  hour: number; minute: number; node: string; repo: string; db: string; outDir: string
  agentBin: string; ghConfig: string; logDir: string; path: string; liveRepo?: string; liveAgent?: string
}): string
