/** Typed helpers exported by the post-merge desktop release acceptance CLI. */
export function githubRepositoryFromRemote(url: string): string | undefined
export function parseDesktopReleaseArgs(args: string[]): {
  workdir: string; base?: string; head: string; changedPaths: string[]; plan?: string; stateDir: string; stagingDir?: string; repository?: string
}
