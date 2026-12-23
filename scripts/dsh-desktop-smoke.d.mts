export function runningDesktopMain(appPath: string, psOutput: string): { pid: number; command: string }[]
export function desktopSmokeOptions(argv?: string[], env?: Record<string, string | undefined>): { app: string; profile: string; seed: string; outDir: string; timeoutSeconds: number; preflightOnly: boolean }
